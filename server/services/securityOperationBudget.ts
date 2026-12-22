import { randomBytes } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import { getDb, getPool } from '../db';
import type { PoolConnection } from 'mysql2/promise';

/** Requires drizzle/manual/20261222_security_operation_budget.sql. Never creates schema at runtime. */
export type SecurityBudgetReservation = {
  operation: string;
  subjectId: string;
  units?: number;
  limit: number;
  windowSeconds: number;
};
export type SecurityLeaseRequest = {
  operation: string;
  subjectId: string;
  limit: number;
  ttlSeconds: number;
};

const unavailable = () => new TRPCError({
  code: 'SERVICE_UNAVAILABLE',
  message: 'Usage protection is temporarily unavailable. Please try again later.',
});
const quota = (retryAfterSeconds: number) => Object.assign(new TRPCError({
  code: 'TOO_MANY_REQUESTS',
  message: `Usage limit reached. Please retry in ${retryAfterSeconds} seconds.`,
}), { retryAfterSeconds });
const integer = (value: number, maximum = Number.MAX_SAFE_INTEGER) =>
  Number.isSafeInteger(value) && value > 0 && value <= maximum;
function scope(operation: string, subjectId: string): void {
  if (typeof operation !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9:._/-]{0,95}$/.test(operation) ||
      typeof subjectId !== 'string' || !subjectId.trim() || [...subjectId].length > 192 ||
      /[\u0000-\u001f\u007f]/u.test(subjectId) || subjectId !== subjectId.trim()) throw unavailable();
}
function safeCount(value: unknown): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw unavailable();
  return parsed;
}
async function transaction<T>(work: (connection: PoolConnection) => Promise<T>): Promise<T> {
  let connection: PoolConnection | undefined;
  let started = false;
  try {
    // Reuse the certificate-verified application pool; no separate credentials or TLS policy.
    if (!await getDb()) throw unavailable();
    const pool = getPool();
    if (!pool) throw unavailable();
    connection = await pool.getConnection();
    await connection.execute('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    await connection.beginTransaction();
    started = true;
    const result = await work(connection);
    await connection.commit();
    return result;
  } catch (error) {
    if (started && connection) await connection.rollback().catch(() => {});
    // Never leak driver messages, SQL, subject IDs, or credentials to tRPC clients/loggers.
    if (error instanceof TRPCError && (error.code === 'TOO_MANY_REQUESTS' || error.code === 'SERVICE_UNAVAILABLE')) throw error;
    throw unavailable();
  } finally {
    connection?.release();
  }
}

/**
 * Atomic cross-instance admission. A single row per scope is locked and reused,
 * so expired windows do not accumulate rows. Windows start at first admission,
 * use the SQL server clock, and have no refund (failed provider attempts may spend).
 * Distinct policies must use distinct operation names; changing a window fails closed.
 */
export async function reserveSecurityBudget(input: SecurityBudgetReservation): Promise<void> {
  await reserveSecurityBudgets([input]);
}

/** All scopes commit together, including new rows and window resets.
 * INSERT also locks existing rows, so canonical binary key ordering starts there.
 * Duplicate keys fail closed rather than silently undercharging or drifting policy.
 */
export async function reserveSecurityBudgets(inputs: readonly SecurityBudgetReservation[]): Promise<void> {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 32) throw unavailable();
  const policies = Array.from(inputs, input => {
    if (!input || typeof input !== 'object') throw unavailable();
    const { operation, subjectId, limit, windowSeconds } = input;
    const units = input.units === undefined ? 1 : input.units;
    scope(operation, subjectId);
    if (!integer(units) || !integer(limit) || !integer(windowSeconds, 315_360_000)) throw unavailable();
    if (units > limit) throw quota(windowSeconds);
    return { operation, subjectId, limit, windowSeconds, units };
  }).sort((a, b) => Buffer.compare(Buffer.from(a.operation), Buffer.from(b.operation)) || Buffer.compare(Buffer.from(a.subjectId), Buffer.from(b.subjectId)));
  for (let i = 1; i < policies.length; i++) {
    if (policies[i - 1].operation === policies[i].operation && policies[i - 1].subjectId === policies[i].subjectId) throw unavailable();
  }
  await transaction(async connection => {
    for (const { operation, subjectId, limit, windowSeconds, units } of policies) {
      await connection.execute(
        `INSERT INTO security_operation_budgets (operation,subjectId,windowSeconds,windowStartedAt,usedUnits)
         VALUES (?,?,?,FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))),0)
         ON DUPLICATE KEY UPDATE operation=VALUES(operation)`, [operation, subjectId, windowSeconds]);
      const [rows]: any = await connection.execute(
        `SELECT windowSeconds,windowStartedAt,usedUnits,FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))) AS dbNow
         FROM security_operation_budgets WHERE operation=? AND subjectId=? FOR UPDATE`, [operation, subjectId]);
      if (rows.length !== 1 || Number(rows[0].windowSeconds) !== windowSeconds) throw unavailable();
      const now = safeCount(rows[0].dbNow);
      let startedAt = safeCount(rows[0].windowStartedAt);
      let used = safeCount(rows[0].usedUnits);
      if (now < startedAt) throw unavailable();
      if (now >= startedAt + windowSeconds) { startedAt = now; used = 0; }
      if (units > limit - used) throw quota(Math.max(1, startedAt + windowSeconds - now));
      await connection.execute(
        'UPDATE security_operation_budgets SET windowStartedAt=?,usedUnits=? WHERE operation=? AND subjectId=?',
        [startedAt, used + units, operation, subjectId]);
    }
  });
}

/**
 * Bounded cross-instance provider admission; caller MUST set a hard, cancellable
 * operation deadline shorter than ttlSeconds. Release in finally. Crashed workers
 * recover at expiry; live leases cannot be stolen by stale release callbacks.
 */
export async function acquireSecurityLease(input: SecurityLeaseRequest): Promise<() => Promise<void>> {
  const { operation, subjectId, limit, ttlSeconds } = input;
  scope(operation, subjectId);
  if (!integer(limit, 10_000) || !integer(ttlSeconds, 3600)) throw unavailable();
  const leaseId = randomBytes(24).toString('hex');
  await transaction(async connection => {
    // This persistent scope row serializes acquisition even when no leases exist.
    await connection.execute(
      `INSERT INTO security_operation_lease_scopes (operation,subjectId) VALUES (?,?)
       ON DUPLICATE KEY UPDATE operation=VALUES(operation)`, [operation, subjectId]);
    const [clock]: any = await connection.execute('SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))) AS dbNow');
    const now = safeCount(clock[0]?.dbNow);
    await connection.execute('DELETE FROM security_operation_leases WHERE operation=? AND subjectId=? AND expiresAt<=?', [operation, subjectId, now]);
    const [rows]: any = await connection.execute(
      'SELECT COUNT(*) AS activeCount,MIN(expiresAt) AS nextExpiry FROM security_operation_leases WHERE operation=? AND subjectId=?', [operation, subjectId]);
    if (safeCount(rows[0]?.activeCount) >= limit) throw quota(Math.max(1, safeCount(rows[0].nextExpiry) - now));
    await connection.execute(
      'INSERT INTO security_operation_leases (operation,subjectId,leaseId,expiresAt) VALUES (?,?,?,?)',
      [operation, subjectId, leaseId, now + ttlSeconds]);
  });
  let released = false;
  return async () => {
    if (released) return;
    await transaction(async connection => {
      await connection.execute('DELETE FROM security_operation_leases WHERE operation=? AND subjectId=? AND leaseId=?', [operation, subjectId, leaseId]);
    });
    released = true;
  };
}
