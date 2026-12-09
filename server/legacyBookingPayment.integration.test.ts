import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getTableName } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';

const f = vi.hoisted(() => ({ booking: null as any, receipts: [] as any[], managed: false,
  execute: vi.fn(), locks: vi.fn(), create: vi.fn(), retrieve: vi.fn(), list: vi.fn(), intent: vi.fn(), intentRetrieve: vi.fn(), refund: vi.fn(),
  getDb: vi.fn(), getPool: vi.fn(), scheduleSchema: vi.fn(), workflowSchema: vi.fn(), update: vi.fn(), receipt: vi.fn(), verify: vi.fn(), email: vi.fn(), check: vi.fn(), key: vi.fn() }));
vi.mock('./db', async original => ({ ...await original<typeof import('./db')>(), getDb: f.getDb, getPool: f.getPool,
  getBookingById: vi.fn(async () => ({ ...f.booking })),
  getVenueProfileByUserId: vi.fn(async (id: number) => id === 202 ? { id: 800, userId: 202 } : id === 999 ? { id: 202, userId: 999 } : undefined),
  getArtistProfileByUserId: vi.fn(async (id: number) => id === 101 ? { id: 500, userId: 101 } : undefined),
  getArtistProfileById: vi.fn(async () => undefined), getVenueProfileById: vi.fn(async () => undefined),
  updateBooking: f.update,
}));
vi.mock('./stripe', async original => ({ ...await original<typeof import('./stripe')>(), stripe: {
  checkout: { sessions: { create: f.create, retrieve: f.retrieve, list: f.list } },
  paymentIntents: { create: f.intent, retrieve: f.intentRetrieve }, refunds: { create: f.refund },
} }));
vi.mock('./services/deferredStripe', () => ({ deferredStripe: () => ({ checkout: { sessions: { create: f.create } }, refunds: { create: f.refund } }) }));
vi.mock('./services/stripeWebhookMode', async original => ({ ...await original<typeof import('./services/stripeWebhookMode')>(),
  getDefaultStripeApiKey: f.key, getStripeClientForWebhookMode: vi.fn(() => ({})), verifyStripeWebhookEvent: f.verify }));
vi.mock('./services/scheduleSchemaService', () => ({ ensureScheduleSchema: f.scheduleSchema }));
vi.mock('./services/bookingWorkflowSchemaService', async original => ({ ...await original<typeof import('./services/bookingWorkflowSchemaService')>(), ensureBookingWorkflowSchema: f.workflowSchema }));
vi.mock('./services/scheduleService', async original => ({ ...await original<typeof import('./services/scheduleService')>(), withScheduleLock: f.locks, assertNoScheduleConflict: f.check }));
vi.mock('./services/bookingWorkflowPaymentService', async original => ({ ...await original<typeof import('./services/bookingWorkflowPaymentService')>(), commitVerifiedBookingReceipt: f.receipt }));
vi.mock('./email', async original => ({ ...await original<typeof import('./email')>(), sendEmail: f.email, sendPaymentReceipt: f.email, sendRefundNotification: f.email }));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

import { appRouter } from './routers';
import bookingCheckoutRouter from './routes/bookingCheckout';
import { handleStripeWebhook } from './webhooks/stripe';
import { applyScheduledBookingPayment, cancelScheduledBooking } from './services/bookingScheduleService';
import { cancelBooking } from './services/bookingCancellation';
import { legacyIntentEvidence, legacyCheckoutEvidence, getLegacyBookingAmounts, recordLegacyRefundResult } from './services/legacyBookingPayment';
import { updateBookingPaymentStatus } from './db';

function context(id = 202, role = 'venue') { return { user: { id, role, email: 'fixture@test.invalid', name: 'Fixture' }, req: { headers: {} }, res: {} } as any; }
function response() { return { statusCode: 200, body: null as any, status(code: number) { this.statusCode = code; return this; }, json(body: any) { this.body = body; return this; }, send(body: any) { this.body = body; return this; } }; }
async function rest(paymentType = 'deposit', userId = 202) {
  const layer = (bookingCheckoutRouter as any).stack.find((l: any) => l.route?.path === '/api/booking-checkout' && l.route.methods.post);
  const res = response(); await layer.route.stack[0].handle({ body: { bookingId: 9, paymentType }, user: { id: userId }, headers: {} }, res, vi.fn()); return res;
}
function intent(extra: any = {}) { return { id: 'pi_deposit', status: 'succeeded', amount_received: 2500, currency: 'usd', livemode: false,
  metadata: { bookingId: '9', userId: '202', type: 'booking_deposit', paymentType: 'deposit' },
  latest_charge: { id: 'ch_fixture', paid: true, status: 'succeeded', payment_intent: 'pi_deposit', amount: 2500, amount_refunded: 0, currency: 'usd' }, ...extra } as any; }
function session(extra: any = {}) { return { id: 'cs_fixture', mode: 'payment', payment_status: 'paid', payment_intent: 'pi_deposit', amount_total: 2500, currency: 'usd', livemode: false,
  metadata: { bookingId: '9', userId: '202', paymentType: 'deposit' }, ...extra } as any; }
