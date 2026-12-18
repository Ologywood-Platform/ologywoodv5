import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isPublicFreeYoutubeBroadcast, parseYoutubeBroadcastUrl, getPublicBroadcastView, hasBroadcastEnded, isPublicFreeBroadcast, parsePublicBroadcastUrl } from '../shared/ologyLiveBroadcast';
import { publicLiveExperience } from './services/ologyLivePublicExperience';

const f = vi.hoisted(() => ({ rows: [] as any[], dbAvailable: true }));
vi.mock('./db', () => ({ getDb: async () => {
  if (!f.dbAvailable) return null;
  const query: any = {};
  for (const key of ['from', 'where', 'orderBy', 'limit', 'offset']) query[key] = () => query;
  query.then = (resolve: any, reject: any) => Promise.resolve(f.rows).then(resolve, reject);
  return { select: () => query };
}, getPool: vi.fn() }));
vi.mock('./stripe', () => ({ stripe: null }));
import { ologyLiveRouter } from './routers/ologyLive';
const id = 'AKT2wQMpC7c';
const source = `https://youtube.com/live/${id}?feature=share`;
const watch = `https://www.youtube.com/watch?v=${id}`;
const fixture = {
  id: 1, talentId: 7, title: 'Free public broadcast', description: 'A listening party', duration: 15,
  isActive: true, capacityType: 'broadcast', price: '0.00', platform: 'youtube_live',
  platformLink: source, linkSentAfterBooking: false, recurringSchedule: { privateSchedulingData: true },
  maxAttendees: 100, tags: ['Soul'], category: 'music', totalBookings: 0, averageRating: null,
  coverImageUrl: null, createdAt: new Date(), updatedAt: new Date(),
};
beforeEach(() => { f.rows = [{ ...fixture }]; f.dbAvailable = true; });

describe('provider-neutral YouTube compatibility', () => {
  it('keeps the old APIs unchanged and adds only canonical provider/replay metadata in the new APIs', () => {
    const original = parseYoutubeBroadcastUrl(source)!;
    expect(Object.keys(original).sort()).toEqual(['embedUrl', 'watchUrl']);
    for (const platform of ['youtube_live', 'youtube']) {
      const row = { ...fixture, platform };
      expect(isPublicFreeBroadcast(row)).toBe(isPublicFreeYoutubeBroadcast(row));
      expect(parsePublicBroadcastUrl(platform, source)).toEqual({ provider: 'youtube', ...original, replaySupported: true });
      expect(getPublicBroadcastView({ ...row, publicBroadcastUrl: source })).toEqual({ provider: 'youtube', ...original, replaySupported: true });
    }
    expect(parsePublicBroadcastUrl('twitch', source)).toBeNull();
  });
});

describe('strict public free broadcast policy', () => {
  it.each(['0', '0.0', '0.00', 0])('accepts valid exact-zero price %s', price => {
    expect(isPublicFreeYoutubeBroadcast({ ...fixture, price })).toBe(true);
  });
  it.each([
    { price: '0.01' }, { price: '29.00' }, { price: '' }, { price: null }, { price: '0evil' },
    { price: NaN }, { price: Infinity }, { price: '0e0' }, { price: '0x0' },
    { capacityType: 'one_on_one' }, { capacityType: 'small_group' }, { isActive: false },
    { linkSentAfterBooking: true }, { linkSentAfterBooking: null }, { linkSentAfterBooking: undefined },
    { platform: 'zoom' },
  ])('never exposes paid, private, inactive or ambiguous data: %j', patch => {
    expect(isPublicFreeYoutubeBroadcast({ ...fixture, ...patch })).toBe(false);
    const projected = publicLiveExperience({ ...fixture, ...patch } as any);
    expect(projected.publicBroadcastUrl).toBeNull();
    expect(projected).not.toHaveProperty('platformLink');
    expect(projected).not.toHaveProperty('recurringSchedule');
  });
  it.each([
    `https://youtu.be/${id}`, `https://www.youtube.com/watch?v=${id}`,
    `https://m.youtube.com/watch?v=${id}`, `https://www.youtube.com/live/${id}`,
    `https://www.youtube-nocookie.com/embed/${id}`, `https://www.youtube.com/shorts/${id}`,
  ])('accepts a trusted YouTube video URL and canonicalizes it: %s', url => {
    expect(parseYoutubeBroadcastUrl(url)).toEqual({ watchUrl: watch, embedUrl: `https://www.youtube-nocookie.com/embed/${id}?playsinline=1&autoplay=0` });
  });
  it.each([
    `http://youtube.com/live/${id}`, `https://youtube.com.evil.test/live/${id}`,
    `https://evil.test/?youtube.com/live/${id}`, `https://user:password@youtube.com/live/${id}`,
    `https://youtube.com:8443/live/${id}`, 'javascript:alert(1)', '//youtube.com/watch?v='+id,
    'https://www.youtube.com/@GChizo', 'https://www.youtube.com/', 'https://youtu.be/short',
    `https://youtu.be/${id}/extra`, `https://www.youtube.com/watch?v=${id}&v=ABCDEFGHIJK`, null,
  ])('rejects unsafe or non-video links: %s', url => {
    expect(parseYoutubeBroadcastUrl(url)).toBeNull();
    expect(publicLiveExperience({ ...fixture, platformLink: url } as any).publicBroadcastUrl).toBeNull();
  });
  it('never trusts raw access links or a client URL when the full eligibility policy fails', () => {
    expect(getPublicBroadcastView({ ...fixture })).toBeNull();
    expect(getPublicBroadcastView({ ...fixture, publicBroadcastUrl: watch })).toHaveProperty('watchUrl', watch);
    expect(getPublicBroadcastView({ ...fixture, price: '10.00', publicBroadcastUrl: watch })).toBeNull();
  });
});

