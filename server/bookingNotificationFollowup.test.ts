import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getTableName } from 'drizzle-orm';
import { MySqlDialect } from 'drizzle-orm/mysql-core';

const f = vi.hoisted(() => ({
  getDb: vi.fn(), getBookingById: vi.fn(), getUserById: vi.fn(),
  getArtistProfileById: vi.fn(), getVenueProfileById: vi.fn(),
  getArtistProfileByUserId: vi.fn(), getVenueProfileByUserId: vi.fn(),
  requireCron: vi.fn(), managed: vi.fn(), commit: vi.fn(), apply: vi.fn(),
  verify: vi.fn(), stripeClient: vi.fn(), receipt: vi.fn(), refund: vi.fn(),
  mail: vi.fn(), settlement: vi.fn(), pdf: vi.fn(),
  queries: [] as any[], writes: [] as any[], rows: {} as Record<string, any[]>,
  expiring: [] as any[], expired: [] as any[],
}));
vi.mock('./db', () => new Proxy(f, { get(target, name) {
  if (name === 'then') return undefined;
  if (name in target) return target[name as keyof typeof target];
  return () => { throw new Error(`Unexpected fixture DB call: ${String(name)}`); };
} }));
vi.mock('./email', () => ({ sendEmail: f.mail, sendPaymentReceipt: f.receipt,
  sendRefundNotification: f.refund, sendSettlementReminderEmail: f.settlement }));
vi.mock('./services/cronAuth', () => ({ requireVerifiedCronTask: f.requireCron }));
vi.mock('./invoice-service', () => ({ generateInvoicePDF: f.pdf }));
vi.mock('./services/stripeWebhookMode', () => ({
  verifyStripeWebhookEvent: f.verify, getStripeClientForWebhookMode: f.stripeClient,
}));
vi.mock('./services/bookingWorkflowPaymentService', () => ({
  isManagedBookingPayment: f.managed, commitVerifiedBookingReceipt: f.commit,
  bookingReceiptFromPaymentIntent: (object: any) => ({ fixture: object.id }),
  bookingReceiptFromCheckout: (object: any) => ({ fixture: object.id }),
  bookingReceiptFromRefund: (object: any) => ({ fixture: object.id }),
}));
vi.mock('./services/bookingScheduleService', () => ({ applyScheduledBookingPayment: f.apply }));
vi.mock('./services/contentReleaseCommerceService', () => ({}));
vi.mock('./services/ologyLiveCheckoutService', () => ({}));
vi.mock('./services/fanClubMembershipService', () => ({}));
vi.mock('./services/billingWebhookInbox', () => ({}));
vi.mock('./services/subscriptionLifecycleService', () => ({}));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

import { autoCompleteBookingsHandler } from './handlers/autoCompleteBookings';
import { contractExpiryRemindersHandler } from './routes/scheduledContractReminders';
import invoiceRouter from './routes/invoiceDownload';
import { payoutRouter } from './routers/payout';
import { handleStripeWebhook } from './webhooks/stripe';

