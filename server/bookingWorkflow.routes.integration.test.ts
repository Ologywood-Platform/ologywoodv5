import { beforeEach, describe, expect, it, vi } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { bookings } from '../drizzle/schema';

const f = vi.hoisted(() => ({
  sql: null as any, drizzle: null as any, booking: null as any,
  venue: vi.fn(), artist: vi.fn(), getDb: vi.fn(), updateBooking: vi.fn(),
  create: vi.fn(), retrieve: vi.fn(), list: vi.fn(), intent: vi.fn(), refund: vi.fn(),
  provider: vi.fn(), key: vi.fn(), receipt: vi.fn(), verifyWebhook: vi.fn(),
  cron: vi.fn(), email: vi.fn(), locks: vi.fn(),
}));

// Keep module interfaces intact: only database/provider/service edges are replaced.
// Neither appRouter, bookingWorkflowRouter nor the Express/cron/webhook handlers is mocked.
vi.mock('./db', async (original) => ({
  ...await original<typeof import('./db')>(),
  getDb: f.getDb, getPool: () => f.sql,
  getBookingById: vi.fn(async () => ({ ...f.booking })),
  getVenueProfileByUserId: f.venue, getArtistProfileByUserId: f.artist,
  updateBooking: f.updateBooking,
}));
vi.mock('./stripe', async (original) => ({
  ...await original<typeof import('./stripe')>(),
  stripe: { checkout: { sessions: { create: f.create, retrieve: f.retrieve, list: f.list } },
    paymentIntents: { create: f.intent }, refunds: { create: f.refund } },
}));
vi.mock('./services/stripeWebhookMode', async (original) => ({
  ...await original<typeof import('./services/stripeWebhookMode')>(),
  getDefaultStripeApiKey: f.key, getStripeClientForWebhookMode: f.provider,
  verifyStripeWebhookEvent: f.verifyWebhook,
}));
vi.mock('./services/deferredStripe', () => ({
  deferredStripe: () => ({ checkout: { sessions: { create: f.create } } }),
}));
vi.mock('./services/bookingWorkflowSchemaService', async (original) => ({
  ...await original<typeof import('./services/bookingWorkflowSchemaService')>(),
  ensureBookingWorkflowSchema: vi.fn(async () => {}),
}));
vi.mock('./services/scheduleService', async (original) => ({
  ...await original<typeof import('./services/scheduleService')>(), withScheduleLock: f.locks,
}));
vi.mock('./services/bookingWorkflowPaymentService', async (original) => ({
  ...await original<typeof import('./services/bookingWorkflowPaymentService')>(),
  commitVerifiedBookingReceipt: f.receipt,
}));
vi.mock('./services/bookingAgreementNilCaptureService', async (original) => ({
  ...await original<typeof import('./services/bookingAgreementNilCaptureService')>(),
  captureBookingNilMetadataOnConnection: vi.fn(async () => ({})),
}));
vi.mock('./services/cronAuth', async (original) => ({
  ...await original<typeof import('./services/cronAuth')>(), requireVerifiedCronTask: f.cron,
}));
vi.mock('./email', async (original) => ({
  ...await original<typeof import('./email')>(), sendSettlementReminderEmail: f.email,
}));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

import { appRouter } from './routers';
import { bookingWorkflowRouter } from './routers/bookingWorkflow';
import bookingCheckoutRouter from './routes/bookingCheckout';
import { autoCompleteBookingsHandler } from './handlers/autoCompleteBookings';
import { handleStripeWebhook } from './webhooks/stripe';
import { enrollNewBookingOnConnection } from './services/bookingWorkflowService';

