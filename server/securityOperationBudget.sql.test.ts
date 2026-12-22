import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import mysql from 'mysql2/promise';

const boundary = vi.hoisted(() => ({
  pools: [] as any[], nextPool: 0, unavailable: false, fault: '', commitFault: false,
  orm: {} as any, getEvent: vi.fn(), getArtist: vi.fn(),
}));
// Only the database boundary is redirected to disposable pools; all SQL admission,
// transactions, row locks, router, tRPC middleware and LLM wrapper remain real.
vi.mock('./db', () => ({
  getDb: async () => boundary.unavailable ? null : boundary.orm,
  getPool: () => {
    if (boundary.unavailable) return null;
    const pool = boundary.pools[boundary.nextPool++ % boundary.pools.length];
    return { getConnection: async () => {
      const connection = await pool.getConnection();
      return {
        execute: async (sql: string, values?: any[]) => {
          const result = await connection.execute(sql, values);
          if (boundary.fault && sql.startsWith(boundary.fault)) { boundary.fault = ''; throw new Error('fixture injected post-write failure with sensitive details'); }
          return result;
        },
        beginTransaction: () => connection.beginTransaction(), rollback: () => connection.rollback(), release: () => connection.release(),
        commit: async () => { if (boundary.commitFault) { boundary.commitFault = false; throw new Error('fixture commit outage'); } await connection.commit(); },
      };
    } };
  },
  getEventById: boundary.getEvent, getArtistProfileById: boundary.getArtist,
}));
vi.mock('./_core/env', () => ({ ENV: { forgeApiUrl: 'https://provider.example.test', forgeApiKey: 'fixture-not-real', isProduction: false } }));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

const configPath = new URL('../.issue-06-budget-sql.json', import.meta.url);
const enabled = existsSync(configPath);
const suite = enabled ? describe : describe.skip;
let budget: typeof import('./services/securityOperationBudget');
let promote: typeof import('./routers/promote').promoteRouter;
let fetchFixture: ReturnType<typeof vi.fn>;
const input = { type: 'profile' as const, name: 'Fixture artist', platform: 'instagram' as const };
const adCopy = { headline: 'Fixture', primaryCopy: 'Sample copy', hashtags: [], callToAction: 'See show', targetingTips: { age: '18+', interests: [], locations: 'Local' }, creativeDirection: 'Square', alternateVersions: [] };
const base = { operation: 'fixture.daily', subjectId: 'account:1', limit: 10, windowSeconds: 86400 };
const lease = { operation: 'fixture.concurrent', subjectId: 'account:1', limit: 2, ttlSeconds: 60 };
const tables = ['security_operation_leases', 'security_operation_lease_scopes', 'security_operation_budgets'];
async function query(sql: string, values: any[] = []): Promise<any> { return (await boundary.pools[0].execute(sql, values))[0]; }
function caller(id = 1, verified = true) { return promote.createCaller({ user: { id, role: 'artist', emailVerified: verified }, req: { headers: {} }, res: {} } as any); }
async function resetCooldown(id = 1) { await query("UPDATE security_operation_budgets SET windowStartedAt=FLOOR(UNIX_TIMESTAMP())-31 WHERE operation='promote.ad.cooldown' AND subjectId=?", [`account:${id}`]); }
async function migration() {
  const source = readFileSync('drizzle/manual/20261222_security_operation_budget.sql', 'utf8').split('\n').filter(line => !line.trim().startsWith('--')).join('\n');
  for (const sql of source.split(';').map(value => value.trim()).filter(Boolean)) await query(sql);
}

