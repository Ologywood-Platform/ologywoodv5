import { existsSync, readFileSync, statSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { TRPCError } from '@trpc/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ pool: null as any, reserve: vi.fn(), put: vi.fn(), lease: vi.fn(), release: vi.fn() }));
vi.mock('./db', () => new Proxy({ getDb: async () => ({}), getPool: () => f.pool, getDisputeById: async (id: number) => (await f.pool.execute('SELECT * FROM booking_disputes WHERE id=?', [id]))[0][0] }, { get(target, key) { if (key === 'then') return undefined; if (key in target) return target[key as keyof typeof target]; return () => { throw new Error(`Unexpected DB fixture: ${String(key)}`); }; } }));
vi.mock('./_core/env', () => ({ ENV: { cookieSecret: 'fixture-secret-not-live', forgeApiUrl: '', forgeApiKey: '' } }));
vi.mock('./storage', () => ({ storagePut: f.put }));
vi.mock('./email', () => new Proxy({}, { get: (_, key) => key === 'then' ? undefined : () => { throw new Error('No email in SQL tests'); } }));
// SQL verification of the shared quota implementation belongs to issue6. Only
// its transport is isolated here; route/service, row locks and manual DDL are real.
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: f.reserve, reserveSecurityBudgets: async (policies: any[]) => { for (const policy of policies) await f.reserve(policy); }, acquireSecurityLease: f.lease }));
import { venueRouter } from './routers/venue';
import { disputeRouter } from './routers/dispute';
import { uploadBoundedDisputeEvidence } from './services/disputeEvidenceSecurity';

const configPath = new URL('../.issue-11-resource-sql.json', import.meta.url);
const suite = existsSync(configPath) ? describe : describe.skip;
async function run(sql: string, args: any[] = []): Promise<any> { return (await f.pool.execute(sql, args))[0]; }
function context(id?: number, ip = '192.0.2.5', forwarded = '') { return { user: id ? { id, role: 'venue', emailVerified: true } : null, req: { ip, headers: { 'x-forwarded-for': forwarded }, socket: { remoteAddress: '192.0.2.6' } }, res: {} } as any; }
const evidence = { disputeId: 9, fileData: 'YWJj', fileName: 'evidence.pdf', mimeType: 'application/pdf' as const };
const migration = readFileSync(new URL('../drizzle/manual/20261222_security_venue_view_receipts.sql', import.meta.url), 'utf8').replace(/^--.*$/gm, '').trim().replace(/;\s*$/, '');

