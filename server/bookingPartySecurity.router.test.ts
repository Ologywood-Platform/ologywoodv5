import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  getBookingById: vi.fn(), getArtistProfileByUserId: vi.fn(), getVenueProfileByUserId: vi.fn(),
  getBookingsByVenueProfileId: vi.fn(), getArtistProfileById: vi.fn(), getMessagesByBookingId: vi.fn(),
  getVenueReviewByBookingId: vi.fn(), getArtistReviewByBookingId: vi.fn(),
  updateBooking: vi.fn(), getDb: vi.fn(), riderRead: vi.fn(),
}));

// Keep the actual router, authentication/role middleware, party policy, and rider
// read service. Only persistence terminates at these secret-free fixtures.
vi.mock('./db', () => new Proxy(f, {
  get(target, name) {
    if (name === 'then') return undefined;
    if (name in target) return target[name as keyof typeof target];
    return () => { throw new Error(`Unexpected persistence: ${String(name)}`); };
  },
}));

import { appRouter } from './routers';
import { resolveBookingParties } from './services/bookingPartyPolicy';

const bookerId = 42;
const collisionVenueOwnerId = 500;
const artistOwnerId = 600;
const booking = (source: string | null | undefined = 'client_booking') => ({
  id: 100, artistId: 9, venueId: bookerId, bookingSource: source,
  riderTemplateId: 70, status: 'confirmed', totalFee: '200.00',
  paymentTermsType: 'flat_guarantee', clientEmail: 'private@example.invalid',
  eventDetails: 'Private client event',
});
function caller(id = collisionVenueOwnerId, role = 'venue') {
  return appRouter.createCaller({ user: { id, role, emailVerified: true }, req: { headers: {} }, res: {} } as any);
}
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  f.getBookingById.mockResolvedValue(booking());
  f.getVenueProfileByUserId.mockImplementation(async id =>
    id === collisionVenueOwnerId ? { id: bookerId, userId: id } : id === bookerId ? { id: 999, userId: id } : null);
  f.getArtistProfileByUserId.mockImplementation(async id => id === artistOwnerId ? { id: 9, userId: id } : null);
  f.getArtistProfileById.mockResolvedValue({ id: 9, artistName: 'Fixture Artist', profilePhotoUrl: null });
  f.getMessagesByBookingId.mockResolvedValue([]);
  f.getBookingsByVenueProfileId.mockResolvedValue([]);
  f.getVenueReviewByBookingId.mockResolvedValue(null);
  f.getArtistReviewByBookingId.mockResolvedValue(null);
  f.updateBooking.mockResolvedValue(undefined);
  f.riderRead.mockResolvedValue([{ id: 70, artistId: 9, templateName: 'Private rider' }]);
  f.getDb.mockResolvedValue({ select: () => ({ from: () => ({ where: () => ({ limit: f.riderRead }) }) }) });
});
afterEach(() => vi.restoreAllMocks());

function noPrivateReadsOrWrites() {
  expect(f.getDb).not.toHaveBeenCalled();
  expect(f.riderRead).not.toHaveBeenCalled();
  expect(f.updateBooking).not.toHaveBeenCalled();
}

