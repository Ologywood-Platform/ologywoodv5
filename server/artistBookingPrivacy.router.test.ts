import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArtistProfile } from '../drizzle/schema';
import { toPublicArtistProfile, type PublicArtistProfile } from '../shared/artistPublic';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(),
  getArtistProfileById: vi.fn(),
  getArtistProfileByUserId: vi.fn(),
  getAllArtists: vi.fn(),
  searchArtists: vi.fn(),
  getAvailableTouringArtists: vi.fn(),
  getTourAvailability: vi.fn(),
  getTouringStatusForArtists: vi.fn(),
  getEventById: vi.fn(),
  getFollowerCounts: vi.fn(),
}));

// Keep the real procedures, middleware, router composition, and schemas. Only
// persistence/provider edges are fixtures; the controlled runner has no credentials.
vi.mock('./db', async (original) => ({
  ...await original<typeof import('./db')>(),
  ...mocks,
  getPool: vi.fn(() => { throw new Error('Database connections are not allowed'); }),
}));
vi.mock('./services/followService', async (original) => ({
  ...await original<typeof import('./services/followService')>(),
  getFollowerCounts: mocks.getFollowerCounts,
}));
vi.mock('stripe', () => ({ default: class Stripe {} }));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

import { appRouter } from './routers';

const privateKeys = ['feeRangeMin', 'feeRangeMax', 'touringPartySize'] as const;
const artist = Object.freeze({
  id: 41,
  userId: 501,
  artistName: 'Privacy Fixture Artist',
  talentType: 'artist',
  producerRoles: null,
  sportCategory: null,
  sportPosition: null,
  sportTeam: null,
  athleteStats: [{ label: 'Season', value: '2026' }],
  athleteAchievements: [],
  nilDeals: [],
  genre: ['Jazz'],
  bio: 'A public biography that remains available.',
  location: 'Atlanta, GA',
  city: 'Atlanta',
  state: 'GA',
  country: 'US',
  feeRangeMin: 17329,
  feeRangeMax: 28461,
  touringPartySize: 13,
  profilePhotoUrl: 'https://media.example.test/artist.webp',
  performanceVideoUrl: 'https://media.example.test/artist.mp4',
  performanceVideoThumbnail: null,
  performanceVideoStatus: 'approved',
  performanceVideoFlagCount: 0,
  performanceVideoDuration: 90,
  performanceVideoUploadedAt: new Date('2026-12-01T10:00:00Z'),
  subscriptionTier: 'pro',
  mediaGallery: { photos: ['https://media.example.test/gallery.webp'], videos: [] },
  websiteUrl: 'https://artist.example.test',
  socialLinks: { instagram: 'https://instagram.com/example' },
  tipLinks: { cashapp: 'example' },
  crmSupporter: true,
  createdAt: new Date('2025-01-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T10:00:00Z'),
} satisfies ArtistProfile);

const touring = Object.freeze({
  id: 9,
  artistProfileId: artist.id,
  isAvailable: true,
  targetRegions: ['Southeast'],
  homeBase: 'Atlanta',
  travelRadius: 'regional',
  tourTypes: ['Festival'],
  dateWindows: [{ start: '2026-12-20', end: '2026-12-24' }],
  notes: 'Contact for available dates.',
});

function context(user: { id: number; role: string } | null = null) {
  return {
    user,
    req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } },
    res: { setHeader: vi.fn() },
  } as any;
}
function caller(user: { id: number; role: string } | null = null) {
  return appRouter.createCaller(context(user));
}
function assertPublic(value: unknown) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    expect(privateKeys).not.toContain(key);
    assertPublic(child);
  }
}
function expectedPublic(): PublicArtistProfile {
  const { feeRangeMin, feeRangeMax, touringPartySize, ...rest } = artist;
  return { ...rest, producerRoles: [] };
}
function slugDatabase(rows: any[] = [{ id: artist.id, artistName: artist.artistName }]) {
  return { select: vi.fn(() => ({ from: vi.fn().mockResolvedValue(rows) })) };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getArtistProfileById.mockResolvedValue(artist);
  mocks.getArtistProfileByUserId.mockResolvedValue(artist);
  mocks.getAllArtists.mockResolvedValue([artist]);
  mocks.getDb.mockResolvedValue(slugDatabase());
  mocks.getAvailableTouringArtists.mockResolvedValue([{ ...artist, touring }]);
  mocks.getTourAvailability.mockResolvedValue(touring);
  mocks.getTouringStatusForArtists.mockResolvedValue(new Map([[artist.id, true]]));
  mocks.getFollowerCounts.mockResolvedValue(new Map([[artist.userId, 8]]));
  // Model the database's legacy fee predicates so forwarding either one would
  // change results and expose private defaults through membership/counts.
  mocks.searchArtists.mockImplementation(async (filters: any) => {
    const rows = [artist];
    return rows.filter(row =>
      (filters.minFee === undefined || row.feeRangeMin >= filters.minFee)
      && (filters.maxFee === undefined || row.feeRangeMax <= filters.maxFee)
      && (!filters.city || row.city === filters.city)
    );
  });
});

