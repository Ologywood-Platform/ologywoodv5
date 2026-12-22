import { existsSync, readFileSync, statSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ pools: [] as any[], next: 0, held: 0, maxHeld: 0, put: vi.fn(), fault: '', inserts: [] as string[][] }));
// Never import the application DB module/bootstrap or read DATABASE_URL. All
// service transactions and leases are real, across independent disposable pools.
vi.mock('./db', () => ({
  getDb: async () => ({}), getArtistProfileByUserId: vi.fn(), getSubscriptionByUserId: vi.fn(),
  getPool: () => ({ getConnection: async () => {
    const connection = await f.pools[f.next++ % f.pools.length].getConnection();
    f.held++; f.maxHeld = Math.max(f.maxHeld, f.held);
    const inserts: string[] = []; f.inserts.push(inserts);
    let released = false;
    return {
      execute: async (sql: string, args: any[] = []) => {
        if (sql.startsWith('INSERT INTO security_operation_budgets')) inserts.push(`${args[0]}\0${args[1]}`);
        const result = await connection.execute(sql, args);
        if (f.fault && sql.startsWith(f.fault)) { f.fault = ''; throw new Error('fixture post-write SQL failure; sensitive details'); }
        return result;
      },
      beginTransaction: () => connection.beginTransaction(), commit: () => connection.commit(), rollback: () => connection.rollback(),
      release: () => { if (!released) { released = true; f.held--; connection.release(); } },
    };
  } }),
}));
vi.mock('./storage', () => ({ storagePut: f.put }));

import { acquireSecurityLease, reserveSecurityBudget, reserveSecurityBudgets } from './services/securityOperationBudget';
import { reserveUploadResources } from './services/resourceUploadSecurity';
import * as uploadAdmission from './services/resourceUploadSecurity';
import { uploadBoundedDisputeEvidence } from './services/disputeEvidenceSecurity';

const configPath = new URL('../.issue-11-resource-sql.json', import.meta.url);
const suite = existsSync(configPath) ? describe : describe.skip;
const base = { operation: 'fixture:account', subjectId: '1', limit: 4, windowSeconds: 86400 };
const global = { ...base, operation: 'fixture:global', subjectId: 'global', limit: 8 };
const input = { disputeId: 9, fileData: 'YWJj', mimeType: 'application/pdf' as const };
async function query(sql: string, args: any[] = []): Promise<any> { return (await f.pools[0].execute(sql, args))[0]; }
async function used(operation: string, subjectId: string) { return Number((await query('SELECT usedUnits FROM security_operation_budgets WHERE operation=? AND subjectId=?', [operation, subjectId]))[0]?.usedUnits ?? 0); }
function deferred<T = void>() { let resolve!: (value: T) => void; const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve }; }
async function storedUrls() { return JSON.parse((await query('SELECT evidenceUrls FROM booking_disputes WHERE id=9'))[0].evidenceUrls || '[]'); }
async function snapshot() { return JSON.parse(JSON.stringify(await query('SELECT * FROM security_operation_budgets ORDER BY operation,subjectId'))); }

