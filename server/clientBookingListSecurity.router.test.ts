import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({
  getBookingsByClientUserId: vi.fn(),
  getBookingsByVenueId: vi.fn(),
  getBookingsByVenueProfileId: vi.fn(),
  getVenueProfileByUserId: vi.fn(),
  getArtistProfileByUserId: vi.fn(),
  getArtistProfileById: vi.fn(),
}));

// Exercise the actual appRouter and protected-procedure middleware. Only
// persistence is isolated; unexpected reads/writes fail closed at this boundary.
vi.mock('./db', () => new Proxy(f, {
  get(target, name) {
    if (name === 'then') return undefined;
    if (name in target) return target[name as keyof typeof target];
    return () => { throw new Error(`Unexpected persistence: ${String(name)}`); };
  },
}));

import { appRouter } from './routers';

const clientUserId = 42;
const collidingVenueOwnerId = 500; // Owns venue PROFILE 42, not USER 42.
const booking = (id: number, venueId: number, bookingSource: string | null | undefined) => ({
  id, artistId: 900 + id, venueId, bookingSource,
  status: 'confirmed', totalFee: '200.00', eventDetails: `Private event ${id}`,
});
const mixedBookings = [
  booking(101, clientUserId, 'client'),
  booking(102, clientUserId, 'client_booking'),
  booking(103, clientUserId, 'venue_dashboard'),
  booking(104, clientUserId, 'artist_request'),
  booking(105, clientUserId, null),
  booking(106, collidingVenueOwnerId, 'client'),
  booking(107, collidingVenueOwnerId, 'client_booking'),
  booking(108, 43, 'client_booking'),
  booking(109, 777, 'venue'),
  booking(110, clientUserId, undefined),
];
const isClientSource = (source: string | null | undefined) =>
  source === 'client' || source === 'client_booking';
function caller(id = clientUserId, role = 'user') {
  return appRouter.createCaller({ user: { id, role, emailVerified: true }, req: { headers: {} }, res: {} } as any);
}
function expectNoVenueIdentitySubstitution() {
  expect(f.getBookingsByVenueId).not.toHaveBeenCalled();
  expect(f.getBookingsByVenueProfileId).not.toHaveBeenCalled();
  expect(f.getVenueProfileByUserId).not.toHaveBeenCalled();
  expect(f.getArtistProfileByUserId).not.toHaveBeenCalled();
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  // Match the existing repository contracts over mixed, colliding fixture rows.
  // The companion bookingPartySecurity.repository test validates actual SQL
  // predicate construction; this file proves the router selects the right API.
  f.getBookingsByClientUserId.mockImplementation(async userId => mixedBookings.filter(row =>
    row.venueId === userId && isClientSource(row.bookingSource)));
  const venueRows = async (profileId: number) => mixedBookings.filter(row =>
    row.venueId === profileId && !isClientSource(row.bookingSource));
  f.getBookingsByVenueId.mockImplementation(venueRows);
  f.getBookingsByVenueProfileId.mockImplementation(venueRows);
  f.getVenueProfileByUserId.mockImplementation(async userId =>
    userId === collidingVenueOwnerId ? { id: clientUserId, userId } : null);
  f.getArtistProfileByUserId.mockResolvedValue(null);
  f.getArtistProfileById.mockImplementation(async id => ({
    id, artistName: `Fixture Artist ${id}`, profilePhotoUrl: `/fixture-artist-${id}.jpg`,
  }));
});
afterEach(() => vi.restoreAllMocks());

describe('actual booking.getMyClientBookings: source-scoped user identity', () => {
  it.each(['client', 'client_booking'])('preserves genuine %s bookings without requiring any profile', async source => {
    f.getBookingsByClientUserId.mockResolvedValue([booking(101, clientUserId, source)]);
    await expect(caller().booking.getMyClientBookings()).resolves.toEqual([
      expect.objectContaining({
        id: 101, venueId: clientUserId, bookingSource: source,
        artistName: 'Fixture Artist 1001', artistPhoto: '/fixture-artist-1001.jpg',
        eventDetails: 'Private event 101', totalFee: '200.00',
      }),
    ]);
    expect(f.getBookingsByClientUserId.mock.calls).toEqual([[clientUserId]]);
    expectNoVenueIdentitySubstitution();
  });

  it('returns both client sources but no same-number venue-source or other-user rows before enrichment', async () => {
    const result = await caller().booking.getMyClientBookings();
    expect(result.map(row => row.id)).toEqual([101, 102]);
    expect(result.map(row => row.bookingSource)).toEqual(['client', 'client_booking']);
    expect(f.getBookingsByClientUserId.mock.calls).toEqual([[clientUserId]]);
    expect(f.getArtistProfileById.mock.calls).toEqual([[1001], [1002]]);
    expectNoVenueIdentitySubstitution();
  });

  it('does not let a venue owner list clients whose user id collides with the owned venue profile id', async () => {
    const result = await caller(collidingVenueOwnerId, 'venue').booking.getMyClientBookings();
    expect(result.map(row => row.id)).toEqual([106, 107]);
    expect(result.every(row => row.venueId === collidingVenueOwnerId)).toBe(true);
    expect(f.getBookingsByClientUserId.mock.calls).toEqual([[collidingVenueOwnerId]]);
    expect(f.getArtistProfileById.mock.calls).toEqual([[1006], [1007]]);
    expectNoVenueIdentitySubstitution();
  });

  it('gives an unrelated authenticated user no client rows or artist enrichment', async () => {
    await expect(caller(888, 'admin').booking.getMyClientBookings()).resolves.toEqual([]);
    expect(f.getBookingsByClientUserId.mock.calls).toEqual([[888]]);
    expect(f.getArtistProfileById).not.toHaveBeenCalled();
    expectNoVenueIdentitySubstitution();
  });

  it('rejects unauthenticated callers before any booking or artist read', async () => {
    const anonymous = appRouter.createCaller({ user: null, req: { headers: {} }, res: {} } as any);
    await expect(anonymous.booking.getMyClientBookings()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.getBookingsByClientUserId).not.toHaveBeenCalled();
    expect(f.getArtistProfileById).not.toHaveBeenCalled();
    expectNoVenueIdentitySubstitution();
  });

  it('fails closed when the scoped repository fails instead of falling back to the venue repository', async () => {
    f.getBookingsByClientUserId.mockRejectedValue(new Error('Fixture scoped repository unavailable'));
    await expect(caller().booking.getMyClientBookings()).rejects.toThrow('Fixture scoped repository unavailable');
    expect(f.getArtistProfileById).not.toHaveBeenCalled();
    expectNoVenueIdentitySubstitution();
  });

  it('keeps existing artist-name and photo fallbacks for genuine client rows', async () => {
    f.getArtistProfileById.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('Fixture artist unavailable'));
    const result = await caller().booking.getMyClientBookings();
    expect(result).toEqual([
      { ...mixedBookings[0], artistName: 'Artist #1001', artistPhoto: null },
      { ...mixedBookings[1], artistName: 'Artist #1002', artistPhoto: null },
    ]);
    expectNoVenueIdentitySubstitution();
  });
});
