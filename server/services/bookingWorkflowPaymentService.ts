import Stripe from 'stripe';
import { TRPCError } from '@trpc/server';
import type { RowDataPacket } from 'mysql2/promise';
import type { VersionCommand, VerifiedProviderReceipt } from '../../shared/bookingWorkflow';
import { getDb, getPool } from '../db';
import { getBookingResourceUserIds, assertBookingResourceIdentityOnConnection } from './bookingScheduleService';
import { withScheduleLock } from './scheduleService';
import { ensureBookingWorkflowSchema } from './bookingWorkflowSchemaService';
import { getBookingWorkflowCheckout, getBookingWorkflowOnConnection, recordVerifiedBookingPaymentOnConnection } from './bookingWorkflowService';
import { getDefaultStripeApiKey, getStripeClientForWebhookMode, type StripeWebhookMode } from './stripeWebhookMode';
import { trustedCheckoutOrigin } from './trustedOrigin';

const invalid = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });
const unavailable = () => new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Booking payment verification is unavailable. Please retry.' });

export async function createBookingWorkflowCheckout(
  user: { id: number; email?: string | null; name?: string | null },
  input: VersionCommand & { paymentType: 'deposit' | 'final' },
  requestedOrigin?: string,
): Promise<{ sessionId: string; url: string | null }> {
  const { bookingId, expectedRevision, versionId, expectedHash, requestId } = input;
  const quote = await getBookingWorkflowCheckout(input.bookingId, user.id, input.paymentType,
    { bookingId, expectedRevision, versionId, expectedHash, requestId });
  if (!quote) throw invalid('Use the existing payment section for this legacy booking.');
  if (!Number.isSafeInteger(quote.amountMinor) || quote.amountMinor < 50) {
    throw invalid('The agreed payment must be at least $0.50 to use Stripe.');
  }
  await getDb();
  const pool = getPool();
  if (!pool) throw unavailable();
  const [artists] = await pool.execute<RowDataPacket[]>(
    'SELECT ap.userId FROM bookings b JOIN artist_profiles ap ON ap.id=b.artistId WHERE b.id=? LIMIT 1',
    [input.bookingId],
  );
  const artistUserId = Number(artists[0]?.userId);
  if (!Number.isSafeInteger(artistUserId) || artistUserId !== quote.artistUserId) {
    throw new TRPCError({ code: 'CONFLICT', message: 'Booking ownership changed. Refresh before paying.' });
  }
  const [accounts] = await pool.execute<RowDataPacket[]>(
    "SELECT stripeAccountId FROM stripe_connect_accounts WHERE artistId=? AND status='active' AND chargesEnabled=1 LIMIT 1",
    [artistUserId],
  );
  const key = getDefaultStripeApiKey();
  const mode: StripeWebhookMode = key.startsWith('sk_live_') ? 'live' : 'test';
  const client = getStripeClientForWebhookMode(mode, { timeout: 15_000, maxNetworkRetries: 1 });
  const origin = trustedCheckoutOrigin(process.env.BASE_URL, requestedOrigin);
  const fee = Math.max(1, Math.round(quote.amountMinor * 0.01));
  const metadata = {
    ...quote.metadata,
    bookingId: String(input.bookingId),
    userId: String(quote.payerUserId),
    payerUserId: String(quote.payerUserId),
    bookingWorkflowVersionId: String(quote.versionId),
    bookingWorkflowHash: quote.hash,
    paymentType: input.paymentType === 'deposit' ? 'deposit' : 'final_payment',
    platformFeeAmount: String(fee),
    platformFeePercent: '1',
    platformFeeClassification: 'technology_marketplace_service',
    athleteAgentFeeIncluded: 'false',
    bookingPaymentMode: mode,
    bookingPaymentAccount: 'platform',
  };
  const paymentIntentData: Stripe.Checkout.SessionCreateParams.PaymentIntentData = { metadata };
  if (accounts[0]?.stripeAccountId) {
    paymentIntentData.application_fee_amount = fee;
    paymentIntentData.transfer_data = { destination: String(accounts[0].stripeAccountId) };
  }
  // No promotion-code or discount fallback may reduce an agreed required deposit.
  // Provider creation runs outside the SQL transaction; any late payment stays bound to this version.
  const session = await client.checkout.sessions.create({
    mode: 'payment',
    payment_method_types: ['card'],
    customer_email: user.email || undefined,
    client_reference_id: String(quote.payerUserId),
    line_items: [{ price_data: {
      currency: 'usd',
      product_data: { name: `Booking #${input.bookingId} — ${input.paymentType === 'deposit' ? 'Agreed deposit' : 'Remaining balance'} (agreement v${quote.versionId})` },
      unit_amount: quote.amountMinor,
    }, quantity: 1 }],
    metadata,
    payment_intent_data: paymentIntentData,
    success_url: `${origin}/booking/${input.bookingId}?payment=success&session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${origin}/booking/${input.bookingId}?payment=cancelled`,
  }, { idempotencyKey: `booking-workflow-v1-${input.bookingId}-${quote.versionId}-${input.paymentType}-${quote.payerUserId}-${input.requestId}` });
  return { sessionId: session.id, url: session.url };
}