describe('artist.getBookingEstimate protected contract', () => {
  it('denies anonymous callers before reading the profile', async () => {
    await expect(caller().artist.getBookingEstimate({ id: artist.id })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(mocks.getArtistProfileById).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });

  it.each(['venue', 'fan', 'user', 'artist', 'admin'])('returns exactly numeric defaults to a signed-in %s with private no-store delivery', async role => {
    const ctx = context({ id: 700, role });
    const result = await appRouter.createCaller(ctx).artist.getBookingEstimate({ id: artist.id });
    expect(result).toEqual({ feeRangeMin: 17329, feeRangeMax: 28461, touringPartySize: 13 });
    expect(Object.keys(result).sort()).toEqual([...privateKeys].sort());
    expect(Object.values(result).every(value => typeof value === 'number')).toBe(true);
    expect(ctx.res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
    expect(mocks.getArtistProfileById).toHaveBeenCalledWith(artist.id);
    expect(mocks.getArtistProfileByUserId).not.toHaveBeenCalled();
  });

  it('returns real nulls for unknown defaults without manufacturing a fee or lineup', async () => {
    mocks.getArtistProfileById.mockResolvedValue({ ...artist, feeRangeMin: null, feeRangeMax: null, touringPartySize: null });
    expect(await caller({ id: 700, role: 'venue' }).artist.getBookingEstimate({ id: artist.id })).toEqual({
      feeRangeMin: null, feeRangeMax: null, touringPartySize: null,
    });
  });

  it('preserves zero fees instead of treating them as missing', async () => {
    mocks.getArtistProfileById.mockResolvedValue({ ...artist, feeRangeMin: 0, feeRangeMax: 0 });
    expect(await caller({ id: 700, role: 'venue' }).artist.getBookingEstimate({ id: artist.id })).toEqual({
      feeRangeMin: 0, feeRangeMax: 0, touringPartySize: 13,
    });
  });

  it('returns NOT_FOUND for a missing artist and does not cache that authenticated response', async () => {
    mocks.getArtistProfileById.mockResolvedValue(null);
    const ctx = context({ id: 700, role: 'venue' });
    await expect(appRouter.createCaller(ctx).artist.getBookingEstimate({ id: 404 })).rejects.toMatchObject({
      code: 'NOT_FOUND', message: 'Artist profile not found',
    });
    expect(ctx.res.setHeader).toHaveBeenCalledWith('Cache-Control', 'private, no-store');
  });

  it('reads fresh defaults on each call rather than caching estimates', async () => {
    mocks.getArtistProfileById.mockResolvedValueOnce(artist).mockResolvedValueOnce({ ...artist, feeRangeMin: 20000 });
    const ctx = context({ id: 700, role: 'venue' });
    const bookingCaller = appRouter.createCaller(ctx);
    expect((await bookingCaller.artist.getBookingEstimate({ id: artist.id })).feeRangeMin).toBe(17329);
    expect((await bookingCaller.artist.getBookingEstimate({ id: artist.id })).feeRangeMin).toBe(20000);
    expect(mocks.getArtistProfileById).toHaveBeenCalledTimes(2);
    expect(ctx.res.setHeader).toHaveBeenCalledTimes(2);
  });

  it.each([
    {}, { id: 0 }, { id: -1 }, { id: 1.5 }, { id: Number.MAX_SAFE_INTEGER + 1 },
    { id: '41' }, { id: artist.id, feeRangeMin: 1 }, { id: artist.id, slug: 'privacy-fixture-artist' },
  ])('rejects malformed or extra input before persistence: %j', async input => {
    await expect(caller({ id: 700, role: 'venue' }).artist.getBookingEstimate(input as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.getArtistProfileById).not.toHaveBeenCalled();
  });
});

describe('public artist DTO boundaries', () => {
  it('has a truly stripped DTO type and preserves all other data without mutating the owner row', () => {
    const result = toPublicArtistProfile(artist);
    expect(result).toEqual(expectedPublic());
    expect(Object.keys(result)).toHaveLength(Object.keys(artist).length - privateKeys.length);
    assertPublic(result);
    expect(artist.feeRangeMin).toBe(17329);
    expect(artist.touringPartySize).toBe(13);
    // @ts-expect-error A public artist DTO must not advertise booking defaults.
    const privateFee = result.feeRangeMin;
    expect(privateFee).toBeUndefined();
  });

  it.each([null, { id: artist.userId, role: 'artist' }, { id: 700, role: 'venue' }, { id: 800, role: 'admin' }])('strips numeric public profiles regardless of viewer: %j', async user => {
    const result = await caller(user).artist.getProfile({ id: artist.id });
    expect(result).toEqual(expectedPublic());
    assertPublic(result);
    expect(JSON.stringify(result)).not.toContain('17329');
    expect(JSON.stringify(result)).not.toContain('28461');
  });

  it.each(['privacy-fixture-artist', 'PRIVACY-FIXTURE-ARTIST', 'privacy-fixture-artist-'])('strips slug profiles while retaining slug normalization: %s', async slug => {
    const result = await caller().artist.getProfileBySlug({ slug });
    expect(result).toEqual(expectedPublic());
    assertPublic(result);
    expect(mocks.getArtistProfileById).toHaveBeenCalledWith(artist.id);
  });

  it('strips slug profiles even for the artist owner', async () => {
    assertPublic(await caller({ id: artist.userId, role: 'artist' }).artist.getProfileBySlug({ slug: 'privacy-fixture-artist' }));
  });

  it('preserves missing public numeric and slug profiles as null', async () => {
    mocks.getArtistProfileById.mockResolvedValue(null);
    expect(await caller().artist.getProfile({ id: 404 })).toBeNull();
    expect(await caller().artist.getProfileBySlug({ slug: 'privacy-fixture-artist' })).toBeNull();
    mocks.getArtistProfileById.mockClear();
    mocks.getDb.mockResolvedValue(slugDatabase([]));
    expect(await caller().artist.getProfileBySlug({ slug: 'not-listed' })).toBeNull();
    expect(mocks.getArtistProfileById).not.toHaveBeenCalled();
    mocks.getDb.mockResolvedValue(null);
    expect(await caller().artist.getProfileBySlug({ slug: 'not-listed' })).toBeNull();
  });

  it('omits null default keys, not merely their populated values', async () => {
    const row = { ...artist, feeRangeMin: null, feeRangeMax: null, touringPartySize: null };
    mocks.getArtistProfileById.mockResolvedValue(row);
    mocks.getAllArtists.mockResolvedValue([row]);
    assertPublic(await caller().artist.getProfile({ id: artist.id }));
    assertPublic(await caller().artist.getAll());
  });

  it('strips the public getAll endpoint without changing its order or public fields', async () => {
    const second = { ...artist, id: 42, artistName: 'Second artist', feeRangeMin: 100 };
    mocks.getAllArtists.mockResolvedValue([artist, second]);
    const result = await caller().artist.getAll();
    expect(result).toHaveLength(2);
    expect(result.map(row => row.id)).toEqual([41, 42]);
    expect(result[0]).toEqual(expectedPublic());
    expect(result[1].artistName).toBe('Second artist');
    assertPublic(result);
  });

  it('preserves verification and other discovery enrichment in search and getAll', async () => {
    const enriched = { ...artist, isVerified: true, publicBadge: 'Featured' };
    mocks.searchArtists.mockResolvedValue([enriched]);
    mocks.getAllArtists.mockResolvedValue([enriched]);
    for (const result of [await caller().artist.search({}), await caller().artist.getAll()]) {
      expect(result[0]).toEqual({ ...expectedPublic(), isVerified: true, publicBadge: 'Featured' });
      assertPublic(result);
    }
  });

  it('retains full owner defaults and existing owner-profile authorization', async () => {
    expect(await caller({ id: artist.userId, role: 'artist' }).artist.getMyProfile()).toEqual(artist);
    expect(mocks.getArtistProfileByUserId).toHaveBeenCalledWith(artist.userId);
    expect(await caller({ id: 800, role: 'admin' }).artist.getMyProfile()).toEqual(artist);
    await expect(caller().artist.getMyProfile()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller({ id: 700, role: 'venue' }).artist.getMyProfile()).rejects.toMatchObject({ code: 'FORBIDDEN' });
    mocks.getArtistProfileByUserId.mockResolvedValue(null);
    expect(await caller({ id: artist.userId, role: 'artist' }).artist.getMyProfile()).toBeNull();
    expect(artist.feeRangeMin).toBe(17329);
  });
});

describe('public search fee-inference prevention', () => {
  it.each([{}, { minFee: 1000000 }, { maxFee: 1 }, { minFee: 1000000, maxFee: 2000000 }, { minFee: 0, maxFee: 1 }])('ignores legacy private fee predicates after validation: %j', async input => {
    const result = await caller().artist.search(input);
    expect(result).toEqual([expectedPublic()]);
    expect(mocks.searchArtists).toHaveBeenCalledWith({});
    assertPublic(result);
  });

  it('does not restore price inference for authenticated users of the public search route', async () => {
    expect(await caller({ id: 700, role: 'venue' }).artist.search({ maxFee: 1 })).toEqual([expectedPublic()]);
    expect(mocks.searchArtists).toHaveBeenCalledWith({});
  });

  it('retains all other normalized discovery filters', async () => {
    const filters = {
      genre: ['Jazz'], location: 'Atlanta, GA', city: 'Atlanta', state: 'GA', region: 'Southeast',
      availableFrom: '2026-12-20', availableTo: '2026-12-24', availableDate: '2026-12-22', verifiedOnly: true,
    };
    expect(await caller().artist.search({ ...filters, city: '  Atlanta  ', minFee: 1000000, maxFee: 2000000 })).toEqual([expectedPublic()]);
    expect(mocks.searchArtists).toHaveBeenCalledWith(filters);
    expect(await caller().artist.search({ city: 'Other city', maxFee: 1 })).toEqual([]);
    expect(mocks.searchArtists).toHaveBeenLastCalledWith({ city: 'Other city' });
  });

  it('preserves optional input and empty results', async () => {
    expect(await caller().artist.search()).toEqual([expectedPublic()]);
    mocks.searchArtists.mockResolvedValue([]);
    expect(await caller().artist.search({})).toEqual([]);
  });

  it.each([
    { minFee: -1 }, { maxFee: Infinity }, { minFee: 10000001 }, { minFee: '1' }, { minFee: 2, maxFee: 1 },
    { city: 'x'.repeat(201) }, { genre: Array(21).fill('Jazz') }, { location: 5 },
    { availableFrom: '2026-12-25', availableTo: '2026-12-20' }, { availableDate: '2026-02-30' },
    { verifiedOnly: 'true' }, { privateFee: 1 },
  ])('does not weaken legacy or other discovery validation: %j', async input => {
    await expect(caller().artist.search(input as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.searchArtists).not.toHaveBeenCalled();
  });
});

describe('touring and other public artist data', () => {
  it('strips touring discovery fees while preserving exactly the existing other fields', async () => {
    const result = await caller().touring.getAvailableArtists({ region: 'Southeast', travelRadius: 'regional', tourType: 'Festival' });
    expect(result).toEqual([{
      id: artist.id, artistName: artist.artistName, genre: artist.genre,
      location: artist.location, profilePhotoUrl: artist.profilePhotoUrl,
      touring: {
        targetRegions: touring.targetRegions, homeBase: touring.homeBase, travelRadius: touring.travelRadius,
        tourTypes: touring.tourTypes, dateWindows: touring.dateWindows, notes: touring.notes,
      },
    }]);
    expect(mocks.getAvailableTouringArtists).toHaveBeenCalledWith({ region: 'Southeast', travelRadius: 'regional', tourType: 'Festival' });
    assertPublic(result);
    expect(JSON.stringify(result)).not.toContain('17329');
    expect(JSON.stringify(result)).not.toContain('28461');
  });

  it('keeps all touring public responses private-default-free with their existing availability rules', async () => {
    assertPublic(await caller().touring.getArtistTouring({ artistProfileId: artist.id }));
    expect(await caller().touring.getTouringStatus({ artistProfileIds: [artist.id] })).toEqual({ [artist.id]: true });
    mocks.getTourAvailability.mockResolvedValue({ ...touring, isAvailable: false });
    expect(await caller().touring.getArtistTouring({ artistProfileId: artist.id })).toBeNull();
    mocks.getTourAvailability.mockResolvedValue(null);
    expect(await caller().touring.getArtistTouring({ artistProfileId: artist.id })).toBeNull();
    mocks.getAvailableTouringArtists.mockResolvedValue([]);
    expect(await caller().touring.getAvailableArtists()).toEqual([]);
  });

  it('keeps public artist suggestions limited to their existing public fields', async () => {
    const result = await caller().follows.getSuggestedArtists({ limit: 8 });
    expect(result).toEqual([{
      id: artist.id, userId: artist.userId, artistName: artist.artistName, genres: artist.genre,
      location: artist.location, profilePhotoUrl: artist.profilePhotoUrl, followerCount: 8, isRecommended: false,
    }]);
    assertPublic(result);
  });

  it('does not leak whole artist rows from public event enrichment', async () => {
    mocks.getEventById.mockResolvedValue({ id: 1, artistId: artist.id, isPublic: true, eventTitle: 'Public event' });
    const result = await caller().events.getById({ id: 1 });
    expect(result).toMatchObject({ eventTitle: 'Public event', artistName: artist.artistName, artistBio: artist.bio, artistProfileId: artist.id });
    assertPublic(result);
    expect(result).not.toHaveProperty('artist');
    expect(result).not.toHaveProperty('artistProfile');
  });
});
