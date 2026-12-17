import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/mysql2';
const mocks = vi.hoisted(() => ({ getDb: vi.fn(), checkAsync: vi.fn() }));
vi.mock('./db', () => ({ getDb: mocks.getDb }));
vi.mock('./utils/rateLimiter', () => ({ RateLimiter: class { checkAsync = mocks.checkAsync; } }));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));
import { discoverySearchRouter } from './routers/discoverySearch';
function database(artists: any[] = []) {
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const client = { query: vi.fn(async (options: { sql: string }, params: unknown[]) => {
    queries.push({ sql: options.sql, params });
    const rows = options.sql.includes('from `artist_profiles`') ? artists.map(a => [
      a.id, a.userId ?? 901, a.artistName, a.talentType ?? 'artist',
      typeof a.producerRoles === 'string' ? a.producerRoles : JSON.stringify(a.producerRoles ?? null),
      a.location ?? null, a.city ?? null, a.state ?? null, a.imageUrl ?? null,
    ]) : [];
    return [rows, []];
  }) };
  mocks.getDb.mockResolvedValue(drizzle(client as any));
  return queries;
}
function caller() { return discoverySearchRouter.createCaller({ user: null, req: { headers: {}, socket: { remoteAddress: '127.0.0.1' } }, res: { setHeader: vi.fn() } } as any); }
beforeEach(() => { vi.resetAllMocks(); mocks.checkAsync.mockResolvedValue({ allowed: true }); });
describe('actual public producer header suggestions and compiled SQL', () => {
  it('returns readable specialties only with existing safe result fields', async () => {
    database([{ id: 3, userId: 901, artistName: 'Fixture Creator', talentType: 'artist', producerRoles: '["music_producer","film_tv_producer","admin"]', location: 'Atlanta', imageUrl: null, feeRangeMin: 5000 }]);
    const results = await caller().suggest({ query: 'film producer', limitPerType: 1 });
    expect(results.artists).toEqual([{ id: 3, type: 'artist', title: 'Fixture Creator', subtitle: 'artist · Music Producer · Film/TV Producer · Atlanta', imageUrl: null, href: '/artist/fixture-creator' }]);
    expect(JSON.stringify(results)).not.toContain('admin');
    expect(results.artists[0]).not.toHaveProperty('userId');
    expect(results.artists[0]).not.toHaveProperty('feeRangeMin');
  });
  it.each([
    ['music producer', 'music_producer'], ['film producer', 'film_tv_producer'], ['video producer', 'video_content_producer'],
  ])('parameterizes readable %s role matching and retains team exclusion', async (query, role) => {
    const queries = database();
    await caller().suggest({ query, limitPerType: 2 });
    const artistQuery = queries.find(q => q.sql.includes('from `artist_profiles`'))!;
    expect(artistQuery.sql).toContain('JSON_CONTAINS(`artist_profiles`.`producerRoles`, ?) = 1');
    expect(artistQuery.params).toContain(JSON.stringify(role));
    expect(artistQuery.sql).not.toContain(role);
    expect(artistQuery.sql).toContain('not exists');
    expect(artistQuery.sql).toContain('artist_team_members');
    expect(artistQuery.params).toContain('owner');
    expect(artistQuery.params).toContain(16);
  });
  it('retains name-only short queries without broad producer scans', async () => {
    const queries = database();
    await caller().suggest({ query: 'pr' });
    const artistQuery = queries.find(q => q.sql.includes('from `artist_profiles`'))!;
    expect(artistQuery.sql).toContain('LEFT(');
    expect(artistQuery.sql).not.toContain('JSON_CONTAINS');
  });
  it('does not turn malicious words into raw SQL or canonical specialty matches', async () => {
    const queries = database();
    await caller().suggest({ query: "producer' OR 1=1; --" });
    const artistQuery = queries.find(q => q.sql.includes('from `artist_profiles`'))!;
    expect(artistQuery.sql).not.toContain("producer' OR");
    expect(artistQuery.sql).not.toContain('JSON_CONTAINS');
    expect(artistQuery.params).toContain("producer' or 1=1; --");
  });
  it('preserves bounded results, limiter and rejected permission fields', async () => {
    database(Array.from({ length: 8 }, (_, id) => ({ id, artistName: `Fixture ${id}`, talentType: 'artist', producerRoles: [], location: null, imageUrl: null })));
    expect((await caller().suggest({ query: 'producer', limitPerType: 2 })).artists).toHaveLength(2);
    expect(mocks.checkAsync).toHaveBeenCalledWith('ip:127.0.0.1');
    await expect(caller().suggest({ query: 'producer', role: 'admin' } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    mocks.checkAsync.mockResolvedValue({ allowed: false });
    expect(await caller().suggest({ query: 'producer' })).toEqual({ artists: [], venues: [], events: [] });
  });
});
