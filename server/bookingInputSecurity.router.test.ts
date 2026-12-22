import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  pool: null as any, drizzle: null as any,
  getDb: vi.fn(), getPool: vi.fn(), createBooking: vi.fn(),
  getArtistProfileById: vi.fn(), getUserById: vi.fn(),
  getNotificationPreferences: vi.fn(), createNotification: vi.fn(),
  artistMail: vi.fn(), clientMail: vi.fn(),
}));

// The actual appRouter, booking procedure, schemas, verification policy, trusted
// IP resolver, quota module, RateLimiter and schedule services are NOT mocked.
// All calls that could touch persistence or a mail provider terminate at fixtures.
vi.mock('./db', () => new Proxy({
  getDb: f.getDb, getPool: f.getPool, createBooking: f.createBooking,
  getArtistProfileById: f.getArtistProfileById, getUserById: f.getUserById,
  getNotificationPreferences: f.getNotificationPreferences, createNotification: f.createNotification,
}, {
  get(target, name) {
    if (name === 'then') return undefined;
    if (name in target) return target[name as keyof typeof target];
    // Unused routes retain an explicit fail-closed persistence boundary.
    return () => { throw new Error(`Unexpected DB fixture call: ${String(name)}`); };
  },
}));
vi.mock('./email', async original => ({
  ...await original<typeof import('./email')>(),
  sendClientBookingNotificationToArtist: f.artistMail,
  sendClientBookingConfirmationEmail: f.clientMail,
}));

import { appRouter } from './routers';
import { resetScheduleSchemaForTests } from './services/scheduleSchemaService';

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
    if (q.startsWith('SELECT userId FROM artist_profiles')) return [[{ userId: 901 }], []];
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

const request = {
  artistId: 41, eventDate: '2027-05-12', eventTime: '18:00', eventType: 'other' as const,
  venueName: 'Agency Venue', venueAddress: '123 Fixture Street', eventDetails: 'A normal booking on behalf of a client.',
  totalFee: 1250.5, clientName: 'Agency Client', clientEmail: 'booker@example.invalid', clientPhone: '+1 555 0100',
};
function caller(id = 101, ip = '192.0.2.1', user: Record<string, unknown> = {}) {
  return appRouter.createCaller({
    user: { id, role: 'user', name: 'Fixture Agency', email: 'booker@example.invalid', emailVerified: true, loginMethod: 'email', ...user },
    req: { ip, headers: { 'x-forwarded-for': `198.51.100.${id}` }, socket: { remoteAddress: '203.0.113.1' } }, res: {},
  } as any);
}
let epoch = 0;
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000 + (++epoch) * 1_000_000);
  resetScheduleSchemaForTests();
  f.pool = new ScheduleSqlFixture();
  f.drizzle = { select: () => ({ from: () => ({ where: () => ({ limit: async () => [{ id: 61, artistId: 901, isDefault: true }] }) }) }) };
  f.getDb.mockResolvedValue(f.drizzle);
  f.getPool.mockImplementation(() => f.pool);
  f.getArtistProfileById.mockImplementation(async (id: number) => ({ id, userId: 901, artistName: 'Fixture Artist' }));
  f.getUserById.mockResolvedValue({ id: 901, email: 'artist@example.invalid' });
  f.createBooking.mockResolvedValue({ id: 912 });
  f.getNotificationPreferences.mockResolvedValue(null);
  f.createNotification.mockResolvedValue({ id: 1 });
  f.artistMail.mockResolvedValue(true);
  f.clientMail.mockResolvedValue(true);
});
afterEach(() => vi.restoreAllMocks());
function expectNoEffects() {
  expect(f.getDb).not.toHaveBeenCalled();
  expect(f.getPool).not.toHaveBeenCalled();
  expect(f.createBooking).not.toHaveBeenCalled();
  expect(f.artistMail).not.toHaveBeenCalled();
  expect(f.clientMail).not.toHaveBeenCalled();
}

