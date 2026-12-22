import type { Request, Response } from 'express';
import Stripe from 'stripe';
import * as db from '../db';
import * as email from '../email';
import { buildMerchOrderNotification } from '../utils/merchCommerce';
import { formatDateOnly } from '../../shared/dateOnly';
import { getEmailLogoImage } from '../../shared/emailBranding';
import { fulfillContentReleaseCheckout, fulfillContentReleasePaymentIntent, refundContentReleaseCharge } from '../services/contentReleaseCommerceService';
import {
  getStripeClientForWebhookMode,
  verifyStripeWebhookEvent,
} from '../services/stripeWebhookMode';
import {
  handleOlogyLiveCheckout,
  handleOlogyLiveCheckoutRefund,
  handleOlogyLiveCheckoutTerminal,
} from '../services/ologyLiveCheckoutService';
import { syncFanClubMembershipFromSubscription } from '../services/fanClubMembershipService';
import { escapeFanEmailHtml, safeFanEmailHref, sanitizeFanEmailSubject } from '../services/fanEmailFormatting';
import { captureCheckoutFanEmailBestEffort, getRealCheckoutSessionId, hasVerifiedCheckoutPayment } from '../services/purchaseFulfillmentSafety';
import { commitReleasePurchase, validatePaidReleaseCheckout } from '../services/releasePurchaseFulfillmentService';
import { trustedCheckoutOrigin } from '../services/trustedOrigin';
import { processPlatformBillingEvent } from '../services/billingWebhookInbox';
import { synchronizeSubscription } from '../services/subscriptionLifecycleService';
import { isManagedBookingPayment, bookingReceiptFromCheckout, bookingReceiptFromPaymentIntent, bookingReceiptFromRefund, commitVerifiedBookingReceipt } from '../services/bookingWorkflowPaymentService';
import type { StripeWebhookMode } from '../services/stripeWebhookMode';
import { legacyCheckoutEvidence, legacyIntentEvidence, legacyRefundEvidence } from '../services/legacyBookingPayment';
import { applyScheduledBookingPayment } from '../services/bookingScheduleService';
import { isClientBookingSource } from '../services/bookingPartyPolicy';

export async function handleStripeWebhook(req: Request, res: Response) {
  const sig = req.headers['stripe-signature'];

  if (!sig) {
    console.error('[Stripe Webhook] No signature found');
    return res.status(400).send('No signature');
  }

  let verifiedWebhook: ReturnType<typeof verifyStripeWebhookEvent>;

  try {
    verifiedWebhook = verifyStripeWebhookEvent(req.body, sig);
  } catch {
    console.warn('[Stripe Webhook] Signature verification failed');
    return res.status(400).send('Invalid webhook signature');
  }

  const { event, mode } = verifiedWebhook;
  console.log(`[Stripe Webhook] Processing ${mode} event ${event.id}: ${event.type}`);

  try {
    const lifecycleType = event.type.startsWith('customer.subscription.') || event.type.startsWith('subscription_schedule.')
      || ['invoice.paid','invoice.payment_failed','invoice.payment_action_required','invoice.finalization_failed','checkout.session.completed','checkout.session.async_payment_succeeded'].includes(event.type);
    const object = event.data.object as unknown as { mode?: string; metadata?: Record<string,string> };
    const commerceCheckout = event.type.startsWith('checkout.') && (object.mode !== 'subscription' || object.metadata?.type === 'fan_club_subscription');
    const fanClub = event.type.startsWith('customer.subscription.') && object.metadata?.type === 'fan_club_subscription';
    if (lifecycleType && !commerceCheckout && !fanClub) {
      const client = getStripeClientForWebhookMode(mode, { timeout: 15_000, maxNetworkRetries: 1 });
      if (await processPlatformBillingEvent(event, client, { mode, accountId: '' })) return res.json({ received: true });
    }
    switch (event.type) {
      case 'checkout.session.completed': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.metadata?.type === 'ology_live_booking') {
          await handleOlogyLiveCheckout(session);
        } else {
          await handleCheckoutSessionCompleted(session, getStripeClientForWebhookMode(mode), mode, event.account || '');
        }
        break;
      }

      case 'checkout.session.async_payment_succeeded': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.metadata?.type === 'ology_live_booking') {
          await handleOlogyLiveCheckout(session);
        } else {
          await handleCheckoutSessionCompleted(session, getStripeClientForWebhookMode(mode), mode, event.account || '');
        }
        break;
      }

      case 'checkout.session.expired':
      case 'checkout.session.async_payment_failed': {
        const session = event.data.object as Stripe.Checkout.Session;
        if (session.metadata?.type === 'ology_live_booking') {
          await handleOlogyLiveCheckoutTerminal(session);
        }
        break;
      }

      case 'customer.subscription.created':
      case 'customer.subscription.updated': {
        const subscription = event.data.object as Stripe.Subscription;
        await handleSubscriptionUpdate(subscription, getStripeClientForWebhookMode(mode));
        break;
      }

      case 'customer.subscription.deleted': {
        const subscription = event.data.object as Stripe.Subscription;
        await handleSubscriptionDeleted(subscription, getStripeClientForWebhookMode(mode));
        break;
      }

      case 'invoice.paid': {
        const invoice = event.data.object as Stripe.Invoice;
        await handleInvoicePaid(invoice, getStripeClientForWebhookMode(mode));
        break;
      }

      case 'invoice.payment_failed': {
        const invoice = event.data.object as Stripe.Invoice;
        await handleInvoicePaymentFailed(invoice, getStripeClientForWebhookMode(mode));
        break;
      }

      case 'payment_intent.succeeded': {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        if (paymentIntent.metadata?.type !== 'ology_live_booking') {
          await handlePaymentIntentSucceeded(paymentIntent, getStripeClientForWebhookMode(mode), mode, event.account || '');
        }
        break;
      }

      case 'payment_intent.payment_failed': {
        const paymentIntent = event.data.object as Stripe.PaymentIntent;
        if (paymentIntent.metadata?.type !== 'ology_live_booking') {
          await handlePaymentIntentFailed(paymentIntent);
        }
        break;
      }

      case 'charge.refunded': {
        const charge = event.data.object as Stripe.Charge;
        if (charge.metadata?.type === 'ology_live_booking') {
          await handleOlogyLiveCheckoutRefund(charge);
        } else {
          await handleChargeRefunded(charge, mode, event.account || '');
        }
        break;
      }

      case 'payout.paid': {
        const payout = event.data.object as Stripe.Payout;
        await handlePayoutPaid(payout);
        break;
      }

      case 'payout.failed': {
        const payout = event.data.object as Stripe.Payout;
        await handlePayoutFailed(payout);
        break;
      }

      default:
        console.log(`[Stripe Webhook] Unhandled event type: ${event.type}`);
    }

    res.json({ received: true });
  } catch (error) {
    console.error('[Stripe Webhook] Event processing failed', { mode, eventId: event.id, type: event.type });
    res.status(500).json({ error: 'Webhook processing failed' });
  }
}

export function createMerchCheckoutSessionFromPaymentIntent(
  paymentIntent: Stripe.PaymentIntent,
): Stripe.Checkout.Session | null {
  if (paymentIntent.metadata?.type !== 'merch_purchase' || !paymentIntent.metadata?.orderId) {
    return null;
  }

  return {
    id: `payment_intent:${paymentIntent.id}`,
    metadata: paymentIntent.metadata,
    payment_intent: paymentIntent.id,
    amount_total: paymentIntent.amount_received || paymentIntent.amount,
    payment_status: 'paid',
    mode: 'payment',
    currency: paymentIntent.currency,
  } as Stripe.Checkout.Session;
}

export function createTicketCheckoutSessionFromPaymentIntent(
  paymentIntent: Stripe.PaymentIntent,
): Stripe.Checkout.Session | null {
  if (paymentIntent.metadata?.type !== 'ticket_purchase' || !paymentIntent.metadata?.orderId) {
    return null;
  }

  return {
    id: `payment_intent:${paymentIntent.id}`,
    metadata: paymentIntent.metadata,
    payment_intent: paymentIntent.id,
    amount_total: paymentIntent.amount_received || paymentIntent.amount,
    payment_status: 'paid',
    mode: 'payment',
    currency: paymentIntent.currency,
  } as Stripe.Checkout.Session;
}

