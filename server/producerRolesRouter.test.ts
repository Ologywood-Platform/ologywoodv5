import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  getArtistProfileByUserId: vi.fn(), getArtistProfileById: vi.fn(),
  createArtistProfile: vi.fn(), updateArtistProfile: vi.fn(), searchArtists: vi.fn(),
  notifyFansProfileUpdate: vi.fn(),
}));
vi.mock('./db', async original => ({ ...await original<typeof import('./db')>(), ...mocks, getPool: vi.fn(() => { throw new Error('No external DB'); }) }));
vi.mock('./services/fanNotificationService', async original => ({ ...await original<typeof import('./services/fanNotificationService')>(), notifyFansProfileUpdate: mocks.notifyFansProfileUpdate }));
vi.mock('stripe', () => ({ default: class Stripe {} }));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));
import { appRouter } from './routers';

const profile = { id: 71, userId: 501, artistName: 'Specialty Fixture', talentType: 'artist', producerRoles: ['music_producer'], genre: ['Jazz'], feeRangeMin: 9000, feeRangeMax: 18000, touringPartySize: 5 };
function caller(user: any = { id: 501, role: 'artist', emailVerified: true }) {
  return appRouter.createCaller({ user, req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: { setHeader: vi.fn() } } as any);
}
beforeEach(() => {
  vi.resetAllMocks();
  mocks.getArtistProfileByUserId.mockResolvedValue(profile);
  mocks.getArtistProfileById.mockResolvedValue(profile);
  mocks.createArtistProfile.mockResolvedValue(profile);
  mocks.updateArtistProfile.mockResolvedValue(profile);
  mocks.searchArtists.mockResolvedValue([profile]);
  mocks.notifyFansProfileUpdate.mockResolvedValue(undefined);
});

describe('actual profile producer specialty API', () => {
  it('uses the authenticated owner profile and deduplicates canonical specialties', async () => {
    await caller().artist.updateProfile({ producerRoles: ['film_tv_producer', 'music_producer', 'music_producer'] });
    expect(mocks.getArtistProfileByUserId).toHaveBeenCalledWith(501);
    expect(mocks.updateArtistProfile).toHaveBeenCalledWith(71, { producerRoles: ['music_producer', 'film_tv_producer'] });
  });
  it('explicit empty array clears all specialties', async () => {
    await caller().artist.updateProfile({ producerRoles: [] });
    expect(mocks.updateArtistProfile).toHaveBeenCalledWith(71, { producerRoles: [] });
  });
  it('omission does not change stored specialties or category', async () => {
    await caller().artist.updateProfile({ bio: 'New biography' });
    expect(mocks.updateArtistProfile).toHaveBeenCalledWith(71, { bio: 'New biography' });
  });
  it.each([null, 'music_producer', ['Producer'], ['admin'], ['music_producer', 'music_producer', 'music_producer', 'music_producer']])('rejects noncanonical or unbounded producerRoles %s before persistence', async producerRoles => {
    await expect(caller().artist.updateProfile({ producerRoles } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.updateArtistProfile).not.toHaveBeenCalled();
    expect(mocks.getArtistProfileByUserId).not.toHaveBeenCalled();
  });
  it.each([{ userId: 999 }, { id: 999 }, { role: 'admin' }, { subscriptionTier: 'enterprise' }])('rejects injected owner/permission data %s', async extra => {
    await expect(caller().artist.updateProfile({ producerRoles: ['music_producer'], ...extra } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.updateArtistProfile).not.toHaveBeenCalled();
  });
  it('retains authentication and artist permission gates', async () => {
    await expect(caller(null).artist.updateProfile({ producerRoles: [] })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller({ id: 501, role: 'venue' }).artist.updateProfile({ producerRoles: [] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(mocks.updateArtistProfile).not.toHaveBeenCalled();
  });
  it('cannot edit somebody else when the current user has no profile', async () => {
    mocks.getArtistProfileByUserId.mockResolvedValue(null);
    await expect(caller().artist.updateProfile({ producerRoles: [] })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(mocks.updateArtistProfile).not.toHaveBeenCalled();
  });
  it('creates specialties on one verified owner profile without changing account category/permissions', async () => {
    mocks.getArtistProfileByUserId.mockResolvedValue(null);
    await caller().artist.createProfile({ artistName: 'Fixture', talentType: 'filmmaker', producerRoles: ['video_content_producer', 'music_producer'], touringPartySize: 1 });
    expect(mocks.createArtistProfile).toHaveBeenCalledWith({ userId: 501, artistName: 'Fixture', talentType: 'filmmaker', producerRoles: ['music_producer', 'video_content_producer'], touringPartySize: 1 });
  });
  it('does not infer roles when producer specialties are omitted during creation', async () => {
    mocks.getArtistProfileByUserId.mockResolvedValue(null);
    await caller().artist.createProfile({ artistName: 'Music Producer Example', talentType: 'artist', touringPartySize: 1 });
    expect(mocks.createArtistProfile.mock.calls[0][0]).not.toHaveProperty('producerRoles');
  });
  it('preserves verified creation and returns the existing profile rather than duplicating or silently updating it', async () => {
    await expect(caller({ id: 501, role: 'artist', emailVerified: false }).artist.createProfile({ artistName: 'Fixture', touringPartySize: 1, producerRoles: ['music_producer'] })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(await caller().artist.createProfile({ artistName: 'Another Name', touringPartySize: 1, producerRoles: [] })).toEqual(profile);
    expect(mocks.createArtistProfile).not.toHaveBeenCalled();
    expect(mocks.updateArtistProfile).not.toHaveBeenCalled();
  });
  it('supports the existing legacy owner-update path consistently', async () => {
    await caller().artist.create({ artistName: 'Fixture', producerRoles: [] });
    expect(mocks.updateArtistProfile).toHaveBeenCalledWith(71, { artistName: 'Fixture', producerRoles: [] });
  });
  it('forwards producer filtering and public safe metadata while dropping legacy private fee filters', async () => {
    const results = await caller(null).artist.search({ producerRole: 'music_producer', city: 'Atlanta', minFee: 1, maxFee: 10000 });
    expect(mocks.searchArtists).toHaveBeenCalledWith({ producerRole: 'music_producer', city: 'Atlanta' });
    expect(results[0].producerRoles).toEqual(['music_producer']);
    for (const key of ['feeRangeMin', 'feeRangeMax', 'touringPartySize']) expect(results[0]).not.toHaveProperty(key);
  });
  it.each(['admin', 'Producer', ['music_producer']])('rejects invalid producer search filter %s', async producerRole => {
    await expect(caller(null).artist.search({ producerRole } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(mocks.searchArtists).not.toHaveBeenCalled();
  });
});