class SqlFixture {
  workflow: any = null;
  versions: any[] = [];
  consents: any[] = [];
  calls: Array<[string, any[]]> = [];
  async getConnection() { return this; }
  release() {}
  async execute(sql: string, values: any[] = []): Promise<any> {
    this.calls.push([sql, values]);
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SET ')) return [{}, []];
    if (q.includes('JOIN artist_profiles')) return [[{ userId: 101 }], []];
    if (q.includes('FROM stripe_connect_accounts')) return [[], []];
    if (q.includes('FROM artist_profiles')) return [[{ id: 500, userId: 101, artistName: 'Fixture artist' }], []];
    if (q.includes('FROM venue_profiles')) return [[{ id: 800, userId: 202, organizationName: 'Fixture venue' }], []];
    if (q.includes('FROM users')) return [[{ id: Number(values[0]), name: Number(values[0]) === 101 ? 'Artist' : 'Booker', email: 'fixture@test.invalid' }], []];
    if (q.includes('FROM bookings WHERE id=')) return [[{ ...f.booking }], []];
    if (q.includes('FROM booking_workflows')) return [this.workflow && Number(values[0]) === f.booking.id ? [{ ...this.workflow }] : [], []];
    if (q.startsWith('INSERT INTO booking_workflows')) {
      this.workflow = { id: 1, bookingId: values[0], policyVersion: 1, revision: 3, artistUserId: values[1], bookerUserId: values[2], candidateVersionId: null, effectiveVersionId: null };
      return [{ insertId: 1 }, []];
    }
    if (q.startsWith('INSERT INTO booking_agreement_versions')) {
      const keys = ['bookingId', 'versionNumber', 'parentVersionId', 'createdByUserId', 'requestId', 'changeReason', 'packageJson', 'packageHash', 'unsignedHtml', 'htmlSha256'];
      this.versions.push({ id: 24, ...Object.fromEntries(keys.map((k, i) => [k, values[i]])) });
      return [{ insertId: 24 }, []];
    }
    if (q.startsWith('UPDATE booking_workflows SET candidateVersionId=')) {
      this.workflow.candidateVersionId = values[0]; return [{ affectedRows: 1 }, []];
    }
    if (q.includes('FROM booking_agreement_versions')) return [this.versions.map(v => ({ ...v })), []];
    if (q.includes('FROM booking_agreement_consents')) return [this.consents.map(c => ({ ...c })), []];
    if (q.includes('FROM booking_payment_receipts') || q.includes('FROM booking_rider_document_links') || q.includes('FROM venue_contracts')) return [[], []];
    throw new Error(`Unmocked fixture SQL: ${q}`);
  }
}

function context(id = 202, role = 'client') {
  return { user: { id, role, email: 'fixture@test.invalid', name: 'Fixture booker' },
    req: { ip: '127.0.0.1', headers: { origin: 'https://attacker.invalid' } }, res: {} } as any;
}
function command(extra: Record<string, any> = {}) {
  return { bookingId: 9, expectedRevision: f.sql.workflow.revision, versionId: 24,
    expectedHash: f.sql.versions[0].packageHash, requestId: 'fixture-route-request', ...extra };
}
function session(extra: Record<string, any> = {}) {
  return { id: 'cs_test_exact_fixture', mode: 'payment', payment_status: 'paid', livemode: false,
    amount_total: 2500, currency: 'usd', payment_intent: 'pi_fixture123',
    metadata: { bookingId: '9', userId: '202', bookingWorkflowVersionId: '24',
      bookingWorkflowHash: f.sql.versions[0].packageHash, paymentType: 'deposit' }, ...extra };
}
function response() {
  return { statusCode: 200, body: undefined as any,
    status(code: number) { this.statusCode = code; return this; },
    json(body: any) { this.body = body; return this; },
    send(body: any) { this.body = body; return this; } };
}
async function expressRoute(method: string, path: string, req: any) {
  const layer = (bookingCheckoutRouter as any).stack.find((l: any) => l.route?.path === path && l.route.methods[method]);
  if (!layer) throw new Error(`Missing actual route: ${method} ${path}`);
  const res = response();
  await layer.route.stack[0].handle({ headers: {}, ...req }, res, vi.fn());
  return res;
}

