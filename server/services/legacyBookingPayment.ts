import type Stripe from 'stripe';
import { TRPCError } from '@trpc/server';
import type { RowDataPacket } from 'mysql2/promise';
import { getDb, getPool } from '../db';
import type { ScheduleConnection } from './scheduleService';
import { getDefaultStripeApiKey } from './stripeWebhookMode';

const invalid = (message: string) => new TRPCError({ code: 'BAD_REQUEST', message });
export function legacyUsdMinor(value: unknown): number | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const text = String(value).trim();
  if (!/^\d+(?:\.\d{1,2})?$/.test(text)) return null;
  const minor = Math.round(Number(text) * 100);
  return Number.isSafeInteger(minor) && minor >= 0 && minor <= 100_000_000 ? minor : null;
}
export function legacyDepositMinor(booking: Record<string, any>): number | null {
  // Only absent terms retain the historical half-total fallback. Explicit zero is not absent.
  if (booking.depositAmount != null) return legacyUsdMinor(booking.depositAmount);
  const total = legacyUsdMinor(booking.totalFee);
  return total == null ? null : Math.round(total / 2);
}
export function legacyPaymentType(metadata?: Record<string, string> | null): 'deposit' | 'final' | 'full' {
  if (metadata?.paymentType === 'deposit' || metadata?.type === 'booking_deposit') return 'deposit';
  if (metadata?.paymentType === 'final' || metadata?.paymentType === 'final_payment') return 'final';
  return 'full';
}
export interface LegacyPaymentEvidence {
  paymentIntentId: string; amountMinor: number; refundedMinor: number;
  currency: string; paymentType: 'deposit' | 'final' | 'full';
  mode: 'test' | 'live'; accountId: string; sessionId?: string; kind?: 'payment' | 'refund'; payerUserId?: number; refundId?: string;
}
function metadataPayer(metadata?: Record<string, string> | null): number | undefined {
  const raw = metadata?.payerUserId ?? metadata?.userId;
  if (raw == null) return undefined; // Historical signed events can lack payer metadata.
  if (!/^[1-9]\d*$/.test(raw) || !Number.isSafeInteger(Number(raw))) throw invalid('Invalid booking payer evidence.');
  if (metadata?.payerUserId && metadata.userId && metadata.payerUserId !== metadata.userId) throw invalid('Booking payer metadata changed.');
  return Number(raw);
}
export function legacyIntentEvidence(intent: Stripe.PaymentIntent, requireActualCharge = false): LegacyPaymentEvidence {
  if (intent.status !== 'succeeded' || !/^pi_[A-Za-z0-9]+$/.test(intent.id)
      || typeof intent.livemode !== 'boolean' || !Number.isSafeInteger(intent.amount_received) || intent.amount_received <= 0 || intent.currency !== 'usd') {
    throw invalid('Payment not completed with valid booking evidence.');
  }
  const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  if ((requireActualCharge || charge) && (!charge || charge.paid !== true || charge.status !== 'succeeded'
      || (typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id) !== intent.id
      || charge.amount !== intent.amount_received || charge.currency !== intent.currency)) {
    throw invalid('Actual charge and refund evidence is unavailable. Payment review is required.');
  }
  const refundedMinor = charge?.amount_refunded ?? 0;
  if (!Number.isSafeInteger(refundedMinor) || refundedMinor < 0 || refundedMinor > intent.amount_received) throw invalid('Invalid refund evidence.');
  return { paymentIntentId: intent.id, amountMinor: intent.amount_received, refundedMinor,
    currency: intent.currency.toUpperCase(), paymentType: legacyPaymentType(intent.metadata),
    mode: intent.livemode ? 'live' : 'test', accountId: '', payerUserId: metadataPayer(intent.metadata) };
}
export function legacyCheckoutEvidence(session: Stripe.Checkout.Session): LegacyPaymentEvidence {
  const paymentIntentId = typeof session.payment_intent === 'string' ? session.payment_intent : session.payment_intent?.id;
  if (session.mode !== 'payment' || session.payment_status !== 'paid' || !paymentIntentId
      || !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId) || !Number.isSafeInteger(session.amount_total)
      || typeof session.livemode !== 'boolean' || Number(session.amount_total) <= 0 || session.currency !== 'usd') throw invalid('Checkout payment evidence is incomplete.');
  const expanded = typeof session.payment_intent === 'object' && session.payment_intent
    ? legacyIntentEvidence(session.payment_intent) : null;
  const payerUserId = metadataPayer(session.metadata);
  if (expanded && (expanded.amountMinor !== session.amount_total || expanded.mode !== (session.livemode ? 'live' : 'test')
      || expanded.paymentType !== legacyPaymentType(session.metadata)
      || (expanded.payerUserId != null && payerUserId != null && expanded.payerUserId !== payerUserId)
      || (session.payment_intent as Stripe.PaymentIntent).metadata?.bookingId !== session.metadata?.bookingId)) {
    throw invalid('Checkout and PaymentIntent evidence do not match.');
  }
  return { paymentIntentId, amountMinor: Number(session.amount_total), refundedMinor: expanded?.refundedMinor ?? 0,
    currency: 'USD', paymentType: legacyPaymentType(session.metadata), mode: session.livemode ? 'live' : 'test', accountId: '', sessionId: session.id,
    payerUserId: payerUserId ?? expanded?.payerUserId };
}
export function legacyRefundEvidence(charge: Stripe.Charge): LegacyPaymentEvidence {
  const paymentIntentId = typeof charge.payment_intent === 'string' ? charge.payment_intent : charge.payment_intent?.id;
  if (!paymentIntentId || !/^pi_[A-Za-z0-9]+$/.test(paymentIntentId) || !Number.isSafeInteger(charge.amount)
      || charge.amount <= 0 || !Number.isSafeInteger(charge.amount_refunded) || charge.amount_refunded <= 0
      || charge.amount_refunded > charge.amount || charge.currency !== 'usd') throw invalid('Invalid booking refund evidence.');
  return { paymentIntentId, amountMinor: charge.amount, refundedMinor: charge.amount_refunded,
    currency: 'USD', paymentType: legacyPaymentType(charge.metadata), mode: charge.livemode ? 'live' : 'test', accountId: '', kind: 'refund' };
}
function accountModeKey() { return `${getDefaultStripeApiKey().startsWith('sk_live_') ? 'live' : 'test'}:platform`; }
export async function legacyReceipts(connection: ScheduleConnection, bookingId: number): Promise<RowDataPacket[]> {
  const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM booking_payment_receipts WHERE bookingId=? AND versionId=0 ORDER BY id', [bookingId]);
  return rows;
}
export function legacyMoneyFromReceipts(booking: Record<string, any>, receipts: Record<string, any>[]) {
  const groups = new Map<string, { amount: number; refund: number; deposit: boolean; accepted: boolean }>();
  const expectedAccount = accountModeKey();
  for (const row of receipts) {
    if (row.provider !== 'stripe' || row.accountModeKey !== expectedAccount || row.currency !== 'USD') continue;
    const group = groups.get(row.providerPaymentId) || { amount: 0, refund: 0, deposit: false, accepted: false };
    group.refund = Math.max(group.refund, Number(row.refundedMinor) || 0);
    if (row.kind === 'payment' && !row.reviewRequired && row.reviewReason === 'LEGACY_VERIFIED_PAYMENT') {
      group.amount = Math.max(group.amount, Number(row.amountMinor));
      group.deposit = row.paymentType === 'deposit'; group.accepted = true;
    }
    groups.set(row.providerPaymentId, group);
  }
  let paidMinor = 0, depositPaidMinor = 0, refundSeen = false;
  for (const group of groups.values()) {
    const net = Math.max(0, group.amount - group.refund);
    paidMinor += net;
    if (group.deposit) depositPaidMinor += net;
    if (group.accepted && group.refund > 0) refundSeen = true;
  }
  const totalMinor = legacyUsdMinor(booking.totalFee), depositMinor = legacyDepositMinor(booking);
  const missingPaidEvidence = ['deposit_paid', 'fully_paid'].includes(booking.paymentStatus) && ![...groups.values()].some(g => g.accepted);
  return { totalMinor, depositMinor, paidMinor, depositPaidMinor, refundSeen, missingPaidEvidence,
    remainingMinor: totalMinor == null || missingPaidEvidence ? null : Math.max(0, totalMinor - paidMinor) };
}
export async function getLegacyBookingAmounts(booking: Record<string, any>) {
  await getDb(); const pool = getPool();
  if (!pool) throw invalid('Booking payment evidence is unavailable.');
  return legacyMoneyFromReceipts(booking, await legacyReceipts(pool, Number(booking.id)));
}
export async function legacyBookingPayer(booking: Record<string, any>, connection?: ScheduleConnection): Promise<number> {
  if (!connection) { await getDb(); connection = getPool() ?? undefined; }
  if (!connection) throw invalid('Booking owner evidence is unavailable.');
  const payer = ['client_booking', 'client'].includes(booking.bookingSource) ? Number(booking.venueId) :
    Number((await connection.execute<RowDataPacket[]>('SELECT userId FROM venue_profiles WHERE id=? LIMIT 1', [booking.venueId]))[0][0]?.userId);
  if (!Number.isSafeInteger(payer) || payer <= 0) throw invalid('Booking owner evidence is unavailable.');
  return payer;
}
export async function withLegacyPaymentBookingLock<T>(bookingId: number, actorUserId: number,
  work: (connection: ScheduleConnection, booking: Record<string, any>) => Promise<T>): Promise<T> {
  const { getBookingResourceUserIds, assertBookingResourceIdentityOnConnection } = await import('./bookingScheduleService');
  const { withScheduleLock } = await import('./scheduleService');
  const { ensureBookingWorkflowSchema } = await import('./bookingWorkflowSchemaService');
  const { getBookingWorkflowOnConnection } = await import('./bookingWorkflowService');
  await getDb(); const pool = getPool();
  if (!pool) throw invalid('Booking payment evidence is unavailable.');
  await ensureBookingWorkflowSchema(pool);
  const [initial] = await pool.execute<RowDataPacket[]>('SELECT * FROM bookings WHERE id=? LIMIT 1', [bookingId]);
  if (!initial[0]) throw invalid('Booking not found.');
  const owners = await getBookingResourceUserIds(initial[0].artistId, initial[0].venueId, initial[0].bookingSource);
  return withScheduleLock(owners, async connection => {
    const [rows] = await connection.execute<RowDataPacket[]>('SELECT * FROM bookings WHERE id=? FOR UPDATE', [bookingId]);
    if (!rows[0]) throw invalid('Booking not found.');
    const booking = rows[0];
    await assertBookingResourceIdentityOnConnection(connection, initial[0], booking, owners);
    if (await legacyBookingPayer(booking, connection) !== actorUserId) throw new TRPCError({ code: 'FORBIDDEN', message: 'Not authorized for this booking' });
    if (await getBookingWorkflowOnConnection(connection, bookingId)) throw invalid('Managed booking payments require verified version-bound receipts.');
    return work(connection, booking);
  });
}
export async function recordLegacyRefundResult(connection: ScheduleConnection, booking: Record<string, any>,
  paymentIntentId: string, refund: Stripe.Refund): Promise<{ verified: boolean; recorded: boolean; amountMinor: number }> {
  // Stripe Refund does not normally include livemode; the credential-selected server client supplies it.
  const mode = getDefaultStripeApiKey().startsWith('sk_live_') ? 'live' : 'test';
  const returnedMode = (refund as Stripe.Refund & { livemode?: boolean }).livemode;
  if (refund.status !== 'succeeded' || !/^re_[A-Za-z0-9]+$/.test(refund.id) || refund.currency !== 'usd'
      || (returnedMode != null && returnedMode !== (mode === 'live')) || !Number.isSafeInteger(refund.amount) || refund.amount <= 0
      || (typeof refund.payment_intent === 'string' ? refund.payment_intent : refund.payment_intent?.id) !== paymentIntentId) {
    return { verified: false, recorded: false, amountMinor: 0 };
  }
  if (`${mode}:platform` !== accountModeKey()) return { verified: false, recorded: false, amountMinor: 0 };
  const receipts = await legacyReceipts(connection, Number(booking.id));
  const same = receipts.filter(row => row.providerPaymentId === paymentIntentId && row.accountModeKey === `${mode}:platform`);
  const payment = same.find(row => row.kind === 'payment' && !row.reviewRequired && row.reviewReason === 'LEGACY_VERIFIED_PAYMENT');
  if (!payment) return { verified: true, recorded: false, amountMinor: refund.amount };
  const seen = same.some(row => {
    try { return (typeof row.evidenceJson === 'string' ? JSON.parse(row.evidenceJson) : row.evidenceJson)?.refundId === refund.id; }
    catch { return false; }
  });
  if (seen) return { verified: true, recorded: true, amountMinor: 0 };
  const cumulative = Math.max(0, ...same.map(row => Number(row.refundedMinor) || 0)) + refund.amount;
  if (cumulative > Number(payment.amountMinor)) return { verified: true, recorded: false, amountMinor: refund.amount };
  await recordLegacyPaymentEvidence(connection, booking, { paymentIntentId, amountMinor: Number(payment.amountMinor), refundedMinor: cumulative,
    currency: 'USD', paymentType: payment.paymentType === 'deposit' ? 'deposit' : 'final', mode, accountId: '', kind: 'refund', refundId: refund.id }, false);
  return { verified: true, recorded: true, amountMinor: refund.amount };
}
export async function recordLegacyPaymentEvidence(connection: ScheduleConnection, booking: Record<string, any>, evidence: LegacyPaymentEvidence, accepted: boolean) {
  if (!/^pi_[A-Za-z0-9]+$/.test(evidence.paymentIntentId) || !Number.isSafeInteger(evidence.amountMinor) || evidence.amountMinor <= 0
      || !Number.isSafeInteger(evidence.refundedMinor) || evidence.refundedMinor < 0 || evidence.refundedMinor > evidence.amountMinor) throw invalid('Invalid booking payment evidence.');
  const key = `${evidence.mode}:${evidence.accountId || 'platform'}`;
  const kind = evidence.kind || 'payment';
  const payerUserId = await legacyBookingPayer(booking, connection);
  if (evidence.payerUserId != null && evidence.payerUserId !== payerUserId) throw invalid('Payment payer does not own this booking.');
  const [prior] = await connection.execute<RowDataPacket[]>('SELECT * FROM booking_payment_receipts WHERE provider=? AND accountModeKey=? AND providerPaymentId=? ORDER BY id', ['stripe', key, evidence.paymentIntentId]);
  if (prior.some(row => Number(row.bookingId) !== Number(booking.id) || Number(row.versionId) !== 0
      || Number(row.amountMinor) !== evidence.amountMinor || row.currency !== evidence.currency
      || Number(row.payerUserId) !== payerUserId
      || (kind === 'payment' && row.kind === 'payment' && row.paymentType !== (evidence.paymentType === 'deposit' ? 'deposit' : 'final')))) throw invalid('Payment identity changed. Review is required.');
  if (accepted && evidence.paymentType === 'full' && !prior.some(row => row.kind === 'payment' && !row.reviewRequired)) {
    const money = legacyMoneyFromReceipts(booking, await legacyReceipts(connection, Number(booking.id)));
    if (money.paidMinor > 0 || money.refundSeen) throw invalid('A full payment cannot replace a settled deposit. Pay only the remaining balance.');
  }
  if (prior.some(row => row.kind === kind && Number(row.refundedMinor) === evidence.refundedMinor)) return;
  const paymentType = kind === 'refund' ? prior.find(row => row.kind === 'payment')?.paymentType : undefined;
  await connection.execute(`INSERT INTO booking_payment_receipts (bookingId,versionId,packageHash,provider,accountModeKey,providerPaymentId,sessionId,payerUserId,amountMinor,currency,paymentType,kind,refundedMinor,reviewRequired,reviewReason,evidenceJson)
    VALUES (?,0,'','stripe',?,?,?,?,?,?,?,?,?,?,?,?)`, [booking.id, key, evidence.paymentIntentId, evidence.sessionId || '', payerUserId,
    evidence.amountMinor, evidence.currency, paymentType ?? (evidence.paymentType === 'deposit' ? 'deposit' : 'final'), kind,
    evidence.refundedMinor, !accepted, accepted ? 'LEGACY_VERIFIED_PAYMENT' : 'LEGACY_PAYMENT_REVIEW',
    JSON.stringify({ verifiedProviderEvidence: true, mode: evidence.mode, accountId: evidence.accountId, refundId: evidence.refundId })]);
}
export function legacyEvidenceInCurrentAccount(evidence: LegacyPaymentEvidence) {
  return `${evidence.mode}:${evidence.accountId || 'platform'}` === accountModeKey() && evidence.currency === 'USD';
}