describe('actual booking routes: source-discriminated parties', () => {
  it.each(['client', 'client_booking'])('denies colliding venue rider reads, attachment and settlement for %s', async source => {
    f.getBookingById.mockResolvedValue(booking(source));
    const api = caller();
    await expect(api.booking.getRider({ bookingId: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(api.booking.attachRider({ bookingId: 100, riderTemplateId: 70 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(api.booking.settleBooking({ bookingId: 100, doorRevenue: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    noPrivateReadsOrWrites();
  });

  it.each(['client', 'client_booking'])('allows the actual client user and booked artist to read %s rider', async source => {
    f.getBookingById.mockResolvedValue(booking(source));
    await expect(caller(bookerId, 'user').booking.getRider({ bookingId: 100 })).resolves.toMatchObject({ id: 70 });
    await expect(caller(artistOwnerId, 'artist').booking.getRider({ bookingId: 100 })).resolves.toMatchObject({ id: 70 });
    expect(f.getVenueProfileByUserId).not.toHaveBeenCalled();
  });

  it.each(['venue', 'venue_dashboard', 'performance_request', null, undefined])('allows the actual venue owner, but not colliding user for venue source %s', async source => {
    f.getBookingById.mockResolvedValue({ ...booking(), bookingSource: source });
    await expect(caller().booking.getRider({ bookingId: 100 })).resolves.toMatchObject({ id: 70 });
    f.getDb.mockClear();
    f.riderRead.mockClear();
    await expect(caller(bookerId, 'user').booking.getRider({ bookingId: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(bookerId).booking.attachRider({ bookingId: 100, riderTemplateId: 70 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(caller(bookerId).booking.settleBooking({ bookingId: 100, doorRevenue: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    noPrivateReadsOrWrites();
  });

  it('permits authorized client and artist attachments to reach the existing workflow write boundary', async () => {
    for (const [id, role] of [[bookerId, 'user'], [artistOwnerId, 'artist']] as const) {
      await expect(caller(id, role).booking.attachRider({ bookingId: 100, riderTemplateId: 70 })).resolves.toEqual({ success: true });
    }
    expect(f.updateBooking).toHaveBeenCalledTimes(2);
    expect(f.updateBooking).toHaveBeenCalledWith(100, { riderTemplateId: 70, riderStatus: 'pending' });
  });

  it('preserves venue attachments and authorized legacy settlement calculations', async () => {
    f.getBookingById.mockResolvedValue(booking('venue_dashboard'));
    await expect(caller().booking.attachRider({ bookingId: 100, riderTemplateId: 70 })).resolves.toEqual({ success: true });
    await expect(caller().booking.settleBooking({ bookingId: 100, doorRevenue: 100 })).resolves.toMatchObject({
      success: true, settlement: { calculatedPayout: 200, doorRevenue: 100 },
    });
    expect(f.updateBooking).toHaveBeenCalledWith(100, expect.objectContaining({ settlementAmount: '200.00', status: 'completed' }));
  });

  it('preserves existing workflow failures rather than bypassing managed rider mutation rules', async () => {
    f.updateBooking.mockRejectedValue(new Error('Managed workflow must authorize rider changes'));
    await expect(caller(artistOwnerId, 'artist').booking.attachRider({ bookingId: 100, riderTemplateId: 70 })).rejects.toThrow('Managed workflow');
  });

  it('keeps venue-role settlement available only to the correct client user on a client source', async () => {
    await expect(caller(bookerId).booking.settleBooking({ bookingId: 100, doorRevenue: 100 })).resolves.toMatchObject({ success: true });
    expect(f.updateBooking).toHaveBeenCalledWith(100, expect.objectContaining({ settlementAmount: '200.00' }));
  });

  it('defensively excludes colliding client rows before enrichment or booking-message reads', async () => {
    f.getBookingsByVenueProfileId.mockResolvedValue([
      booking('client'), { ...booking('client_booking'), id: 101 },
      { ...booking('venue_dashboard'), id: 102 }, { ...booking(null), id: 103 },
      { ...booking('venue'), id: 104, venueId: 777 },
    ]);
    const result = await caller().booking.getMyVenueBookings();
    expect(result.map(row => row.id)).toEqual([102, 103]);
    expect(result[0]).toMatchObject({ artistName: 'Fixture Artist', hasRiderMessage: false });
    expect(f.getBookingsByVenueProfileId).toHaveBeenCalledWith(bookerId);
    expect(f.getArtistProfileById).toHaveBeenCalledTimes(2);
    expect(f.getMessagesByBookingId.mock.calls).toEqual([[102], [103]]);
  });

  it('returns no venue bookings without a venue profile', async () => {
    await expect(caller(999).booking.getMyVenueBookings()).resolves.toEqual([]);
    expect(f.getBookingsByVenueProfileId).not.toHaveBeenCalled();
  });

  it.each(['venueReview', 'artistReview'] as const)('uses the corrected common resolver for %s compatibility read', async kind => {
    await expect(caller()[kind].getByBooking({ bookingId: 100 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.getVenueReviewByBookingId).not.toHaveBeenCalled();
    expect(f.getArtistReviewByBookingId).not.toHaveBeenCalled();
    await expect(caller(bookerId, 'user')[kind].getByBooking({ bookingId: 100 })).resolves.toBeNull();
  });

  it('preserves explicit admin rider reads, without creating an admin attachment override', async () => {
    await expect(caller(999, 'admin').booking.getRider({ bookingId: 100 })).resolves.toMatchObject({ id: 70 });
    await expect(caller(999, 'admin').booking.attachRider({ bookingId: 100, riderTemplateId: 70 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.updateBooking).not.toHaveBeenCalled();
  });

  it('requires authentication before any booking repository call', async () => {
    const anonymous = appRouter.createCaller({ user: null, req: { headers: {} }, res: {} } as any);
    await expect(anonymous.booking.getRider({ bookingId: 100 })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(anonymous.booking.attachRider({ bookingId: 100, riderTemplateId: 70 })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(anonymous.booking.getMyVenueBookings()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.getBookingById).not.toHaveBeenCalled();
    expect(f.getVenueProfileByUserId).not.toHaveBeenCalled();
  });

  it('keeps missing booking/rider behavior unchanged', async () => {
    f.getBookingById.mockResolvedValue(undefined);
    await expect(caller().booking.getRider({ bookingId: 100 })).resolves.toBeNull();
    f.getBookingById.mockResolvedValue({ ...booking(), riderTemplateId: null });
    await expect(caller(bookerId, 'user').booking.getRider({ bookingId: 100 })).resolves.toBeNull();
    noPrivateReadsOrWrites();
  });
});

describe('source party policy namespace matrix', () => {
  it.each(['client', 'client_booking'])('does not accept venue-profile collisions for %s even with multiple profiles', source => {
    expect(resolveBookingParties(booking(source), { userId: 500, venueProfileId: 42, artistProfileId: 8 })).toEqual({
      isArtist: false, isClient: false, isVenue: false, isBooker: false, isParty: false,
    });
    expect(resolveBookingParties(booking(source), { userId: 42, venueProfileId: 999 })).toMatchObject({ isClient: true, isVenue: false, isParty: true });
  });
  it('never treats a venue-source booker as the matching numeric user', () => {
    expect(resolveBookingParties(booking('venue_dashboard'), { userId: 42, venueProfileId: 999 })).toMatchObject({ isClient: false, isVenue: false, isParty: false });
    expect(resolveBookingParties(booking('venue_dashboard'), { userId: 500, venueProfileId: 42 })).toMatchObject({ isClient: false, isVenue: true, isParty: true });
  });
});