suite('guarded disposable SQL: actual view/evidence routes and manual migration', () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL) throw new Error('Refusing inherited DATABASE_URL');
    if ((statSync(configPath).mode & 0o077) !== 0) throw new Error('Fixture config must be private');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    if (config.host !== '127.0.0.1' || config.user !== 'resource_test' || !/^ologywood_resource_test_[0-9_]+$/.test(config.database) || !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error('Refusing non-disposable SQL target');
    f.pool = mysql.createPool({ ...config, timezone: 'Z', connectionLimit: 12, multipleStatements: false });
    if ((await run('SHOW TABLES')).length) throw new Error('Fixture schema must start empty');
    await run('CREATE TABLE venue_profiles (id INT PRIMARY KEY) ENGINE=InnoDB');
    await run('CREATE TABLE venue_profile_views (id INT AUTO_INCREMENT PRIMARY KEY,venueId INT NOT NULL,viewedAt DATETIME NOT NULL,KEY(venueId),KEY(viewedAt)) ENGINE=InnoDB');
    await run('CREATE TABLE booking_disputes (id INT PRIMARY KEY,reporterId INT NOT NULL,evidenceUrls TEXT,status VARCHAR(30)) ENGINE=InnoDB');
    await run(migration);
    console.log('ISSUE_11 disposable SQL engine=' + (await run('SELECT VERSION() AS v'))[0].v + '; budget/provider transport isolated');
  }, 30000);
  afterAll(async () => { await f.pool?.end(); f.pool = null; });
  beforeEach(async () => {
    vi.clearAllMocks();
    for (const table of ['security_venue_view_receipts', 'venue_profile_views', 'venue_profiles', 'booking_disputes']) await run(`TRUNCATE TABLE ${table}`);
    await run('INSERT INTO venue_profiles VALUES (5),(6)');
    await run("INSERT INTO booking_disputes VALUES (9,41,NULL,'open')");
    f.reserve.mockResolvedValue(undefined); f.release.mockResolvedValue(undefined); f.lease.mockResolvedValue(f.release);
    f.put.mockImplementation(async key => ({ key, url: `/manus-storage/${key}` }));
  });

  it('replays additive migration idempotently without modifying historical data', async () => {
    await run("INSERT INTO venue_profile_views (venueId,viewedAt) VALUES (5,'2001-01-01')");
    await run(migration); await run(migration);
    expect((await run('SELECT COUNT(*) AS n FROM venue_profile_views'))[0].n).toBe(1);
    expect((await run('SELECT COUNT(*) AS n FROM security_venue_view_receipts'))[0].n).toBe(0);
  });
  it('atomically deduplicates concurrent anonymous views across independent DB connections', async () => {
    const result = await Promise.all(Array.from({ length: 16 }, () => venueRouter.createCaller(context()).trackProfileView({ venueId: 5 })));
    expect(result.filter(row => row.recorded)).toHaveLength(1);
    expect((await run('SELECT COUNT(*) AS n FROM venue_profile_views'))[0].n).toBe(1);
    expect((await run('SELECT COUNT(*) AS n FROM security_venue_view_receipts'))[0].n).toBe(1);
  });
  it('ignores spoofed forwarded prefixes while separating venue and authenticated identities', async () => {
    await venueRouter.createCaller(context(undefined, '192.0.2.5', '198.51.100.1')).trackProfileView({ venueId: 5 });
    await venueRouter.createCaller(context(undefined, '192.0.2.5', '198.51.100.2')).trackProfileView({ venueId: 5 });
    await venueRouter.createCaller(context(undefined)).trackProfileView({ venueId: 6 });
    await venueRouter.createCaller(context(41)).trackProfileView({ venueId: 5 });
    expect((await run('SELECT COUNT(*) AS n FROM venue_profile_views'))[0].n).toBe(3);
  });
  it('retains old unlinked history but deletes only expired receipt-linked new views', async () => {
    await run("INSERT INTO venue_profile_views (id,venueId,viewedAt) VALUES (100,5,'2001-01-01'),(101,5,UTC_TIMESTAMP()-INTERVAL 91 DAY)");
    await run("INSERT INTO security_venue_view_receipts VALUES (5,REPEAT('a',64),UTC_DATE()-INTERVAL 91 DAY,101,UTC_TIMESTAMP()-INTERVAL 91 DAY)");
    await venueRouter.createCaller(context()).trackProfileView({ venueId: 5 });
    const rows = await run('SELECT id FROM venue_profile_views ORDER BY id'); expect(rows.map((row: any) => row.id)).toEqual([100,102]);
  });
  it('fails closed when the additive receipt table is missing; never falls back to a raw insert', async () => {
    await run('RENAME TABLE security_venue_view_receipts TO hidden_receipts');
    try {
      await expect(venueRouter.createCaller(context()).trackProfileView({ venueId: 5 })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect((await run('SELECT COUNT(*) AS n FROM venue_profile_views'))[0].n).toBe(0);
    } finally { await run('RENAME TABLE hidden_receipts TO security_venue_view_receipts'); }
  });
  it('does not record unknown venue IDs', async () => {
    expect(await venueRouter.createCaller(context()).trackProfileView({ venueId: 999 })).toMatchObject({ recorded: false });
    expect((await run('SELECT COUNT(*) AS n FROM venue_profile_views'))[0].n).toBe(0);
  });
  it('appends real dispute evidence sequentially without losing references and stops at ten', async () => {
    const urls: string[] = [];
    for (let i = 0; i < 10; i++) urls.push((await disputeRouter.createCaller(context(41)).uploadEvidence(evidence)).url);
    await expect(disputeRouter.createCaller(context(41)).uploadEvidence(evidence)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });
    expect(JSON.parse((await run('SELECT evidenceUrls FROM booking_disputes WHERE id=9'))[0].evidenceUrls)).toEqual(urls); expect(f.put).toHaveBeenCalledTimes(10);
  });
  it('permits only one same-owner active upload without queueing decoded bodies', async () => {
    let finish!: () => void;
    f.put.mockImplementationOnce(async key => { await new Promise<void>(resolve => { finish = resolve; }); return { key, url: `/manus-storage/${key}` }; });
    const first = disputeRouter.createCaller(context(41)).uploadEvidence(evidence);
    await vi.waitFor(() => expect(finish).toBeTypeOf('function'));
    const overlapping = await Promise.allSettled(Array.from({ length: 9 }, () => disputeRouter.createCaller(context(41)).uploadEvidence(evidence)));
    expect(overlapping.filter(result => result.status === 'fulfilled')).toHaveLength(0);
    finish(); await first;
    expect(JSON.parse((await run('SELECT evidenceUrls FROM booking_disputes WHERE id=9'))[0].evidenceUrls)).toHaveLength(1);
  });
  it('rechecks reporter after waiting on the real dispute row lock', async () => {
    const lock = await f.pool.getConnection(); await lock.beginTransaction(); await lock.execute('SELECT id FROM booking_disputes WHERE id=9 FOR UPDATE');
    const pending = uploadBoundedDisputeEvidence(41, evidence);
    const rejection = expect(pending).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await lock.execute('UPDATE booking_disputes SET reporterId=99 WHERE id=9'); await lock.commit(); lock.release();
    await rejection; expect(f.put).not.toHaveBeenCalled();
  });
  it('quota denial cannot write an object or append an evidence URL', async () => {
    f.reserve.mockRejectedValueOnce(new TRPCError({ code: 'TOO_MANY_REQUESTS' }));
    await expect(disputeRouter.createCaller(context(41)).uploadEvidence(evidence)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.put).not.toHaveBeenCalled(); expect((await run('SELECT evidenceUrls FROM booking_disputes WHERE id=9'))[0].evidenceUrls).toBeNull();
  });
});