async function handleCheckoutSessionCompleted(session: Stripe.Checkout.Session, stripeClient?: Stripe, verifiedMode?: StripeWebhookMode, accountId = '') {
  if(session.metadata?.type==='content_release_purchase'){await fulfillContentReleaseCheckout(session);return;}
  if (session.metadata?.type === 'fan_club_subscription') {
    if (session.payment_status && session.payment_status !== 'paid') {
      console.log(`[Stripe Webhook] Fan Club checkout ${session.id} is not paid yet; waiting for a successful payment event`);
      return;
    }
    const subscriptionId = typeof session.subscription === 'string'
      ? session.subscription
      : session.subscription?.id;
    if (!subscriptionId) {
      console.error(`[Stripe Webhook] Fan Club checkout ${session.id} has no subscription ID`);
      return;
    }
    const subscription = await (stripeClient || getStripeClientForWebhookMode('test')).subscriptions.retrieve(subscriptionId);
    const result = await syncFanClubMembershipFromSubscription(subscription, session.metadata);
    if (!result.synced) {
      console.error(`[Stripe Webhook] Fan Club checkout ${session.id} could not be synced: ${result.reason}`);
    } else {
      console.log(`[Stripe Webhook] Fan Club membership ${result.status} for subscription ${subscription.id}`);
    }
    return;
  }
  const userId = session.metadata?.userId;
  const bookingId = session.metadata?.bookingId;
  const paymentType = session.metadata?.paymentType; // 'deposit', 'final_payment', or undefined for full payment
  const customerId = typeof session.customer === 'string' ? session.customer : session.customer?.id;
  const subscriptionId = typeof session.subscription === 'string' ? session.subscription : session.subscription?.id;
  const platformFeeAmount = session.metadata?.platformFeeAmount ? parseInt(session.metadata.platformFeeAmount) : 0;

  // Release purchases and ticket purchases use different metadata patterns
  const isReleasePurchase = !!session.metadata?.releaseId;
  const isTicketPurchase = session.metadata?.type === 'ticket_purchase';
  const isMerchPurchase = session.metadata?.type === 'merch_purchase';
  if ((bookingId || isReleasePurchase || isTicketPurchase || isMerchPurchase) && !hasVerifiedCheckoutPayment(session)) {
    console.log(`[Stripe Webhook] Checkout ${session.id} awaits verified payment`);
    return;
  }
  if (bookingId && await isManagedBookingPayment(Number(bookingId))) {
    await commitVerifiedBookingReceipt(bookingReceiptFromCheckout(session, verifiedMode || (session.livemode ? 'live' : 'test'), accountId));
    return;
  }
  if (!userId && !isReleasePurchase && !isTicketPurchase && !isMerchPurchase) {
    console.error('[Stripe Webhook] No userId in session metadata');
    return;
  }

  console.log(`[Stripe Webhook] Checkout completed for user ${userId || session.metadata?.buyerUserId || 'guest'}`);

  // If this is a booking payment
  if (bookingId) {
    console.log(`[Stripe Webhook] Processing booking payment for booking ${bookingId} (type: ${paymentType || 'full'})`);
    
    try {
      const evidence = legacyCheckoutEvidence(session);
      if (verifiedMode && evidence.mode !== verifiedMode) throw new Error('Booking checkout mode mismatch');
      evidence.mode = verifiedMode || evidence.mode; evidence.accountId = accountId;
      const paymentStatus = evidence.paymentType === 'deposit' ? 'deposit_paid' : 'fully_paid';
      const applied = await applyScheduledBookingPayment(Number(bookingId), paymentStatus, evidence.paymentIntentId,
        evidence.paymentType === 'deposit' ? 'deposit' : 'final_payment', evidence);
      if (applied.reviewRequired) return;
      
      // Record artist earnings when payment is fully paid
      if (paymentStatus === 'fully_paid') {
        try {
          const booking = await db.getBookingById(parseInt(bookingId));
          if (booking && booking.totalFee) {
            const { artistEarnings } = await import('../../drizzle/schema');
            const { eq } = await import('drizzle-orm');
            const database = await db.getDb();
            if (database) {
              // Check if earnings already recorded for this booking (idempotency)
              const [existing] = await database.select().from(artistEarnings)
                .where(eq(artistEarnings.bookingId, parseInt(bookingId))).limit(1);
              if (!existing) {
                const grossAmount = Number(booking.totalFee);
                const fee = Math.max(0.01, grossAmount * 0.01); // 1% platform fee
                const netAmount = grossAmount - fee;
                await database.insert(artistEarnings).values({
                  artistId: booking.artistId,
                  bookingId: parseInt(bookingId),
                  grossAmount: grossAmount.toFixed(2),
                  platformFee: fee.toFixed(2),
                  netAmount: netAmount.toFixed(2),
                  status: 'pending',
                });
                console.log(`[Stripe Webhook] Artist earnings recorded: booking=${bookingId}, gross=$${grossAmount.toFixed(2)}, net=$${netAmount.toFixed(2)}`);
              }
            }
          }
        } catch (earningsErr) {
          console.error('[Stripe Webhook] Error recording artist earnings:', earningsErr);
        }
      }
      
      // Log platform fee collection
      if (platformFeeAmount > 0) {
        console.log(`[Stripe Webhook] Platform fee collected: $${(platformFeeAmount / 100).toFixed(2)} for booking ${bookingId}`);
      }
    } catch (error) {
      console.error('[Stripe Webhook] Error processing booking payment:', error);
      throw error;
    }
  } else if (session.metadata?.releaseId) {
    // Handle release purchase checkout
    const releaseId = parseInt(session.metadata.releaseId);
    console.log(`[Stripe Webhook] Processing release purchase for release ${releaseId}`);

    try {
      // Check idempotency — don't process the same session twice
      const existingPurchase = await db.getPurchaseBySessionId(session.id);
      if (existingPurchase) {
        await captureCheckoutFanEmailBestEffort(session, {
          buyerUserId: existingPurchase.buyerUserId,
          purchaseId: `release:${session.id}`,
          resolveCreatorUserId: async () => {
            const source = await db.getReleaseById(existingPurchase.releaseId);
            return source ? (await db.getArtistProfileById(source.artistId))?.userId ?? null : null;
          },
        });
        console.log(`[Stripe Webhook] Purchase already recorded for session ${session.id}, skipping`);
        return;
      }

      const release = await db.getReleaseById(releaseId);
      if (!release) {
        console.error(`[Stripe Webhook] Release ${releaseId} not found`);
        return;
      }

      if (!validatePaidReleaseCheckout(session, release)) {
        console.error('[Stripe Webhook] Release checkout identity or amount invalid');
        return;
      }
      const amountPaid = session.amount_total || release.priceInCents;
      const platformFeeCents = Math.max(1, Math.round(amountPaid * 0.01)); // 1% fee, minimum 1 cent

      // Commit the receipt and counters under the same release row lock.
      const committed = await commitReleasePurchase({
        releaseId,
        buyerEmail: session.customer_details?.email || session.metadata?.buyerEmail || 'unknown',
        buyerName: session.customer_details?.name || session.metadata?.buyerName || null,
        buyerUserId: session.metadata?.buyerUserId ? parseInt(session.metadata.buyerUserId) : null,
        stripeCheckoutSessionId: session.id,
        stripePaymentIntentId: typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id,
        amountPaidCents: amountPaid,
        platformFeeCents,
        artistNetCents: amountPaid - platformFeeCents,
      });
      if (!committed.created) {
        await captureCheckoutFanEmailBestEffort(session, {
          buyerUserId: committed.purchase.buyerUserId,
          purchaseId: `release:${session.id}`,
          resolveCreatorUserId: async () => (await db.getArtistProfileById(release.artistId))?.userId ?? null,
        });
        return;
      }

      console.log(`[Stripe Webhook] Release purchase recorded: release=${releaseId}, amount=$${(amountPaid / 100).toFixed(2)}, fee=$${(platformFeeCents / 100).toFixed(2)}`);

      // Optional marketing lookups never affect the durable paid result.
      await captureCheckoutFanEmailBestEffort(session, {
        buyerUserId: session.metadata?.buyerUserId ? parseInt(session.metadata.buyerUserId, 10) : null,
        purchaseId: `release:${session.id}`,
        resolveCreatorUserId: async () => (await db.getArtistProfileById(release.artistId))?.userId ?? null,
      });
      let artistProfile: Awaited<ReturnType<typeof db.getArtistProfileById>> = null;
      // Profile enrichment is also optional for the buyer's receipt.
      try { artistProfile = await db.getArtistProfileById(release.artistId); } catch {}
      try {
        const buyerEmail = session.customer_details?.email || session.metadata?.buyerEmail;
        if (buyerEmail) {
          const baseUrl = trustedCheckoutOrigin(process.env.BASE_URL, undefined);
          const unsubscribeUrl = `${baseUrl}/unsubscribe?email=${encodeURIComponent(buyerEmail)}&type=purchase`;
          const safeTitle = escapeFanEmailHtml(release.title);
          const artistName = artistProfile?.artistName || 'the creator';
          const safeArtistName = escapeFanEmailHtml(artistName);
          const safeBaseUrl = safeFanEmailHref(baseUrl);
          const deliveryUrl = safeFanEmailHref(`${baseUrl}/purchase-success?session_id=${encodeURIComponent(session.id)}`);
          const safeUnsubscribeUrl = safeFanEmailHref(unsubscribeUrl);
          await email.sendEmail({
            to: buyerEmail,
            subject: sanitizeFanEmailSubject(`Purchase Confirmed — "${release.title}" by ${artistName}`),
            html: `<div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
              <div style="background: linear-gradient(135deg, #6D28D9 0%, #00D9FF 100%); padding: 30px 20px; text-align: center; border-radius: 8px 8px 0 0;">
                ${getEmailLogoImage({ size: 88, marginBottom: 12 })}
                <h1 style="color: white; margin: 0; font-size: 24px;">Purchase Confirmed!</h1>
              </div>
              <div style="padding: 30px 24px;">
                <p style="font-size: 16px; color: #374151; margin: 0 0 20px 0;">You purchased <strong>"${safeTitle}"</strong> by <strong>${safeArtistName}</strong> for <strong>$${(amountPaid / 100).toFixed(2)}</strong>.</p>
                
                <div style="background: #f5f3ff; padding: 20px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #6D28D9;">
                  <p style="color: #374151; margin: 0 0 8px 0; font-size: 14px;"><strong>How to download your track:</strong></p>
                  <ol style="color: #374151; margin: 0; padding-left: 20px; font-size: 14px;">
                    <li style="margin-bottom: 4px;">Click the button below to go to My Purchases</li>
                    <li style="margin-bottom: 4px;">Find your release and click the Download button</li>
                    <li>You have up to 5 downloads available</li>
                  </ol>
                </div>
                
                <div style="text-align: center; margin: 30px 0;">
                  <a href="${deliveryUrl}" style="display: inline-block; background: linear-gradient(135deg, #6D28D9 0%, #7c3aed 100%); color: white; padding: 14px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">Download Your Track</a>
                </div>
                
                <p style="font-size: 14px; color: #6b7280; margin: 20px 0 0 0;">You can also re-download anytime from <a href="${safeBaseUrl}/my-purchases" style="color: #6D28D9; text-decoration: none;">My Purchases</a> (click "Purchases" in the navigation bar).</p>
              </div>
              <div style="background: #f9fafb; padding: 20px; border-radius: 0 0 8px 8px; border-top: 1px solid #e5e7eb;">
                <p style="font-size: 14px; color: #6b7280; text-align: center; margin: 0 0 10px 0;">Thank you for supporting independent artists on Ologywood!</p>
                <p style="color: #6b7280; font-size: 12px; margin: 0; text-align: center;">
                  <a href="${safeUnsubscribeUrl}" style="color: #6D28D9; text-decoration: none;">Unsubscribe</a> | 
                  <a href="${safeFanEmailHref(`${baseUrl}/settings`)}" style="color: #6D28D9; text-decoration: none;">Manage preferences</a> | 
                  <a href="${safeFanEmailHref(`${baseUrl}/privacy`)}" style="color: #6D28D9; text-decoration: none;">Privacy Policy</a>
                </p>
                <p style="color: #9ca3af; font-size: 11px; margin: 8px 0 0 0; text-align: center;">&copy; 2026 Ologywood. All rights reserved.</p>
              </div>
            </div>`,
          });
          console.log(`[Stripe Webhook] Purchase confirmation email sent to ${buyerEmail}`);
        }
      } catch (emailErr) {
        console.error('[Stripe Webhook] Error sending purchase confirmation email:', emailErr);
      }

      try {
        const artistUser = artistProfile ? await db.getUserById(artistProfile.userId) : null;
        const artistEmail = artistUser?.email;
        const buyerEmail = session.customer_details?.email || session.metadata?.buyerEmail;
        if (artistEmail && artistProfile && artistEmail.toLowerCase() !== buyerEmail?.toLowerCase()) {
          const baseUrl = trustedCheckoutOrigin(process.env.BASE_URL, undefined);
          const safeTitle = escapeFanEmailHtml(release.title);
          const safeArtistName = escapeFanEmailHtml(artistProfile.artistName);
          await email.sendEmail({
            to: artistEmail,
            subject: sanitizeFanEmailSubject(`New release sale — "${release.title}"`),
            html: `<div style="font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; max-width: 600px; margin: 0 auto; border: 1px solid #e5e7eb; border-radius: 8px; overflow: hidden;">
              <div style="background: linear-gradient(135deg, #6D28D9 0%, #00D9FF 100%); padding: 30px 20px; text-align: center; border-radius: 8px 8px 0 0;">
                ${getEmailLogoImage({ size: 88, marginBottom: 12 })}
                <h1 style="color: white; margin: 0; font-size: 24px;">You made a sale!</h1>
              </div>
              <div style="padding: 30px 24px;">
                <p style="font-size: 16px; color: #374151; margin: 0 0 20px 0;">Your release <strong>"${safeTitle}"</strong> just sold on Ologywood.</p>
                <p style="font-size: 14px; color: #4b5563; margin: 0 0 20px 0;">Gross sale: <strong>$${(amountPaid / 100).toFixed(2)}</strong>. Your dashboard shows the current net amount after the platform fee.</p>
                <div style="text-align: center; margin: 30px 0;"><a href="${safeFanEmailHref(`${baseUrl}/dashboard`)}" style="display: inline-block; background: linear-gradient(135deg, #6D28D9 0%, #7c3aed 100%); color: white; padding: 14px 32px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">View My Dashboard</a></div>
                <p style="font-size: 13px; color: #6b7280; margin: 0;">Keep creating — your fans are listening to ${safeArtistName}.</p>
              </div>
            </div>`,
          });
        }
      } catch (emailErr) {
        console.error('[Stripe Webhook] Error sending artist sale notification:', emailErr);
      }
    } catch (error) {
      console.error('[Stripe Webhook] Error processing release purchase:', error);
      throw error;
    }
  } else if (isTicketPurchase) {
    // Handle ticket purchase checkout
    await handleTicketPurchaseCompleted(session);
  } else if (isMerchPurchase) {
    await handleMerchPurchaseCompleted(session);
  } else if (subscriptionId && userId) {
    if (!stripeClient) throw new Error('Subscription verification client unavailable');
    const synchronized = await synchronizeSubscription({
      stripeClient,
      subscriptionId,
      userId: parseInt(userId),
      expectedCustomerId: customerId,
      allowReplacement: true,
    });
    if (!synchronized.synced) {
      console.warn('[Stripe Webhook] Checkout cannot replace another current subscription');
      return;
    }
    console.log(`[Stripe Webhook] Subscription checkout verified: user=${userId}, status=${synchronized.state.status}, subscriptionId=${subscriptionId}`);
    if (session.metadata?.eduVerificationId) {
      const { recordEduSubscriptionActivation, defaultEduBillingDependencies } = await import('../services/eduBillingService');
      const eduDeps = await defaultEduBillingDependencies(session.livemode ? 'live' : 'test');
      await recordEduSubscriptionActivation({ userId: parseInt(userId), checkoutSessionId: session.id, subscriptionId }, eduDeps);
    }
  }
}

