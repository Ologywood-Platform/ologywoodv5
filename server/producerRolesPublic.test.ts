import { describe, expect, it, vi } from 'vitest';
import { toPublicArtistProfile } from '../shared/artistPublic';
import { resolvePublicSeo } from './services/publicSeo';
import type { PublicSeoRepository } from './services/publicSeoData';
vi.mock('./db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
const profile: any = { id: 71, userId: 501, artistName: 'Producer Fixture', bio: 'Independent creator with live music and film production experience.', talentType: 'artist', genre: ['Jazz'], producerRoles: '["film_tv_producer","admin","music_producer","music_producer"]', feeRangeMin: 7000, feeRangeMax: 14000, touringPartySize: 9 };
function repository(): PublicSeoRepository { return { artists: vi.fn().mockResolvedValue([profile]), venues: vi.fn().mockResolvedValue([]), artist: vi.fn().mockResolvedValue(profile) } as any; }
function assertPublic(row: any) {
  expect(row.producerRoles).toEqual(['music_producer', 'film_tv_producer']);
  for (const key of ['feeRangeMin', 'feeRangeMax', 'touringPartySize']) expect(row).not.toHaveProperty(key);
  expect(row.talentType).toBe('artist');
  expect(row.genre).toEqual(['Jazz']);
}
describe('public producer roles and SSR metadata', () => {
  it('projects safe canonical metadata even from a fuller stored row', () => { assertPublic(toPublicArtistProfile(profile)); });
  it.each([null, undefined, 'invalid', {}, ['admin']])('does not expose malformed metadata or infer producer specialties %s', value => {
    expect(toPublicArtistProfile({ ...profile, producerRoles: value }).producerRoles).toEqual([]);
  });
  it('does not change a legacy partial projection that has no producer metadata field', () => { expect(toPublicArtistProfile({ id: 71, artistName: 'Legacy' })).toEqual({ id: 71, artistName: 'Legacy' }); });
  it.each(['/', '/browse', '/artist/71', '/artist/producer-fixture'])('seeds normalized public metadata under the correct route query for %s', async path => {
    const result = await resolvePublicSeo(path, repository());
    expect(result.status).toBe(200); expect(result.render).toBe(true);
    const seed = result.seeds.find(s => s.procedure[0] === 'artist')!;
    assertPublic(Array.isArray(seed.data) ? seed.data[0] : seed.data);
    if (path === '/browse' || path === '/') expect(seed.input).toEqual({});
    if (path === '/artist/71') expect(seed.input).toEqual({ id: 71 });
    if (path === '/artist/producer-fixture') expect(seed.input).toEqual({ slug: 'producer-fixture' });
  });
  it('does not seed unfiltered rows under a producer filtered browse URL', async () => {
    const repo = repository(); const result = await resolvePublicSeo('/browse?producerRole=film_tv_producer', repo);
    expect(result.render).toBe(false); expect(result.seeds).toEqual([]);
    expect(repo.artists).not.toHaveBeenCalled();
  });
  it('ignores an invalid producerRole exactly like the shared discovery parser', async () => {
    const result = await resolvePublicSeo('/browse?producerRole=admin', repository());
    expect(result.render).toBe(true); expect(result.seeds[0].input).toEqual({});
    assertPublic((result.seeds[0].data as any[])[0]);
  });
  it('keeps the approved homepage title and description unchanged', async () => {
    const { SEO_HOME_TITLE, SEO_HOME_DESCRIPTION } = await import('../shared/seo');
    const result = await resolvePublicSeo('/', repository());
    expect(result.head.title).toBe(SEO_HOME_TITLE); expect(result.head.description).toBe(SEO_HOME_DESCRIPTION);
  });
});
