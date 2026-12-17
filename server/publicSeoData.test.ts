import { describe, expect, it, vi, beforeEach } from 'vitest';
import { createPublicSeoRepository } from './services/publicSeoData';
import { getDb } from './db';
import { MySqlDialect } from 'drizzle-orm/mysql-core';

vi.mock('./db', () => ({ getDb: vi.fn() }));
function mockDatabase(results: any[][]) {
  const selections: any[] = [];
  const conditions: any[] = [];
  const chains: any[] = [];
  const db = { select: vi.fn((columns?: any) => {
    selections.push(columns);
    const result = results.shift() || [];
    const chain: any = {};
    for (const name of ['from', 'innerJoin', 'leftJoin', 'orderBy', 'limit', 'offset']) chain[name] = vi.fn(() => chain);
    chain.where = vi.fn((condition: any) => { conditions.push(condition); return chain; });
    chain.then = (resolve: any, reject: any) => Promise.resolve(result).then(resolve, reject);
    chains.push(chain);
    return chain;
  }) };
  vi.mocked(getDb).mockResolvedValue(db as any);
  return { db, selections, conditions, chains };
}
const querySql = (condition: any) => new MySqlDialect().sqlToQuery(condition).sql;

describe('read-only public SEO repository', () => {
  beforeEach(() => vi.clearAllMocks());
  it('uses explicit profile display columns, never a whole account or venue row', async () => {
    const mock = mockDatabase([[{ id: 11, artistName: 'Adonis' }], [{ id: 2, organizationName: 'Public Venue' }]]);
    await createPublicSeoRepository().artists();
    await createPublicSeoRepository().venues();
    expect(mock.selections[0]).toHaveProperty('bio');
    expect(mock.selections[0]).toHaveProperty('producerRoles');
    expect(mock.selections[0]).not.toHaveProperty('subscriptionTier');
    for (const key of ['feeRangeMin', 'feeRangeMax', 'touringPartySize']) expect(mock.selections[0]).not.toHaveProperty(key);
    expect(mock.selections[1]).not.toHaveProperty('emailVerificationToken');
    expect(mock.selections[1]).not.toHaveProperty('email');
    expect(mock.selections[1]).not.toHaveProperty('contactPhone');
    expect(querySql(mock.conditions[0])).toContain('artist_team_members');
    expect(querySql(mock.conditions[1])).toContain('isListed');
    expect(Object.keys(mock.db)).toEqual(['select']);
  });
  it('resolves long slugs using the same current60-character canonical contract', async () => {
    const name = 'Independent Creator ' + 'with a very long professional stage name '.repeat(3);
    const canonicalSlug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
    mockDatabase([[{ id: 44, artistName: name }]]);
    expect((await createPublicSeoRepository().artist(canonicalSlug))?.id).toBe(44);
  });
  it('only reads published article content', async () => {
    const mock = mockDatabase([[]]);
    expect(await createPublicSeoRepository().blog('guessed-draft')).toBeNull();
    expect(querySql(mock.conditions[0])).toContain('status');
    const query = new MySqlDialect().sqlToQuery(mock.conditions[0]);
    expect(query.params).toContain('published');
    expect(mock.selections[0]).not.toHaveProperty('authorId');
  });
  it('only reads active products and never selects ebook storage keys or rights evidence', async () => {
    const mock = mockDatabase([[{ id: 18, title: 'A book', userId: 21, userType: 'artist', productCategory: 'book', bookFormat: 'ebook', priceDisplay: '$9' }], [{ id: 11, name: 'Adonis' }]]);
    const item = await createPublicSeoRepository().merch(18);
    expect(item.sellerProfileUrl).toBe('/artist/adonis');
    for (const key of ['ebookFileKey', 'ebookFileName', 'ebookRightsConfirmedAt', 'ebookMimeType', 'ebookFileSize']) expect(mock.selections[0]).not.toHaveProperty(key);
    expect(querySql(mock.conditions[0])).toContain('isActive');
  });
  it('music display fields never expose audio/preview/storage keys or sign private URLs', async () => {
    const mock = mockDatabase([[{ id: 4, artistId: 11, title: 'A song', artistName: 'Adonis', hasPreview: 1 }]]);
    const single = await createPublicSeoRepository().music(4);
    expect(single.artistUrl).toBe('/artist/adonis');
    expect(single.hasPreview).toBe(true);
    expect(single.coverArtUrl).toBe('/api/og-image/music/4');
    for (const key of ['audioFileKey', 'previewFileKey', 'coverArtKey', 'artistUserId']) expect(mock.selections[0]).not.toHaveProperty(key);
    const query = new MySqlDialect().sqlToQuery(mock.conditions[0]);
    expect(query.params).toContain('published');
    expect(query.sql).toContain('artist_team_members');
  });
  it('public live metadata cannot expose access links or booking rows', async () => {
    const mock = mockDatabase([[{ id: 2, title: 'Workshop' }]]);
    await createPublicSeoRepository().live(2);
    expect(mock.selections[0]).not.toHaveProperty('platformLink');
    expect(mock.selections[0]).not.toHaveProperty('recurringSchedule');
    expect(mock.selections[0]).not.toHaveProperty('talentId');
  });
  it('database absence throws, never returns a false missing record', async () => {
    vi.mocked(getDb).mockResolvedValue(null);
    await expect(createPublicSeoRepository().blog('working')).rejects.toThrow('Public SEO source unavailable');
  });
});
