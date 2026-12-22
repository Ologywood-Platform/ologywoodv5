import { beforeEach, describe, expect, it, vi } from 'vitest';
const fixture = vi.hoisted(() => ({ getDb: vi.fn(), getPool: vi.fn(), connection: { execute: vi.fn(), beginTransaction: vi.fn(), commit: vi.fn(), rollback: vi.fn(), release: vi.fn() }, pool: { getConnection: vi.fn() } }));
vi.mock('./db', () => ({ getDb: fixture.getDb, getPool: fixture.getPool }));
import { acquireSecurityLease, reserveSecurityBudget, reserveSecurityBudgets } from './services/securityOperationBudget';
const base = { operation: 'fixture.account', subjectId: 'account:1', limit: 10, windowSeconds: 60 };
beforeEach(() => {
  vi.resetAllMocks(); fixture.getDb.mockResolvedValue({}); fixture.getPool.mockReturnValue(fixture.pool); fixture.pool.getConnection.mockResolvedValue(fixture.connection);
  fixture.connection.execute.mockResolvedValue([[]]); fixture.connection.beginTransaction.mockResolvedValue(undefined); fixture.connection.rollback.mockResolvedValue(undefined); fixture.connection.commit.mockResolvedValue(undefined);
});
describe('durable security admission — fail-closed boundaries', () => {
  for (const overrides of [
    { operation: '' }, { operation: undefined }, { operation: 'x'.repeat(97) }, { operation: 'bad sql?' },
    { subjectId: '' }, { subjectId: ' account:1' }, { subjectId: 'x\n' }, { subjectId: 'x'.repeat(193) },
    { limit: 0 }, { limit: Number.NaN }, { units: null }, { units: 0 }, { units: -1 }, { units: 0.5 }, { units: Number.MAX_SAFE_INTEGER + 1 },
    { windowSeconds: 0 }, { windowSeconds: -1 }, { windowSeconds: 0.1 }, { windowSeconds: Number.POSITIVE_INFINITY },
  ]) {
    it(`rejects invalid budget input ${JSON.stringify(overrides)} without touching SQL`, async () => {
      await expect(reserveSecurityBudget({ ...base, ...overrides } as any)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(fixture.getDb).not.toHaveBeenCalled();
    });
  }
  for (const overrides of [{ limit: 0 }, { ttlSeconds: 0 }, { ttlSeconds: 3601 }, { ttlSeconds: 0.5 }, { subjectId: '' }]) {
    it(`rejects invalid lease input ${JSON.stringify(overrides)} without touching SQL`, async () => {
      await expect(acquireSecurityLease({ operation: base.operation, subjectId: base.subjectId, limit: 2, ttlSeconds: 60, ...overrides })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      expect(fixture.getDb).not.toHaveBeenCalled();
    });
  }
  it('rejects oversized units as a safe retryable quota without allocating rows', async () => {
    await expect(reserveSecurityBudget({ ...base, units: 11 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', retryAfterSeconds: 60 });
    expect(fixture.getDb).not.toHaveBeenCalled();
  });
  for (const target of ['getDb', 'getPool', 'getConnection', 'beginTransaction', 'execute', 'commit'] as const) {
    it(`fails closed and redacts ${target} outages`, async () => {
      const raw = new Error('sensitive SQL/driver/user details');
      if (target === 'getDb') fixture.getDb.mockRejectedValue(raw);
      else if (target === 'getPool') fixture.getPool.mockImplementation(() => { throw raw; });
      else if (target === 'getConnection') fixture.pool.getConnection.mockRejectedValue(raw);
      else if (target === 'commit') {
        fixture.connection.execute.mockImplementation(async (sql: string) => sql.startsWith('SELECT windowSeconds') ? [[{ windowSeconds: 60, windowStartedAt: 1000, usedUnits: 0, dbNow: 1000 }]] : [[]]);
        fixture.connection.commit.mockRejectedValue(raw);
      } else fixture.connection[target].mockRejectedValue(raw);
      const error = await reserveSecurityBudget(base).catch(error => error);
      expect(error.code).toBe('SERVICE_UNAVAILABLE'); expect(error.message).not.toContain('sensitive'); expect(error.cause).toBeUndefined();
      if (target === 'commit') expect(fixture.connection.rollback).toHaveBeenCalledOnce();
      if (['beginTransaction', 'execute', 'commit'].includes(target)) expect(fixture.connection.release).toHaveBeenCalledOnce();
    });
  }
  it('rejects absent DB/pool without a fallback allowance', async () => {
    fixture.getDb.mockResolvedValue(null);
    await expect(reserveSecurityBudget(base)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    fixture.getDb.mockResolvedValue({}); fixture.getPool.mockReturnValue(null);
    await expect(acquireSecurityLease({ operation: base.operation, subjectId: base.subjectId, limit: 1, ttlSeconds: 30 })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });
  it('fails closed on backward database clock movement or policy drift', async () => {
    for (const record of [{ windowSeconds: 61, windowStartedAt: 1000, usedUnits: 0, dbNow: 1000 }, { windowSeconds: 60, windowStartedAt: 1001, usedUnits: 0, dbNow: 1000 }]) {
      fixture.connection.execute.mockImplementation(async (sql: string) => sql.startsWith('SELECT windowSeconds') ? [[record]] : [[]]);
      await expect(reserveSecurityBudget(base)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    }
    expect(fixture.connection.rollback).toHaveBeenCalledTimes(2);
  });
  it.each([[], Array(33).fill(base), Array(1), [base, base], [base, null], [base, { ...base, subjectId: '' }]])('rejects invalid multi-scope input before SQL (%j)', async inputs => {
    await expect(reserveSecurityBudgets(inputs as any)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(fixture.getDb).not.toHaveBeenCalled();
  });
  it('locks every scope in canonical binary order in one transaction regardless of input order', async () => {
    fixture.connection.execute.mockImplementation(async (sql: string) => sql.startsWith('SELECT windowSeconds') ? [[{ windowSeconds: 60, windowStartedAt: 1000, usedUnits: 0, dbNow: 1000 }]] : [[]]);
    const inputs = ['z', 'ä', 'A', 'a'].map(subjectId => ({ ...base, subjectId }));
    await reserveSecurityBudgets(inputs);
    expect(fixture.connection.execute.mock.calls.filter(([sql]) => sql.startsWith('INSERT INTO')).map(([, args]) => args[1])).toEqual(['A', 'a', 'z', 'ä']);
    expect(fixture.pool.getConnection).toHaveBeenCalledOnce(); expect(fixture.connection.commit).toHaveBeenCalledOnce(); expect(fixture.connection.release).toHaveBeenCalledOnce();
  });
  it('rolls back all earlier updates and returns retry timing on a later scope denial', async () => {
    fixture.connection.execute.mockImplementation(async (sql: string, args: any[]) => sql.startsWith('SELECT windowSeconds') ? [[{ windowSeconds: 60, windowStartedAt: 1000, usedUnits: args[1] === 'z' ? 10 : 0, dbNow: 1000 }]] : [[]]);
    await expect(reserveSecurityBudgets([{ ...base, subjectId: 'z' }, { ...base, subjectId: 'a' }])).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', retryAfterSeconds: 60 });
    expect(fixture.connection.execute.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(true);
    expect(fixture.connection.rollback).toHaveBeenCalledOnce(); expect(fixture.connection.commit).not.toHaveBeenCalled(); expect(fixture.connection.release).toHaveBeenCalledOnce();
  });
});