async function handleSubscriptionUpdate(subscription: Stripe.Subscription, stripeClient: Stripe) {
  if (subscription.metadata?.type === 'fan_club_subscription') {
    const result = await syncFanClubMembershipFromSubscription(subscription);
    if (!result.synced) {
      console.error(`[Stripe Webhook] Fan Club subscription ${subscription.id} could not be synced: ${result.reason}`);
    }
    return;
  }
  const userId = subscription.metadata?.userId;

  if (!userId) {
    console.error('[Stripe Webhook] No userId in subscription metadata');
    return;
  }

  const synchronized = await synchronizeSubscription({
    stripeClient,
    subscriptionId: subscription.id,
    userId: parseInt(userId),
  });
  if (!synchronized.synced) return;
  subscription = synchronized.subscription;
  console.log(`[Stripe Webhook] Current subscription ${subscription.status} for user ${userId}`);
  
  // Email is non-critical after subscription state has been persisted. A
  // provider outage must not make Stripe retry the financial event.
  try {
    if (subscription.status === 'trialing' || subscription.status === 'active') {
      const user = await db.getUserById(parseInt(userId)) as any;
      if (!user?.email) return;
      const subData = subscription as any;
      const trialEndDate = subData.trial_end 
        ? new Date(subData.trial_end * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
        : undefined;

      // Determine plan from price
      const { SUBSCRIPTION_PRODUCTS } = await import('../../shared/products');
      const priceId = subData.items?.data?.[0]?.price?.id;
      const emailLookupKey = subData.items?.data?.[0]?.price?.lookup_key;
      const emailInterval = subData.items?.data?.[0]?.price?.recurring?.interval;
      let planName = 'Professional Plan';
      let planPrice = '$29/month';
      let features = SUBSCRIPTION_PRODUCTS.ARTIST_PROFESSIONAL.features as unknown as string[];

      if (emailLookupKey === SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.lookupKey ||
          emailLookupKey === SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.yearlyLookupKey ||
          subData.items?.data?.[0]?.price?.unit_amount === SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.priceMonthly ||
          subData.items?.data?.[0]?.price?.unit_amount === SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.priceYearly) {
        planName = SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.name;
        planPrice = emailInterval === 'year' 
          ? `$${SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.priceYearly / 100}/year`
          : `$${SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.priceMonthly / 100}/month`;
        features = SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.features as unknown as string[];
      } else if (emailLookupKey === SUBSCRIPTION_PRODUCTS.ARTIST_ENTERPRISE.lookupKey ||
          emailLookupKey === SUBSCRIPTION_PRODUCTS.ARTIST_ENTERPRISE.yearlyLookupKey ||
          subData.items?.data?.[0]?.price?.unit_amount === SUBSCRIPTION_PRODUCTS.ARTIST_ENTERPRISE.priceMonthly ||
          subData.items?.data?.[0]?.price?.unit_amount === SUBSCRIPTION_PRODUCTS.ARTIST_ENTERPRISE.priceYearly) {
        planName = SUBSCRIPTION_PRODUCTS.ARTIST_ENTERPRISE.name;
        planPrice = emailInterval === 'year'
          ? `$${SUBSCRIPTION_PRODUCTS.ARTIST_ENTERPRISE.priceYearly / 100}/year`
          : `$${SUBSCRIPTION_PRODUCTS.ARTIST_ENTERPRISE.priceMonthly / 100}/month`;
        features = SUBSCRIPTION_PRODUCTS.ARTIST_ENTERPRISE.features as unknown as string[];
      } else {
        planName = SUBSCRIPTION_PRODUCTS.ARTIST_PROFESSIONAL.name;
        planPrice = emailInterval === 'year'
          ? `$${SUBSCRIPTION_PRODUCTS.ARTIST_PROFESSIONAL.priceYearly / 100}/year`
          : `$${SUBSCRIPTION_PRODUCTS.ARTIST_PROFESSIONAL.priceMonthly / 100}/month`;
        features = SUBSCRIPTION_PRODUCTS.ARTIST_PROFESSIONAL.features as unknown as string[];
      }

      await email.sendSubscriptionCreatedEmail({
        artistEmail: user.email,
        artistName: user.name || 'Artist',
        planName,
        planPrice,
        features,
        trialEndDate,
      });
    }
  } catch (emailErr) {
    console.error('[Stripe Webhook] Error sending subscription-created email:', emailErr);
  }
}

async function handleSubscriptionDeleted(subscription: Stripe.Subscription, stripeClient: Stripe) {
  if (subscription.metadata?.type === 'fan_club_subscription') {
    const result = await syncFanClubMembershipFromSubscription(subscription);
    if (!result.synced) {
      console.error(`[Stripe Webhook] Deleted Fan Club subscription ${subscription.id} could not be synced: ${result.reason}`);
    }
    return;
  }
  const userId = subscription.metadata?.userId;

  if (!userId) {
    console.error('[Stripe Webhook] No userId in subscription metadata');
    return;
  }

  console.log(`[Stripe Webhook] Subscription deleted for user ${userId}`);

  const synchronized = await synchronizeSubscription({ stripeClient, subscriptionId: subscription.id, userId: parseInt(userId) });
  if (!synchronized.synced) return;
  subscription = synchronized.subscription;
  if (synchronized.state.status !== 'cancelled') return;
  
  // Email is non-critical after cancellation state has been persisted.
  try {
    const user = await db.getUserById(parseInt(userId)) as any;
    if (!user?.email) return;
    const subData = subscription as any;
    const endDate = subData.current_period_end 
      ? new Date(subData.current_period_end * 1000).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
      : new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

    // Determine plan name from price
    const { SUBSCRIPTION_PRODUCTS } = await import('../../shared/products');
    const delLookupKey = subData.items?.data?.[0]?.price?.lookup_key;
    const delPriceAmount = subData.items?.data?.[0]?.price?.unit_amount;
    let planName = 'your plan';
    if (delLookupKey === SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.lookupKey ||
        delLookupKey === SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.yearlyLookupKey ||
        delPriceAmount === SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.priceMonthly ||
        delPriceAmount === SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.priceYearly) {
      planName = SUBSCRIPTION_PRODUCTS.ARTIST_STARTER.name;
    } else {
      planName = SUBSCRIPTION_PRODUCTS.ARTIST_PROFESSIONAL.name;
    }

    await email.sendSubscriptionCanceledEmail({
      artistEmail: user.email,
      artistName: user.name || 'Artist',
      planName,
      endDate,
    });
  } catch (emailErr) {
    console.error('[Stripe Webhook] Error sending subscription-canceled email:', emailErr);
  }
}

function invoiceSubscriptionId(invoice: Stripe.Invoice): string | undefined {
  const data = invoice as Stripe.Invoice & { subscription?: string | Stripe.Subscription | null };
  const reference = data.parent?.subscription_details?.subscription || data.subscription;
  return typeof reference === 'string' ? reference : reference?.id;
}

async function handleInvoicePaid(invoice: Stripe.Invoice, stripeClient: Stripe) {
  const subscriptionId = invoiceSubscriptionId(invoice);
  
  if (subscriptionId) {
    console.log(`[Stripe Webhook] Invoice paid for subscription ${subscriptionId}`);
    const subscription = await stripeClient.subscriptions.retrieve(subscriptionId);
    if (subscription.metadata?.type === 'fan_club_subscription') {
      await syncFanClubMembershipFromSubscription(subscription);
      return;
    }
    if (subscription.metadata?.userId) {
      await synchronizeSubscription({ stripeClient, subscriptionId, userId: Number(subscription.metadata.userId) });
    }
  }
}

async function handleInvoicePaymentFailed(invoice: Stripe.Invoice, stripeClient: Stripe) {
  const subscriptionId = invoiceSubscriptionId(invoice);

  if (subscriptionId) {
    console.log(`[Stripe Webhook] Payment failed for subscription ${subscriptionId}`);
    
    // Get subscription to find userId
    const subscription = await stripeClient.subscriptions.retrieve(subscriptionId);
    if (subscription.metadata?.type === 'fan_club_subscription') {
      const result = await syncFanClubMembershipFromSubscription(subscription);
      if (!result.synced) {
        console.error(`[Stripe Webhook] Failed Fan Club subscription ${subscription.id} could not be synced: ${result.reason}`);
      }
      return;
    }
    const userId = subscription.metadata?.userId;

    if (userId) {
      // Stripe retries and event ordering are not guaranteed. Persist the
      // subscription's current state, not the stale invoice event's state.
      await synchronizeSubscription({ stripeClient, subscriptionId: subscription.id, userId: parseInt(userId) });
    }
  }
}

async function handlePaymentIntentSucceeded(paymentIntent: Stripe.PaymentIntent, stripeClient: Stripe, verifiedMode?: StripeWebhookMode, accountId = '') {
  if (paymentIntent.status !== 'succeeded') return;
  if(paymentIntent.metadata?.type==='content_release_purchase'){await fulfillContentReleasePaymentIntent(paymentIntent);return;}
  if (paymentIntent.metadata?.type === 'release_purchase') {
    // Never replace the guest capability with a synthetic PaymentIntent marker.
    const sessions = await stripeClient.checkout.sessions.list({ payment_intent: paymentIntent.id, limit: 1 });
    const session = sessions.data[0];
    if (!session) throw new Error('Paid music checkout is not available yet');
    await handleCheckoutSessionCompleted(session, stripeClient);
    return;
  }
  // Handle tips separately
  if (paymentIntent.metadata?.type === 'tip') {
    await handleTipSucceeded(paymentIntent);
    return;
  }

  // Stripe does not guarantee event ordering. Fulfill merchandise from the
  // successful PaymentIntent as a fallback when checkout.session.completed is
  // delayed or was not delivered. The merch handler is transactionally
  // idempotent, so receiving both events cannot fulfill an order twice.
  const merchCheckoutSession = createMerchCheckoutSessionFromPaymentIntent(paymentIntent);
  if (merchCheckoutSession) {
    await handleMerchPurchaseCompleted(merchCheckoutSession);
    return;
  }

  let ticketCheckoutSession = createTicketCheckoutSessionFromPaymentIntent(paymentIntent);
  if (ticketCheckoutSession) {
    const sessions = await stripeClient.checkout.sessions.list({ payment_intent: paymentIntent.id, limit: 1 });
    if (!sessions.data[0]) throw new Error('Paid ticket checkout is not available yet');
    ticketCheckoutSession = sessions.data[0];
    await handleTicketPurchaseCompleted(ticketCheckoutSession);
    return;
  }

  const bookingId = paymentIntent.metadata?.bookingId;
  if (!bookingId) return;
  if (await isManagedBookingPayment(Number(bookingId))) {
    await commitVerifiedBookingReceipt(bookingReceiptFromPaymentIntent(paymentIntent, verifiedMode || (paymentIntent.livemode ? 'live' : 'test'), accountId));
    return;
  }

  console.log(`[Stripe Webhook] Payment succeeded for booking ${bookingId}`);
  const evidence = legacyIntentEvidence(paymentIntent);
  if (verifiedMode && evidence.mode !== verifiedMode) throw new Error('Booking PaymentIntent mode mismatch');
  evidence.mode = verifiedMode || evidence.mode; evidence.accountId = accountId;
  const applied = await applyScheduledBookingPayment(Number(bookingId), evidence.paymentType === 'deposit' ? 'deposit_paid' : 'fully_paid',
    paymentIntent.id, evidence.paymentType === 'deposit' ? 'deposit' : 'final_payment', evidence);
  if (!applied.changed || applied.reviewRequired) return;

  // Send payment receipt email
  try {
    const booking = await db.getBookingById(parseInt(bookingId));
    if (booking) {
      const artistProfile = await db.getArtistProfileById(booking.artistId);
      const clientSource = isClientBookingSource(booking.bookingSource);
      const venueProfile = clientSource ? null : await db.getVenueProfileById(booking.venueId);
      const bookerUserId = clientSource ? booking.venueId : venueProfile?.userId;
      const venueUser = bookerUserId != null ? await db.getUserById(bookerUserId) : null;
      const venueName = clientSource
        ? booking.clientName || venueUser?.name || booking.venueName || 'Client'
        : venueProfile?.organizationName || 'Venue';
      if (artistProfile) {
        const eventDateStr = booking.eventDate instanceof Date
          ? booking.eventDate.toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' })
          : new Date(booking.eventDate).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });
        const amount = evidence.amountMinor / 100;
        const paymentType = evidence.paymentType === 'deposit' ? 'deposit' as const : 'full_payment' as const;
        
        if (venueUser?.email) {
          await email.sendPaymentReceipt(
            venueUser.email,
            venueName,
            artistProfile.artistName,
            amount,
            paymentType,
            eventDateStr,
            paymentIntent.id
          );
        }
        // Also notify artist that payment was received
        const artistUser = await db.getUserById(artistProfile.userId);
        if (artistUser?.email) {
          await email.sendPaymentReceipt(
            artistUser.email,
            venueName,
            artistProfile.artistName,
            amount,
            paymentType,
            eventDateStr,
            paymentIntent.id
          );
        }
      }
    }
  } catch (emailErr) {
    console.error('[Stripe Webhook] Error sending payment receipt email:', emailErr);
  }
}