beforeEach(async () => {
  vi.clearAllMocks();
  f.booking = { id: 9, artistId: 500, venueId: 202, bookingSource: 'client_booking',
    eventDate: '2026-12-01', eventDetails: 'Fixture concert', status: 'pending', paymentStatus: 'unpaid',
    totalFee: '100.00', depositAmount: '25.00', guaranteeAmount: null, doorSplitArtistPercent: null,
    paymentTermsType: 'flat_guarantee', riderTemplateId: null,
    scheduleStartAt: 1796083200000, scheduleEndAt: 1796086800000, scheduleTimezone: 'UTC',
    scheduleAllDay: false, preparationMinutes: 0, travelMinutes: 0, stripePaymentIntentId: 'pi_fixture123' };
  f.sql = new SqlFixture();
  f.drizzle = { select: vi.fn(() => ({ from: () => ({ where: () => ({ limit: async () => [{ ...f.booking }] }) }) })) };
  f.getDb.mockImplementation(async () => f.drizzle);
  f.venue.mockImplementation(async (id: number) => id === 202 ? { id: 800, userId: 202 } : id === 999 ? { id: 202, userId: 999 } : undefined);
  f.artist.mockResolvedValue(undefined);
  f.locks.mockImplementation(async (_owners: number[], work: any) => work(f.sql));
  f.key.mockReturnValue('sk_test_fixture_not_a_credential');
  f.provider.mockReturnValue({ checkout: { sessions: { create: f.create, retrieve: f.retrieve, list: f.list } } });
  f.create.mockResolvedValue({ id: 'cs_test_created_fixture', url: 'https://checkout.invalid/fixture' });
  f.receipt.mockResolvedValue({ managed: true, paymentStatus: 'deposit_paid', reviewRequired: false });
  f.cron.mockResolvedValue('fixture-cron-task');
  await enrollNewBookingOnConnection(f.sql, f.booking);
  const hash = f.sql.versions[0].packageHash;
  f.sql.consents = ['artist', 'booker'].flatMap((party, i) => ['approval', 'signature'].map((kind, j) => ({
    id: i * 2 + j + 1, party, kind, actorUserId: party === 'artist' ? 101 : 202,
    packageHash: hash, signerName: party, signatureType: 'typed', signatureEncrypted: 'enc:v1:fixture',
  })));
  f.sql.calls = [];
});