function positiveId(value: unknown): number | null {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

function paymentMetadata(metadata: Stripe.Metadata | null | undefined, payerUserId: number): { paymentType: 'deposit' | 'final'; reviewReason?: string } {
  const raw = metadata?.paymentType;
  const paymentType = raw === 'deposit' ? 'deposit' : 'final';
  if (metadata?.payerUserId !== undefined && positiveId(metadata.payerUserId) !== payerUserId) {
    return { paymentType, reviewReason: 'PAYER_METADATA_MISMATCH' };
  }
  if (!['deposit', 'final', 'final_payment'].includes(raw ?? '')) {
    return { paymentType, reviewReason: 'PAYMENT_TYPE_MISSING_OR_INVALID' };
  }
  return { paymentType };
}

/** Called only after a signed webhook or a server-side provider retrieval. Never expose as an RPC. */
export function bookingReceiptFromCheckout(
  session: Stripe.Checkout.Session,
  mode: StripeWebhookMode,
  accountId = '',
): VerifiedProviderReceipt {
  if (session.mode !== 'payment' || session.payment_status !== 'paid') throw invalid('Checkout is not a verified booking payment.');
  if (typeof session.livemode !== 'boolean' || session.livemode !== (mode === 'live')) throw invalid('Booking payment account mode does not match.');
  const bookingId = positiveId(session.metadata?.bookingId);
  const versionId = positiveId(session.metadata?.bookingWorkflowVersionId);
  const payerUserId = positiveId(session.metadata?.userId);
  const packageHash = session.metadata?.bookingWorkflowHash || '';
  const providerPaymentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  const amountMinor = session.amount_total;
  if (!bookingId || !payerUserId || !providerPaymentId || !/^pi_[A-Za-z0-9]+$/.test(providerPaymentId)
      || typeof amountMinor !== 'number' || !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !session.currency) {
    throw invalid('Verified booking payment evidence is incomplete.');
  }
  // Missing/wrong version or currency is retained for review by the receipt service, not upgraded to current terms.
  return {
    bookingId, versionId: versionId || 0, packageHash,
    providerPaymentId, sessionId: session.id, mode, accountId, payerUserId,
    amountMinor, currency: session.currency.toUpperCase(),
    ...paymentMetadata(session.metadata, payerUserId),
    kind: 'payment', refundedMinor: 0,
  };
}

export function bookingReceiptFromPaymentIntent(
  intent: Stripe.PaymentIntent,
  mode: StripeWebhookMode,
  accountId = '',
): VerifiedProviderReceipt {
  if (intent.status !== 'succeeded' || typeof intent.livemode !== 'boolean' || intent.livemode !== (mode === 'live')) {
    throw invalid('PaymentIntent is not a verified booking payment in this account mode.');
  }
  return bookingReceiptFromCheckout({
    id: '', mode: 'payment', payment_status: 'paid', livemode: intent.livemode,
    metadata: intent.metadata, payment_intent: intent.id,
    amount_total: intent.amount_received, currency: intent.currency,
  } as Stripe.Checkout.Session, mode, accountId);
}

export function bookingReceiptFromRefund(
  charge: Stripe.Charge,
  mode: StripeWebhookMode,
  accountId = '',
): VerifiedProviderReceipt {
  const providerPaymentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  const bookingId = positiveId(charge.metadata?.bookingId);
  const payerUserId = positiveId(charge.metadata?.userId);
  if (!bookingId || !payerUserId || !providerPaymentId || typeof charge.livemode !== 'boolean' || charge.livemode !== (mode === 'live')
      || !Number.isSafeInteger(charge.amount) || !Number.isSafeInteger(charge.amount_refunded) || charge.amount_refunded < 0 || charge.amount_refunded > charge.amount) {
    throw invalid('Verified booking refund evidence is incomplete.');
  }
  return {
    bookingId, versionId: positiveId(charge.metadata?.bookingWorkflowVersionId) || 0,
    packageHash: charge.metadata?.bookingWorkflowHash || '',
    providerPaymentId, sessionId: '', mode, accountId, payerUserId,
    amountMinor: charge.amount, currency: charge.currency.toUpperCase(),
    ...paymentMetadata(charge.metadata, payerUserId),
    kind: 'refund', refundedMinor: charge.amount_refunded,
  };
}

/** Persist real money and its projection atomically. A payment never changes booking status. */
export async function commitVerifiedBookingReceipt(receipt: VerifiedProviderReceipt): Promise<{ managed: boolean; paymentStatus: string; reviewRequired: boolean }> {
  await ensureBookingWorkflowSchema();
  await getDb();
  const pool = getPool();
  if (!pool) throw unavailable();
  const [initial] = await pool.execute<RowDataPacket[]>('SELECT artistId,venueId,bookingSource FROM bookings WHERE id=? LIMIT 1', [receipt.bookingId]);
  if (!initial[0]) throw new TRPCError({ code: 'NOT_FOUND', message: 'Booking payment references a missing booking.' });
  const identity = initial[0];
  const owners = await getBookingResourceUserIds(identity.artistId, identity.venueId, identity.bookingSource);
  return withScheduleLock(owners, async connection => {
    const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM bookings WHERE id=? FOR UPDATE', [receipt.bookingId]);
    const booking = rows[0];
    if (!booking || Number(booking.artistId) !== Number(identity.artistId) || Number(booking.venueId) !== Number(identity.venueId) || booking.bookingSource !== identity.bookingSource) {
      throw new TRPCError({ code: 'CONFLICT', message: 'Booking identity changed. Payment verification will retry.' });
    }
    await assertBookingResourceIdentityOnConnection(connection, identity, booking, owners);
    const workflow = await getBookingWorkflowOnConnection(connection, receipt.bookingId);
    let reviewReason = receipt.reviewReason;
    try {
      const intendedMode = getDefaultStripeApiKey().startsWith('sk_live_') ? 'live' : 'test';
      if (receipt.mode !== intendedMode) reviewReason = 'PROVIDER_MODE_MISMATCH';
      // These Checkouts use platform-owned PaymentIntents, including Connect destination charges.
      // A connected-account event is not payment evidence for that platform-owned intent.
      if (receipt.accountId) reviewReason = 'PROVIDER_ACCOUNT_MISMATCH';
    } catch { reviewReason = 'PROVIDER_MODE_UNAVAILABLE'; }
    const projected = await recordVerifiedBookingPaymentOnConnection(connection, { ...receipt, reviewReason });
    if (!workflow) return { managed: false, ...projected };
    // Preserve cancelled and refunded history. Refund observations still remain in the append-only ledger.
    const status = booking.paymentStatus === 'refunded' ? 'refunded' : projected.paymentStatus;
    const fields: Record<string, unknown> = { paymentStatus: status };
    const acceptedPayment = receipt.kind !== 'refund' && projected.accepted === true && booking.status !== 'cancelled' && status !== 'refunded';
    if (acceptedPayment) {
      if (receipt.paymentType === 'deposit') {
        if (status === 'deposit_paid' || status === 'fully_paid') {
          fields.depositPaidAt = booking.depositPaidAt || new Date();
          fields.stripeDepositPaymentIntentId = receipt.providerPaymentId;
        }
      } else if (status === 'fully_paid') {
        fields.finalPaidAt = booking.finalPaidAt || new Date();
        fields.stripeFinalPaymentIntentId = receipt.providerPaymentId;
      }
      if (fields.stripeDepositPaymentIntentId || fields.stripeFinalPaymentIntentId) fields.stripePaymentIntentId = receipt.providerPaymentId;
    }
    const keys = Object.keys(fields);
    await connection.execute(`UPDATE bookings SET ${keys.map(key => `\`${key}\`=?`).join(',')} WHERE id=?`, [...keys.map(key => fields[key]), receipt.bookingId]);
    if (acceptedPayment && status === 'fully_paid' && Number.isSafeInteger(projected.verifiedNetMinor) && projected.verifiedNetMinor > 0) {
      // Preserve the existing one-row-per-booking earnings projection, using verified frozen money rather than live totalFee.
      const grossMinor = projected.verifiedNetMinor;
      const feeMinor = Math.max(1, Math.round(grossMinor * 0.01));
      await connection.execute(`INSERT INTO artist_earnings (artistId,bookingId,grossAmount,platformFee,netAmount,status)
        VALUES (?,?,?,?,?,'pending') ON DUPLICATE KEY UPDATE bookingId=bookingId`,
        [booking.artistId, receipt.bookingId, (grossMinor / 100).toFixed(2), (feeMinor / 100).toFixed(2), ((grossMinor - feeMinor) / 100).toFixed(2)]);
    }
    return { managed: true, ...projected, paymentStatus: status };
  });
}

/** Marker identity never changes: legacy routes must not issue unversioned payments for managed bookings. */
export async function assertLegacyBookingPaymentRoute(bookingId: number): Promise<void> {
  await ensureBookingWorkflowSchema();
  await getDb();
  const pool = getPool();
  if (!pool) throw unavailable();
  if (await getBookingWorkflowOnConnection(pool, bookingId)) {
    throw invalid('Use the shared booking checklist to pay against the current approved agreement.');
  }
}

export async function isManagedBookingPayment(bookingId: number): Promise<boolean> {
  await ensureBookingWorkflowSchema();
  await getDb();
  const pool = getPool();
  if (!pool) throw unavailable();
  return Boolean(await getBookingWorkflowOnConnection(pool, bookingId));
}
