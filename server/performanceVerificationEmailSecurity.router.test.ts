import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRPCError } from '@trpc/server';

const f = vi.hoisted(() => ({
  reserve: vi.fn(), getDb: vi.fn(), getPool: vi.fn(), createBooking: vi.fn(),
  getArtistProfileByUserId: vi.fn(), getVenueProfileById: vi.fn(),
  getVenueProfileByUserId: vi.fn(), getUserById: vi.fn(), isDateBlockedForVenue: vi.fn(),
  performanceMail: vi.fn(), verificationMail: vi.fn(), notify: vi.fn(),
  issueVerification: vi.fn(), consumeVerification: vi.fn(), confirmationMail: vi.fn(),
  defaultRider: vi.fn(), pool: null as any,
}));

// Actual appRouter, role/auth middleware, input schemas, current-email proof,
// schedule validation/locks and performanceVerificationEmailBudget run unchanged.
// Only budget transport is simulated: real SQL cross-instance proof belongs to
// securityOperationBudget tests (issue 6), not this in-memory admission fixture.
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: f.reserve }));
vi.mock('./db', () => new Proxy({
  getDb: f.getDb, getPool: f.getPool, createBooking: f.createBooking,
  getArtistProfileByUserId: f.getArtistProfileByUserId,
  getVenueProfileById: f.getVenueProfileById,
  getVenueProfileByUserId: f.getVenueProfileByUserId,
  getUserById: f.getUserById, isDateBlockedForVenue: f.isDateBlockedForVenue,
  issueVenueEmailVerification: f.issueVerification, consumeVenueEmailVerification: f.consumeVerification,
}, { get(target, name) {
  if (name === 'then') return undefined;
  if (name in target) return target[name as keyof typeof target];
  return () => { throw new Error(`Unexpected DB fixture call: ${String(name)}`); };
} }));
vi.mock('./email', async original => ({
  ...await original<typeof import('./email')>(),
  sendPerformanceRequestEmail: f.performanceMail,
  sendVenueVerificationEmail: f.verificationMail,
  sendVenueVerificationConfirmationEmail: f.confirmationMail,
}));
vi.mock('./services/notificationService', async original => ({
  ...await original<typeof import('./services/notificationService')>(), notifyPerformanceRequest: f.notify,
}));
vi.mock('./services/riderTemplateService', async original => ({
  ...await original<typeof import('./services/riderTemplateService')>(), getDefaultRiderForArtist: f.defaultRider,
}));

import { appRouter } from './routers';
import { resetScheduleSchemaForTests } from './services/scheduleSchemaService';
import { reservePerformanceRequestEmailBudget, reserveVenueVerificationEmailBudget } from './services/performanceVerificationEmailBudget';
import { bookingErrorMessage } from '../client/src/lib/bookingSchedule';
import { authVerificationIpLimiter, authTokenAttemptLimiter } from './services/authLifecycleLimits';

class ScheduleSqlFixture {
  calls: Array<[string, any[]]> = [];
  conflict = false;
  async execute(sql: string, params: any[] = []): Promise<any> {
    this.calls.push([sql, params]);
    const q = sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('SHOW COLUMNS')) return [[
      ...['scheduleStartAt', 'scheduleEndAt', 'scheduleTimezone', 'scheduleAllDay', 'preparationMinutes', 'travelMinutes'].map(Field => ({ Field })),
    ], []];
    if (q.startsWith('CREATE TABLE') || q.startsWith('ALTER TABLE') || q.startsWith('SET ')) return [{}, []];
    if (q.startsWith('SELECT userId FROM artist_profiles')) return [[{ userId: 101 }], []];
    if (q.startsWith('SELECT userId FROM venue_profiles')) return [[{ userId: 901 }], []];
    if (q.startsWith('SELECT id FROM users')) return [params.map(id => ({ id })), []];
    if (q.includes('FROM schedule_appointments')) return [this.conflict ? [{ id: 1, startAt: Date.UTC(2027, 4, 12), endAt: Date.UTC(2027, 4, 13), timezone: 'UTC', date: '2027-05-12', allDay: true, preparationMinutes: 0, travelMinutes: 0 }] : [], []];
    if (/FROM bookings b |FROM ology_live_time_slots |FROM ology_live_bookings lb |FROM availability av |FROM venue_blocked_dates |FROM venue_recurring_blocks /.test(q)) return [[], []];
    throw new Error(`Unexpected fixture SQL: ${q}`);
  }
  async getConnection() { return this; }
  async beginTransaction() {}
  async commit() {}
  async rollback() {}
  release() {}
}

