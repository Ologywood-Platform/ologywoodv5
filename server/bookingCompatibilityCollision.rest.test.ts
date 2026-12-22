import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { PDFDocument } from 'pdf-lib';
const f = vi.hoisted(() => ({
  authenticateRequest: vi.fn(), getBookingById: vi.fn(), getArtistProfileByUserId: vi.fn(),
  getVenueProfileByUserId: vi.fn(), getArtistProfileById: vi.fn(), getVenueProfileById: vi.fn(),
  getContractByBookingId: vi.fn(), getSignaturesByContractId: vi.fn(), getUserById: vi.fn(), getDb: vi.fn(),
  getRiderTemplate: vi.fn(), ensureSchema: vi.fn(), predicates: [] as any[],
}));
vi.mock('./db', () => new Proxy(f, { get(target, name) {
  if (name === 'then') return undefined;
  if (name in target) return target[name as keyof typeof target];
  return () => { throw new Error(`Unexpected fixture persistence: ${String(name)}`); };
} }));
vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: f.authenticateRequest } }));
vi.mock('./services/riderTemplateService', () => ({ getRiderTemplate: f.getRiderTemplate }));
vi.mock('./services/scheduleSchemaService', () => ({ ensureScheduleSchema: f.ensureSchema }));
import contractPdfRouter from './routes/contractPdf';
let calendar: typeof import('./routes/calendarFeed');
beforeAll(async () => {
  vi.stubEnv('JWT_SECRET', 'fictional-calendar-functional-test-only');
  calendar = await import('./routes/calendarFeed');
});
afterAll(() => vi.unstubAllEnvs());
const booking = (bookingSource: string | null = 'client_booking') => ({
  id: 100, artistId: 9, venueId: 42, bookingSource, riderTemplateId: 70,
  eventDate: new Date('2027-01-10Z'), eventDetails: 'Private fixture event', totalFee: '200.00',
  clientName: 'Actual client', venueName: 'Client location', status: 'confirmed', createdAt: new Date('2026-12-22Z'),
});
function response() {
  const res: any = { statusCode: 200, body: null, headers: {},
    status(code: number) { this.statusCode = code; return this; },
    json(body: any) { this.body = body; return this; }, send(body: any) { this.body = body; return this; },
    setHeader(key: string, value: string) { this.headers[key] = value; return this; },
  };
  return res;
}
async function invoke(router: any, path: string, req: any) {
  const layer = router.stack.find((entry: any) => entry.route?.path === path);
  const res = response();
  await layer.route.stack[0].handle({ headers: {}, ...req }, res, vi.fn());
  return res;
}
beforeEach(() => {
  vi.resetAllMocks(); f.predicates.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  f.authenticateRequest.mockResolvedValue({ id: 500 });
  f.getBookingById.mockResolvedValue(booking());
  f.getArtistProfileByUserId.mockImplementation(async id => id === 600 ? { id: 9, userId: id } : null);
  f.getVenueProfileByUserId.mockImplementation(async id => id === 500 ? { id: 42, userId: id } : null);
  f.getArtistProfileById.mockResolvedValue({ id: 9, userId: 600, artistName: 'Actual artist' });
  f.getVenueProfileById.mockResolvedValue({ id: 42, userId: 500, organizationName: 'Unrelated venue' });
  f.getUserById.mockImplementation(async id => ({ id, name: `User ${id}`, email: `user${id}@test.invalid` }));
  f.getContractByBookingId.mockResolvedValue(null);
  f.getSignaturesByContractId.mockResolvedValue([]);
  f.getRiderTemplate.mockResolvedValue({ templateName: 'Fixture rider', templateData: {} });
});
afterEach(() => vi.restoreAllMocks());
describe('actual compatibility booking PDF handler, direct invocation only', () => {
  it.each(['client', 'client_booking'])('denies colliding venue %s before any contract, signatures, rider or PDF work', async source => {
    f.getBookingById.mockResolvedValue(booking(source));
    const res = await invoke(contractPdfRouter, '/:bookingId/pdf', { params: { bookingId: '100' } });
    expect(res.statusCode).toBe(403);
    for (const edge of [f.getContractByBookingId, f.getSignaturesByContractId, f.getRiderTemplate, f.getArtistProfileById]) expect(edge).not.toHaveBeenCalled();
  });
  it.each(['client', 'client_booking'])('preserves actual client account PDF without colliding venue lookup for %s', async source => {
    f.getBookingById.mockResolvedValue(booking(source));
    f.authenticateRequest.mockResolvedValue({ id: 42 });
    const res = await invoke(contractPdfRouter, '/:bookingId/pdf', { params: { bookingId: '100' } });
    expect(res.statusCode).toBe(200);
    expect((await PDFDocument.load(res.body)).getPageCount()).toBeGreaterThan(0);
    expect(f.getVenueProfileByUserId).not.toHaveBeenCalled();
    expect(f.getVenueProfileById).not.toHaveBeenCalled();
    expect(f.getUserById).toHaveBeenCalledWith(42);
  });
  it.each(['venue', 'artist_request', null])('preserves genuine venue-profile PDF for source %s', async source => {
    f.getBookingById.mockResolvedValue(booking(source));
    const res = await invoke(contractPdfRouter, '/:bookingId/pdf', { params: { bookingId: '100' } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['Content-Type']).toBe('application/pdf');
  });
});
describe('actual venue calendar feed handler and SQL scope, direct invocation only', () => {
  it('filters both client sources before artist lookups and serializing private event details', async () => {
    const mixed = [booking('client'), { ...booking('client_booking'), id: 101 }, { ...booking('venue'), id: 102 }, { ...booking(null), id: 103 }];
    f.getDb.mockResolvedValue({ select: () => ({ from: (table: any) => ({ where: (predicate: any) => {
      const query = new MySqlDialect().sqlToQuery(predicate);
      f.predicates.push(query);
      const rows = table[Symbol.for('drizzle:Name')] === 'bookings'
        ? mixed.filter(row => !query.sql.includes("NOT IN ('client', 'client_booking')") && !query.sql.includes("NOT IN ('client_booking', 'client')")
          ? row.bookingSource !== 'client_booking' : row.bookingSource !== 'client_booking' && row.bookingSource !== 'client')
        : [{ id: 9, name: 'Fixture artist' }];
      return Object.assign(Promise.resolve(rows), { limit: async () => rows });
    } }) }) });
    const res = await invoke(calendar.default, '/venue/:venueId/events.ics', {
      params: { venueId: '42' }, query: { token: calendar.generateVenueCalendarToken(42) },
    });
    expect(res.statusCode).toBe(200);
    const scope = f.predicates.find(query => query.sql.includes('`bookings`.`venueId`'));
    expect(scope.sql).toContain("COALESCE(`bookings`.`bookingSource`, '') NOT IN ('client', 'client_booking')");
    expect(scope.params).toEqual([42]);
    expect(res.body).toContain('venue-booking-102@ologywood.com');
    expect(res.body).toContain('venue-booking-103@ologywood.com');
    expect(res.body).not.toContain('venue-booking-100@ologywood.com');
    expect(res.body).not.toContain('venue-booking-101@ologywood.com');
  });
});
