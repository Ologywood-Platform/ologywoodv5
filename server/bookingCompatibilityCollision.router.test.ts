import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';

const f = vi.hoisted(() => ({
  getBookingById: vi.fn(), getArtistProfileByUserId: vi.fn(), getVenueProfileByUserId: vi.fn(),
  getArtistProfileById: vi.fn(), getVenueProfileById: vi.fn(), getUserById: vi.fn(),
  getContractsByVenueId: vi.fn(), getContractsByArtistId: vi.fn(), getSignaturesByContractId: vi.fn(),
  getVenueContractsByVenueId: vi.fn(), getVenueContractsByArtistId: vi.fn(), getRiderTemplateById: vi.fn(),
  getReviewByBookingId: vi.fn(), getArtistReviewByBookingId: vi.fn(), getVenueReviewByBookingId: vi.fn(),
  createReview: vi.fn(), createArtistReview: vi.fn(), createVenueReview: vi.fn(),
  getBookingsByArtistId: vi.fn(), getVenueReviewsByVenueId: vi.fn(), getBookingsNeedingReminders: vi.fn(),
  getVenueBookingsByDateRange: vi.fn(), getSubscriptionByUserId: vi.fn(), getDb: vi.fn(),
  markReminderSent: vi.fn(), updateBooking: vi.fn(), confirm: vi.fn(), cancel: vi.fn(),
  email: vi.fn(), notification: vi.fn(), managedPayment: vi.fn(), paymentApply: vi.fn(),
  createEvent: vi.fn(), getPool: vi.fn(), ensureSchema: vi.fn(), checkSchedule: vi.fn(),
}));
vi.mock('./db', () => new Proxy(f, {
  get(target, name) {
    if (name === 'then') return undefined;
    if (name in target) return target[name as keyof typeof target];
    return () => { throw new Error(`Unexpected fixture persistence: ${String(name)}`); };
  },
}));
vi.mock('./services/bookingScheduleService', async original => ({
  ...await original<typeof import('./services/bookingScheduleService')>(),
  confirmScheduledBooking: f.confirm, cancelScheduledBooking: f.cancel, applyScheduledBookingPayment: f.paymentApply,
  checkBookingScheduleRequest: f.checkSchedule,
}));
vi.mock('./services/scheduleSchemaService', () => ({ ensureScheduleSchema: f.ensureSchema }));
vi.mock('./services/bookingWorkflowPaymentService', async original => ({
  ...await original<typeof import('./services/bookingWorkflowPaymentService')>(), isManagedBookingPayment: f.managedPayment,
}));
vi.mock('./email', async original => ({
  ...await original<typeof import('./email')>(), sendBookingReminder: f.email,
  sendBookingCancellationEmail: f.email, sendSettlementReminderEmail: f.email, sendEmail: f.email,
}));
vi.mock('./services/emailService', async original => ({
  ...await original<typeof import('./services/emailService')>(), sendBookingConfirmationEmail: f.email,
}));
vi.mock('./services/notificationService', async original => ({
  ...await original<typeof import('./services/notificationService')>(), notifyBookingConfirmed: f.notification,
  notifyBookingCancelled: f.notification, notifyNewReview: f.notification,
}));