async function handlePaymentIntentFailed(paymentIntent: Stripe.PaymentIntent) {
  if (paymentIntent.metadata?.type === 'merch_purchase' && paymentIntent.metadata?.orderId) {
    const database = await db.getDb();
    if (!database) return;
    const { merchOrders } = await import('../../drizzle/schema');
    const { and, eq, inArray } = await import('drizzle-orm');
    await database.update(merchOrders).set({
      paymentStatus: 'failed',
      status: 'cancelled',
      stripePaymentIntentId: paymentIntent.id,
    }).where(and(
      eq(merchOrders.id, parseInt(paymentIntent.metadata.orderId)),
      inArray(merchOrders.paymentStatus, ['pending', 'failed']),
    ));
    return;
  }

  if (paymentIntent.metadata?.type === 'ticket_purchase' && paymentIntent.metadata?.orderId) {
    const database = await db.getDb();
    if (!database) return;
    const { ticketOrders } = await import('../../drizzle/schema');
    const { and, eq } = await import('drizzle-orm');
    await database.update(ticketOrders).set({
      status: 'cancelled',
      stripePaymentIntentId: paymentIntent.id,
    }).where(and(
      eq(ticketOrders.id, parseInt(paymentIntent.metadata.orderId)),
      eq(ticketOrders.status, 'pending'),
    ));
    return;
  }

  const bookingId = paymentIntent.metadata?.bookingId;
  if (!bookingId) return;

  if (await isManagedBookingPayment(Number(bookingId))) return;
  // A failed attempt supplies no settled money. Both managed and legacy paid projections are monotonic.
  console.log(`[Stripe Webhook] Payment failed for booking ${bookingId}`);
}