const sources = ['client', 'client_booking', 'venue_dashboard', null, undefined];
const isClient = (source: string | null | undefined) => source === 'client' || source === 'client_booking';
const booking = (source: string | null | undefined = 'client_booking') => ({
  id: 100, artistId: 9, venueId: 42, bookingSource: source,
  eventDate: new Date('2026-01-10T20:00:00Z'), eventDetails: 'Private fixture event',
  totalFee: '200.00', depositAmount: '50.00', status: 'confirmed', paymentStatus: 'fully_paid',
  paymentTermsType: 'door_split', doorSplitArtistPercent: 80, doorRevenue: '500.00',
  clientName: 'Submitted display only', clientEmail: 'submitted-contact@test.invalid',
  clientPhone: 'not-an-authority', venueName: 'Private location',
});
function response() {
  return { statusCode: 200, body: null as any, headers: {} as Record<string, unknown>,
    status(code: number) { this.statusCode = code; return this; },
    json(body: any) { this.body = body; return this; },
    send(body: any) { this.body = body; return this; },
    setHeader(key: string, value: unknown) { this.headers[key] = value; return this; },
  };
}
// Drizzle expressions are compiled, not replaced. Only the persistence transport is a fixture.
function database() {
  return {
    select: () => ({ from: (table: any) => ({ where: (predicate: any) => {
      const name = getTableName(table);
      const query = new MySqlDialect().sqlToQuery(predicate);
      f.queries.push({ table: name, ...query });
      let rows = f.rows[name] || [];
      if (name === 'venue_contracts') {
        rows = query.sql.includes(' > ') ? f.expiring : f.expired;
      } else if (!query.sql.includes(' or ')) {
        const equals = [...query.sql.matchAll(/`[^`]+`\.`([^`]+)` = \?/g)];
        rows = rows.filter(row => equals.every((match, index) => row[match[1]] === query.params[index]));
      }
      const result = Promise.resolve(rows);
      return Object.assign(result, { limit: async (limit: number) => rows.slice(0, limit), orderBy: async () => rows });
    } }) }),
    update: (table: any) => ({ set: (data: any) => ({ where: async (predicate: any) => {
      f.writes.push({ table: getTableName(table), data, ...new MySqlDialect().sqlToQuery(predicate) });
      return [{ affectedRows: 1 }];
    } }) }),
  };
}
async function invoice(userId: number | undefined) {
  const layer = (invoiceRouter as any).stack.find((entry: any) => entry.route?.path === '/:bookingId/download');
  const res = response();
  await layer.route.stack[0].handle({ userId, params: { bookingId: '100' }, headers: {} }, res, vi.fn());
  return res;
}
async function scheduled(handler: typeof autoCompleteBookingsHandler) {
  const res = response(); await handler({ headers: {} } as any, res as any); return res;
}
async function webhook(type = 'payment_intent.succeeded', patch: any = {}) {
  const object = type === 'payment_intent.succeeded'
    ? { id: 'pi_fixture', status: 'succeeded', amount_received: 5000, currency: 'usd', livemode: false,
      metadata: { bookingId: '100', paymentType: 'deposit', userId: '42', clientEmail: 'metadata-contact@test.invalid' }, latest_charge: null, ...patch }
    : { id: 'ch_fixture', payment_intent: 'pi_fixture', refunded: true, amount: 5000, amount_refunded: 5000,
      currency: 'usd', livemode: false, metadata: {}, ...patch };
  f.verify.mockReturnValue({ mode: 'test', event: { id: 'evt_fixture', type, data: { object } } });
  const res = response();
  await handleStripeWebhook({ headers: { 'stripe-signature': 'fixture-only' }, body: Buffer.from('fixture') } as any, res as any);
  return res;
}
function caller(id = 600, role = 'artist') {
  return payoutRouter.createCaller({ user: { id, role, name: 'Fixture', email: 'artist@test.invalid', emailVerified: true }, req: { headers: {} }, res: {} } as any);
}
function setBooking(source: string | null | undefined) {
  // Explicit assignment retains the absent/undefined legacy-source case.
  const row = { ...booking(), bookingSource: source };
  f.rows.bookings = [row]; f.getBookingById.mockResolvedValue(row); return row;
}
function expectedBooker(source: string | null | undefined) {
  return isClient(source) ? 'client@test.invalid' : 'venue-owner@test.invalid';
}
beforeEach(() => {
  vi.resetAllMocks(); f.queries.length = 0; f.writes.length = 0; f.expiring = []; f.expired = [];
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  f.rows = {
    users: [
      { id: 42, name: 'Actual client', email: 'client@test.invalid', role: 'user' },
      { id: 9, name: 'Collision artist ID account', email: 'wrong-artist@test.invalid', role: 'user' },
      { id: 500, name: 'Venue owner', email: 'venue-owner@test.invalid', role: 'venue' },
      { id: 600, name: 'Artist owner', email: 'artist@test.invalid', role: 'artist' },
      { id: 700, name: 'Unrelated', email: 'unrelated@test.invalid', role: 'user' },
      { id: 800, name: 'Admin', email: 'admin@test.invalid', role: 'admin' },
    ],
    artist_profiles: [{ id: 9, userId: 600, artistName: 'Actual artist' },
      { id: 91, userId: 9, artistName: 'Wrong colliding artist' }],
    venue_profiles: [{ id: 42, userId: 500, organizationName: 'Actual venue' },
      { id: 98, userId: 42, organizationName: 'Wrong client account venue' }],
    bookings: [booking()], ticket_orders: [], merch_orders: [],
  };
  f.getDb.mockResolvedValue(database()); f.getBookingById.mockResolvedValue(f.rows.bookings[0]);
  for (const [mock, table, key] of [
    [f.getUserById, 'users', 'id'], [f.getArtistProfileById, 'artist_profiles', 'id'],
    [f.getVenueProfileById, 'venue_profiles', 'id'], [f.getArtistProfileByUserId, 'artist_profiles', 'userId'],
    [f.getVenueProfileByUserId, 'venue_profiles', 'userId'],
  ] as const) mock.mockImplementation(async id => f.rows[table].find(row => row[key] === id) || null);
  f.requireCron.mockResolvedValue('verified-fixture-task'); f.managed.mockResolvedValue(false);
  f.apply.mockResolvedValue({ changed: true, reviewRequired: false });
  f.pdf.mockResolvedValue(Buffer.from('fixture-pdf'));
  // No provider transport exists: an accidental call fails instead of reaching Stripe.
  f.stripeClient.mockReturnValue(new Proxy({}, { get() { throw new Error('Unexpected provider transport'); } }));
});
afterEach(() => vi.restoreAllMocks());

describe('direct real legacy BOOKING webhook notification recipients', () => {
  it.each(sources)('payment receipt maps real booker and artist accounts for %s', async source => {
    setBooking(source);
    expect((await webhook()).statusCode).toBe(200);
    expect(f.receipt.mock.calls.map(call => call[0])).toEqual([expectedBooker(source), 'artist@test.invalid']);
    expect(f.receipt.mock.calls.every(call => call[2] === 'Actual artist')).toBe(true);
    if (isClient(source)) expect(f.getVenueProfileById).not.toHaveBeenCalled();
    expect(f.apply).toHaveBeenCalledWith(100, 'deposit_paid', 'pi_fixture', 'deposit', expect.objectContaining({ amountMinor: 5000, mode: 'test' }));
  });
  it.each(sources)('metadata-less legacy refund maps real booker and artist accounts for %s', async source => {
    setBooking(source);
    expect((await webhook('charge.refunded')).statusCode).toBe(200);
    expect(f.refund.mock.calls.map(call => call[0])).toEqual([expectedBooker(source), 'artist@test.invalid']);
    expect(f.refund.mock.calls.every(call => call[2] === 'Actual artist' && call[3] === 50)).toBe(true);
    if (isClient(source)) expect(f.getVenueProfileById).not.toHaveBeenCalled();
    expect(f.apply).toHaveBeenCalledTimes(1);
  });
  it.each([{ changed: false, reviewRequired: false }, { changed: true, reviewRequired: true }])('preserves receipt no-delivery gate %j', async applied => {
    f.apply.mockResolvedValue(applied); await webhook();
    expect(f.receipt).not.toHaveBeenCalled(); expect(f.getBookingById).not.toHaveBeenCalled();
  });
  it('managed payment returns through the original receipt workflow without legacy email', async () => {
    f.managed.mockResolvedValue(true); await webhook();
    expect(f.commit).toHaveBeenCalledOnce(); expect(f.apply).not.toHaveBeenCalled(); expect(f.receipt).not.toHaveBeenCalled();
  });
  it('preserves metadata-bound refund early return without introducing notification delivery', async () => {
    await webhook('charge.refunded', { metadata: { bookingId: '100' } });
    expect(f.apply).toHaveBeenCalledOnce(); expect(f.refund).not.toHaveBeenCalled();
  });
  it('missing signature still denies before verification, persistence and delivery', async () => {
    const res = response(); await handleStripeWebhook({ headers: {}, body: Buffer.from('fixture') } as any, res as any);
    expect(res.statusCode).toBe(400); expect(f.verify).not.toHaveBeenCalled(); expect(f.apply).not.toHaveBeenCalled(); expect(f.receipt).not.toHaveBeenCalled();
  });
  it.each(['payment_intent.succeeded', 'charge.refunded'])('missing client account cannot deliver %s to submitted contact or colliding venue', async type => {
    setBooking('client'); f.rows.users = f.rows.users.filter(row => row.id !== 42);
    await webhook(type);
    const calls = type === 'charge.refunded' ? f.refund.mock.calls : f.receipt.mock.calls;
    expect(calls.map(call => call[0])).toEqual(['artist@test.invalid']);
  });
  it.each(['payment_intent.succeeded', 'charge.refunded'])('missing venue profile cannot use same-number account or submitted contact for %s', async type => {
    setBooking(null); f.rows.venue_profiles = [];
    await webhook(type);
    const calls = type === 'charge.refunded' ? f.refund.mock.calls : f.receipt.mock.calls;
    expect(calls.map(call => call[0])).toEqual(['artist@test.invalid']);
  });
  it.each(['payment_intent.succeeded', 'charge.refunded'])('missing artist account does not substitute profile-number account for %s', async type => {
    f.rows.users = f.rows.users.filter(row => row.id !== 600);
    await webhook(type);
    const calls = type === 'charge.refunded' ? f.refund.mock.calls : f.receipt.mock.calls;
    expect(calls.map(call => call[0])).toEqual(['client@test.invalid']);
    expect(f.getUserById).not.toHaveBeenCalledWith(9);
  });
  it.each(sources)('missing real booker email never authorizes submitted contact delivery for %s', async source => {
    setBooking(source);
    f.rows.users.find(row => row.id === (isClient(source) ? 42 : 500)).email = '';
    await webhook();
    expect(f.receipt.mock.calls.map(call => call[0])).toEqual(['artist@test.invalid']);
  });
  it('invalid signature remains rejected before persistence and delivery', async () => {
    f.verify.mockImplementation(() => { throw new Error('Fixture invalid signature'); });
    const res = response();
    await handleStripeWebhook({ headers: { 'stripe-signature': 'fixture-invalid' }, body: Buffer.from('fixture') } as any, res as any);
    expect(res.statusCode).toBe(400); expect(f.getDb).not.toHaveBeenCalled();
    expect(f.apply).not.toHaveBeenCalled(); expect(f.receipt).not.toHaveBeenCalled();
  });
  it('managed metadata-bound refund retains workflow-only dispatch', async () => {
    f.managed.mockResolvedValue(true);
    await webhook('charge.refunded', { metadata: { bookingId: '100' } });
    expect(f.commit).toHaveBeenCalledOnce(); expect(f.apply).not.toHaveBeenCalled();
    expect(f.getDb).not.toHaveBeenCalled(); expect(f.refund).not.toHaveBeenCalled();
  });
});

describe('direct real scheduled booking settlement recipient mapping', () => {
  it.each(sources)('settlement resolves correct booker and artist display for %s', async source => {
    setBooking(source);
    const res = await scheduled(autoCompleteBookingsHandler);
    expect(res.statusCode).toBe(200); expect(res.body).toMatchObject({ completed: 1, settlementEmailsSent: 1 });
    expect(f.settlement).toHaveBeenCalledWith(expect.objectContaining({ venueEmail: expectedBooker(source), artistName: 'Actual artist', bookingId: 100, paymentTermsType: 'door_split' }));
    expect(f.writes).toHaveLength(1); expect(f.writes[0]).toMatchObject({ table: 'bookings', data: { status: 'completed' } });
    expect(f.writes[0].params).toEqual([100, 'confirmed']);
    if (isClient(source)) expect(f.getVenueProfileById).not.toHaveBeenCalled();
  });
  it('keeps managed completion bypass before writes and notification lookups', async () => {
    f.managed.mockResolvedValue(true); const res = await scheduled(autoCompleteBookingsHandler);
    expect(res.body.completed).toBe(0); expect(f.writes).toEqual([]); expect(f.settlement).not.toHaveBeenCalled();
  });
  it.each(['client', null])('no account/profile fallback or submitted-contact delivery for source %s', async source => {
    setBooking(source);
    if (isClient(source)) f.rows.users = f.rows.users.filter(row => row.id !== 42);
    else f.rows.venue_profiles = [];
    const res = await scheduled(autoCompleteBookingsHandler);
    expect(res.body).toMatchObject({ completed: 1, settlementEmailsSent: 0 }); expect(f.settlement).not.toHaveBeenCalled();
  });
  it('venue profile with missing owner account cannot deliver to a same-number account', async () => {
    setBooking(null); f.rows.users = f.rows.users.filter(row => row.id !== 500);
    const res = await scheduled(autoCompleteBookingsHandler);
    expect(res.body.settlementEmailsSent).toBe(0); expect(f.settlement).not.toHaveBeenCalled();
  });
  it('retains guarantee-vs-percentage reminder terms and amounts', async () => {
    Object.assign(f.rows.bookings[0], { paymentTermsType: 'guarantee_vs_percentage', guaranteeAmount: '175.00' });
    await scheduled(autoCompleteBookingsHandler);
    expect(f.settlement).toHaveBeenCalledWith(expect.objectContaining({ paymentTermsType: 'guarantee_vs_percentage', guaranteeAmount: '175.00' }));
  });
});

describe('direct real scheduled contract reminder and expiry recipients', () => {
  it.each(sources)('reminds actual artist account, expires to actual booker for %s', async source => {
    setBooking(source);
    f.expiring = [{ id: 1, bookingId: 100, title: 'Fixture agreement', expiresAt: new Date(Date.now() + 3600000) }];
    f.expired = [{ id: 2, bookingId: 100, title: 'Expired agreement', expiresAt: new Date(Date.now() - 3600000) }];
    const res = await scheduled(contractExpiryRemindersHandler);
    expect(res.body).toMatchObject({ reminders_sent: 1, contracts_expired: 1 });
    expect(f.mail.mock.calls.map(call => call[0].to)).toEqual(['artist@test.invalid', expectedBooker(source)]);
    expect(f.mail.mock.calls[0][0].html).toContain('Artist owner');
    expect(f.writes).toHaveLength(1); expect(f.writes[0]).toMatchObject({ table: 'venue_contracts', data: { status: 'declined' }, params: [2] });
    if (isClient(source)) expect(f.getVenueProfileById).not.toHaveBeenCalled();
  });
  it('does not send an artist reminder to the same-number account when profile is absent', async () => {
    f.rows.artist_profiles = [];
    f.expiring = [{ id: 1, bookingId: 100, title: 'Fixture', expiresAt: new Date(Date.now() + 3600000) }];
    await scheduled(contractExpiryRemindersHandler); expect(f.mail).not.toHaveBeenCalled();
  });
  it.each(['client', null])('expiry has no submitted-contact or cross-domain fallback for %s', async source => {
    setBooking(source);
    if (isClient(source)) f.rows.users = f.rows.users.filter(row => row.id !== 42);
    else f.rows.venue_profiles = [];
    f.expired = [{ id: 2, bookingId: 100, title: 'Fixture', expiresAt: new Date(Date.now() - 3600000) }];
    const res = await scheduled(contractExpiryRemindersHandler);
    expect(res.body.contracts_expired).toBe(1); expect(f.mail).not.toHaveBeenCalled();
  });
  it('missing actual artist account cannot substitute same-number account for reminder', async () => {
    f.rows.users = f.rows.users.filter(row => row.id !== 600);
    f.expiring = [{ id: 1, bookingId: 100, title: 'Fixture', expiresAt: new Date(Date.now() + 3600000) }];
    const res = await scheduled(contractExpiryRemindersHandler);
    expect(res.body.reminders_sent).toBe(0); expect(f.mail).not.toHaveBeenCalled();
  });
  it('venue expiry with missing owner account cannot substitute same-number account', async () => {
    setBooking(null); f.rows.users = f.rows.users.filter(row => row.id !== 500);
    f.expired = [{ id: 2, bookingId: 100, title: 'Fixture', expiresAt: new Date(Date.now() - 3600000) }];
    const res = await scheduled(contractExpiryRemindersHandler);
    expect(res.body.contracts_expired).toBe(1); expect(f.mail).not.toHaveBeenCalled();
  });
  it.each([autoCompleteBookingsHandler, contractExpiryRemindersHandler])('retains verified cron admission before any DB or mail edge', async handler => {
    f.requireCron.mockResolvedValue(null); await scheduled(handler);
    expect(f.getDb).not.toHaveBeenCalled(); expect(f.mail).not.toHaveBeenCalled(); expect(f.settlement).not.toHaveBeenCalled();
  });
});

describe('direct historical non-mounted invoice authorization and presentation', () => {
  it.each(['venue_dashboard', null, undefined])('denies colliding account ID for venue-profile source %s before PDF work', async source => {
    setBooking(source); const res = await invoice(42);
    expect(res.statusCode).toBe(403); expect(f.pdf).not.toHaveBeenCalled();
  });
  it.each(['client', 'client_booking'])('denies colliding venue profile owner for client source %s', async source => {
    setBooking(source); const res = await invoice(500);
    expect(res.statusCode).toBe(403); expect(f.pdf).not.toHaveBeenCalled();
  });
  it.each(sources)('permits actual booker with correct invoice account/profile display for %s', async source => {
    setBooking(source); const res = await invoice(isClient(source) ? 42 : 500);
    expect(res.statusCode).toBe(200); expect(res.headers['Content-Type']).toBe('application/pdf');
    expect(f.pdf).toHaveBeenCalledWith(expect.objectContaining({ artistName: 'Actual artist', artistEmail: 'artist@test.invalid',
      venueEmail: expectedBooker(source), venueName: isClient(source) ? 'Submitted display only' : 'Actual venue', amount: 200, depositAmount: 50 }));
    if (isClient(source)) expect(f.queries.filter(query => query.table === 'venue_profiles')).toEqual([]);
  });
  it.each(sources)('permits actual artist account for %s', async source => {
    setBooking(source); expect((await invoice(600)).statusCode).toBe(200); expect(f.pdf).toHaveBeenCalledOnce();
  });
  it('preserves explicit historical admin compatibility', async () => {
    expect((await invoice(800)).statusCode).toBe(200); expect(f.pdf).toHaveBeenCalledOnce();
  });
  it.each([9, 700])('denies unrelated/colliding artist-number user %s', async id => {
    expect((await invoice(id)).statusCode).toBe(403); expect(f.pdf).not.toHaveBeenCalled();
  });
  it('requires historical authenticated userId without adding a new auth or mount', async () => {
    expect((await invoice(undefined)).statusCode).toBe(401); expect(f.getDb).not.toHaveBeenCalled();
  });
  it('missing actual artist profile denies before invoice generation', async () => {
    f.rows.artist_profiles = [];
    expect((await invoice(600)).statusCode).toBe(403); expect(f.pdf).not.toHaveBeenCalled();
  });
  it('missing venue profile cannot turn its former owner into a party', async () => {
    setBooking(null); f.rows.venue_profiles = [];
    expect((await invoice(500)).statusCode).toBe(403); expect(f.pdf).not.toHaveBeenCalled();
  });
  it.each(['client', null])('admin invoice never substitutes submitted email for missing booker account (%s)', async source => {
    setBooking(source); f.rows.users = f.rows.users.filter(row => row.id !== (isClient(source) ? 42 : 500));
    expect((await invoice(800)).statusCode).toBe(200);
    expect(f.pdf).toHaveBeenCalledWith(expect.objectContaining({ venueEmail: '' }));
  });
});

describe('direct artist-scoped payout booking display, financial calculations unchanged', () => {
  it.each(sources)('resolves booker label in only the proper ID domain for %s', async source => {
    setBooking(source);
    const result = await caller().getEarningsBreakdown({ period: 'all' });
    expect(result.bookingEarnings).toHaveLength(1);
    expect(result.bookingEarnings[0]).toMatchObject({ venueName: isClient(source) ? 'Submitted display only' : 'Actual venue', grossAmount: 400, platformFee: 4, netAmount: 396 });
    expect(result.totals).toEqual({ gross: 400, platformFee: 4, net: 396, bookingCount: 1 });
    expect(f.queries.find(query => query.table === 'bookings').params).toEqual([9]);
    if (isClient(source)) expect(f.getVenueProfileById).not.toHaveBeenCalled();
  });
  it('uses actual client account name when submitted display is absent', async () => {
    const row = setBooking('client'); row.clientName = ''; row.venueName = '';
    const result = await caller().getEarningsBreakdown();
    expect(result.bookingEarnings[0].venueName).toBe('Actual client');
  });
  it('does not invent cross-domain display when venue profile is absent', async () => {
    setBooking(null); f.rows.venue_profiles = [];
    const result = await caller().getEarningsBreakdown(); expect(result.bookingEarnings[0].venueName).toBe('Venue #42');
  });
  it('does not retrieve bookings for an account lacking an artist profile', async () => {
    const result = await caller(700).getEarningsBreakdown();
    expect(result.bookingEarnings).toEqual([]); expect(f.queries).toEqual([]);
  });
  it('same-number artist profile/account collision does not broaden booking retrieval', async () => {
    const result = await caller(9).getEarningsBreakdown();
    expect(result.bookingEarnings).toEqual([]);
    expect(f.queries.find(query => query.table === 'bookings').params).toEqual([91]);
  });
  it('retains role denial before querying for a non-artist', async () => {
    await expect(caller(42, 'user').getEarningsBreakdown()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.getDb).not.toHaveBeenCalled();
  });
});