describe('actual appRouter booking and managed payment boundaries', () => {
  it('denies a venue-profile ID collision but admits the actual client user', async () => {
    await expect(appRouter.createCaller(context(999, 'venue')).booking.getById({ id: 9 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(appRouter.createCaller(context()).booking.getById({ id: 9 })).resolves.toMatchObject({ id: 9, bookingRole: 'venue' });
  });

  it('retrieves exactly the supplied managed session and never scans the global ten sessions', async () => {
    f.retrieve.mockResolvedValue(session());
    await expect(appRouter.createCaller(context()).payment.verifyPayment({ bookingId: 9, sessionId: 'cs_test_exact_fixture' })).resolves.toEqual({ status: 'deposit_paid', updated: true, reviewRequired: false });
    expect(f.retrieve).toHaveBeenCalledTimes(1);
    expect(f.retrieve).toHaveBeenCalledWith('cs_test_exact_fixture');
    expect(f.list).not.toHaveBeenCalled();
    expect(f.receipt).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'cs_test_exact_fixture', providerPaymentId: 'pi_fixture123', bookingId: 9, payerUserId: 202, versionId: 24 }));
  });

  it('returns canonical workflow payment state without provider access when session is missing', async () => {
    f.booking.paymentStatus = 'fully_paid'; // Stale legacy projection is not canonical money.
    await expect(appRouter.createCaller(context()).payment.verifyPayment({ bookingId: 9 })).resolves.toEqual({ status: 'unpaid', updated: false, reviewRequired: false });
    expect(f.provider).not.toHaveBeenCalled(); expect(f.retrieve).not.toHaveBeenCalled();
    expect(f.list).not.toHaveBeenCalled(); expect(f.receipt).not.toHaveBeenCalled();
  });

  it('rejects an arbitrary admin through the real workflow owner guard before provider retrieval', async () => {
    await expect(appRouter.createCaller(context(777, 'admin')).payment.verifyPayment({ bookingId: 9, sessionId: 'cs_test_exact_fixture' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.provider).not.toHaveBeenCalled(); expect(f.retrieve).not.toHaveBeenCalled(); expect(f.receipt).not.toHaveBeenCalled();
  });

  it('does not commit a retrieved checkout belonging to another booking', async () => {
    f.retrieve.mockResolvedValue(session({ metadata: { bookingId: '10' } }));
    await expect(appRouter.createCaller(context()).payment.verifyPayment({ bookingId: 9, sessionId: 'cs_test_exact_fixture' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.receipt).not.toHaveBeenCalled(); expect(f.list).not.toHaveBeenCalled();
  });

  it.each(['createDepositPayment', 'createDepositCheckout', 'createFullPaymentCheckout', 'requestRefund'] as const)('blocks managed legacy %s before any provider write', async (name) => {
    f.booking.bookingSource = 'venue_dashboard'; f.booking.venueId = 800;
    const caller = appRouter.createCaller(context(202, 'venue'));
    const result = name === 'createDepositPayment'
      ? caller.booking.createDepositPayment({ bookingId: 9, depositAmount: 25 })
      : name === 'requestRefund' ? caller.payment.requestRefund({ bookingId: 9, reason: 'fixture' })
      : caller.payment[name]({ bookingId: 9 });
    await expect(result).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('shared booking checklist') });
    expect(f.create).not.toHaveBeenCalled(); expect(f.intent).not.toHaveBeenCalled();
    expect(f.refund).not.toHaveBeenCalled(); expect(f.provider).not.toHaveBeenCalled(); expect(f.updateBooking).not.toHaveBeenCalled();
  });
});

describe('actual protected bookingWorkflowRouter checkout and signing inputs', () => {
  it('admits the real client-role booker and carries the exact version/CAS into a version-bound provider checkout', async () => {
    const input = command({ paymentType: 'deposit' });
    await expect(bookingWorkflowRouter.createCaller(context()).createCheckout(input)).resolves.toMatchObject({ sessionId: 'cs_test_created_fixture' });
    expect(f.create).toHaveBeenCalledTimes(1);
    const [params, options] = f.create.mock.calls[0];
    expect(params.metadata).toMatchObject({ bookingId: '9', userId: '202', bookingWorkflowVersionId: '24', bookingWorkflowHash: input.expectedHash });
    expect(params.line_items[0].price_data.unit_amount).toBe(2500);
    expect(options.idempotencyKey).toContain(input.requestId);
  });

  it('rejects stale CAS, extra fields and unauthenticated checkout before any provider call', async () => {
    const caller = bookingWorkflowRouter.createCaller(context());
    await expect(caller.createCheckout(command({ paymentType: 'deposit', injectedAmount: 1 }) as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(bookingWorkflowRouter.createCaller({ ...context(), user: null }).createCheckout(command({ paymentType: 'deposit' }))).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller.createCheckout(command({ paymentType: 'deposit', expectedRevision: 2 }))).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.create).not.toHaveBeenCalled(); expect(f.provider).not.toHaveBeenCalled();
  });

  it('rejects missing signing authority consent at the actual router schema boundary', async () => {
    await expect(bookingWorkflowRouter.createCaller(context()).signPackage({ ...command(), signatureType: 'typed', signatureData: 'Booker', signerName: 'Booker', explicitTermsConsent: true } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.locks).not.toHaveBeenCalled();
    expect(f.sql.calls).toEqual([]);
  });
});

describe('actual legacy Express checkout and scheduled completion handlers', () => {
  it('denies unrelated profile collision and blocks real client managed checkout before provider creation', async () => {
    const outsider = await expressRoute('post', '/api/booking-checkout', { body: { bookingId: 9, paymentType: 'deposit' }, user: { id: 999 } });
    expect(outsider.statusCode).toBe(403);
    const owner = await expressRoute('post', '/api/booking-checkout', { body: { bookingId: 9, paymentType: 'deposit' }, user: { id: 202 } });
    // The legacy handler currently maps service TRPC errors to 500; the invariant
    // here is rejection before unversioned provider creation, not its error shape.
    expect(owner.statusCode).toBeGreaterThanOrEqual(400);
    expect(owner.statusCode).toBeLessThan(600);
    expect(f.create).not.toHaveBeenCalled(); expect(f.key).not.toHaveBeenCalled();
  });

  it('skips managed bookings and applies a confirmed-only CAS to legacy completion', async () => {
    const managed = { ...f.booking, status: 'confirmed' };
    const legacy = { ...f.booking, id: 10, status: 'confirmed' };
    const cancelled = { ...f.booking, id: 11, status: 'cancelled' }; // Cancelled after the select snapshot.
    const set = vi.fn(); const updateWhere = vi.fn();
    const persisted = [managed, legacy, cancelled].map(b => ({ ...b }));
    f.drizzle = {
      select: vi.fn(() => ({ from: () => ({ where: async () => [managed, legacy, { ...cancelled, status: 'confirmed' }] }) })),
      update: vi.fn((table: any) => { expect(table).toBe(bookings); return { set: (patch: any) => {
        set(patch); return { where: async (predicate: any) => {
          const compiled = new MySqlDialect().sqlToQuery(predicate);
          updateWhere(compiled);
          const [id, expectedStatus] = compiled.params;
          const row = persisted.find(b => b.id === id);
          if (expectedStatus !== 'confirmed') throw new Error('Missing confirmed-state CAS');
          if (row?.status === expectedStatus) { Object.assign(row, patch); return [{ affectedRows: 1 }]; }
          return [{ affectedRows: 0 }];
        } };
      } }; }),
    };
    const res = response();
    await autoCompleteBookingsHandler({ headers: {} } as any, res as any);
    expect(res.statusCode).toBe(200);
    expect(f.drizzle.update).toHaveBeenCalledTimes(2);
    expect(updateWhere.mock.calls.map(([q]) => q.params)).toEqual([[10, 'confirmed'], [11, 'confirmed']]);
    expect(persisted.map(b => b.status)).toEqual(['confirmed', 'completed', 'cancelled']);
    expect(set).toHaveBeenCalledWith(expect.objectContaining({ status: 'completed' }));
    expect(f.email).not.toHaveBeenCalled();
  });
});

describe('actual raw Stripe webhook retry boundary', () => {
  it('returns retryable 500 on receipt outage and acknowledges 200 only after restored persistence', async () => {
    const checkout = session();
    f.verifyWebhook.mockReturnValue({ mode: 'test', event: { id: 'evt_fixture_retry', type: 'checkout.session.completed', data: { object: checkout } } });
    f.receipt.mockRejectedValueOnce(new Error('fixture receipt persistence unavailable'));
    const req = { headers: { 'stripe-signature': 'fixture-verified-at-provider-edge' }, body: Buffer.from(JSON.stringify(checkout)) };
    const failed = response();
    await handleStripeWebhook(req as any, failed as any);
    expect(failed.statusCode).toBe(500);
    expect(failed.body).toEqual({ error: 'Webhook processing failed' });
    const retried = response();
    await handleStripeWebhook(req as any, retried as any);
    expect(retried.statusCode).toBe(200); expect(retried.body).toEqual({ received: true });
    expect(f.verifyWebhook).toHaveBeenCalledWith(req.body, req.headers['stripe-signature']);
    expect(f.receipt).toHaveBeenCalledTimes(2);
    expect(f.receipt).toHaveBeenLastCalledWith(expect.objectContaining({ providerPaymentId: 'pi_fixture123', bookingId: 9, amountMinor: 2500, mode: 'test' }));
  });
});