async function handleChargeRefunded(charge: Stripe.Charge, verifiedMode?: StripeWebhookMode, accountId = '') {
  if(charge.metadata?.type==='content_release_purchase'){await refundContentReleaseCharge(charge);return;}
  const paymentIntentId = charge.payment_intent as string | null;
  if (!paymentIntentId) return;
  if (charge.metadata?.bookingId && await isManagedBookingPayment(Number(charge.metadata.bookingId))) {
    await commitVerifiedBookingReceipt(bookingReceiptFromRefund(charge, verifiedMode || (charge.livemode ? 'live' : 'test'), accountId));
    return;
  }
  if (charge.metadata?.bookingId) {
    const booking = await db.getBookingById(Number(charge.metadata.bookingId));
    if (booking && charge.amount_refunded > 0) {
      const evidence = legacyRefundEvidence(charge);
      if (verifiedMode && evidence.mode !== verifiedMode) throw new Error('Booking refund mode mismatch');
      evidence.mode = verifiedMode || evidence.mode; evidence.accountId = accountId;
      await applyScheduledBookingPayment(Number(booking.id), booking.paymentStatus, evidence.paymentIntentId,
        evidence.paymentType === 'deposit' ? 'deposit' : 'final_payment', evidence);
    }
    return;
  }
  if (!charge.refunded) {
    console.log(`[Stripe Webhook] Partial refund recorded for charge ${charge.id}; merch order remains paid until fully refunded`);
    return;
  }

  console.log(`[Stripe Webhook] Charge refunded: ${charge.id}`);
  const database = await db.getDb();
  if (!database) return;

  const { bookDownloadAccess, merchItems, merchOrderItems, merchOrders, ticketOrders, ticketItems, ticketTiers } = await import('../../drizzle/schema');
  const { and, eq, inArray, or, sql } = await import('drizzle-orm');
  const [ticketOrder] = await database.select().from(ticketOrders)
    .where(eq(ticketOrders.stripePaymentIntentId, paymentIntentId)).limit(1);
  if (ticketOrder) {
    await database.transaction(async (tx) => {
      const updateResult = await tx.update(ticketOrders).set({ status: 'refunded' }).where(and(
        eq(ticketOrders.id, ticketOrder.id),
        eq(ticketOrders.status, 'completed'),
      ));
      const affectedRows = Number((updateResult as any)?.[0]?.affectedRows ?? 0);
      if (affectedRows === 0) return;

      const items = await tx.select().from(ticketItems).where(eq(ticketItems.orderId, ticketOrder.id));
      await tx.update(ticketItems).set({ status: 'refunded' }).where(and(
        eq(ticketItems.orderId, ticketOrder.id),
        inArray(ticketItems.status, ['valid', 'used']),
      ));

      const countsByTier = new Map<number, number>();
      for (const item of items) countsByTier.set(item.tierId, (countsByTier.get(item.tierId) || 0) + 1);
      for (const [tierId, count] of countsByTier) {
        await tx.update(ticketTiers).set({
          quantitySold: sql`GREATEST(0, ${ticketTiers.quantitySold} - ${count})`,
        }).where(eq(ticketTiers.id, tierId));
      }
    });
    console.log(`[Stripe Webhook] Ticket order ${ticketOrder.orderNumber} fully refunded; tickets invalidated`);
    return;
  }

  const [merchOrder] = await database.select().from(merchOrders)
    .where(eq(merchOrders.stripePaymentIntentId, paymentIntentId)).limit(1);
  if (merchOrder) {
    await database.transaction(async (tx) => {
      const updateResult = await tx.update(merchOrders).set({
        paymentStatus: 'refunded',
        status: 'refunded',
      }).where(and(
        eq(merchOrders.id, merchOrder.id),
        eq(merchOrders.paymentStatus, 'paid'),
      ));
      const affectedRows = Number((updateResult as any)?.[0]?.affectedRows ?? 0);
      if (affectedRows > 0) {
        const orderItems = await tx.select().from(merchOrderItems)
          .where(eq(merchOrderItems.orderId, merchOrder.id));
        for (const orderItem of orderItems) {
          await tx.update(merchItems).set({
            inventoryQuantity: sql`COALESCE(${merchItems.inventoryQuantity}, 0) + ${orderItem.quantity}`,
          }).where(and(
            eq(merchItems.id, orderItem.merchItemId),
            eq(merchItems.trackInventory, true),
          ));
        }
      }
      await tx.update(bookDownloadAccess).set({ status: 'refunded' })
        .where(eq(bookDownloadAccess.orderId, merchOrder.id));
    });
    return;
  }
  
  const { bookings } = await import('../../drizzle/schema');
  
  const bookingResults = await database
    .select()
    .from(bookings)
    .where(or(eq(bookings.stripePaymentIntentId, paymentIntentId), eq(bookings.stripeDepositPaymentIntentId, paymentIntentId), eq(bookings.stripeFinalPaymentIntentId, paymentIntentId)))
    .limit(1);
  
  if (bookingResults.length > 0) {
    const booking = bookingResults[0];
    // Older charges may lack booking metadata. Never bypass a managed marker or the locked legacy receipt writer.
    if (await isManagedBookingPayment(Number(booking.id))) return;
    const evidence = legacyRefundEvidence(charge);
    if (verifiedMode && evidence.mode !== verifiedMode) throw new Error('Booking refund mode mismatch');
    evidence.mode = verifiedMode || evidence.mode; evidence.accountId = accountId;
    await applyScheduledBookingPayment(Number(booking.id), booking.paymentStatus, evidence.paymentIntentId,
      evidence.paymentType === 'deposit' ? 'deposit' : 'final_payment', evidence);

    // Send refund notification email
    try {
      const artistProfile = await db.getArtistProfileById(booking.artistId);
      const clientSource = isClientBookingSource(booking.bookingSource);
      const venueProfile = clientSource ? null : await db.getVenueProfileById(booking.venueId);
      const bookerUserId = clientSource ? booking.venueId : venueProfile?.userId;
      const venueUser = bookerUserId != null ? await db.getUserById(bookerUserId) : null;
      const venueName = clientSource
        ? booking.clientName || venueUser?.name || booking.venueName || 'Client'
        : venueProfile?.organizationName || 'Venue';
      if (artistProfile) {
        const refundAmount = (charge.amount_refunded || charge.amount) / 100;
        if (venueUser?.email) {
          await email.sendRefundNotification(
            venueUser.email,
            venueName,
            artistProfile.artistName,
            refundAmount,
            'Booking refund processed'
          );
        }
        const artistUser = await db.getUserById(artistProfile.userId);
        if (artistUser?.email) {
          await email.sendRefundNotification(
            artistUser.email,
            venueName,
            artistProfile.artistName,
            refundAmount,
            'Booking refund processed'
          );
        }
      }
    } catch (emailErr) {
      console.error('[Stripe Webhook] Error sending refund notification email:', emailErr);
    }
  }
}

