import { getDefaultStripeApiKey } from './services/stripeWebhookMode';
import Stripe from 'stripe';
import { SUBSCRIPTION_PRODUCTS, PLAN_SLUG_MAP, type SubscriptionProductKey, type BillingInterval } from '../shared/products';
import { createHash } from 'node:crypto';
import { resolveApprovedPrice, singleBundle, type PaidPlan } from './services/billingCatalog';
import { assertPlatformCheckoutHistorySafe, assertPlatformSubscriptionHistorySafe, classicSubscriptionCheckoutData, PLATFORM_SUBSCRIPTION_CHECKOUT_CONTRACT, platformSubscriptionCheckoutMetadata, type PlatformSubscriptionHistoryEvidence } from './services/subscriptionCheckoutContract';

// Initialize Stripe only if API key is provided
let stripe: Stripe | null = null;
let stripeLivemode = false;

if (process.env.STRIPE_SECRET_KEY) {
  const apiKey = getDefaultStripeApiKey();
  stripeLivemode = apiKey.startsWith('sk_live_');
  stripe = new Stripe(apiKey, { apiVersion: '2025-12-15.clover' });
} else {
  console.warn('[Stripe] WARNING: STRIPE_SECRET_KEY is not set. Stripe functionality will be disabled.');
}

export { stripe };

/**
 * Create or retrieve a Stripe customer for a user
 */
export async function getOrCreateStripeCustomer(params: {
  email: string;
  name?: string;
  userId: string;
  existingCustomerId?: string | null;
}): Promise<string> {
  if (!stripe) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY environment variable.');
  }
  if (params.existingCustomerId) {
    const existing = await stripe.customers.retrieve(params.existingCustomerId);
    if (existing.deleted || existing.metadata.userId !== params.userId) throw new Error('Stored billing customer requires ownership review');
    return existing.id;
  }
  const existingCustomers = await stripe.customers.list({
    email: params.email,
    limit: 100,
  });

  if (existingCustomers.has_more === false && existingCustomers.data.length === 1 && existingCustomers.data[0].metadata.userId === params.userId) {
    return existingCustomers.data.find(c => c.metadata.userId === params.userId)!.id;
  }

  if (existingCustomers.has_more || existingCustomers.data.length) throw new Error('Customer identity requires billing review');
  const customer = await stripe.customers.create({
    email: params.email,
    name: params.name,
    metadata: { userId: params.userId },
  }, { idempotencyKey: `ologywood-customer:${params.userId}` });

  return customer.id;
}

/** Read-only preflight under the caller's retained billing-owner lease. Never
 * use a local subscription projection or a prior invocation's cached evidence. */
async function readPlatformSubscriptionHistory(customerId: string, userId: string): Promise<PlatformSubscriptionHistoryEvidence> {
  if (!stripe) throw new Error('Stripe is not configured.');
  const customer = await stripe.customers.retrieve(customerId);
  if (customer.deleted || customer.id !== customerId || customer.metadata.userId !== userId || customer.livemode !== stripeLivemode) {
    throw new Error('Billing customer ownership or mode requires review');
  }
  const subscriptions = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
  const evidence = { customerId, livemode: stripeLivemode, subscriptions };
  assertPlatformSubscriptionHistorySafe(evidence);
  return evidence;
}