import { appRouter } from './routers';
const clientId = 42, venueOwnerId = 500, artistOwnerId = 600;
const record = (source: string | null = 'client_booking') => ({
  id: 100, artistId: 9, venueId: clientId, bookingSource: source,
  status: 'completed', paymentStatus: 'fully_paid', riderTemplateId: null,
  eventDate: new Date('2027-01-10T00:00:00Z'), eventTime: '20:00', totalFee: '200.00',
  clientName: 'Real client', venueName: 'Private location', venueAddress: 'Private address',
  eventDetails: 'Private client event', paymentTermsType: 'door_split',
});
const contract = { id: 10, bookingId: 100, artistId: 9, venueId: clientId, status: 'pending', title: 'Private agreement' };
function caller(id = venueOwnerId, role = 'venue') {
  return appRouter.createCaller({ user: { id, role, emailVerified: true }, req: { headers: {} }, res: {} } as any);
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  f.getBookingById.mockResolvedValue(record());
  f.getArtistProfileByUserId.mockImplementation(async id => id === artistOwnerId ? { id: 9, userId: id } : null);
  f.getVenueProfileByUserId.mockImplementation(async id => id === venueOwnerId ? { id: clientId, userId: id } : id === clientId ? { id: 999, userId: id } : null);
  f.getArtistProfileById.mockResolvedValue({ id: 9, userId: artistOwnerId, artistName: 'Real artist' });
  f.getVenueProfileById.mockResolvedValue({ id: clientId, userId: venueOwnerId, organizationName: 'Unrelated room', location: 'Wrong address' });
  f.getUserById.mockImplementation(async id => ({ id, email: `user${id}@test.invalid`, name: `User ${id}` }));
  f.getContractsByVenueId.mockResolvedValue([contract]);
  f.getContractsByArtistId.mockResolvedValue([contract]);
  f.getSignaturesByContractId.mockResolvedValue([]);
  f.getVenueContractsByVenueId.mockResolvedValue([{ ...contract, id: 20 }]);
  f.getVenueContractsByArtistId.mockResolvedValue([{ ...contract, id: 20 }]);
  f.getReviewByBookingId.mockResolvedValue(null);
  f.getArtistReviewByBookingId.mockResolvedValue(null);
  f.getVenueReviewByBookingId.mockResolvedValue(null);
  f.getBookingsByArtistId.mockResolvedValue([record()]);
  f.getVenueReviewsByVenueId.mockResolvedValue([]);
  f.getBookingsNeedingReminders.mockResolvedValue([record()]);
  f.getVenueBookingsByDateRange.mockResolvedValue([]);
  f.confirm.mockResolvedValue({ changed: true });
  f.cancel.mockResolvedValue({ changed: true });
  f.email.mockResolvedValue(undefined);
  f.notification.mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('actual compatibility booking handlers reject cross-namespace authority', () => {
  it.each(['client', 'client_booking'])('hides both contract dashboard sources and signature reads from colliding venue for %s', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    await expect(caller().contractDashboard.getMyContracts()).resolves.toEqual([]);
    expect(f.getSignaturesByContractId).not.toHaveBeenCalled();
    expect(f.getArtistProfileById).not.toHaveBeenCalled();
    expect(f.getVenueProfileById).not.toHaveBeenCalled();
  });
  it.each(['venue', 'artist_request', null])('preserves both contract dashboard formats for actual venue source %s', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    const result = await caller().contractDashboard.getMyContracts();
    expect(result.map(item => item.contractSource).sort()).toEqual(['rider', 'venue']);
    expect(result.every(item => item.eventDetails === 'Private client event')).toBe(true);
  });
  it.each(['client', 'client_booking'])('preserves artist contract views without resolving a colliding venue for %s', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    const result = await caller(artistOwnerId, 'artist').contractDashboard.getMyContracts();
    expect(result).toHaveLength(2);
    expect(result.every(item => item.venueName === 'Real client')).toBe(true);
    expect(f.getVenueProfileById).not.toHaveBeenCalled();
  });
  it('omits missing and mismatched contract booking identities before signatures', async () => {
    f.getBookingById.mockResolvedValueOnce(undefined).mockResolvedValueOnce({ ...record('venue'), artistId: 99 });
    await expect(caller().contractDashboard.getMyContracts()).resolves.toEqual([]);
    expect(f.getSignaturesByContractId).not.toHaveBeenCalled();
  });
  it.each(['client', 'client_booking'])('denies venue-backed review writes for colliding client source %s', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    await expect(caller().review.create({ bookingId: 100, artistId: 9, rating: 5 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller().artistReview.create({ bookingId: 100, artistId: 9, rating: 5 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(artistOwnerId, 'artist').venueReview.create({ bookingId: 100, venueId: clientId, rating: 5 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const edge of [f.createReview, f.createArtistReview, f.createVenueReview, f.email]) expect(edge).not.toHaveBeenCalled();
  });
  it.each(['client', 'client_booking'])('does not grant venue review history through a client booking with same number for %s', async source => {
    f.getBookingsByArtistId.mockResolvedValue([record(source)]);
    await expect(caller(artistOwnerId, 'artist').venueReview.getByVenue({ venueId: clientId })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.getVenueReviewsByVenueId).not.toHaveBeenCalled();
  });
  it.each(['venue', 'artist_request', null])('keeps real completed venue bookings eligible for all existing review types for %s', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    await expect(caller().review.create({ bookingId: 100, artistId: 9, rating: 5 })).resolves.toMatchObject({ success: true });
    await expect(caller().artistReview.create({ bookingId: 100, artistId: 9, rating: 5 })).resolves.toMatchObject({ success: true });
    await expect(caller(artistOwnerId, 'artist').venueReview.create({ bookingId: 100, venueId: clientId, rating: 5 })).resolves.toMatchObject({ success: true });
  });
  it.each(['client', 'client_booking'])('blocks colliding venue response before reaching the schedule service for %s', async source => {
    f.getBookingById.mockResolvedValue({ ...record(source), status: 'pending' });
    await expect(caller().booking.venueRespond({ id: 100, status: 'confirmed' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.confirm).not.toHaveBeenCalled();
  });
  it.each(['client', 'client_booking'])('routes artist status notifications exclusively to real client account for %s', async source => {
    f.getBookingById.mockResolvedValue({ ...record(source), status: 'pending' });
    await expect(caller(artistOwnerId, 'artist').booking.updateStatus({ id: 100, status: 'confirmed' })).resolves.toEqual({ success: true });
    expect(f.getVenueProfileById).not.toHaveBeenCalled();
    expect(f.email.mock.calls.map(args => args[0])).toEqual([artistOwnerId, clientId]);
    expect(f.notification.mock.calls.map(args => args[0].recipientUserId)).toEqual([artistOwnerId, clientId]);
    expect(f.email.mock.calls[0][2]).toMatchObject({ venueName: 'Real client', eventLocation: 'Private address' });
  });
  it.each(['client', 'client_booking'])('sends reminders to actual client, never colliding venue, for %s', async source => {
    f.getBookingsNeedingReminders.mockResolvedValue([record(source)]);
    await caller(999, 'admin').reminders.checkAndSend();
    expect(f.getVenueProfileById).not.toHaveBeenCalled();
    expect(f.email.mock.calls.map(args => args[0])).toEqual([`user${artistOwnerId}@test.invalid`, `user${clientId}@test.invalid`]);
    expect(f.markReminderSent).toHaveBeenCalledWith(100);
  });
  it.each(['client', 'client_booking'])('preserves artist list shape but never labels client as unrelated venue for %s', async source => {
    f.getBookingsByArtistId.mockResolvedValue([record(source)]);
    const result = await caller(artistOwnerId, 'artist').booking.getMyArtistBookings();
    expect(result[0]).toMatchObject({ venueName: 'Private location', venuePhoto: null });
    expect(f.getVenueProfileById).not.toHaveBeenCalled();
  });
  it('retains venue calendar profile identity instead of substituting user id', async () => {
    await caller().calendar.getVenueBookings({ startDate: '2027-01-01', endDate: '2027-01-31' });
    expect(f.getVenueBookingsByDateRange).toHaveBeenCalledWith(clientId, expect.any(Date), expect.any(Date));
  });

  it.each(['client', 'client_booking'])('denies colliding client %s as backing authority for public venue event creation', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    await expect(caller().events.createVenueEvent({ bookingId: 100, artistId: 9, eventTitle: 'Fixture concert', location: 'Fixture room', eventDate: new Date('2027-01-10Z') })).rejects.toThrow('Booking does not belong to this venue');
    expect(f.createEvent).not.toHaveBeenCalled();
  });
  it.each(['venue', 'artist_request', null])('preserves genuine %s booking-backed venue events', async source => {
    f.getBookingById.mockResolvedValue(record(source));
    f.createEvent.mockResolvedValue({ id: 800 });
    await expect(caller().events.createVenueEvent({ bookingId: 100, artistId: 9, eventTitle: 'Fixture concert', location: 'Fixture room', eventDate: new Date('2027-01-10Z') })).resolves.toMatchObject({ success: true });
    expect(f.createEvent).toHaveBeenCalledWith(expect.objectContaining({ venueId: clientId, bookingId: 100 }));
  });
  it('excludes both client namespaces in all venue funnel booking-count predicates', async () => {
    const queries: any[] = [];
    f.getDb.mockResolvedValue({ select: () => ({ from: () => ({ where: async (predicate: any) => {
      queries.push(new MySqlDialect().sqlToQuery(predicate)); return [{ count: 0 }];
    } }) }) });
    await caller().venue.getBookingFunnel();
    const bookingQueries = queries.filter(query => query.sql.includes('`bookings`.`venueId`'));
    expect(bookingQueries).toHaveLength(3);
    for (const query of bookingQueries) {
      expect(query.sql).toContain("COALESCE(`bookings`.`bookingSource`, '') NOT IN ('client', 'client_booking')");
      expect(query.params[0]).toBe(clientId);
    }
  });
  it('source-scopes public venue availability booking counts', async () => {
    const query = vi.fn().mockResolvedValue([[{ cnt: 0 }], []]);
    f.getPool.mockReturnValue({ query });
    await caller().venue.getAvailabilitySummary({ venueIds: [clientId] });
    const call = query.mock.calls.find(([sql]) => sql.includes('FROM bookings'))!;
    expect(call[0]).toContain("COALESCE(bookingSource, '') NOT IN ('client', 'client_booking')");
    expect(call[1][0]).toBe(clientId);
  });
  it('source-scopes the free-tier monthly venue booking count before scheduling or any creation', async () => {
    const predicates: any[] = [];
    f.getSubscriptionByUserId.mockResolvedValue({ tier: 'free' });
    f.getDb.mockResolvedValue({ select: () => ({ from: () => ({ where: async (predicate: any) => {
      predicates.push(new MySqlDialect().sqlToQuery(predicate)); return [];
    } }) }) });
    f.checkSchedule.mockRejectedValue(new Error('Fixture stops before booking creation'));
    await expect(caller().booking.create({ artistId: 9, eventDate: '2027-01-10', venueName: 'Fixture room' })).rejects.toThrow('Fixture stops before booking creation');
    expect(predicates[0].sql).toContain("COALESCE(`bookings`.`bookingSource`, '') NOT IN ('client', 'client_booking')");
    expect(predicates[0].params[0]).toBe(clientId);
    expect(f.checkSchedule).toHaveBeenCalledOnce();
  });
});