async function handlePayoutPaid(payout: Stripe.Payout) {
  const artistId = payout.metadata?.artistId;
  if (!artistId) return;

  console.log(`[Stripe Webhook] Payout paid for artist ${artistId}`);
  const database = await db.getDb();
  if (!database) return;
  
  const { artistPayouts } = await import('../../drizzle/schema');
  const { eq } = await import('drizzle-orm');
  const [existing] = await database.select({ id: artistPayouts.id }).from(artistPayouts)
    .where(eq(artistPayouts.stripeTransferId, payout.id)).limit(1);
  const values = {
    artistId: parseInt(artistId),
    stripeTransferId: payout.id,
    amount: (payout.amount / 100).toString(),
    status: 'completed' as const,
    payoutMethod: 'stripe_connect' as const,
    completedAt: new Date(payout.arrival_date * 1000),
    notes: null,
  };
  if (existing) {
    await database.update(artistPayouts).set(values).where(eq(artistPayouts.id, existing.id));
  } else {
    await database.insert(artistPayouts).values(values);
  }
}

async function handlePayoutFailed(payout: Stripe.Payout) {
  const artistId = payout.metadata?.artistId;
  if (!artistId) return;

  console.log(`[Stripe Webhook] Payout failed for artist ${artistId}`);
  const database = await db.getDb();
  if (!database) return;
  
  const { artistPayouts } = await import('../../drizzle/schema');
  const { eq } = await import('drizzle-orm');
  const payoutData = payout as any;
  const [existing] = await database.select({ id: artistPayouts.id, status: artistPayouts.status })
    .from(artistPayouts).where(eq(artistPayouts.stripeTransferId, payout.id)).limit(1);
  // Never let an older failed delivery downgrade a payout already recorded as
  // completed. Repeated failed deliveries update the same record.
  if (existing?.status === 'completed') return;
  const values = {
    artistId: parseInt(artistId),
    stripeTransferId: payout.id,
    amount: (payout.amount / 100).toString(),
    status: 'failed' as const,
    payoutMethod: 'stripe_connect' as const,
    notes: payoutData.failure_reason || 'Unknown failure',
  };
  if (existing) {
    await database.update(artistPayouts).set(values).where(eq(artistPayouts.id, existing.id));
  } else {
    await database.insert(artistPayouts).values(values);
  }
}

// ==================== NATIVE MERCH PURCHASE WEBHOOK HANDLER ====================

async function handleMerchPurchaseCompleted(session: Stripe.Checkout.Session) {
  const orderId = Number(session.metadata?.orderId || 0);
  if (!orderId) {
    console.error('[Stripe Webhook] Missing orderId for merch purchase');
    return;
  }

  const database = await db.getDb();
  if (!database) return;
  const { bookDownloadAccess, merchItems, merchOrderItems, merchOrders, notifications } = await import('../../drizzle/schema');
  const { ensureMerchItemsSchema } = await import('../services/merchSchemaService');
  const { and, eq, inArray, sql } = await import('drizzle-orm');
  await ensureMerchItemsSchema(database);

  const [order] = await database.select().from(merchOrders)
    .where(eq(merchOrders.id, orderId)).limit(1);
  if (!order) {
    console.error(`[Stripe Webhook] Merch order ${orderId} not found`);
    return;
  }
  if (!['pending', 'failed'].includes(order.paymentStatus)) {
    if (order.paymentStatus === 'paid') await captureCheckoutFanEmailBestEffort(session, {
      buyerUserId: order.buyerUserId,
      purchaseId: `merch:${order.id}`,
      resolveCreatorUserId: async () => order.sellerType === 'artist' ? order.sellerUserId : null,
    });
    console.log(`[Stripe Webhook] Merch order ${order.orderNumber} is ${order.paymentStatus}, skipping success replay`);
    return;
  }

  let purchasedItems: Array<{ title: string; quantity: number; selectedVariants: Record<string, string> | null }> = [];
  let processed = false;
  await database.transaction(async (tx) => {
    const updateResult = await tx.update(merchOrders).set({
      paymentStatus: 'paid',
      status: order.fulfillmentMethod === 'digital' ? 'completed' : 'new',
      stripePaymentIntentId: session.payment_intent as string || null,
      paidAt: new Date(),
    }).where(and(
      eq(merchOrders.id, orderId),
      inArray(merchOrders.paymentStatus, ['pending', 'failed']),
    ));

    const affectedRows = Number((updateResult as any)?.[0]?.affectedRows ?? 0);
    if (affectedRows === 0) return;
    processed = true;

    const orderItems = await tx.select().from(merchOrderItems)
      .where(eq(merchOrderItems.orderId, orderId));
    purchasedItems = orderItems.map((item) => ({
      title: item.title,
      quantity: item.quantity,
      selectedVariants: item.selectedVariants as Record<string, string> | null,
    }));
    for (const orderItem of orderItems) {
      const [sourceItem] = await tx.select().from(merchItems)
        .where(eq(merchItems.id, orderItem.merchItemId)).limit(1);
      const isDigitalBook = sourceItem?.productCategory === 'book'
        && sourceItem.bookFormat === 'ebook'
        && Boolean(sourceItem.ebookFileKey)
        && Boolean(sourceItem.ebookRightsConfirmed);

      if (isDigitalBook) {
        await tx.insert(bookDownloadAccess).values({
          orderId,
          orderItemId: orderItem.id,
          merchItemId: orderItem.merchItemId,
          buyerUserId: order.buyerUserId,
          buyerEmail: order.buyerEmail.toLowerCase(),
          maxDownloads: 5,
        }).onDuplicateKeyUpdate({
          set: {
            buyerUserId: order.buyerUserId,
            buyerEmail: order.buyerEmail.toLowerCase(),
          },
        });
      }

      await tx.update(merchItems).set({
        inventoryQuantity: sql`GREATEST(COALESCE(${merchItems.inventoryQuantity}, 0) - ${orderItem.quantity}, 0)`,
      }).where(and(
        eq(merchItems.id, orderItem.merchItemId),
        eq(merchItems.trackInventory, true),
      ));
    }

    const notification = buildMerchOrderNotification({
      orderNumber: order.orderNumber,
      buyerName: order.buyerName,
      totalCents: order.totalCents,
      fulfillmentMethod: order.fulfillmentMethod,
      itemCount: orderItems.reduce((total, item) => total + item.quantity, 0),
    });
    await tx.insert(notifications).values({
      userId: order.sellerUserId,
      ...notification,
    });
  });

  if (!processed) {
    console.log(`[Stripe Webhook] Merch order ${order.orderNumber} already processed concurrently, skipping`);
    return;
  }

  console.log(`[Stripe Webhook] Merch order paid: ${order.orderNumber}`);

  await captureCheckoutFanEmailBestEffort(session, {
    buyerUserId: order.buyerUserId,
    purchaseId: `merch:${order.id}`,
    resolveCreatorUserId: async () => order.sellerType === 'artist' ? order.sellerUserId : null,
  });

  try {
    const sellerUser = await db.getUserById(order.sellerUserId);
    let sellerName = sellerUser?.name || 'Creator';
    if (order.sellerType === 'venue') {
      const venue = await db.getVenueProfileByUserId(order.sellerUserId);
      sellerName = venue?.organizationName || sellerName;
    } else {
      const artist = await db.getArtistProfileByUserId(order.sellerUserId);
      sellerName = artist?.artistName || sellerName;
    }

    const [firstOrderItem] = await database.select().from(merchOrderItems)
      .where(eq(merchOrderItems.orderId, orderId)).limit(1);
    let fulfillmentTime: string | null = null;
    if (firstOrderItem) {
      const [sourceItem] = await database.select().from(merchItems)
        .where(eq(merchItems.id, firstOrderItem.merchItemId)).limit(1);
      fulfillmentTime = sourceItem?.fulfillmentTime || null;
    }

    await email.sendMerchOrderConfirmationEmail({
      buyerEmail: order.buyerEmail,
      buyerName: order.buyerName,
      sellerName,
      orderNumber: order.orderNumber,
      totalCents: order.totalCents,
      fulfillmentMethod: order.fulfillmentMethod,
      fulfillmentTime,
      items: purchasedItems,
    });

    if (sellerUser?.email) {
      await email.sendMerchNewOrderEmail({
        sellerEmail: sellerUser.email,
        sellerName,
        buyerName: order.buyerName,
        orderNumber: order.orderNumber,
        totalCents: order.totalCents,
        fulfillmentMethod: order.fulfillmentMethod,
        items: purchasedItems,
      });
    }
  } catch (emailError) {
    console.error('[Stripe Webhook] Failed to send merch order emails:', emailError);
  }
}


// ==================== TICKET PURCHASE WEBHOOK HANDLER ====================