suite('durable security admission — actual service/route, disposable SQL only', () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL) throw new Error('Refusing inherited DATABASE_URL');
    if (process.env.CONTROLLED_TEST_NO_EXTERNAL !== '1') throw new Error('Requires controlled network boundary');
    if ((statSync(configPath).mode & 0o077) !== 0) throw new Error('Fixture config must be private');
    const url = new URL(JSON.parse(readFileSync(configPath, 'utf8')).url);
    if (url.hostname !== '127.0.0.1' || !/^ologywood_budget_test_[a-z0-9_]+$/.test(url.pathname.slice(1)) || url.username !== 'budget_test') throw new Error('Not a guarded disposable budget DB');
    // Two independent application pools exercise cross-instance row locking.
    for (let i = 0; i < 2; i++) boundary.pools.push(mysql.createPool({ host: url.hostname, port: Number(url.port), user: url.username, password: url.password, database: url.pathname.slice(1), connectionLimit: 12, timezone: 'Z' }));
    await query('CREATE TABLE unrelated_fixture (id INT PRIMARY KEY, marker VARCHAR(64)) ENGINE=InnoDB');
    await query("INSERT INTO unrelated_fixture VALUES (1,'must survive migration')");
    await migration();
    budget = await import('./services/securityOperationBudget');
    ({ promoteRouter: promote } = await import('./routers/promote'));
  }, 30_000);
  beforeEach(async () => {
    boundary.unavailable = false; boundary.fault = ''; boundary.commitFault = false; boundary.nextPool = 0;
    for (const table of tables) await query(`DELETE FROM ${table}`);
    fetchFixture = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(adCopy) } }] }), { status: 200 }));
    vi.stubGlobal('fetch', fetchFixture);
  });
  afterAll(async () => { vi.unstubAllGlobals(); vi.restoreAllMocks(); for (const pool of boundary.pools) await pool.end(); });

  it('additive migration is replayable, preserves unrelated data, and uses binary InnoDB keys', async () => {
    await budget.reserveSecurityBudget({ ...base, units: 3 }); await migration();
    expect((await query('SELECT usedUnits FROM security_operation_budgets'))[0].usedUnits).toBe(3);
    expect((await query('SELECT marker FROM unrelated_fixture'))[0].marker).toBe('must survive migration');
    const rows = await query('SELECT TABLE_NAME,ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME LIKE ?', ['security_operation_%']);
    expect(rows).toHaveLength(3); expect(rows.every((row: any) => row.ENGINE === 'InnoDB')).toBe(true);
    const columns = await query('SELECT TABLE_NAME,COLUMN_NAME,COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME LIKE ? AND COLUMN_NAME IN (?,?)', ['security_operation_%', 'operation', 'subjectId']);
    expect(columns.every((row: any) => /_bin$/.test(row.COLLATION_NAME))).toBe(true);
  });
  it('atomic account counters admit exactly the allowance across independent pools under concurrency', async () => {
    const outcomes = await Promise.allSettled(Array.from({ length: 32 }, () => budget.reserveSecurityBudget(base)));
    expect(outcomes.filter(value => value.status === 'fulfilled')).toHaveLength(10);
    expect(outcomes.filter(value => value.status === 'rejected').every((value: any) => value.reason.code === 'TOO_MANY_REQUESTS')).toBe(true);
    expect((await query('SELECT usedUnits FROM security_operation_budgets'))[0].usedUnits).toBe(10);
  });
  it('weighted reservations reject overflow without consuming the remainder', async () => {
    await budget.reserveSecurityBudget({ ...base, units: 8 });
    await expect(budget.reserveSecurityBudget({ ...base, units: 3 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    await budget.reserveSecurityBudget({ ...base, units: 2 });
    expect((await query('SELECT usedUnits FROM security_operation_budgets'))[0].usedUnits).toBe(10);
  });
  it('resets an expired window using SQL clock while retaining one row and no old-window burst', async () => {
    await budget.reserveSecurityBudget({ ...base, units: 10 });
    await query('UPDATE security_operation_budgets SET windowStartedAt=FLOOR(UNIX_TIMESTAMP())-86401');
    const outcomes = await Promise.allSettled(Array.from({ length: 20 }, () => budget.reserveSecurityBudget(base)));
    expect(outcomes.filter(value => value.status === 'fulfilled')).toHaveLength(10);
    const rows = await query('SELECT usedUnits FROM security_operation_budgets'); expect(rows).toHaveLength(1); expect(rows[0].usedUnits).toBe(10);
  });
  it('scope is account/operation specific and case-sensitive', async () => {
    await budget.reserveSecurityBudget({ ...base, units: 10 });
    await budget.reserveSecurityBudget({ ...base, subjectId: 'account:2', units: 10 });
    await budget.reserveSecurityBudget({ ...base, operation: 'fixture.Daily', units: 10 });
    expect(await query('SELECT * FROM security_operation_budgets')).toHaveLength(3);
  });
  it('returns a safe retry interval and rejects window policy drift instead of resetting allowance', async () => {
    await budget.reserveSecurityBudget({ ...base, units: 10 });
    const denied = await budget.reserveSecurityBudget(base).catch(error => error);
    expect(denied.code).toBe('TOO_MANY_REQUESTS'); expect(denied.retryAfterSeconds).toBeGreaterThan(0); expect(denied.message).toMatch(/retry in \d+ seconds/);
    await expect(budget.reserveSecurityBudget({ ...base, windowSeconds: 60 })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect((await query('SELECT usedUnits FROM security_operation_budgets'))[0].usedUnits).toBe(10);
  });
  for (const fault of ['UPDATE security_operation_budgets', 'INSERT INTO security_operation_leases']) {
    it(`rolls back a post-write failure at ${fault}`, async () => {
      boundary.fault = fault;
      const operation = fault.startsWith('UPDATE') ? budget.reserveSecurityBudget(base) : budget.acquireSecurityLease(lease);
      const error = await operation.catch(error => error);
      expect(error.code).toBe('SERVICE_UNAVAILABLE'); expect(error.message).not.toContain('sensitive'); expect(error.cause).toBeUndefined();
      expect(await query('SELECT * FROM security_operation_budgets')).toHaveLength(0);
      expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0);
      expect(await query('SELECT * FROM security_operation_lease_scopes')).toHaveLength(0);
    });
  }
  it('rolls back on commit failure and returns no admission', async () => {
    boundary.commitFault = true;
    await expect(budget.reserveSecurityBudget(base)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(await query('SELECT * FROM security_operation_budgets')).toHaveLength(0);
  });
  it('atomic global leases admit exactly bounded concurrency across independent pools', async () => {
    const outcomes = await Promise.allSettled(Array.from({ length: 24 }, () => budget.acquireSecurityLease({ ...lease, subjectId: 'global' })));
    const acquired = outcomes.filter(value => value.status === 'fulfilled') as PromiseFulfilledResult<() => Promise<void>>[];
    expect(acquired).toHaveLength(2);
    expect(outcomes.filter(value => value.status === 'rejected').every((value: any) => value.reason.code === 'TOO_MANY_REQUESTS')).toBe(true);
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(2);
    await Promise.all(acquired.map(value => value.value())); expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0);
  });
  it('release is idempotent and reopens exactly one slot', async () => {
    const first = await budget.acquireSecurityLease(lease); const second = await budget.acquireSecurityLease(lease);
    await first(); await first(); const third = await budget.acquireSecurityLease(lease);
    await expect(budget.acquireSecurityLease(lease)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    await second(); await third(); expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0);
  });
  it('expired crash leases recover and stale release cannot delete a replacement lease', async () => {
    const stale = await budget.acquireSecurityLease({ ...lease, limit: 1 });
    await query('UPDATE security_operation_leases SET expiresAt=FLOOR(UNIX_TIMESTAMP())');
    const current = await budget.acquireSecurityLease({ ...lease, limit: 1 });
    await stale(); expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(1);
    await expect(budget.acquireSecurityLease({ ...lease, limit: 1 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    await current();
  });
  it('release failure retains the lease fail-closed and can be retried', async () => {
    const release = await budget.acquireSecurityLease({ ...lease, limit: 1 }); boundary.unavailable = true;
    await expect(release()).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' }); boundary.unavailable = false;
    await expect(budget.acquireSecurityLease({ ...lease, limit: 1 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    await release(); expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0);
  });
  for (const missing of tables) {
    it(`missing ${missing} fails closed without recreating schema or contacting the provider`, async () => {
      await query(`RENAME TABLE ${missing} TO ${missing}_absent`);
      try {
        await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' }); expect(fetchFixture).not.toHaveBeenCalled();
        expect(await query('SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [missing])).toHaveLength(0);
      } finally { await query(`RENAME TABLE ${missing}_absent TO ${missing}`); }
    });
  }
  it('actual route admits a verified account, enforces cooldown, and caps the real wrapper payload', async () => {
    expect(await caller().generateAdCopy(input)).toEqual(adCopy);
    await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(fetchFixture).toHaveBeenCalledOnce();
    expect(JSON.parse(fetchFixture.mock.calls[0][1].body).max_tokens).toBe(768);
    expect(fetchFixture.mock.calls[0][1].signal).toBeInstanceOf(AbortSignal);
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0);
  });
  it('actual route denies all unverified accounts before durable writes or transport', async () => {
    await expect(caller(1, false).generateAdCopy(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const table of tables) expect(await query(`SELECT * FROM ${table}`)).toHaveLength(0);
    expect(fetchFixture).not.toHaveBeenCalled();
  });
  it('same-account simultaneous route calls cannot bypass the cooldown via batching-equivalent calls', async () => {
    const outcomes = await Promise.allSettled(Array.from({ length: 16 }, () => caller().generateAdCopy(input)));
    expect(outcomes.filter(value => value.status === 'fulfilled')).toHaveLength(1); expect(fetchFixture).toHaveBeenCalledOnce();
  });
  it('actual route cannot spend more than ten account calls in the durable daily window', async () => {
    for (let i = 0; i < 10; i++) { await caller().generateAdCopy(input); await resetCooldown(); }
    await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(fetchFixture).toHaveBeenCalledTimes(10);
    expect((await query("SELECT usedUnits FROM security_operation_budgets WHERE operation='promote.ad.account.tokens'"))[0].usedUnits).toBe(240_000);
    expect(await caller(2).generateAdCopy(input)).toEqual(adCopy); expect(fetchFixture).toHaveBeenCalledTimes(11);
  });
  it('global spending bound stops a fresh account before provider transport', async () => {
    await budget.reserveSecurityBudget({ operation: 'promote.ad.global.tokens', subjectId: 'global', units: 6_000_000, limit: 6_000_000, windowSeconds: 86400 });
    await expect(caller(99).generateAdCopy(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' }); expect(fetchFixture).not.toHaveBeenCalled();
  });
  it('global concurrency stops a fresh route and releases its provisional account lease', async () => {
    const releases = [];
    for (let i = 0; i < 4; i++) releases.push(await budget.acquireSecurityLease({ operation: 'promote.ad.concurrent', subjectId: 'global', limit: 4, ttlSeconds: 120 }));
    await expect(caller(9).generateAdCopy(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' }); expect(fetchFixture).not.toHaveBeenCalled();
    expect(await query("SELECT * FROM security_operation_leases WHERE subjectId='account:9'")).toHaveLength(0);
    await Promise.all(releases.map(release => release()));
  });
  it('provider failure spends its reserved units but releases both real SQL leases', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {}); fetchFixture.mockRejectedValueOnce(new Error('fixture provider failure'));
    await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0);
    const reservations = await query("SELECT usedUnits FROM security_operation_budgets WHERE operation LIKE '%.tokens'");
    expect(reservations).toHaveLength(2); expect(reservations.every((value: any) => value.usedUnits === 24_000)).toBe(true); expect(fetchFixture).toHaveBeenCalledOnce();
  });
  it('database outage never falls back to local allowance or provider spend', async () => {
    boundary.unavailable = true;
    await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' }); expect(fetchFixture).not.toHaveBeenCalled();
  });
});
