import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const m = vi.hoisted(() => ({ query: vi.fn(), createPool: vi.fn(), connectionQuery: vi.fn(), release: vi.fn() }));
vi.mock('mysql2/promise', () => ({ default: { createPool: m.createPool } }));
import { getUserPurchases } from './db';

beforeAll(() => {
  if (process.env.CONTROLLED_TEST_NO_EXTERNAL !== '1' || process.env.DATABASE_URL) {
    throw new Error('Requires the credential-free controlled runner');
  }
  // The driver factory below is a test double. No socket, production URL or DB.
  vi.stubEnv('DATABASE_URL', 'mysql://fixture@127.0.0.1:1/purchase_ownership_fixture');
  m.connectionQuery.mockResolvedValue([[], []]);
  m.createPool.mockReturnValue({ query: m.query,
    getConnection: async () => ({ query: m.connectionQuery, release: m.release }) });
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => { m.query.mockReset().mockResolvedValue([[], []]); });
function lastQuery() {
  const [options, params] = m.query.mock.calls.at(-1)!;
  return { sql: String(options.sql), params };
}
describe('actual getUserPurchases repository and compiled Drizzle ownership predicate', () => {
  it.each([false, undefined, null, 'true', 'false', '1'])('does not query by email without persisted verification: %s', async emailVerified => {
    expect(await getUserPurchases(7, 'reader@example.test', emailVerified)).toEqual([]);
    const query = lastQuery();
    expect(query.sql.split(' where ')[1]).toMatch(/^`release_purchases`\.`buyerUserId` = \? order by/);
    expect(query.params).toEqual([7]);
    expect(query.sql).toContain('left join `artist_releases`');
  });
  it.each([true, 1])('requires NULL buyer ID in every verified mailbox fallback: %s', async emailVerified => {
    await getUserPurchases(7, ' Reader@Example.test ', emailVerified);
    const query = lastQuery();
    expect(query.sql.split(' where ')[1]).toContain('(`release_purchases`.`buyerUserId` = ? or `release_purchases`.`buyerUserId` IS NULL AND BINARY LOWER(TRIM(`release_purchases`.`buyerEmail`)) = ?)');
    expect(query.params).toEqual([7, 'reader@example.test']);
    expect(query.sql).not.toContain('reader@example.test');
    expect(query.sql).not.toMatch(/^(UPDATE|INSERT|ALTER|CREATE)/i);
  });
  it.each([undefined, ''])('preserves ID-only purchase access without an email: %s', async email => {
    await getUserPurchases(7, email, true);
    expect(lastQuery().params).toEqual([7]);
  });
  it('defaults omitted verification to ID-only access for legacy callers', async () => {
    await getUserPurchases(7, 'reader@example.test');
    expect(lastQuery().params).toEqual([7]);
  });
  it('does not infer verification from a provider string', async () => {
    await getUserPurchases(7, 'reader@example.test', 'google');
    expect(lastQuery().params).toEqual([7]);
  });
});