const request = { venueId: 41, eventName: 'Fixture show', eventDate: '2027-05-12', eventTime: '18:00', message: 'Ordinary performance request', proposedFee: 1250.5, paymentTermsType: 'flat_guarantee' as const };
function artist(id = 101, user: Record<string, unknown> = {}) {
  return appRouter.createCaller({ user: { id, role: 'artist', email: 'artist@example.invalid', emailVerified: true, ...user }, req: { headers: {}, ip: '192.0.2.1' }, res: {} } as any);
}
function venue(id = 201, user: Record<string, unknown> = {}) {
  return appRouter.createCaller({ user: { id, role: 'venue', email: 'venue@example.invalid', emailVerified: false, ...user }, req: { headers: {}, ip: '192.0.2.2' }, res: {} } as any);
}
let now: number;
let ledger: Map<string, { started: number; units: number; window: number }>;
function effectsAbsent() {
  expect(f.createBooking).not.toHaveBeenCalled();
  expect(f.performanceMail).not.toHaveBeenCalled();
  expect(f.verificationMail).not.toHaveBeenCalled();
  expect(f.notify).not.toHaveBeenCalled();
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  resetScheduleSchemaForTests();
  authVerificationIpLimiter.destroy(); authTokenAttemptLimiter.destroy();
  now = 1_800_000_000;
  ledger = new Map();
  f.reserve.mockImplementation(async (input: { operation: string; subjectId: string; limit: number; windowSeconds: number; units?: number }) => {
    const key = `${input.operation}|${input.subjectId}`;
    let row = ledger.get(key);
    if (!row || now >= row.started + input.windowSeconds) row = { started: now, units: 0, window: input.windowSeconds };
    const units = input.units ?? 1;
    if (row.units + units > input.limit) throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: `Usage limit reached. Please retry in ${row.started + input.windowSeconds - now} seconds.` });
    row.units += units;
    ledger.set(key, row);
  });
  f.pool = new ScheduleSqlFixture();
  f.getDb.mockResolvedValue({});
  f.getPool.mockImplementation(() => f.pool);
  f.getArtistProfileByUserId.mockImplementation(async id => ({ id: 61, userId: id, artistName: 'Fixture Artist' }));
  f.getVenueProfileById.mockImplementation(async id => ({ id, userId: 900 + id, organizationName: 'Fixture Venue' }));
  f.getVenueProfileByUserId.mockImplementation(async id => ({ id: 71, userId: id, organizationName: 'Fixture Venue', emailVerified: false, email: 'unrelated-profile-address@example.invalid' }));
  f.getUserById.mockImplementation(async id => ({ id, email: `owner${id}@example.invalid` }));
  f.isDateBlockedForVenue.mockResolvedValue({ blocked: false });
  f.defaultRider.mockResolvedValue({ id: 81 });
  f.createBooking.mockResolvedValue({ id: 912 });
  f.performanceMail.mockResolvedValue(true);
  f.verificationMail.mockResolvedValue(true);
  f.issueVerification.mockResolvedValue(`venue.${'a'.repeat(64)}.${'b'.repeat(64)}`);
  f.consumeVerification.mockResolvedValue(null); f.confirmationMail.mockResolvedValue(true);
  f.notify.mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('actual booking.requestToPerform admission', () => {
  it.each(['email', 'google', 'manus'])('rejects unverified %s accounts before persistence/budget/notifications/mail', async loginMethod => {
    await expect(artist(101, { emailVerified: false, loginMethod }).booking.requestToPerform(request)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.getArtistProfileByUserId).not.toHaveBeenCalled();
    expect(f.getPool).not.toHaveBeenCalled();
    expect(f.reserve).not.toHaveBeenCalled();
    effectsAbsent();
  });
  it('rejects unauthenticated and wrong-role callers before budget', async () => {
    const anonymous = appRouter.createCaller({ user: null, req: {}, res: {} } as any);
    await expect(anonymous.booking.requestToPerform(request)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(venue().booking.requestToPerform(request)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.reserve).not.toHaveBeenCalled(); effectsAbsent();
  });
  it('retains a legitimate booking, fee, default rider, schedule and persisted mail destination', async () => {
    expect(await artist().booking.requestToPerform(request)).toEqual({ success: true, bookingId: 912 });
    expect(f.createBooking).toHaveBeenCalledWith(expect.objectContaining({ artistId: 61, venueId: 41, eventDate: new Date(request.eventDate), eventTime: '18:00', eventDetails: 'Fixture show\n\nOrdinary performance request', totalFee: '1250.5', bookingSource: 'artist_request', status: 'pending', riderTemplateId: 81 }));
    expect(f.performanceMail).toHaveBeenCalledWith(expect.objectContaining({ venueEmail: 'owner941@example.invalid', venueName: 'Fixture Venue', eventName: request.eventName }));
    expect(f.notify).toHaveBeenCalledOnce();
    expect(f.reserve.mock.invocationCallOrder.at(-1)!).toBeLessThan(f.createBooking.mock.invocationCallOrder[0]);
    expect(f.pool.calls.some(([sql]: [string]) => sql.includes('FOR UPDATE'))).toBe(true);
  });
  it('preserves a precise timezone schedule instead of reducing it to a day-only request', async () => {
    const schedule = { date: request.eventDate, timezone: 'America/New_York', allDay: false, startTime: '18:00', endTime: '20:00', preparationMinutes: 30, travelMinutes: 20 };
    await artist().booking.requestToPerform({ ...request, schedule });
    expect(f.createBooking).toHaveBeenCalledWith(expect.objectContaining({ scheduleStartAt: expect.any(Number), scheduleEndAt: expect.any(Number), scheduleTimezone: schedule.timezone, scheduleAllDay: false, preparationMinutes: 30, travelMinutes: 20 }));
  });
  it('enforces account quota across parallel invocations and different targets', async () => {
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => artist().booking.requestToPerform({ ...request, venueId: i + 1 })));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(5);
    expect(results.filter(r => r.status === 'rejected').every(r => (r as PromiseRejectedResult).reason.code === 'TOO_MANY_REQUESTS')).toBe(true);
    expect(f.createBooking).toHaveBeenCalledTimes(5); expect(f.performanceMail).toHaveBeenCalledTimes(5);
  });
  it('enforces recipient cooldown across accounts and content/date changes before any further writes', async () => {
    await artist().booking.requestToPerform(request);
    await expect(artist(102).booking.requestToPerform({ ...request, eventName: 'Different content', eventDate: '2027-06-01' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.createBooking).toHaveBeenCalledOnce(); expect(f.performanceMail).toHaveBeenCalledOnce();
    now += 300;
    expect(await artist(102).booking.requestToPerform(request)).toEqual({ success: true, bookingId: 912 });
  });
  it('enforces a shared normalized mailbox cooldown across different owner IDs', async () => {
    f.getUserById.mockResolvedValue({ email: ' SAME@example.invalid ' });
    await artist().booking.requestToPerform(request);
    f.getUserById.mockResolvedValue({ email: 'same@example.invalid' });
    await expect(artist(102).booking.requestToPerform({ ...request, venueId: 42 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.createBooking).toHaveBeenCalledOnce();
    expect(JSON.stringify(f.reserve.mock.calls)).not.toMatch(/same@example/i);
  });
  it('fails closed on unavailable durable budget before schedule preparation or writes', async () => {
    f.reserve.mockRejectedValue(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Usage protection unavailable' }));
    await expect(artist().booking.requestToPerform(request)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(f.getPool).not.toHaveBeenCalled(); effectsAbsent();
  });
  it('retains blocked-date and schedule-conflict rejection with no writes/mail', async () => {
    f.isDateBlockedForVenue.mockResolvedValueOnce({ blocked: true, reason: 'private fixture block' });
    await expect(artist().booking.requestToPerform(request)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.reserve).not.toHaveBeenCalled();
    f.pool.conflict = true;
    await expect(artist().booking.requestToPerform(request)).rejects.toMatchObject({ code: 'CONFLICT' });
    effectsAbsent();
  });
  it('still bounds record/notification creation if the stored owner has no mailbox', async () => {
    f.getUserById.mockResolvedValue({ email: null });
    await artist().booking.requestToPerform(request);
    await expect(artist(102).booking.requestToPerform(request)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.createBooking).toHaveBeenCalledOnce(); expect(f.performanceMail).not.toHaveBeenCalled();
  });
  it('propagates the locked creator duplicate conflict before any notification or mail', async () => {
    f.createBooking.mockRejectedValueOnce(new TRPCError({ code: 'CONFLICT', message: 'A pending performance request already exists' }));
    await expect(artist().booking.requestToPerform(request)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.notify).not.toHaveBeenCalled(); expect(f.performanceMail).not.toHaveBeenCalled();
    expect(f.reserve).toHaveBeenCalled();
  });
});

describe('actual venue.sendVerificationEmail admission', () => {
  it.each([{ emailVerified: true }, { emailVerified: false, profileVerified: true }])('does not send/charge for an already verified identity: %j', async values => {
    if (values.profileVerified) f.getVenueProfileByUserId.mockResolvedValue({ id: 71, userId: 201, emailVerified: true });
    expect(await venue(201, values).venue.sendVerificationEmail()).toEqual({ success: true, message: 'Email is already verified' });
    expect(f.reserve).not.toHaveBeenCalled(); effectsAbsent();
  });
  it('sends an eligible bounded verification to the account, not an unproved profile address', async () => {
    expect(await venue().venue.sendVerificationEmail()).toEqual({ success: true, message: 'Verification email sent' });
    expect(f.verificationMail).toHaveBeenCalledWith(expect.objectContaining({ venueEmail: 'venue@example.invalid', venueName: 'Fixture Venue', verificationToken: expect.stringMatching(/^venue\.[a-f0-9]{64}\.[a-f0-9]{64}$/), verificationLink: expect.stringContaining('/verify-email?token=') }));
    expect(f.issueVerification).toHaveBeenCalledWith(201, 71, 'venue@example.invalid');
    expect(f.reserve.mock.invocationCallOrder.at(-1)!).toBeLessThan(f.issueVerification.mock.invocationCallOrder[0]);
    expect(f.issueVerification.mock.invocationCallOrder[0]).toBeLessThan(f.verificationMail.mock.invocationCallOrder[0]);
  });
  it('fails closed before sending if issuance persistence fails', async () => {
    f.issueVerification.mockRejectedValueOnce(new Error('fixture persistence unavailable'));
    await expect(venue().venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(f.verificationMail).not.toHaveBeenCalled();
  });
  it('rejects concurrent resends and permits one only after the cooldown', async () => {
    const results = await Promise.allSettled(Array.from({ length: 5 }, () => venue().venue.sendVerificationEmail()));
    expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(1);
    expect(f.verificationMail).toHaveBeenCalledOnce();
    now += 300;
    await expect(venue().venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    // All admissions (including ones later denied by another scope) spend the
    // earlier shared burst allowance. This is intentional conservative charging.
    now += 600;
    await venue().venue.sendVerificationEmail();
    expect(f.verificationMail).toHaveBeenCalledTimes(2);
  });
  it('retains cooldown when the account mailbox rotates', async () => {
    await venue().venue.sendVerificationEmail();
    await expect(venue(201, { email: 'different@example.invalid' }).venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.verificationMail).toHaveBeenCalledOnce();
  });
  it('shares recipient cooldown across accounts and the performance endpoint', async () => {
    f.getUserById.mockResolvedValue({ email: 'venue@example.invalid' });
    await artist().booking.requestToPerform(request);
    await expect(venue().venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.verificationMail).not.toHaveBeenCalled();
  });
  it('fails closed when quota storage is unavailable', async () => {
    f.reserve.mockRejectedValue(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Usage protection unavailable' }));
    await expect(venue().venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    effectsAbsent();
  });
  it('does not refund provider failure or permit an immediate retry', async () => {
    f.verificationMail.mockResolvedValue(false);
    await expect(venue().venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    await expect(venue().venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.verificationMail).toHaveBeenCalledOnce();
  });
  it.each([null, '', 'not an email'])('rejects a malformed account recipient %s without charge/send', async email => {
    await expect(venue(201, { email }).venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.reserve).not.toHaveBeenCalled(); effectsAbsent();
  });
  it('rejects missing profiles before admission', async () => {
    f.getVenueProfileByUserId.mockResolvedValue(null);
    await expect(venue().venue.sendVerificationEmail()).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.reserve).not.toHaveBeenCalled(); effectsAbsent();
  });
});

describe('actual public venue.verifyEmail completion', () => {
  const token = `venue.${'c'.repeat(64)}.${'d'.repeat(64)}`;
  it('denies invalid/expired/replayed capabilities without sending confirmation', async () => {
    await expect(venue().venue.verifyEmail({ token })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.confirmationMail).not.toHaveBeenCalled();
  });
  it('confirms only the consumed current mailbox snapshot without an account reread', async () => {
    f.consumeVerification.mockResolvedValueOnce({ profile: { id: 71, userId: 201, organizationName: 'Fixture Venue' }, email: 'proven@example.invalid' });
    const anonymous = appRouter.createCaller({ user: null, req: { ip: '192.0.2.77', headers: {} }, res: {} } as any);
    await expect(anonymous.venue.verifyEmail({ token })).resolves.toMatchObject({ success: true });
    expect(f.confirmationMail).toHaveBeenCalledWith({ venueEmail: 'proven@example.invalid', venueName: 'Fixture Venue' });
    expect(f.getUserById).not.toHaveBeenCalled();
    expect(f.consumeVerification.mock.invocationCallOrder[0]).toBeLessThan(f.confirmationMail.mock.invocationCallOrder[0]);
    await expect(anonymous.venue.verifyEmail({ token })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.confirmationMail).toHaveBeenCalledOnce();
  });
  it('preserves successful committed verification when confirmation transport fails', async () => {
    f.consumeVerification.mockResolvedValueOnce({ profile: { organizationName: 'Fixture Venue' }, email: 'proven@example.invalid' });
    f.confirmationMail.mockRejectedValueOnce(new Error('fixture provider failure'));
    await expect(venue().venue.verifyEmail({ token })).resolves.toMatchObject({ success: true });
  });
  it('limits repeated public redemption before the DB boundary', async () => {
    for (let i = 0; i < 6; i++) await expect(venue().venue.verifyEmail({ token })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(venue().venue.verifyEmail({ token })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.consumeVerification).toHaveBeenCalledTimes(6); expect(f.confirmationMail).not.toHaveBeenCalled();
  });
});

describe('actual email-operation policies with fixture budget transport', () => {
  it('bounds daily account allowance even after burst windows renew', async () => {
    for (let i = 0; i < 20; i++) {
      await reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: 900 + i });
      now += 900;
    }
    await expect(reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: 999 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
  it('bounds 30-day performance allowance even after burst/day windows have renewed', async () => {
    for (let i = 0; i < 50; i++) {
      await reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: 900 + i, recipientEmail: `venue${i}@example.invalid` });
      now += 900;
      if (i % 20 === 19) now += 86_400;
    }
    await expect(reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: 999, recipientEmail: 'last@example.invalid' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
  it('bounds verification to five per day and ten per first-admission 30-day window', async () => {
    const input = { actorUserId: 201, recipientEmail: 'venue@example.invalid' };
    for (let i = 0; i < 5; i++) { await reserveVenueVerificationEmailBudget(input); now += 900; }
    await expect(reserveVenueVerificationEmailBudget(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    now += 86_400;
    for (let i = 0; i < 5; i++) { await reserveVenueVerificationEmailBudget(input); now += 900; }
    now += 86_400;
    await expect(reserveVenueVerificationEmailBudget(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
  it('has a shared account quota across operation types, not separate bypass allowances', async () => {
    for (let i = 0; i < 5; i++) await reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: 900 + i });
    await expect(reserveVenueVerificationEmailBudget({ actorUserId: 101, recipientEmail: 'changed-role@example.invalid' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
  it('validates stored identities before any reservation and never persists raw recipient email keys', async () => {
    await expect(reservePerformanceRequestEmailBudget({ actorUserId: 0, recipientUserId: 901 })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    await expect(reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: NaN })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    await expect(reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: 901, recipientEmail: 'bad' })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(f.reserve).not.toHaveBeenCalled();
    await reserveVenueVerificationEmailBudget({ actorUserId: 201, recipientEmail: 'private@example.invalid' });
    expect(JSON.stringify(f.reserve.mock.calls)).not.toContain('private@example.invalid');
    expect(f.reserve).toHaveBeenCalledWith(expect.objectContaining({ subjectId: expect.stringMatching(/^mailbox:[a-f0-9]{64}$/) }));
  });
  it('preserves durable retry timing in the existing QuickBookingModal error helper', async () => {
    for (let i = 0; i < 5; i++) await reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: 900 + i });
    const error = await reservePerformanceRequestEmailBudget({ actorUserId: 101, recipientUserId: 999 }).catch(error => error);
    expect(error.code).toBe('TOO_MANY_REQUESTS');
    expect(bookingErrorMessage({ message: error.message, data: { code: error.code } })).toBe('Usage limit reached. Please retry in 900 seconds.');
  });
});