/** Reuse only this account's standard-plan checkout, never an EDU session. */
export async function findReusableSubscriptionCheckout(params: {
  customerId: string; userId: string; plan: string; interval: BillingInterval;
  successUrl: string; cancelUrl: string; useCredits: boolean;
}): Promise<string | null> {
  if (!stripe) throw new Error('Stripe is not configured.');
  const sessions = await stripe.checkout.sessions.list({ customer: params.customerId, limit: 100 });
  if (sessions.has_more) throw new Error('Checkout history requires billing review');
  const evidence = await readPlatformSubscriptionHistory(params.customerId, params.userId);
  assertPlatformCheckoutHistorySafe(sessions.data.filter(s => s.mode === 'subscription'), evidence);
  const plan = PLAN_SLUG_MAP[params.plan];
  if (!plan) throw new Error('Unsupported plan');
  const open = sessions.data.filter(session => session.mode === 'subscription' && session.status === 'open'
    && session.metadata?.userId === params.userId && !session.metadata?.eduVerificationId);
  for (const session of open) {
    if (session.metadata?.plan === plan && session.metadata?.interval === params.interval
      && (session.metadata?.referralCreditsRequested === 'true') === params.useCredits
      && session.success_url === params.successUrl && session.cancel_url === params.cancelUrl
      && session.url && session.expires_at * 1000 > Date.now()) return session.url;
  }
  // Invalidating an unrelated open paid checkout could discard a prior credit
  // application. Require deliberate resolution rather than silently replacing it.
  if (open.length) throw new Error('An open subscription checkout already exists with different options. Complete it or let it expire before changing checkout options.');
  return null;
}

/**
 * Create a Stripe Checkout Session for an artist subscription.
 *
 * @param params.plan – optional plan slug ("starter" | "professional"). Defaults to "professional".
 * @param params.interval – billing interval ("month" | "year"). Defaults to "month".
 */
export async function createSubscriptionCheckoutSession(params: {
  customerId: string;
  userEmail: string;
  userName?: string;
  userId: string;
  eduVerificationId?: string;
  successUrl: string;
  cancelUrl: string;
  plan?: string;
  interval?: BillingInterval;
  couponId?: string;
  useCredits?: boolean;
}): Promise<string> {
  if (!stripe) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY environment variable.');
  }

  // Resolve the product from the plan slug
  const planSlug = params.plan || 'professional';
  const productKey = PLAN_SLUG_MAP[planSlug];
  if (!productKey) throw new Error('Unsupported plan');
  const product = SUBSCRIPTION_PRODUCTS[productKey];
  const interval = params.interval || 'month';

  const priceId = (await resolveApprovedPrice(stripe, planSlug as PaidPlan, interval)).id;
  const evidence = await readPlatformSubscriptionHistory(params.customerId, params.userId);
  const allSubscriptions = evidence.subscriptions;
  const previous = await stripe.checkout.sessions.list({ customer: params.customerId, limit: 100 });
  if (previous.has_more) throw new Error('Checkout history requires billing review');
  assertPlatformCheckoutHistorySafe(previous.data.filter(s => s.mode === 'subscription'), evidence);

  const sessionParams: Stripe.Checkout.SessionCreateParams = {
    customer: params.customerId,
    client_reference_id: params.userId,
    mode: 'subscription',
    payment_method_types: ['card'],
    line_items: [{ price: priceId, quantity: 1 }],
    subscription_data: classicSubscriptionCheckoutData({
      metadata: {
        userId: params.userId,
        plan: productKey,
        interval,
        ...platformSubscriptionCheckoutMetadata,
        ...(params.eduVerificationId ? { eduVerificationId: params.eduVerificationId } : {}),
      },
    }),
    metadata: {
      ...platformSubscriptionCheckoutMetadata,
      userId: params.userId,
      userEmail: params.userEmail,
      customer_name: params.userName || '',
      plan: productKey,
      interval,
      ...(params.eduVerificationId ? { eduVerificationId: params.eduVerificationId } : {}),
      referralCreditsRequested: params.useCredits ? 'true' : 'false',
    },
    success_url: params.successUrl,
    cancel_url: params.cancelUrl,
    allow_promotion_codes: params.couponId ? undefined : true,
  };

  // Apply coupon if provided (e.g., referral credit discount)
  if (params.couponId) {
    sessionParams.discounts = [{ coupon: params.couponId }];
  }

  // Eligibility is checked against complete provider history. A restart never resets a trial.
  const eligibleForTrial = allSubscriptions.data.every(s => s.metadata.type === 'fan_club_subscription');
  if (eligibleForTrial && product.trialDays > 0 && interval === 'month' && !params.couponId) {
    sessionParams.subscription_data!.trial_period_days = product.trialDays;
  }

  const owned = previous.data.filter(s => s.mode === 'subscription' && s.metadata?.userId === params.userId && !s.metadata?.eduVerificationId);
  const open = owned.find(s => s.status === 'open' && s.url && s.expires_at * 1000 > Date.now()
    && s.metadata?.plan === productKey && s.metadata.interval === interval);
  if (open?.url) return open.url;
  if (previous.data.some(s => s.mode === 'subscription' && s.status === 'open' && s.metadata?.type !== 'fan_club_subscription')) throw new Error('An open subscription checkout requires review before replacement');
  const previousId = owned.sort((a, b) => b.created - a.created)[0]?.id || 'initial';
  const fingerprint = createHash('sha256').update(JSON.stringify({ customer: params.customerId, userId: params.userId,
    productKey, interval, coupon: params.couponId || null, success: params.successUrl, cancel: params.cancelUrl, previousId })).digest('hex');
  const session = await stripe.checkout.sessions.create(sessionParams, { idempotencyKey: `ologywood-subscription:${PLATFORM_SUBSCRIPTION_CHECKOUT_CONTRACT}:${fingerprint}` });
  if (!session.url) throw new Error('Stripe did not return a usable checkout URL');
  return session.url;
}