suite('mxywx7qp-3 real services / guarded disposable SQL', () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL || process.env.CONTROLLED_TEST_NO_EXTERNAL !== '1') throw new Error('Requires secret-free controlled runner');
    if ((statSync(configPath).mode & 0o077) !== 0) throw new Error('Fixture config must be private');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    if (config.host !== '127.0.0.1' || config.user !== 'resource_test' || !/^ologywood_resource_test_[0-9_]+$/.test(config.database) || !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error('Refusing non-disposable SQL target');
    // Deliberately one connection per pool: nested acquisitions would hang.
    for (let i = 0; i < 2; i++) f.pools.push(mysql.createPool({ ...config, connectionLimit: 1, timezone: 'Z' }));
    if ((await query('SHOW TABLES')).length) throw new Error('Fixture schema must start empty');
    const ddl = readFileSync('drizzle/manual/20261222_security_operation_budget.sql', 'utf8').replace(/^--.*$/gm, '');
    for (const statement of ddl.split(';').map(value => value.trim()).filter(Boolean)) await query(statement);
    await query('CREATE TABLE booking_disputes (id INT PRIMARY KEY,reporterId INT NOT NULL,evidenceUrls TEXT,status VARCHAR(30)) ENGINE=InnoDB');
    console.log(`RECHECK_RESOURCE_SQL engine=${(await query('SELECT VERSION() AS version'))[0].version}; two independent one-connection pools; real quota/lease/evidence services; storage mocked`);
  }, 30000);
  beforeEach(async () => {
    expect(f.held).toBe(0); f.next = 0; f.maxHeld = 0; f.fault = ''; f.inserts = []; vi.clearAllMocks();
    for (const table of ['security_operation_leases', 'security_operation_lease_scopes', 'security_operation_budgets', 'booking_disputes']) await query(`DELETE FROM ${table}`);
    await query("INSERT INTO booking_disputes VALUES (9,41,NULL,'open')");
    f.put.mockImplementation(async (key: string) => { expect(f.held).toBe(0); return { key, url: `/manus-storage/${key}` }; });
  });
  afterAll(async () => { vi.restoreAllMocks(); for (const pool of f.pools) await pool.end(); f.pools = []; });

  it('rolls back newly created account scopes if a global scope denies admission', async () => {
    await reserveSecurityBudget({ ...global, units: 8 });
    const before = await snapshot();
    await expect(reserveSecurityBudgets([global, base])).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await snapshot()).toEqual(before);
  });
  it('rolls back global updates and newly inserted rows if a later account scope denies', async () => {
    const account = { ...base, operation: 'zz:account', units: 4 };
    await reserveSecurityBudget(account); const before = await snapshot();
    await expect(reserveSecurityBudgets([global, { ...account, units: 1 }])).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await snapshot()).toEqual(before);
  });
  it('rolls back earlier expired-window resets when any later scope denies', async () => {
    await reserveSecurityBudgets([{ ...global, units: 8 }, { ...base, units: 4 }]);
    await query('UPDATE security_operation_budgets SET windowStartedAt=FLOOR(UNIX_TIMESTAMP())-86401 WHERE operation=?', [base.operation]);
    const before = await snapshot();
    await expect(reserveSecurityBudgets([base, global])).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await snapshot()).toEqual(before);
  });
  it('rolls back every scope on injected failure after a durable write', async () => {
    f.fault = 'UPDATE security_operation_budgets';
    await expect(reserveSecurityBudgets([global, base])).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(await snapshot()).toEqual([]);
  });
  it('admits exact account/global bounds concurrently across independent pools with reversed input order', async () => {
    const policies = [global, base];
    const result = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => reserveSecurityBudgets(i % 2 ? policies : [...policies].reverse())));
    expect(result.filter(row => row.status === 'fulfilled')).toHaveLength(4);
    expect(result.filter(row => row.status === 'rejected').every((row: any) => row.reason.code === 'TOO_MANY_REQUESTS')).toBe(true);
    expect(await used(base.operation, '1')).toBe(4); expect(await used(global.operation, 'global')).toBe(4);
    expect(f.inserts.filter(row => row.length === 2).every(row => row[0] < row[1])).toBe(true);
  });
  it('canonical ordering serializes overlapping account/global sets without deadlock or lost counts', async () => {
    const a = { ...base, operation: 'fixture:a', limit: 30 }; const z = { ...base, operation: 'fixture:z', limit: 30 };
    const result = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => reserveSecurityBudgets(i % 2 ? [z, a] : [a, z])));
    expect(result.every(row => row.status === 'fulfilled')).toBe(true);
    expect(await used(a.operation, '1')).toBe(12); expect(await used(z.operation, '1')).toBe(12);
  });
  it('admits exactly the shared allowance across independent accounts and rolls back the losing accounts', async () => {
    const result = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => reserveSecurityBudgets([global, { ...base, subjectId: String(i), limit: 10 }])));
    expect(result.filter(row => row.status === 'fulfilled')).toHaveLength(8);
    expect(result.filter(row => row.status === 'rejected').every((row: any) => row.reason.code === 'TOO_MANY_REQUESTS')).toBe(true);
    expect(await used(global.operation, 'global')).toBe(8);
    expect(await query('SELECT * FROM security_operation_budgets WHERE operation=?', [base.operation])).toHaveLength(8);
  });
  it('uses binary canonical order including case and non-ASCII subjects on real SQL keys', async () => {
    await reserveSecurityBudgets(['ä', 'z', 'a', 'A'].map(subjectId => ({ ...base, subjectId })));
    expect(f.inserts.find(row => row.length === 4)).toEqual(['A', 'a', 'z', 'ä'].map(subject => `${base.operation}\0${subject}`));
  });
  it('account-denied repeated upload reservations cannot consume ANY global allowance', async () => {
    await reserveUploadResources(41, 3);
    await query("UPDATE security_operation_budgets SET usedUnits=30 WHERE operation='uploads:owner:day' AND subjectId='41'");
    const before = await snapshot();
    for (let i = 0; i < 6; i++) await expect(reserveUploadResources(41, 3)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await snapshot()).toEqual(before);
    await reserveUploadResources(42, 3);
    expect(await used('uploads:global:day', 'global')).toBe(2); expect(await used('uploads:global:bytes:day', 'global')).toBe(6);
  });
  it('per-dispute denial rolls back every owner/global scope in the same reservation', async () => {
    const receipt = { operation: 'evidence:dispute:count', subjectId: '9', limit: 10, units: 10, windowSeconds: 315360000 };
    await reserveSecurityBudget(receipt); const before = await snapshot();
    await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await snapshot()).toEqual(before); expect(f.put).not.toHaveBeenCalled(); expect(await storedUrls()).toEqual([]);
  });
  it('per-dispute byte denial does not consume its count receipt or any owner/global units', async () => {
    await reserveSecurityBudget({ operation: 'evidence:dispute:bytes', subjectId: '9', limit: 50000000, units: 50000000, windowSeconds: 315360000 });
    const before = await snapshot();
    await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await snapshot()).toEqual(before); expect(f.put).not.toHaveBeenCalled();
  });
  it('releases every DB connection/row lock before storage waits and supports a concurrent append', async () => {
    const entered = deferred(); const finish = deferred();
    f.put.mockImplementationOnce(async (key: string) => { expect(f.held).toBe(0); entered.resolve(); await finish.promise; return { key, url: `/manus-storage/${key}` }; });
    const pending = uploadBoundedDisputeEvidence(41, input); await entered.promise;
    try {
      expect(f.held).toBe(0);
      const conn = await f.pools[1].getConnection();
      try {
        await conn.execute('SET innodb_lock_wait_timeout=1'); await conn.beginTransaction();
        await conn.execute('SELECT id FROM booking_disputes WHERE id=9 FOR UPDATE');
        await conn.execute('UPDATE booking_disputes SET evidenceUrls=? WHERE id=9', [JSON.stringify(['/concurrent-evidence'])]); await conn.commit();
      } finally { conn.release(); }
    } finally { finish.resolve(); }
    const result = await pending;
    expect(await storedUrls()).toEqual(['/concurrent-evidence', result.url]);
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0);
  });
  it.each([0, 9])('two real service finalizations preserve concurrent append integrity at initial count %i', async initial => {
    // Isolate ONLY the outer one-owner scheduler to force stale preflight snapshots.
    // Real multi-scope reservations, SQL transactions, row locks, and finalization
    // are unchanged. Production's durable owner lease is an additional guard.
    const admission = vi.spyOn(uploadAdmission, 'withUploadAdmission').mockImplementation(async (_owner, work) => work(new AbortController().signal));
    const finish = deferred(); let entered = 0;
    const existing = Array.from({ length: initial }, (_, i) => `/existing-${i}`);
    await query('UPDATE booking_disputes SET evidenceUrls=? WHERE id=9', [JSON.stringify(existing)]);
    f.put.mockImplementation(async (key: string) => { entered++; await finish.promise; return { key, url: `/manus-storage/${key}` }; });
    const pending = [uploadBoundedDisputeEvidence(41, input), uploadBoundedDisputeEvidence(41, input)];
    // Attach both rejection handlers before releasing either provider result.
    const outcomes = Promise.allSettled(pending);
    try {
      await vi.waitFor(() => expect(entered).toBe(2)); expect(f.held).toBe(0); finish.resolve();
      const results = await outcomes;
      const admitted = results.filter(row => row.status === 'fulfilled') as PromiseFulfilledResult<any>[];
      expect(admitted).toHaveLength(initial === 9 ? 1 : 2);
      const urls = await storedUrls();
      expect(urls.slice(0, initial)).toEqual(existing);
      expect(urls.slice(initial).sort()).toEqual(admitted.map(row => row.value.url).sort());
      expect(new Set(urls).size).toBe(urls.length);
      if (initial === 9) expect((results.find(row => row.status === 'rejected') as PromiseRejectedResult).reason.code).toBe('PRECONDITION_FAILED');
    } finally { finish.resolve(); await outcomes; admission.mockRestore(); }
  });
  it.each([
    { sql: 'reporterId=99', code: 'FORBIDDEN' },
    { sql: "status='resolved'", code: 'BAD_REQUEST' },
    { sql: "evidenceUrls='{}'", code: 'PRECONDITION_FAILED' },
    { sql: `evidenceUrls='${JSON.stringify(Array(10).fill('/existing'))}'`, code: 'PRECONDITION_FAILED' },
  ])('final locked append revalidates a concurrent change: $sql', async ({ sql, code }) => {
    f.put.mockImplementationOnce(async (key: string) => { expect(f.held).toBe(0); await query(`UPDATE booking_disputes SET ${sql} WHERE id=9`); return { key, url: `/manus-storage/${key}` }; });
    await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toMatchObject({ code });
    expect(await used('evidence:dispute:count', '9')).toBe(1); expect(await used('uploads:global:day', 'global')).toBe(1);
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0); expect(f.held).toBe(0);
  });
  it('preserves existing nine references and stops at ten without further provider work', async () => {
    const existing = Array.from({ length: 9 }, (_, i) => `/existing-${i}`);
    await query('UPDATE booking_disputes SET evidenceUrls=? WHERE id=9', [JSON.stringify(existing)]);
    const result = await uploadBoundedDisputeEvidence(41, input);
    expect(await storedUrls()).toEqual([...existing, result.url]);
    await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' }); expect(f.put).toHaveBeenCalledOnce();
  });
  it('retains charged failed-provider receipts but releases connections and both leases', async () => {
    f.put.mockRejectedValueOnce(new Error('fixture provider failed'));
    const error = await uploadBoundedDisputeEvidence(41, input).catch(error => error);
    expect(error.code).toBe('SERVICE_UNAVAILABLE'); expect(error.message).not.toContain('fixture provider'); expect(error.cause).toBeUndefined();
    expect(await used('evidence:dispute:count', '9')).toBe(1); expect(await used('evidence:dispute:bytes', '9')).toBe(3);
    expect(await used('uploads:global:day', 'global')).toBe(1); expect(await storedUrls()).toEqual([]);
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0); expect(f.held).toBe(0);
  });
  it('bounds failed/unreferenced objects with ten retained persisted receipts and no automatic refund', async () => {
    // Pretend provider succeeds but closes the dispute before each final append.
    f.put.mockImplementation(async (key: string) => { await query("UPDATE booking_disputes SET status='resolved' WHERE id=9"); return { key, url: `/manus-storage/${key}` }; });
    for (let i = 0; i < 10; i++) {
      await query("UPDATE booking_disputes SET status='open' WHERE id=9");
      await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    }
    await query("UPDATE booking_disputes SET status='open' WHERE id=9");
    const before = await snapshot();
    await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(await snapshot()).toEqual(before); expect(f.put).toHaveBeenCalledTimes(10); expect(await storedUrls()).toEqual([]);
  });
  it('retains bounded receipts on post-upload append failure without returning success', async () => {
    f.fault = 'UPDATE booking_disputes';
    await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(await storedUrls()).toEqual([]); expect(await used('evidence:dispute:count', '9')).toBe(1);
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0); expect(f.held).toBe(0);
  });
  it('never persists a late storage result after cancellation', async () => {
    const controller = new AbortController(); vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(controller.signal);
    f.put.mockImplementationOnce(async (key: string) => { controller.abort(new Error('fixture deadline')); return { key, url: `/manus-storage/${key}` }; });
    await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toThrow('fixture deadline');
    expect(await storedUrls()).toEqual([]); expect(await used('evidence:dispute:count', '9')).toBe(1);
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0); vi.restoreAllMocks();
  });
  it('preserves eight active global uploads while storage waits without holding DB capacity', async () => {
    const finish = deferred(); let entered = 0;
    f.put.mockImplementation(async (key: string) => { entered++; await finish.promise; return { key, url: `/manus-storage/${key}` }; });
    const pending: Promise<any>[] = [];
    try {
      for (let i = 0; i < 9; i++) await query("INSERT INTO booking_disputes VALUES (?,?,NULL,'open')", [100 + i, 1000 + i]);
      for (let i = 0; i < 8; i++) pending.push(uploadBoundedDisputeEvidence(1000 + i, { ...input, disputeId: 100 + i }));
      await vi.waitFor(() => expect(entered).toBe(8)); expect(f.held).toBe(0);
      expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(16);
      await expect(uploadBoundedDisputeEvidence(1008, { ...input, disputeId: 108 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(entered).toBe(8); expect(f.held).toBe(0);
    } finally { finish.resolve(); await Promise.all(pending); }
    expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(0);
  });
  it('honors eight already persisted global leases even when the local process is idle', async () => {
    const releases: Array<() => Promise<void>> = [];
    try {
      for (let i = 0; i < 8; i++) releases.push(await acquireSecurityLease({ operation: 'uploads:global:active', subjectId: 'global', limit: 8, ttlSeconds: 90 }));
      await expect(uploadBoundedDisputeEvidence(41, input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(f.put).not.toHaveBeenCalled(); expect(await snapshot()).toEqual([]);
      expect(await query("SELECT * FROM security_operation_leases WHERE operation='uploads:owner:active'")).toHaveLength(0);
      expect(await query('SELECT * FROM security_operation_leases')).toHaveLength(8);
    } finally { await Promise.all(releases.map(release => release())); }
  });
});