async function handleTicketPurchaseCompleted(session: Stripe.Checkout.Session) {
  const { getDb } = await import('../db');
  const { ticketOrders, ticketItems, ticketTiers, ticketPromoCodes, events, artistProfiles } = await import('../../drizzle/schema');
  const { and, eq, sql } = await import('drizzle-orm');
  const { randomUUID } = await import('crypto');

  const orderId = session.metadata?.orderId;
  const orderNumber = session.metadata?.orderNumber;
  const eventId = session.metadata?.eventId;
  const items = session.metadata?.items ? JSON.parse(session.metadata.items) : [];

  if (!orderId || !eventId) {
    console.error('[Stripe Webhook] Missing orderId or eventId in ticket purchase metadata');
    return;
  }

  console.log(`[Stripe Webhook] Processing ticket purchase: order ${orderNumber} for event ${eventId}`);

  const database = await getDb();
  if (!database) {
    console.error('[Stripe Webhook] Database not available for ticket purchase');
    return;
  }

  try {
    let processed = false;
    await database.transaction(async (tx) => {
      const updateResult = await tx.update(ticketOrders).set({
        status: 'completed',
        stripePaymentIntentId: session.payment_intent as string || null,
      }).where(and(
        eq(ticketOrders.id, parseInt(orderId)),
        eq(ticketOrders.status, 'pending'),
      ));
      const affectedRows = Number((updateResult as any)?.[0]?.affectedRows ?? 0);
      if (affectedRows === 0) return;
      processed = true;

      // Create individual ticket items and update tier sold counts atomically.
      for (const item of items) {
        const tierId = item.tierId;
        const quantity = item.quantity;

        const [tier] = await tx.select().from(ticketTiers).where(eq(ticketTiers.id, tierId)).limit(1);
        if (!tier) {
          throw new Error(`Tier ${tierId} not found for ticket creation`);
        }

        for (let i = 0; i < quantity; i++) {
          await tx.insert(ticketItems).values({
            orderId: parseInt(orderId),
            tierId,
            eventId: parseInt(eventId),
            ticketCode: randomUUID(),
            attendeeName: session.metadata?.customer_name || session.customer_details?.name || null,
            attendeeEmail: session.customer_details?.email || session.metadata?.customer_email || null,
            status: 'valid',
            price: tier.price,
          });
        }

        await tx.update(ticketTiers).set({
          quantitySold: sql`${ticketTiers.quantitySold} + ${quantity}`,
        }).where(eq(ticketTiers.id, tierId));
      }
      const promoCode = session.metadata?.promoCode?.trim();
      if (promoCode) {
        await tx.update(ticketPromoCodes).set({
          currentUses: sql`${ticketPromoCodes.currentUses} + 1`,
        }).where(and(
          eq(ticketPromoCodes.eventId, parseInt(eventId)),
          eq(ticketPromoCodes.code, promoCode),
        ));
      }
    });

    if (!processed) {
      if (session.metadata?.fanEmailOptIn === 'true') {
        const [paidOrder] = await database.select().from(ticketOrders).where(eq(ticketOrders.id, parseInt(orderId))).limit(1);
        if (paidOrder?.status === 'completed') await captureCheckoutFanEmailBestEffort(session, {
          buyerUserId: paidOrder.buyerUserId,
          purchaseId: `ticket:${orderId}`,
          resolveCreatorUserId: async () => {
            const [source] = await database.select({ artistId: events.artistId }).from(events).where(eq(events.id, paidOrder.eventId)).limit(1);
            const [profile] = source ? await database.select({ userId: artistProfiles.userId }).from(artistProfiles).where(eq(artistProfiles.id, source.artistId)).limit(1) : [];
            return profile?.userId ?? null;
          },
        });
      }
      console.log(`[Stripe Webhook] Ticket order ${orderNumber || orderId} already processed, skipping`);
      return;
    }

    console.log(`[Stripe Webhook] Ticket purchase completed: order ${orderNumber}, ${items.reduce((sum: number, i: any) => sum + i.quantity, 0)} tickets created`);
    await captureCheckoutFanEmailBestEffort(session, {
      buyerUserId: session.metadata?.buyerUserId ? parseInt(session.metadata.buyerUserId, 10) : null,
      purchaseId: `ticket:${orderId}`,
      resolveCreatorUserId: async () => {
        const [event] = await database.select({ artistId: events.artistId }).from(events).where(eq(events.id, parseInt(eventId))).limit(1);
        const [artistProfile] = event
          ? await database.select({ userId: artistProfiles.userId }).from(artistProfiles).where(eq(artistProfiles.id, event.artistId)).limit(1)
          : [];
        return artistProfile?.userId ?? null;
      },
    });

    // Send ticket confirmation email
    try {
      const [paidOrder] = await database.select().from(ticketOrders).where(eq(ticketOrders.id, parseInt(orderId))).limit(1);
      const checkoutSessionId = getRealCheckoutSessionId(paidOrder?.stripeCheckoutSessionId, session.id);
      if (!checkoutSessionId) throw new Error('Ticket receipt is waiting for the real checkout capability');
      await sendTicketConfirmationEmail({
        orderNumber: orderNumber || '',
        checkoutSessionId,
        buyerEmail: session.customer_details?.email || session.metadata?.customer_email || '',
        buyerName: session.metadata?.customer_name || session.customer_details?.name || 'Guest',
        eventId: parseInt(eventId),
        totalAmount: session.amount_total || 0,
        orderId: parseInt(orderId),
      });
    } catch (emailErr) {
      console.error('[Stripe Webhook] Failed to send ticket confirmation email:', emailErr);
      // Don't throw - email failure shouldn't block ticket creation
    }
  } catch (error) {
    console.error('[Stripe Webhook] Error processing ticket purchase:', error);
    throw error;
  }
}

/**
 * Send ticket confirmation email with ticket details and QR code link
 */