describe('actual booking.clientCreate security boundary', () => {
  it.each(['email', 'google', 'manus'])('rejects unverified %s sessions before schema/DB/mutation/email', async loginMethod => {
    await expect(caller(101, '192.0.2.1', { emailVerified: false, loginMethod }).booking.clientCreate(request)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expectNoEffects();
  });

  it.each([undefined, null, false, 'true'])('does not accept missing/malformed verification %s', async emailVerified => {
    await expect(caller(101, '192.0.2.1', { emailVerified }).booking.clientCreate(request)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expectNoEffects();
  });

  it.each([null, '', 'not an email'])('requires a valid persisted account email: %s', async email => {
    await expect(caller(101, '192.0.2.1', { email }).booking.clientCreate(request)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expectNoEffects();
  });

  it('accepts a verified legitimate request and preserves contact, fee, rider and schedule fields', async () => {
    const schedule = { date: request.eventDate, timezone: 'America/New_York', allDay: false, startTime: '18:00', endTime: '20:00', preparationMinutes: 30, travelMinutes: 20 };
    const result = await caller(101, '192.0.2.1', { email: ' BOOKER@example.invalid ', loginMethod: 'google' }).booking.clientCreate({ ...request, clientEmail: ' BOOKER@example.invalid ', schedule });
    expect(result).toEqual({ success: true, bookingId: 912 });
    expect(f.createBooking).toHaveBeenCalledWith(expect.objectContaining({
      artistId: 41, venueId: 101, bookingSource: 'client_booking', status: 'pending',
      eventDate: new Date('2027-05-12'), eventTime: '18:00', eventType: 'other',
      venueName: request.venueName, venueAddress: request.venueAddress, eventDetails: request.eventDetails,
      clientName: request.clientName, clientEmail: 'booker@example.invalid', clientPhone: request.clientPhone,
      totalFee: '1250.5', riderTemplateId: 61, riderStatus: 'pending',
      scheduleTimezone: 'America/New_York', scheduleAllDay: false, preparationMinutes: 30, travelMinutes: 20,
    }));
    expect(f.createBooking.mock.calls[0][0].scheduleStartAt).toBeTypeOf('number');
    expect(f.pool.calls.some(([sql]: [string]) => sql.includes('FOR UPDATE'))).toBe(true);
    expect(f.artistMail).toHaveBeenCalledWith(expect.objectContaining({ clientEmail: 'booker@example.invalid', bookingId: 912, totalFee: 1250.5 }));
    expect(f.clientMail).toHaveBeenCalledWith(expect.objectContaining({ clientEmail: 'booker@example.invalid', bookingId: 912 }));
  });

  it('preserves book-on-behalf data and artist notification, but suppresses arbitrary claimed-recipient confirmation', async () => {
    const behalf = { ...request, clientName: 'Represented Client', clientEmail: 'unverified-third-party@example.invalid' };
    expect(await caller().booking.clientCreate(behalf)).toEqual({ success: true, bookingId: 912 });
    expect(f.createBooking).toHaveBeenCalledWith(expect.objectContaining({ clientName: behalf.clientName, clientEmail: behalf.clientEmail }));
    expect(f.artistMail).toHaveBeenCalledWith(expect.objectContaining({ clientName: behalf.clientName, clientEmail: behalf.clientEmail }));
    expect(f.clientMail).not.toHaveBeenCalled();
  });

  it('enforces the per-account quota across concurrent RPC calls with different IPs/artist targets', async () => {
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => caller(101, `192.0.2.${i}`).booking.clientCreate({ ...request, artistId: i + 1 })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(5);
    for (const result of results.filter(result => result.status === 'rejected')) expect((result as PromiseRejectedResult).reason.code).toBe('TOO_MANY_REQUESTS');
    expect(f.createBooking).toHaveBeenCalledTimes(5);
    expect(f.artistMail).toHaveBeenCalledTimes(5);
    expect(f.clientMail).toHaveBeenCalledTimes(5);
  });

  it('enforces trusted-IP quota across verified accounts and rotating forwarded headers', async () => {
    for (let i = 0; i < 15; i++) await caller(101 + i).booking.clientCreate({ ...request, artistId: i + 1, clientEmail: `third${i}@example.invalid` });
    const effects = f.getPool.mock.calls.length;
    await expect(caller(500).booking.clientCreate({ ...request, artistId: 99 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.getPool).toHaveBeenCalledTimes(effects);
    expect(f.createBooking).toHaveBeenCalledTimes(15);
    expect(f.artistMail).toHaveBeenCalledTimes(15);
  });

  it('limits artist recipient across accounts/IPs even when claimed client addresses rotate', async () => {
    for (let i = 0; i < 20; i++) await caller(101 + i, `192.0.2.${i}`).booking.clientCreate({ ...request, clientEmail: `third${i}@example.invalid` });
    const effects = f.getPool.mock.calls.length;
    await expect(caller(500, '192.0.2.99').booking.clientCreate(request)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.getPool).toHaveBeenCalledTimes(effects);
    expect(f.createBooking).toHaveBeenCalledTimes(20);
    expect(f.artistMail).toHaveBeenCalledTimes(20);
    expect(f.clientMail).not.toHaveBeenCalled();
  });

  it('independently limits a verified confirmation mailbox across accounts/IPs/artist targets', async () => {
    for (let i = 0; i < 20; i++) await caller(101 + i, `192.0.2.${i}`).booking.clientCreate({ ...request, artistId: i + 1 });
    const effects = f.getPool.mock.calls.length;
    await expect(caller(500, '192.0.2.99').booking.clientCreate({ ...request, artistId: 99 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.getPool).toHaveBeenCalledTimes(effects);
    expect(f.createBooking).toHaveBeenCalledTimes(20);
    expect(f.clientMail).toHaveBeenCalledTimes(20);
  });

  it('still rejects schedule conflicts before booking mutation and email', async () => {
    f.pool.conflict = true;
    await expect(caller().booking.clientCreate(request)).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(f.createBooking).not.toHaveBeenCalled();
    expect(f.artistMail).not.toHaveBeenCalled();
    expect(f.clientMail).not.toHaveBeenCalled();
  });
});