/**
 * Get subscription status from Stripe
 */
export async function getSubscriptionStatus(subscriptionId: string) {
  if (!stripe) {
    console.error('Stripe is not configured.');
    return null;
  }
  try {
    const subscription = await stripe.subscriptions.retrieve(subscriptionId);
    const item = singleBundle(subscription);
    const subData = subscription;
    const priceItem = item.price;
    return {
      status: subscription.status,
      currentPeriodStart: new Date(item.current_period_start * 1000),
      currentPeriodEnd: new Date(item.current_period_end * 1000),
      cancelAt: subData.cancel_at ? new Date(subData.cancel_at * 1000) : null,
      canceledAt: subData.canceled_at ? new Date(subData.canceled_at * 1000) : null,
      endedAt: subData.ended_at ? new Date(subData.ended_at * 1000) : null,
      pendingUpdate: !!subData.pending_update,
      scheduledChange: !!subData.schedule,
      cancelAtPeriodEnd: subData.cancel_at_period_end || false,
      trialEnd: subData.trial_end ? new Date(subData.trial_end * 1000) : null,
      priceAmount: priceItem?.unit_amount as number | undefined,
      lookupKey: priceItem?.lookup_key as string | undefined,
      interval: priceItem?.recurring?.interval as string | undefined,
    };
  } catch (error) {
    console.error('Error fetching subscription:', error);
    return null;
  }
}

/**
 * Cancel a subscription at period end
 */
export async function cancelSubscription(subscriptionId: string) {
  if (!stripe) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY environment variable.');
  }
  return await stripe.subscriptions.update(subscriptionId, {
    cancel_at_period_end: true,
  });
}

/**
 * Reactivate a canceled subscription
 */
export async function reactivateSubscription(subscriptionId: string) {
  if (!stripe) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY environment variable.');
  }
  return await stripe.subscriptions.update(subscriptionId, {
    cancel_at_period_end: false,
  });
}

/**
 * Pause a subscription's billing collection.
 * Stripe keeps the subscription active but stops collecting payments.
 * The subscription resumes when resumeSubscription is called.
 */
export async function pauseSubscription(subscriptionId: string) {
  if (!stripe) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY environment variable.');
  }
  return await stripe.subscriptions.update(subscriptionId, {
    pause_collection: {
      behavior: 'void',  // Don't invoice during pause (no catch-up charges)
    },
  });
}

/**
 * Resume a paused subscription's billing collection.
 */
export async function resumeSubscription(subscriptionId: string) {
  if (!stripe) {
    throw new Error('Stripe is not configured. Set STRIPE_SECRET_KEY environment variable.');
  }
  return await stripe.subscriptions.update(subscriptionId, {
    pause_collection: '',  // Passing empty string clears the pause
  } as any);
}