function refund(payment_intent = 'pi_deposit', amount = 2500, extra: any = {}) {
  return { id: payment_intent === 'pi_final' ? 're_final' : 're_deposit', status: 'succeeded', payment_intent, amount, currency: 'usd', livemode: false, ...extra } as any;
}
async function webhook(type: string, object: any, account?: string) { f.verify.mockReturnValue({ mode: 'test', event: { id: 'evt_fixture', type, account, data: { object } } });
  const res = response(); await handleStripeWebhook({ headers: { 'stripe-signature': 'fixture-not-a-real-signature' }, body: Buffer.from('fixture') } as any, res as any); return res; }
async function deposit(amount = 2500, id = 'pi_deposit') { const i = intent({ id, amount_received: amount, latest_charge: null });
  return applyScheduledBookingPayment(9, 'deposit_paid', id, 'deposit', legacyIntentEvidence(i)); }
async function final(amount = 7500) { return applyScheduledBookingPayment(9, 'fully_paid', 'pi_final', 'final_payment',
  { paymentIntentId: 'pi_final', amountMinor: amount, refundedMinor: 0, currency: 'USD', paymentType: 'final', mode: 'test', accountId: '' }); }
function updateSql(sql: string, values: any[]) { const cols = [...sql.matchAll(/`([^`]+)`=\?/g)].map(m => m[1]);
  if (cols.length) cols.forEach((key, i) => f.booking[key] = values[i]);
  else if (sql.includes("stripeRefundId=?,status='cancelled',paymentStatus=?")) Object.assign(f.booking, { stripeRefundId: values[0], status: 'cancelled', paymentStatus: values[1] });
  else if (sql.includes("paymentStatus='refunded'")) f.booking.paymentStatus = 'refunded'; }

beforeEach(() => {
  vi.clearAllMocks(); f.managed = false; f.receipts = [];
  f.booking = { id: 9, artistId: 500, venueId: 800, bookingSource: 'venue_dashboard', status: 'pending', paymentStatus: 'unpaid', totalFee: '100.00', depositAmount: '25.00',
    eventDate: '2026-12-01', scheduleStartAt: 1796083200000, scheduleEndAt: 1796086800000, scheduleTimezone: 'UTC', scheduleAllDay: false, preparationMinutes: 0, travelMinutes: 0, stripePaymentIntentId: 'pi_deposit' };
  f.key.mockReturnValue('sk_test_fixture_not_a_credential');
  f.getPool.mockReturnValue({ execute: f.execute });f.scheduleSchema.mockResolvedValue(undefined);f.workflowSchema.mockResolvedValue(undefined);
  f.create.mockResolvedValue({ id: 'cs_created', url: 'https://checkout.invalid/fixture' });
  f.intent.mockResolvedValue({ id: 'pi_created', client_secret: 'fixture' });
  f.intentRetrieve.mockResolvedValue(intent()); f.list.mockResolvedValue({ data: [] });
  f.check.mockResolvedValue(undefined); f.receipt.mockResolvedValue({ managed: true, paymentStatus: 'deposit_paid', reviewRequired: false });
  f.refund.mockRejectedValue(new Error('fixture provider failure'));
  f.update.mockImplementation(async (_id, data) => Object.assign(f.booking, data));
  f.getDb.mockResolvedValue({ select: () => ({ from: (table: any) => ({ where: () => ({ limit: async () => {
    const name = getTableName(table); if (name === 'bookings') return [{ ...f.booking }];
    if (name === 'artist_profiles') return [{ id: 500, userId: 101 }]; return [];
  } }) }) }) });
  f.execute.mockImplementation(async (sql: string, values: any[] = []) => {
    if (sql.includes('FROM artist_profiles')) return [[{ id: 500, userId: 101 }], []];
    if (sql.includes('FROM venue_profiles')) return [[{ id: 800, userId: 202 }], []];
    if (sql.includes('FROM bookings WHERE id=')) return [[{ ...f.booking }], []];
    if (sql.includes('FROM booking_workflows')) return [f.managed ? [{ id: 1, bookingId: 9, policyVersion: 1, revision: 1, artistUserId: 101, bookerUserId: 202 }] : [], []];
    if (sql.includes('FROM booking_payment_receipts')) return [f.receipts.filter(r => sql.includes('accountModeKey=?') ? r.accountModeKey === values[1] && r.providerPaymentId === values[2] : r.bookingId === values[0]).map(r => ({ ...r })), []];
    if (sql.startsWith('INSERT INTO booking_payment_receipts')) {
      const keys = ['bookingId', 'accountModeKey', 'providerPaymentId', 'sessionId', 'payerUserId', 'amountMinor', 'currency', 'paymentType', 'kind', 'refundedMinor', 'reviewRequired', 'reviewReason', 'evidenceJson'];
      f.receipts.push({ id: f.receipts.length + 1, versionId: 0, packageHash: '', provider: 'stripe', ...Object.fromEntries(keys.map((k,i) => [k,values[i]])) }); return [{ insertId: f.receipts.length }, []];
    }
    if (sql.startsWith('UPDATE bookings')) { updateSql(sql, values); return [{ affectedRows: 1 }, []]; }
    if (sql.startsWith('INSERT INTO notifications')) return [{ insertId: 1 }, []];
    if (sql.startsWith('SELECT')) return [[], []];
    throw new Error(`Unmocked fixture SQL: ${sql}`);
  });
  f.locks.mockImplementation(async (_owners, work) => { const booking = { ...f.booking }, receipts = f.receipts.map(r => ({ ...r }));
    try { return await work({ execute: f.execute }); } catch (error) { f.booking = booking; f.receipts = receipts; throw error; } });
});

describe('actual locked legacy payment writer', () => {
  it.each([undefined,null])('rejects evidence-less compatibility writes (%s) before DB or schema access', async evidence => {
    await expect(updateBookingPaymentStatus(9,'deposit_paid','pi_deposit','deposit',evidence as any)).rejects.toThrow('Verified booking payment evidence is required.');
    for(const access of [f.getDb,f.getPool,f.scheduleSchema,f.workflowSchema,f.execute,f.locks,f.check,f.email])expect(access).not.toHaveBeenCalled();
    expect(f.booking.paymentStatus).toBe('unpaid');expect(f.receipts).toHaveLength(0);
  });
  it('trusted compatibility caller still records accepted evidence under sorted owner locks', async () => {
    await updateBookingPaymentStatus(9,'deposit_paid','pi_deposit','deposit',legacyIntentEvidence(intent(),true));
    expect(f.booking.paymentStatus).toBe('deposit_paid');expect(f.booking.status).toBe('pending');
    expect(f.booking.stripeDepositPaymentIntentId).toBe('pi_deposit');expect(f.booking.depositPaidAt).toBeInstanceOf(Date);
    expect(f.receipts).toHaveLength(1);expect(f.receipts[0]).toMatchObject({reviewRequired:false,reviewReason:'LEGACY_VERIFIED_PAYMENT',paymentType:'deposit'});
    expect(f.locks).toHaveBeenCalledWith([101,202],expect.any(Function));
  });
  it('compatibility caller cannot promote verified deposit evidence to fully paid', async () => {
    await expect(updateBookingPaymentStatus(9,'fully_paid','pi_deposit','final_payment',legacyIntentEvidence(intent(),true))).rejects.toMatchObject({code:'BAD_REQUEST',message:'Payment status or type does not match verified evidence.'});
    for(const access of [f.getDb,f.getPool,f.scheduleSchema,f.workflowSchema,f.execute,f.locks])expect(access).not.toHaveBeenCalled();
    expect(f.booking.paymentStatus).toBe('unpaid');expect(f.receipts).toHaveLength(0);
  });
  it.each([{paymentType:'arbitrary'},{kind:'arbitrary'},{paymentType:null}])('rejects invalid evidence enum %j before DB access', async invalidType => {
    const evidence={...legacyIntentEvidence(intent(),true),...invalidType} as any;
    await expect(applyScheduledBookingPayment(9,'deposit_paid','pi_deposit','deposit',evidence)).rejects.toMatchObject({code:'BAD_REQUEST',message:'Invalid booking payment evidence type.'});
    for(const access of [f.getDb,f.getPool,f.scheduleSchema,f.workflowSchema,f.execute,f.locks])expect(access).not.toHaveBeenCalled();
    expect(f.booking.paymentStatus).toBe('unpaid');expect(f.receipts).toHaveLength(0);
  });
  it.each([
    ['deposit','fully_paid','deposit'],['deposit','refunded','deposit'],['deposit','unpaid','deposit'],
    ['deposit','deposit_paid','final_payment'],['deposit','deposit_paid','full'],
    ['final','deposit_paid','final_payment'],['final','fully_paid','deposit'],['final','fully_paid','full'],
    ['full','fully_paid','deposit'],['deposit','deposit_paid','arbitrary'],
  ])('rejects mismatched %s evidence status=%s type=%s before DB access', async (verifiedType,status,claimedType) => {
    const evidence=legacyIntentEvidence(intent({metadata:{bookingId:'9',userId:'202',paymentType:verifiedType}}),true);
    await expect(applyScheduledBookingPayment(9,status,'pi_deposit',claimedType,evidence)).rejects.toMatchObject({code:'BAD_REQUEST',message:'Payment status or type does not match verified evidence.'});
    for(const access of [f.getDb,f.getPool,f.scheduleSchema,f.workflowSchema,f.execute,f.locks,f.check])expect(access).not.toHaveBeenCalled();
    expect(f.booking.paymentStatus).toBe('unpaid');expect(f.booking.depositPaidAt).toBeUndefined();expect(f.booking.finalPaidAt).toBeUndefined();expect(f.receipts).toHaveLength(0);
  });
  it.each(['deposit','final','full'])('derives %s paid fields from accepted evidence when the optional type claim is absent', async verifiedType => {
    const amount=verifiedType==='deposit'?2500:10000;
    const evidence=legacyIntentEvidence(intent({amount_received:amount,latest_charge:{...intent().latest_charge,amount},metadata:{bookingId:'9',userId:'202',paymentType:verifiedType}}),true);
    const status=verifiedType==='deposit'?'deposit_paid':'fully_paid';
    expect(await applyScheduledBookingPayment(9,status,'pi_deposit',undefined,evidence)).toMatchObject({changed:true,paymentStatus:status,reviewRequired:false});
    expect(f.booking.paymentStatus).toBe(status);expect(f.booking.status).toBe('pending');expect(f.receipts).toHaveLength(1);
    expect(f.receipts[0]).toMatchObject({reviewRequired:false,reviewReason:'LEGACY_VERIFIED_PAYMENT'});
    if(verifiedType==='deposit'){expect(f.booking.depositPaidAt).toBeInstanceOf(Date);expect(f.booking.finalPaidAt).toBeUndefined();expect(f.booking.stripeDepositPaymentIntentId).toBe('pi_deposit');}
    else{expect(f.booking.finalPaidAt).toBeInstanceOf(Date);expect(f.booking.depositPaidAt).toBeUndefined();expect(f.booking.stripeFinalPaymentIntentId).toBe('pi_deposit');}
    expect(f.check).toHaveBeenCalledWith(expect.anything(),[101,202],expect.anything(),{bookingId:9});
  });
  it('records actual deposit once, preserves terms, then subtracts it once for final', async () => {
    f.booking.depositAmount = null; await deposit(5000); await deposit(5000);
    expect(f.receipts).toHaveLength(1); expect(f.booking.depositAmount).toBeNull();
    expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({ depositPaidMinor: 5000, remainingMinor: 5000 });
    await final(5000); await final(5000);
    expect(f.booking.paymentStatus).toBe('fully_paid'); expect(f.receipts).toHaveLength(2);
    expect(f.booking.stripeDepositPaymentIntentId).toBe('pi_deposit'); expect(f.booking.stripeFinalPaymentIntentId).toBe('pi_final');
  });
  it('late deposit never downgrades full payment or resets paid timestamps', async () => {
    await deposit(); const first = f.booking.depositPaidAt; await final(); await deposit();
    expect(f.booking.paymentStatus).toBe('fully_paid'); expect(f.booking.depositPaidAt).toEqual(first);
  });
  it('retains an extra successful attempt for review without counting it', async () => {
    await deposit(); expect(await deposit(2500, 'pi_extra')).toMatchObject({ reviewRequired: true });
    expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({ paidMinor: 2500, remainingMinor: 7500 });
  });
  it.each(['cancelled','refunded'])('rejects confirmation replay after %s under the lock', async state => {
    if (state === 'cancelled') f.booking.status = state; else f.booking.paymentStatus = state;
    await expect(applyScheduledBookingPayment(9,'deposit_paid','pi_deposit','deposit',legacyIntentEvidence(intent(),true),{ actorUserId:202,expectedPaymentIntentId:'pi_deposit' })).rejects.toMatchObject({code:'BAD_REQUEST'});
  });
  it('refund-before-success and cumulative refund blocks old success without claiming deposit paid', async () => {
    await webhook('charge.refunded', { id: 'ch_fixture', amount: 2500, amount_refunded: 2500, currency: 'usd', livemode: false, payment_intent: 'pi_deposit', metadata: { bookingId: '9', paymentType: 'deposit' } });
    await webhook('payment_intent.succeeded', intent({ latest_charge: null }));
    expect(f.booking.paymentStatus).toBe('unpaid'); expect(f.receipts).toHaveLength(2);
  });
  it('wrong account/mode observation does not settle legacy money', async () => {
    await webhook('payment_intent.succeeded',intent({latest_charge:null}),'acct_other');
    expect(f.booking.paymentStatus).toBe('unpaid'); expect(f.receipts[0].reviewRequired).toBe(true);
  });
  it('keeps existing schedule conflict review and never changes booking acceptance', async () => {
    f.check.mockRejectedValue(new TRPCError({code:'CONFLICT',message:'Fixture conflict'})); await deposit();
    expect(f.booking.status).toBe('pending'); expect(f.booking.paymentStatus).toBe('deposit_paid');
    expect(f.locks).toHaveBeenCalledWith([101,202],expect.any(Function));
    expect(f.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO notifications'))).toHaveLength(2);
  });
  it('managed marker still blocks the legacy writer', async () => { f.managed=true; await expect(deposit()).rejects.toMatchObject({code:'BAD_REQUEST'}); expect(f.receipts).toHaveLength(0); });
  it('never stores a Checkout session as the refundable PI identity', async () => {
    await expect(applyScheduledBookingPayment(9,'deposit_paid','cs_invalid','deposit',legacyIntentEvidence(intent(),true))).rejects.toMatchObject({code:'BAD_REQUEST',message:'Payment identity does not match.'});
    expect(f.booking.stripeDepositPaymentIntentId).toBeUndefined();expect(f.booking.paymentStatus).toBe('unpaid');expect(f.receipts).toHaveLength(0);
    for(const access of [f.getDb,f.getPool,f.scheduleSchema,f.workflowSchema,f.execute,f.locks])expect(access).not.toHaveBeenCalled();
  });
  it('wrong payer metadata cannot settle or attach money to another booking owner', async () => {
    await expect(applyScheduledBookingPayment(9, 'deposit_paid', 'pi_deposit', 'deposit', legacyIntentEvidence(intent({ metadata: { bookingId: '9', userId: '999', paymentType: 'deposit' } })))).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.receipts).toHaveLength(0); expect(f.booking.paymentStatus).toBe('unpaid');
  });
  it('changed amount or cross-booking PI reuse rolls back without replacing accepted money', async () => {
    await deposit(); await expect(deposit(3000)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.receipts).toHaveLength(1); expect(f.booking.paymentStatus).toBe('deposit_paid');
    f.receipts[0].bookingId = 88;
    await expect(deposit()).rejects.toMatchObject({ code: 'BAD_REQUEST' }); expect(f.booking.stripeDepositPaymentIntentId).toBe('pi_deposit');
  });
  it('metadata-free cumulative refund inherits accepted PI type and subtracts only once', async () => {
    await deposit(); const charge = { id: 'ch_fixture', amount: 2500, amount_refunded: 1000, currency: 'usd', livemode: false, payment_intent: 'pi_deposit', metadata: { bookingId: '9' } };
    await webhook('charge.refunded', charge); await webhook('charge.refunded', charge);
    expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({ paidMinor: 1500, refundSeen: true }); expect(f.receipts).toHaveLength(2);
  });
  it('a new full-payment attempt cannot charge the total again after a settled deposit', async () => {
    await deposit();
    await expect(applyScheduledBookingPayment(9, 'fully_paid', 'pi_extra', 'final_payment', legacyIntentEvidence(intent({ id: 'pi_extra', amount_received: 10000, latest_charge: null, metadata: { bookingId: '9', userId: '202' } })))).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({ paidMinor: 2500, remainingMinor: 7500 }); expect(f.booking.paymentStatus).toBe('deposit_paid');
  });
});

describe('actual router and checkout boundaries', () => {
  it('deposit confirmation verifies expanded actual charge and preserves fully paid history', async () => {
    await deposit(); await final(); f.booking.stripePaymentIntentId='pi_deposit';
    await expect(appRouter.createCaller(context()).booking.confirmDepositPayment({bookingId:9,paymentIntentId:'pi_deposit'})).resolves.toEqual({success:true});
    expect(f.intentRetrieve).toHaveBeenCalledWith('pi_deposit',{expand:['latest_charge']}); expect(f.booking.paymentStatus).toBe('fully_paid'); expect(f.email).not.toHaveBeenCalled();
  });
  it.each([null,{id:'ch_fixture',paid:true,status:'succeeded',payment_intent:'pi_deposit',amount:2500,amount_refunded:1000,currency:'usd'}])('does not confirm absent or refunded actual charge evidence',async latest_charge => {
    f.intentRetrieve.mockResolvedValue(intent({latest_charge})); await expect(appRouter.createCaller(context()).booking.confirmDepositPayment({bookingId:9,paymentIntentId:'pi_deposit'})).rejects.toMatchObject({code:'BAD_REQUEST'}); expect(f.booking.paymentStatus).toBe('unpaid');
  });
  it('retrieval response cannot substitute a different PI under the same booking metadata', async () => {
    f.intentRetrieve.mockResolvedValue(intent({ id: 'pi_wrong' }));
    await expect(appRouter.createCaller(context()).booking.confirmDepositPayment({ bookingId: 9, paymentIntentId: 'pi_deposit' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.receipts).toHaveLength(0); expect(f.booking.paymentStatus).toBe('unpaid');
  });
  it('actual owner is rechecked under the lock and profile-ID collisions fail',async()=>{
    f.booking.bookingSource='client_booking';f.booking.venueId=202;
    await expect(appRouter.createCaller(context(999)).booking.confirmDepositPayment({bookingId:9,paymentIntentId:'pi_deposit'})).rejects.toMatchObject({code:'FORBIDDEN'});
    expect(f.intentRetrieve).not.toHaveBeenCalled();
    await expect(appRouter.createCaller(context(999)).booking.createDepositPayment({ bookingId: 9, depositAmount: 25 })).rejects.toMatchObject({code:'FORBIDDEN'});
    expect(f.intent).not.toHaveBeenCalled();
  });
  it('explicit deposit matches in REST and tRPC with PI metadata',async()=>{
    f.booking.depositAmount='20.00'; expect((await rest()).statusCode).toBe(200);
    await appRouter.createCaller(context()).payment.createDepositCheckout({bookingId:9});
    for(const [params] of f.create.mock.calls){expect(params.line_items[0].price_data.unit_amount).toBe(2000);expect(params.payment_intent_data.metadata).toEqual(params.metadata);}
  });
  it('Connect routing retains PI metadata',async()=>{
    f.getDb.mockResolvedValue({select:()=>({from:(table:any)=>({where:()=>({limit:async()=>getTableName(table)==='bookings'?[{...f.booking}]:getTableName(table)==='artist_profiles'?[{id:500,userId:101}]:[{chargesEnabled:true,stripeAccountId:'acct_fixture'}]})})})});
    await rest(); expect(f.create.mock.calls[0][0].payment_intent_data).toMatchObject({metadata:{bookingId:'9',paymentType:'deposit'},transfer_data:{destination:'acct_fixture'}});
  });
  it('explicit zero remains zero and allows REST final rather than half-deposit creation',async()=>{
    f.booking.depositAmount='0.00';expect((await rest()).statusCode).toBe(400);
    await expect(appRouter.createCaller(context()).payment.createDepositCheckout({bookingId:9})).rejects.toMatchObject({code:'BAD_REQUEST'});
    expect((await rest('final')).statusCode).toBe(200);expect(f.create.mock.calls[0][0].line_items[0].price_data.unit_amount).toBe(10000);
  });
  it('fallback paid deposit gives identical REST and tRPC final balance without backfill',async()=>{
    f.booking.depositAmount=null;await deposit(5000);await rest('final');await appRouter.createCaller(context()).payment.createFullPaymentCheckout({bookingId:9});
    for(const [params]of f.create.mock.calls)expect(params.line_items[0].price_data.unit_amount).toBe(5000);expect(f.update).not.toHaveBeenCalled();expect(f.booking.depositAmount).toBeNull();
  });
  it('historical paid projection lacking actual receipt fails closed instead of overcharging',async()=>{
    f.booking.depositAmount=null;f.booking.paymentStatus='deposit_paid';expect((await rest('final')).statusCode).toBe(400);
    await expect(appRouter.createCaller(context()).payment.createFullPaymentCheckout({bookingId:9})).rejects.toMatchObject({code:'BAD_REQUEST'});expect(f.create).not.toHaveBeenCalled();
  });
  it('legacy verify retrieves exact supplied session, counts deposit once and never backfills signed terms',async()=>{
    f.booking.depositAmount=null;const i=intent({amount_received:5000,latest_charge:{...intent().latest_charge,amount:5000}});f.retrieve.mockResolvedValue(session({amount_total:5000,payment_intent:i}));
    expect(await appRouter.createCaller(context()).payment.verifyPayment({bookingId:9,sessionId:'cs_fixture'})).toMatchObject({status:'deposit_paid',updated:true});
    expect(f.retrieve).toHaveBeenCalledWith('cs_fixture',{expand:['payment_intent.latest_charge']});expect(f.list).not.toHaveBeenCalled();expect(f.update).not.toHaveBeenCalled();expect(f.booking.stripeDepositPaymentIntentId).toBe('pi_deposit');
  });
  it('artist-initiated legacy deposit binds metadata to the actual booker', async () => {
    await appRouter.createCaller(context(101, 'artist')).booking.createDepositPayment({ bookingId: 9, depositAmount: 25 });
    expect(f.intent.mock.calls[0][0]).toMatchObject({ amount: 2500, metadata: { userId: '202', paymentType: 'deposit' } });
  });
  it.each(['client_booking', 'client'])('REST owner branch blocks profile-ID collision for %s', async bookingSource => {
    Object.assign(f.booking, { bookingSource, venueId: 202 });
    expect((await rest('deposit', 999)).statusCode).toBe(403); expect(f.create).not.toHaveBeenCalled();
    expect((await rest('deposit', 202)).statusCode).toBe(200);
  });
  it('confirm and complete commands do not create, retrieve, refund or fabricate payment', async () => {
    f.booking.paymentStatus = 'unpaid'; f.booking.depositAmount = '0.00';
    await appRouter.createCaller(context(101, 'artist')).booking.updateStatus({ id: 9, status: 'confirmed' });
    f.booking.status = 'confirmed';
    await appRouter.createCaller(context(101, 'artist')).booking.updateStatus({ id: 9, status: 'completed' });
    expect(f.booking.paymentStatus).toBe('unpaid');
    for (const provider of [f.create, f.intent, f.intentRetrieve, f.retrieve, f.refund]) expect(provider).not.toHaveBeenCalled();
    expect(f.receipts).toHaveLength(0);
  });
  it.each(['amount', 'booking', 'payer', 'type'])('expanded Checkout rejects inconsistent PI %s', async changed => {
    const i = intent();
    if (changed === 'amount') { i.amount_received = 1000; i.latest_charge.amount = 1000; }
    if (changed === 'booking') i.metadata.bookingId = '88';
    if (changed === 'payer') i.metadata.userId = '999';
    if (changed === 'type') i.metadata = { bookingId: '9', userId: '202', paymentType: 'final' };
    expect(() => legacyCheckoutEvidence(session({ payment_intent: i }))).toThrow(/do not match/);
    expect(f.receipts).toHaveLength(0);
  });
  it('managed marker prevents every retained legacy provider entry point', async () => {
    f.managed = true;
    await expect(appRouter.createCaller(context()).booking.createDepositPayment({ bookingId: 9, depositAmount: 25 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(appRouter.createCaller(context()).booking.confirmDepositPayment({ bookingId: 9, paymentIntentId: 'pi_deposit' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(appRouter.createCaller(context()).payment.createDepositCheckout({ bookingId: 9 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(appRouter.createCaller(context()).payment.createFullPaymentCheckout({ bookingId: 9 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(appRouter.createCaller(context()).payment.requestRefund({ bookingId: 9 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect((await rest()).statusCode).toBe(500);
    for (const provider of [f.create, f.intent, f.intentRetrieve, f.refund]) expect(provider).not.toHaveBeenCalled();
  });
});

describe('actual Stripe webhook payment failures and typed successes',()=>{
  it.each([false,true])('failed extra attempt never regresses settled money (managed=%s)',async managed=>{
    f.managed=managed;f.booking.paymentStatus='deposit_paid';await webhook('payment_intent.payment_failed',intent({id:'pi_failed'}));
    expect(f.booking.paymentStatus).toBe('deposit_paid');expect(f.execute.mock.calls.some(([sql])=>sql.startsWith('UPDATE'))).toBe(false);expect(f.receipt).not.toHaveBeenCalled();
  });
  it('booking_deposit PI success stays deposit paid and Checkout replay persists actual PI',async()=>{
    expect((await webhook('payment_intent.succeeded',intent({latest_charge:null,metadata:{bookingId:'9',type:'booking_deposit'}}))).statusCode).toBe(200);
    await webhook('checkout.session.completed',session());expect(f.booking.paymentStatus).toBe('deposit_paid');expect(f.receipts).toHaveLength(1);expect(f.booking.stripeDepositPaymentIntentId).toBe('pi_deposit');
  });
  it('underpaid deposit and premature final never settle',async()=>{
    await webhook('payment_intent.succeeded',intent({amount_received:1000,latest_charge:null}));expect(f.booking.paymentStatus).toBe('unpaid');
    await webhook('payment_intent.succeeded',intent({id:'pi_final',amount_received:7500,latest_charge:null,metadata:{bookingId:'9',paymentType:'final_payment'}}));expect(f.booking.paymentStatus).toBe('unpaid');
  });
  it('managed success still dispatches through the canonical receipt adapter',async()=>{f.managed=true;await webhook('payment_intent.succeeded',intent({latest_charge:null,metadata:{bookingId:'9',userId:'202',bookingWorkflowVersionId:'24',bookingWorkflowHash:'a'.repeat(64),paymentType:'deposit'}}));expect(f.receipt).toHaveBeenCalledOnce();expect(f.receipts).toHaveLength(0);});
  it('signed event and object mode disagreement never settles legacy money', async () => {
    expect((await webhook('payment_intent.succeeded', intent({ livemode: true, latest_charge: null }))).statusCode).toBe(500);
    expect(f.receipts).toHaveLength(0); expect(f.booking.paymentStatus).toBe('unpaid');
  });
  it('malformed managed marker fails closed rather than falling back to legacy settlement', async () => {
    const execute = f.execute.getMockImplementation()!;
    f.execute.mockImplementation(async (sql, values) => sql.includes('FROM booking_workflows') ? [[{ bookingId: 9, policyVersion: 99, revision: 1 }], []] : execute(sql, values));
    expect((await webhook('payment_intent.succeeded', intent({ latest_charge: null }))).statusCode).toBe(500);
    expect(f.receipt).not.toHaveBeenCalled(); expect(f.receipts).toHaveLength(0);
  });
});

describe('actual cancellation retains truthful payment evidence',()=>{
  it('all provider failures cancel but preserve fully paid funds and notify review',async()=>{
    await deposit();await final();await cancelScheduledBooking(9,101,'artist');expect(f.booking.status).toBe('cancelled');expect(f.booking.paymentStatus).toBe('fully_paid');
    expect(f.refund).toHaveBeenCalledTimes(2);expect(f.execute.mock.calls.filter(([sql])=>sql.includes('INSERT INTO notifications'))).toHaveLength(2);
  });
  it('missing PI cannot claim no payment or successful refund',async()=>{
    f.booking.paymentStatus='fully_paid';delete f.booking.stripePaymentIntentId;
    const result=await cancelBooking(9,'artist',undefined,{booking:f.booking,connection:{execute:f.execute} as any});
    expect(result).toMatchObject({success:true,refundReviewRequired:true});expect(result.message).toContain('refund review');expect(result.refundAmount).toBeUndefined();expect(f.booking.paymentStatus).toBe('fully_paid');expect(f.refund).not.toHaveBeenCalled();
  });
  it('partial success reports actual refund amount, not full booking total',async()=>{
    await deposit();await final();f.refund.mockImplementation(async({payment_intent})=>{if(payment_intent==='pi_deposit')return refund(payment_intent);throw new Error('Fixture failure');});
    const result=await cancelBooking(9,'artist',undefined,{booking:f.booking,connection:{execute:f.execute} as any});
    expect(result).toMatchObject({refundAmount:25,refundReviewRequired:true});expect(f.booking.paymentStatus).toBe('fully_paid');expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({paidMinor:7500});
  });
  it('both verified successful refunds produce actual full refund evidence',async()=>{
    await deposit();await final();f.refund.mockImplementation(async({payment_intent})=>refund(payment_intent,payment_intent==='pi_deposit'?2500:7500));
    const result=await cancelBooking(9,'artist',undefined,{booking:f.booking,connection:{execute:f.execute} as any});
    expect(result).toMatchObject({refundAmount:100,refundReviewRequired:false});expect(f.booking.paymentStatus).toBe('refunded');
  });
  it('pending refund preserves money and never says refund issued',async()=>{
    await deposit();f.refund.mockResolvedValue(refund('pi_deposit',2500,{status:'pending'}));
    const result=await cancelBooking(9,'artist',undefined,{booking:f.booking,connection:{execute:f.execute} as any});
    expect(result.refundAmount).toBeUndefined();expect(result.message).not.toContain('issued');expect(f.booking.paymentStatus).toBe('deposit_paid');
  });
  it('venue keeps deposit and refunds only actual final payment',async()=>{
    await deposit();await final();f.refund.mockResolvedValue(refund('pi_final',7500));
    const result=await cancelBooking(9,'venue',undefined,{booking:f.booking,connection:{execute:f.execute} as any});
    expect(result.refundAmount).toBe(75);expect(f.refund).toHaveBeenCalledTimes(1);expect(f.booking.paymentStatus).toBe('fully_paid');expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({paidMinor:2500});
  });
  it.each([{ currency: 'eur' }, { livemode: true }, { payment_intent: 'pi_wrong' }, { id: 'cs_notrefund' }])('wrong provider refund evidence remains review (%j)', async extra => {
    await deposit(); f.refund.mockResolvedValue(refund('pi_deposit', 2500, extra));
    const result = await cancelBooking(9, 'artist', undefined, { booking: f.booking, connection: { execute: f.execute } as any });
    expect(result).toMatchObject({ refundReviewRequired: true }); expect(result.refundAmount).toBeUndefined(); expect(result.message).not.toContain('issued'); expect(f.booking.paymentStatus).toBe('deposit_paid');
  });
  it('replayed refund ID never adds the same refund twice', async () => {
    await deposit(); const connection = { execute: f.execute } as any;
    expect(await recordLegacyRefundResult(connection, f.booking, 'pi_deposit', refund('pi_deposit', 1000))).toMatchObject({ recorded: true, amountMinor: 1000 });
    expect(await recordLegacyRefundResult(connection, f.booking, 'pi_deposit', refund('pi_deposit', 1000))).toMatchObject({ recorded: true, amountMinor: 0 });
    expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({ paidMinor: 1500 });
  });
  it('real Stripe Refund shape without livemode uses the server client mode', async () => {
    await deposit(); const result = refund(); delete result.livemode;
    expect(await recordLegacyRefundResult({ execute: f.execute } as any, f.booking, 'pi_deposit', result)).toMatchObject({ verified: true, recorded: true });
    expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({ paidMinor: 0 });
  });
  it('requestRefund records only the refunded PI and cannot erase the retained deposit', async () => {
    await deposit(); await final(); f.refund.mockResolvedValue(refund('pi_final', 7500));
    expect(await appRouter.createCaller(context()).payment.requestRefund({ bookingId: 9 })).toMatchObject({ success: true, reviewRequired: true });
    expect(f.booking.paymentStatus).toBe('fully_paid'); expect(f.booking.status).toBe('cancelled'); expect(f.update).not.toHaveBeenCalled();
    expect(await getLegacyBookingAmounts(f.booking)).toMatchObject({ paidMinor: 2500 });
  });
  it('requestRefund pending result never claims success or cancels the booking', async () => {
    await deposit(); f.refund.mockResolvedValue(refund('pi_deposit', 2500, { status: 'pending' }));
    expect(await appRouter.createCaller(context()).payment.requestRefund({ bookingId: 9 })).toMatchObject({ success: false, reviewRequired: true });
    expect(f.booking.paymentStatus).toBe('deposit_paid'); expect(f.booking.status).toBe('pending');
  });
  it('SQL cancellation reason is a bound value, never query text', async () => {
    const reason = "'); UPDATE bookings SET paymentStatus='refunded'; --";
    await cancelBooking(9, 'artist', reason, { booking: f.booking, connection: { execute: f.execute } as any });
    const [sql, values] = f.execute.mock.calls.find(([sql]) => sql.startsWith('UPDATE bookings'))!;
    expect(sql).not.toContain(reason); expect(values).toContain(reason); expect(f.booking.paymentStatus).toBe('unpaid');
  });
});
