import { beforeEach, describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
const f = vi.hoisted(() => ({
  quote: vi.fn(), create: vi.fn(), execute: vi.fn(), record: vi.fn(), marker: vi.fn(), mode: 'test' as 'test'|'live',
  booking: { id: 91, artistId: 11, venueId: 17, bookingSource: 'client_booking', status: 'pending', paymentStatus: 'unpaid' } as Record<string, any>,
}));
vi.mock('./db', () => ({ getDb: async () => ({}), getPool: () => ({ execute: f.execute }) }));
vi.mock('./services/bookingWorkflowSchemaService', () => ({ ensureBookingWorkflowSchema: async () => {} }));
vi.mock('./services/bookingWorkflowService', () => ({ getBookingWorkflowCheckout: f.quote, getBookingWorkflowOnConnection: f.marker, recordVerifiedBookingPaymentOnConnection: f.record }));
vi.mock('./services/bookingScheduleService', () => ({ getBookingResourceUserIds: async () => [7, 17], assertBookingResourceIdentityOnConnection: async () => {} }));
vi.mock('./services/scheduleService', () => ({ withScheduleLock: async (_ids: number[], fn: any) => fn({ execute: f.execute }) }));
vi.mock('./services/stripeWebhookMode', () => ({ getDefaultStripeApiKey: () => `sk_${f.mode}_fictional`, getStripeClientForWebhookMode: () => ({ checkout: { sessions: { create: f.create } } }) }));
vi.mock('./services/trustedOrigin', () => ({ trustedCheckoutOrigin: () => 'https://www.ologywood.com' }));
import { bookingReceiptFromCheckout, bookingReceiptFromPaymentIntent, bookingReceiptFromRefund, createBookingWorkflowCheckout, commitVerifiedBookingReceipt } from './services/bookingWorkflowPaymentService';
const hash = 'a'.repeat(64);
const command = { bookingId: 91, expectedRevision: 3, versionId: 24, expectedHash: hash, requestId: 'fictional-checkout-request', paymentType: 'deposit' as const };
function checkout(changes: Record<string, any> = {}): Stripe.Checkout.Session {
  return { id: 'cs_test_fixture', mode: 'payment', payment_status: 'paid', livemode: false, amount_total: 2500, currency: 'usd', payment_intent: 'pi_fixture123', metadata: { bookingId: '91', userId: '17', bookingWorkflowVersionId: '24', bookingWorkflowHash: hash, paymentType: 'deposit' }, ...changes } as Stripe.Checkout.Session;
}
beforeEach(() => {
  vi.clearAllMocks();
  f.mode = 'test';
  f.booking.status = 'pending'; f.booking.paymentStatus = 'unpaid';
  delete f.booking.depositPaidAt;
  f.quote.mockResolvedValue({ versionId: 24, hash, amountMinor: 2500, payerUserId: 17, artistUserId: 7, revision: 3, metadata: {} });
  f.create.mockResolvedValue({ id: 'cs_test_fixture', url: 'https://checkout.stripe.com/fictional' });
  f.marker.mockResolvedValue({ id: 8, bookingId: 91 });
  f.record.mockResolvedValue({ reviewRequired: false, paymentStatus: 'deposit_paid', accepted: true, verifiedNetMinor: 2500 });
  f.execute.mockImplementation(async (sql: string) => {
    if (sql.includes('stripe_connect_accounts')) return [[{ stripeAccountId: 'acct_fixture' }], []];
    if (sql.includes('JOIN artist_profiles')) return [[{ userId: 7 }], []];
    if (sql.startsWith('SELECT')) return [[{ ...f.booking }], []];
    return [{ affectedRows: 1 }, []];
  });
});
describe('actual managed Checkout adapter', () => {
  it('passes the exact CAS and uses the approved amount, actual payer and version-bound metadata', async () => {
    await createBookingWorkflowCheckout({ id: 17, email: 'booker@example.invalid' }, command, 'https://evil.invalid');
    const { paymentType: _paymentType, ...cas } = command;
    expect(f.quote).toHaveBeenCalledWith(91, 17, 'deposit', cas);
    const [params, options] = f.create.mock.calls[0];
    expect(params.line_items[0].price_data.unit_amount).toBe(2500);
    expect(params.metadata).toMatchObject({ userId: '17', payerUserId: '17', bookingWorkflowVersionId: '24', bookingWorkflowHash: hash, paymentType: 'deposit' });
    expect(params.payment_intent_data.metadata).toEqual(params.metadata);
    expect(params.payment_intent_data.transfer_data.destination).toBe('acct_fixture');
    expect(params.success_url).toBe('https://www.ologywood.com/booking/91?payment=success&session_id={CHECKOUT_SESSION_ID}');
    expect(params.allow_promotion_codes).toBeUndefined();
    expect(options.idempotencyKey).toContain(command.requestId);
  });
  it('does not invent a deposit for explicit zero or issue a provider session for legacy bookings', async () => {
    f.quote.mockResolvedValueOnce({ versionId: 24, hash, amountMinor: 0, payerUserId: 17, metadata: {} });
    await expect(createBookingWorkflowCheckout({ id: 17 }, command)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    f.quote.mockResolvedValueOnce(null);
    await expect(createBookingWorkflowCheckout({ id: 17 }, command)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.create).not.toHaveBeenCalled();
  });
  it('never calls the provider after permission or stale-version rejection', async () => {
    f.quote.mockRejectedValueOnce(new Error('stale package'));
    await expect(createBookingWorkflowCheckout({ id: 99 }, command)).rejects.toThrow('stale package');
    expect(f.create).not.toHaveBeenCalled();
  });
  it('preserves provider failures for a visible retry rather than recording a payment', async () => {
    f.create.mockRejectedValueOnce(new Error('provider unavailable'));
    await expect(createBookingWorkflowCheckout({ id: 17 }, command)).rejects.toThrow('provider unavailable');
    expect(f.record).not.toHaveBeenCalled();
  });
});
describe('trusted provider evidence parsing', () => {
  it('uses the same canonical PaymentIntent identity for Checkout and success events', () => {
    const sessionReceipt = bookingReceiptFromCheckout(checkout(), 'test');
    const intentReceipt = bookingReceiptFromPaymentIntent({ id: 'pi_fixture123', status: 'succeeded', livemode: false, amount_received: 2500, currency: 'usd', metadata: checkout().metadata } as Stripe.PaymentIntent, 'test');
    expect(intentReceipt.providerPaymentId).toBe(sessionReceipt.providerPaymentId);
    expect(intentReceipt).toMatchObject({ amountMinor: 2500, payerUserId: 17, versionId: 24, packageHash: hash, mode: 'test', accountId: '', kind: 'payment' });
  });
  it.each([{ payment_status: 'unpaid' }, { mode: 'subscription' }, { livemode: true }, { livemode: undefined }, { amount_total: 0 }, { payment_intent: null }, { currency: null }, { metadata: { bookingId: '91' } }])('rejects incomplete or non-paid evidence: %j', change => {
    expect(() => bookingReceiptFromCheckout(checkout(change), 'test')).toThrow();
  });
  it('retains missing old version and foreign currency for receipt review, without upgrading them to current terms', () => {
    const session = checkout({ currency: 'eur', metadata: { bookingId: '91', userId: '17', paymentType: 'deposit' } });
    expect(bookingReceiptFromCheckout(session, 'test')).toMatchObject({ versionId: 0, packageHash: '', currency: 'EUR' });
  });
  it.each([undefined, 'unknown', 'booking_deposit'])('retains unrecognized managed payment type %s for review rather than qualifying it as final', paymentType => {
    expect(bookingReceiptFromCheckout(checkout({ metadata: { ...checkout().metadata, paymentType } }), 'test').reviewReason).toBe('PAYMENT_TYPE_MISSING_OR_INVALID');
  });
  it('retains conflicting redundant payer metadata for review', () => {
    expect(bookingReceiptFromCheckout(checkout({ metadata: { ...checkout().metadata, payerUserId: '99' } }), 'test').reviewReason).toBe('PAYER_METADATA_MISMATCH');
  });
  it('carries cumulative partial/full refund observations with the original payment identity', () => {
    const base = { id: 'ch_fixture', payment_intent: 'pi_fixture123', amount: 2500, amount_refunded: 500, livemode: false, currency: 'usd', metadata: checkout().metadata } as Stripe.Charge;
    expect(bookingReceiptFromRefund(base, 'test')).toMatchObject({ kind: 'refund', providerPaymentId: 'pi_fixture123', amountMinor: 2500, refundedMinor: 500 });
    expect(bookingReceiptFromRefund({ ...base, amount_refunded: 2500 }, 'test').refundedMinor).toBe(2500);
    expect(() => bookingReceiptFromRefund({ ...base, amount_refunded: 2501 }, 'test')).toThrow();
  });
});
describe('atomic payment projection without booking status shortcuts', () => {
  it('records a paid pending booking without confirming or completing it', async () => {
    await commitVerifiedBookingReceipt(bookingReceiptFromCheckout(checkout(), 'test'));
    const update = f.execute.mock.calls.find(([sql]) => sql.startsWith('UPDATE bookings'));
    expect(update?.[0]).toContain('`paymentStatus`');
    expect(update?.[0]).not.toContain('`status`');
    expect(update?.[1]).toContain('pi_fixture123');
    expect(f.record).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ packageHash: hash, amountMinor: 2500 }));
  });
  it('keeps cancelled status and real money distinct', async () => {
    f.booking.status = 'cancelled';
    f.record.mockResolvedValue({ reviewRequired: true, paymentStatus: 'deposit_paid' });
    const result = await commitVerifiedBookingReceipt(bookingReceiptFromCheckout(checkout(), 'test'));
    expect(result.reviewRequired).toBe(true);
    expect(f.execute.mock.calls.find(([sql]) => sql.startsWith('UPDATE bookings'))?.[0]).not.toContain('`status`');
  });
  it('does not reopen a refunded booking on a delayed successful payment', async () => {
    f.booking.paymentStatus = 'refunded';
    const result = await commitVerifiedBookingReceipt(bookingReceiptFromCheckout(checkout(), 'test'));
    expect(result.paymentStatus).toBe('refunded');
    expect(f.record).toHaveBeenCalled();
  });
  it('retains legacy receipt observations without rewriting historical payment fields', async () => {
    f.marker.mockResolvedValue(null);
    const result = await commitVerifiedBookingReceipt(bookingReceiptFromCheckout(checkout(), 'test'));
    expect(result.managed).toBe(false);
    expect(f.record).toHaveBeenCalled();
    expect(f.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE bookings'))).toBe(false);
  });
  it('throws on receipt persistence failure so signed webhooks can retry', async () => {
    f.record.mockRejectedValueOnce(new Error('ledger unavailable'));
    await expect(commitVerifiedBookingReceipt(bookingReceiptFromCheckout(checkout(), 'test'))).rejects.toThrow('ledger unavailable');
    expect(f.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE bookings'))).toBe(false);
  });
  it('does not stamp review-only or cancelled money as a qualifying paid milestone', async () => {
    f.record.mockResolvedValue({ reviewRequired: true, paymentStatus: 'unpaid' });
    await commitVerifiedBookingReceipt(bookingReceiptFromCheckout(checkout(), 'test'));
    const update=f.execute.mock.calls.find(([sql])=>sql.startsWith('UPDATE bookings'));
    expect(update?.[0]).not.toContain('depositPaidAt');expect(update?.[0]).not.toContain('stripePaymentIntentId');
  });
  it.each([{ mode: 'live' as const, accountId: '', reason: 'PROVIDER_MODE_MISMATCH' }, { mode: 'test' as const, accountId: 'acct_unrelated', reason: 'PROVIDER_ACCOUNT_MISMATCH' }])('retains provider context mismatch as review evidence: %j', async ({mode,accountId,reason})=>{
    await commitVerifiedBookingReceipt({...bookingReceiptFromCheckout(checkout(),'test'),mode,accountId});
    expect(f.record).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({reviewReason:reason}));
  });
  it('records idempotent earnings only for accepted full payment using verified money, not mutable fee', async () => {
    f.booking.totalFee='999.00';f.record.mockResolvedValue({ reviewRequired: true, accepted: true, paymentStatus: 'fully_paid', verifiedNetMinor: 10000 });
    await commitVerifiedBookingReceipt(bookingReceiptFromCheckout(checkout(), 'test'));
    const earning=f.execute.mock.calls.find(([sql])=>sql.startsWith('INSERT INTO artist_earnings'));
    expect(earning?.[0]).toContain('ON DUPLICATE KEY UPDATE');expect(earning?.[1]).toEqual([11,91,'100.00','1.00','99.00']);
  });
  it.each(['review','refund','cancelled'])('does not manufacture earnings for %s evidence', async kind => {
    f.record.mockResolvedValue({ reviewRequired: true, accepted: kind!=='review', paymentStatus: 'fully_paid', verifiedNetMinor: 10000 });
    if(kind==='cancelled')f.booking.status='cancelled';
    await commitVerifiedBookingReceipt({ ...bookingReceiptFromCheckout(checkout(), 'test'), kind: kind==='refund'?'refund':'payment' });
    expect(f.execute.mock.calls.some(([sql])=>sql.startsWith('INSERT INTO artist_earnings'))).toBe(false);
  });
});