async function sendTicketConfirmationEmail(params: {
  orderNumber: string;
  checkoutSessionId: string;
  buyerEmail: string;
  buyerName: string;
  eventId: number;
  totalAmount: number;
  orderId: number;
}) {
  const { sendEmail } = await import('../email');
  const { ENV } = await import('../_core/env');
  const { getDb } = await import('../db');
  const { events, ticketItems, ticketTiers } = await import('../../drizzle/schema');
  const { eq } = await import('drizzle-orm');

  const database = await getDb();
  if (!database) return;

  // Get event details
  const [event] = await database.select().from(events).where(eq(events.id, params.eventId)).limit(1);
  if (!event) return;

  // Get artist sponsors for the event (event.artistId is profile ID)
  const { artistProfiles, sponsorSlots } = await import('../../drizzle/schema');
  const { and: andOp } = await import('drizzle-orm');
  let sponsorHtml = '';
  try {
    const [profile] = await database.select({ userId: artistProfiles.userId }).from(artistProfiles).where(eq(artistProfiles.id, event.artistId)).limit(1);
    if (profile) {
      const sponsors = await database.select({
        sponsorName: sponsorSlots.sponsorName,
        sponsorLogoUrl: sponsorSlots.sponsorLogoUrl,
        sponsorWebsite: sponsorSlots.sponsorWebsite,
      }).from(sponsorSlots).where(andOp(eq(sponsorSlots.artistId, profile.userId), eq(sponsorSlots.isActive, true))).orderBy(sponsorSlots.displayOrder);
      if (sponsors.length > 0) {
        const logos = sponsors.map(s => {
          const logo = s.sponsorLogoUrl ? `<img src="${s.sponsorLogoUrl}" alt="${s.sponsorName}" style="height: 32px; max-width: 100px; object-fit: contain; margin: 0 8px;" />` : `<span style="font-size: 12px; color: #6b7280; margin: 0 8px;">${s.sponsorName}</span>`;
          return s.sponsorWebsite ? `<a href="${s.sponsorWebsite}" target="_blank" style="text-decoration: none;">${logo}</a>` : logo;
        }).join('');
        sponsorHtml = `
          <div style="text-align: center; margin: 20px 0; padding: 16px; border-top: 1px solid #e5e7eb;">
            <p style="color: #9ca3af; font-size: 11px; text-transform: uppercase; letter-spacing: 1px; margin: 0 0 12px;">Sponsored By</p>
            <div style="display: flex; align-items: center; justify-content: center; flex-wrap: wrap; gap: 12px;">${logos}</div>
          </div>
        `;
      }
    }
  } catch (e) {
    // Non-critical: skip sponsors if lookup fails
  }

  // Get tickets for this order
  const tickets = await database.select().from(ticketItems).where(eq(ticketItems.orderId, params.orderId));
  
  // Get tier names
  const tierIds = [...new Set(tickets.map(t => t.tierId))];
  const tiers: Record<number, string> = {};
  for (const tierId of tierIds) {
    const [tier] = await database.select().from(ticketTiers).where(eq(ticketTiers.id, tierId)).limit(1);
    if (tier) tiers[tierId] = tier.name;
  }

  const eventDate = formatDateOnly(event.eventDate, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' });
  const confirmationUrl = `${ENV.baseUrl}/tickets/confirmation/${params.orderNumber}?session_id=${encodeURIComponent(params.checkoutSessionId)}`;

  const ticketRows = tickets.map(t => `
    <tr>
      <td style="padding: 8px 12px; border-bottom: 1px solid #e5e7eb; font-size: 14px;">${tiers[t.tierId] || 'Ticket'}</td>
      <td style="padding: 8px 12px; border-bottom: 1px solid #e5e7eb; font-size: 14px; font-family: monospace;">${t.ticketCode.substring(0, 8).toUpperCase()}...</td>
      <td style="padding: 8px 12px; border-bottom: 1px solid #e5e7eb; font-size: 14px; text-align: right;">$${(t.price / 100).toFixed(2)}</td>
    </tr>
  `).join('');

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
      <div style="text-align: center; margin-bottom: 30px;">
        <h1 style="color: #7c3aed; margin: 0; font-size: 24px;">Ologywood</h1>
      </div>
      <div style="background: #f0fdf4; padding: 20px; border-radius: 8px; text-align: center; margin-bottom: 24px;">
        <div style="font-size: 36px; margin-bottom: 8px;">🎫</div>
        <h2 style="margin: 0; color: #166534; font-size: 20px;">You're In!</h2>
        <p style="color: #15803d; margin: 8px 0 0; font-size: 14px;">Your tickets have been confirmed</p>
      </div>
      <p style="color: #333; font-size: 15px;">Hi ${params.buyerName},</p>
      <p style="color: #333; font-size: 15px;">Your tickets for <strong>${event.eventTitle}</strong> are confirmed! Here are your details:</p>
      <div style="background: #f9fafb; padding: 16px; border-radius: 8px; margin: 20px 0;">
        <table style="width: 100%; border-collapse: collapse; font-size: 14px;">
          <tr><td style="padding: 6px 0; color: #6b7280; width: 120px;">Event</td><td style="padding: 6px 0; color: #111; font-weight: bold;">${event.eventTitle}</td></tr>
          <tr><td style="padding: 6px 0; color: #6b7280;">Date</td><td style="padding: 6px 0; color: #111;">${eventDate}${event.eventTime ? ` at ${event.eventTime}` : ''}</td></tr>
          ${event.location ? `<tr><td style="padding: 6px 0; color: #6b7280;">Location</td><td style="padding: 6px 0; color: #111;">${event.location}</td></tr>` : ''}
          <tr><td style="padding: 6px 0; color: #6b7280;">Order #</td><td style="padding: 6px 0; color: #111;">${params.orderNumber}</td></tr>
          <tr><td style="padding: 6px 0; color: #6b7280;">Total</td><td style="padding: 6px 0; color: #111; font-weight: bold;">$${(params.totalAmount / 100).toFixed(2)}</td></tr>
        </table>
      </div>
      <h3 style="color: #333; font-size: 16px; margin: 24px 0 12px;">Your Tickets (${tickets.length})</h3>
      <table style="width: 100%; border-collapse: collapse;">
        <thead>
          <tr style="background: #f3f4f6;">
            <th style="padding: 8px 12px; text-align: left; font-size: 12px; color: #6b7280; text-transform: uppercase;">Tier</th>
            <th style="padding: 8px 12px; text-align: left; font-size: 12px; color: #6b7280; text-transform: uppercase;">Code</th>
            <th style="padding: 8px 12px; text-align: right; font-size: 12px; color: #6b7280; text-transform: uppercase;">Price</th>
          </tr>
        </thead>
        <tbody>${ticketRows}</tbody>
      </table>
      <div style="text-align: center; margin: 30px 0;">
        <a href="${confirmationUrl}" style="display: inline-block; background: #7c3aed; color: white; padding: 14px 28px; text-decoration: none; border-radius: 8px; font-weight: bold; font-size: 16px;">View Tickets & QR Codes</a>
      </div>
      <div style="background: #fefce8; padding: 16px; border-radius: 8px; margin: 20px 0; border-left: 4px solid #f59e0b;">
        <h4 style="margin: 0 0 8px; color: #92400e; font-size: 14px;">Important</h4>
        <ul style="margin: 0; padding-left: 20px; color: #92400e; font-size: 13px;">
          <li>Show your QR code at the venue entrance for check-in</li>
          <li>Each ticket has a unique code — screenshot or save this email</li>
          <li>You can transfer tickets to friends from the confirmation page</li>
        </ul>
      </div>
      ${sponsorHtml}
      <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;">
        <p style="color: #9ca3af; font-size: 12px; margin: 0;">
          <a href="${ENV.baseUrl}/unsubscribe?email=${encodeURIComponent(params.buyerEmail)}&type=ticket" style="color: #8b5cf6; text-decoration: none;">Unsubscribe</a> | 
          <a href="${ENV.baseUrl}/privacy" style="color: #8b5cf6; text-decoration: none;">Privacy Policy</a>
        </p>
        <p style="color: #9ca3af; font-size: 11px; margin: 8px 0 0;">Ologywood — Book Talented Artists for Your Events</p>
      </div>
    </div>
  `;

  await sendEmail({
    to: params.buyerEmail,
    subject: `🎫 Your tickets for ${event.eventTitle} — Order #${params.orderNumber}`,
    html,
  });

  console.log(`[TicketEmail] Confirmation sent to ${params.buyerEmail} for order ${params.orderNumber}`);
}

/**
 * Handle successful tip payment — record in artist_earnings and notify artist
 */
async function handleTipSucceeded(paymentIntent: Stripe.PaymentIntent) {
  const artistId = paymentIntent.metadata?.artistId;
  const artistUserId = paymentIntent.metadata?.artistUserId;
  const tipperName = paymentIntent.metadata?.tipperName || 'Anonymous';
  const tipMessage = paymentIntent.metadata?.message || '';

  if (!artistId || !artistUserId) {
    console.error('[Stripe Webhook] Tip payment missing artistId or artistUserId metadata');
    return;
  }

  const amount = paymentIntent.amount / 100;
  console.log(`[Stripe Webhook] Tip of $${amount.toFixed(2)} received for artist ${artistId} from ${tipperName}`);

  const database = await db.getDb();
  if (!database) return;

  const { artistEarnings, artistProfiles } = await import('../../drizzle/schema');
  const { eq } = await import('drizzle-orm');

  // Record the tip as an earning (no platform fee — 100% to artist)
  try {
    await database.insert(artistEarnings).values({
      artistId: parseInt(artistId),
      bookingId: -Math.abs(parseInt(paymentIntent.id.replace(/\D/g, '').slice(0, 9)) || Date.now()),
      grossAmount: amount.toFixed(2),
      platformFee: '0.00',
      netAmount: amount.toFixed(2),
      status: 'completed',
    });
    console.log(`[Stripe Webhook] Tip earning recorded for artist ${artistId}: $${amount.toFixed(2)}`);
  } catch (err) {
    console.warn('[Stripe Webhook] Could not insert tip earning (may be duplicate):', err);
  }

  // Send notification email to the artist
  try {
    const [artistProfile] = await database
      .select()
      .from(artistProfiles)
      .where(eq(artistProfiles.id, parseInt(artistId)))
      .limit(1);

    if (artistProfile) {
      const artistUser = await db.getUserById(artistProfile.userId);
      if (artistUser?.email) {
        await email.sendEmail({
          to: artistUser.email,
          subject: `You received a $${amount.toFixed(2)} tip!`,
          html: `<div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
            <div style="text-align: center; margin-bottom: 30px;"><h1 style="color: #7c3aed; margin: 0; font-size: 24px;">Ologywood</h1></div>
            <div style="background: #f5f3ff; padding: 24px; border-radius: 12px; text-align: center; margin-bottom: 24px;">
              <div style="font-size: 48px; margin-bottom: 12px;">&hearts;</div>
              <h2 style="margin: 0; color: #5b21b6; font-size: 22px;">You received a tip!</h2>
              <p style="color: #7c3aed; font-size: 32px; font-weight: bold; margin: 12px 0;">$${amount.toFixed(2)}</p>
              <p style="color: #6d28d9; margin: 0; font-size: 14px;">From: ${tipperName}</p>
              ${tipMessage ? `<p style="color: #4c1d95; margin: 12px 0 0; font-style: italic; font-size: 14px;">&ldquo;${tipMessage}&rdquo;</p>` : ''}
            </div>
            <p style="color: #333; font-size: 15px;">Hi ${artistProfile.artistName},</p>
            <p style="color: #333; font-size: 15px;">Someone just showed their appreciation by sending you a tip through Ologywood. The full amount has been sent directly to your connected Stripe account &mdash; no platform fees.</p>
            <div style="text-align: center; margin: 24px 0;"><a href="https://www.ologywood.com/earnings" style="display: inline-block; background: #7c3aed; color: white; padding: 12px 24px; text-decoration: none; border-radius: 8px; font-weight: bold;">View Your Earnings</a></div>
            <p style="color: #6b7280; font-size: 13px; margin-top: 24px;">Keep making great music!</p>
            <div style="text-align: center; margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb;"><p style="color: #9ca3af; font-size: 11px;">Ologywood &mdash; Book Talented Artists for Your Events</p></div>
          </div>`,
        });
        console.log(`[Stripe Webhook] Tip notification email sent to ${artistUser.email}`);
      }
    }
  } catch (emailErr) {
    console.error('[Stripe Webhook] Error sending tip notification email:', emailErr);
  }
}