describe('real Ology Live public endpoint projections', () => {
  const caller = () => ologyLiveRouter.createCaller({ user: null } as any);
  async function read(name: string): Promise<any> {
    if (name === 'getExperienceById') return caller().getExperienceById({ id: 1 });
    if (name === 'getTalentExperiences') return (await caller().getTalentExperiences({ talentId: 7 }))[0];
    return (await caller().browseExperiences({ limit: 4 }))[0];
  }
  it.each(['getExperienceById', 'getTalentExperiences', 'browseExperiences'])('%s returns public watching data without raw access/scheduling fields', async name => {
    const result = await read(name);
    expect(result).toMatchObject({ id: 1, talentId: 7, title: fixture.title, publicBroadcastUrl: watch });
    expect(result).not.toHaveProperty('platformLink'); expect(result).not.toHaveProperty('recurringSchedule');
  });
  it.each(['getExperienceById', 'getTalentExperiences', 'browseExperiences'])('%s hides access links for paid and booking-only experiences', async name => {
    for (const patch of [{ price: '29.00' }, { linkSentAfterBooking: true }, { capacityType: 'small_group' }]) {
      f.rows = [{ ...fixture, ...patch }];
      const result = await read(name);
      expect(result.publicBroadcastUrl).toBeNull(); expect(result).not.toHaveProperty('platformLink');
    }
  });
  it('keeps the protected owner management response intact and denies anonymous management', async () => {
    const owner = ologyLiveRouter.createCaller({ user: { id: 7, role: 'artist' } } as any);
    expect((await owner.getMyExperiences())[0]).toMatchObject({ platformLink: source, recurringSchedule: fixture.recurringSchedule });
    await expect(caller().getMyExperiences()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
  });
  it('preserves missing-experience and missing-database behavior', async () => {
    f.rows = [];
    await expect(caller().getExperienceById({ id: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    f.dbAvailable = false;
    await expect(caller().getTalentExperiences({ talentId: 7 })).resolves.toEqual([]);
    await expect(caller().browseExperiences()).resolves.toEqual([]);
    await expect(caller().getExperienceById({ id: 1 })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
  });
});

describe('ended/replay public-access policy', () => {
  const broadcastEndedAt = new Date('2026-12-17T21:20:00Z');
  it('does not infer ended from paused, duration, or a missing timestamp', () => {
    expect(hasBroadcastEnded(fixture)).toBe(false);
    expect(hasBroadcastEnded({ broadcastEndedAt: null })).toBe(false);
    expect(hasBroadcastEnded(null)).toBe(false);
    expect(hasBroadcastEnded({ broadcastEndedAt })).toBe(true);
  });
  it.each([false, null, undefined, 'true'])('never exposes ended replay without explicit opt-in: %s', broadcastReplayEnabled => {
    const row = { ...fixture, broadcastEndedAt, broadcastReplayEnabled };
    expect(publicLiveExperience(row as any).publicBroadcastUrl).toBeNull();
    expect(getPublicBroadcastView({ ...row, publicBroadcastUrl: watch })).toBeNull();
  });
  it('normalizes ended display state and allows an explicitly enabled eligible replay', () => {
    const row = { ...fixture, broadcastEndedAt, broadcastReplayEnabled: true };
    const projected = publicLiveExperience(row as any);
    expect(projected).toMatchObject({ broadcastEndedAt: '2026-12-17T21:20:00.000Z', broadcastReplayEnabled: true, publicBroadcastUrl: watch });
    expect(projected).not.toHaveProperty('platformLink');
    expect(getPublicBroadcastView(projected)).toHaveProperty('watchUrl', watch);
  });
  it.each([{ price: '10.00' }, { linkSentAfterBooking: true }, { isActive: false }, { platformLink: 'https://evil.test/video' }])('replay never weakens existing access: %j', patch => {
    const projected = publicLiveExperience({ ...fixture, broadcastEndedAt, broadcastReplayEnabled: true, ...patch } as any);
    expect(projected.publicBroadcastUrl).toBeNull();
    expect(getPublicBroadcastView(projected)).toBeNull();
  });
});
