import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { TRPCError } from '@trpc/server';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { getDb, getPool } from '../db';
import type { BillingScope } from './billingCatalog';

export type QuoteRecord = { id: string; userId: number; fingerprint: string; mode: string; accountId: string; payload: unknown; expiresAt: number; createdAt: number };
export type OperationState = 'prepared' | 'processing' | 'awaiting_payment' | 'requires_action' | 'applied' | 'scheduled' | 'expired' | 'reconciliation_required';
export type OperationRecord = { id: string; quoteId: string; userId: number; idempotencyKey: string; state: OperationState; mode: string; accountId: string; payload: unknown; createdAt: number; updatedAt: number };
export interface BillingStore {
  withOwnerLease<T>(userId: number, work: () => Promise<T>): Promise<T>;
  assertOwnerLease?(userId: number): Promise<void>;
  retainOwnerLease?(userId: number): void;
  saveQuote(quote: QuoteRecord): Promise<void>;
  quote(id: string): Promise<QuoteRecord | null>;
  operationByKey(userId: number, key: string): Promise<OperationRecord | null>;
  operationByQuote(id: string): Promise<OperationRecord | null>;
  openOperation(userId: number): Promise<OperationRecord | null>;
  saveOperation(operation: OperationRecord, insert?: boolean): Promise<void>;
}
export const decode = <T>(value: unknown): T => typeof value === 'string' ? JSON.parse(value) as T : value as T;
export async function billingPool() { await getDb(); const pool = getPool(); if (!pool) throw new Error('Billing persistence unavailable'); return pool; }
export async function billingRows<T>(sql: string, values: unknown[] = []): Promise<T[]> {
  const [rows] = await (await billingPool()).execute<RowDataPacket[]>(sql, values); return rows as T[];
}
export async function billingRun(sql: string, values: unknown[] = []) {
  const [result] = await (await billingPool()).execute<ResultSetHeader>(sql, values); return result;
}
/** A provider has no fencing-token primitive. Never steal an expired non-null
 * token: its previous process may still have an in-flight provider request.
 * A crashed owner needs reviewed recovery; projectors remain independent.
 * Lock order: owner lease -> user row -> EDU row. Never acquire from a projector.
 */
export function createDurableBillingStore(sql = { run: billingRun, rows: billingRows }): BillingStore {
 const leaseContext = new AsyncLocalStorage<{ userId: number; token: string; uncertain?: boolean }>();
 return {
  async withOwnerLease(userId, work) {
    if (!Number.isSafeInteger(userId) || userId < 1) throw new Error('Invalid billing owner');
    const nested = leaseContext.getStore();
    if (nested) {
      if (nested.userId !== userId) throw new Error('Cannot nest billing owners');
      await this.assertOwnerLease!(userId);
      return work();
    }
    const token = randomUUID(); const now = Date.now();
    await sql.run('INSERT IGNORE INTO billing_owner_locks (userId,expiresAt) VALUES (?,0)', [userId]);
    const acquired = await sql.run('UPDATE billing_owner_locks SET token=?,expiresAt=? WHERE userId=? AND token IS NULL AND expiresAt<?', [token, now + 900_000, userId, now]);
    if (acquired.affectedRows !== 1) throw new TRPCError({ code: 'CONFLICT', message: 'Billing change already processing or awaiting recovery; refresh its status or contact billing support' });
    const lease = { userId, token, uncertain: false };
    try { return await leaseContext.run(lease, work); } finally {
      if (!lease.uncertain) await sql.run('UPDATE billing_owner_locks SET token=NULL,expiresAt=0 WHERE userId=? AND token=?', [userId, token]);
    }
  },
  retainOwnerLease(userId) {
    const lease = leaseContext.getStore();
    if (!lease || lease.userId !== userId) throw new Error('Billing lease unavailable');
    lease.uncertain = true;
  },
  async assertOwnerLease(userId) {
    const lease = leaseContext.getStore();
    if (!lease || lease.userId !== userId) throw new Error('Billing lease unavailable');
    const now = Date.now();
    const result = await sql.run('UPDATE billing_owner_locks SET expiresAt=? WHERE userId=? AND token=? AND expiresAt>?', [now + 900_000, userId, lease.token, now]);
    if (result.affectedRows !== 1) throw new Error('Billing lease expired; reconcile before continuing');
  },
  async saveQuote(q) { await this.assertOwnerLease?.(q.userId); await sql.run('INSERT INTO billing_quotes (id,userId,fingerprint,mode,accountId,payload,expiresAt,createdAt) VALUES (?,?,?,?,?,?,?,?)', [q.id,q.userId,q.fingerprint,q.mode,q.accountId,JSON.stringify(q.payload),q.expiresAt,q.createdAt]); },
  async quote(id) { return (await sql.rows<QuoteRecord>('SELECT * FROM billing_quotes WHERE id=?', [id]))[0] ?? null; },
  async operationByKey(userId,key) { return (await sql.rows<OperationRecord>('SELECT * FROM billing_operations WHERE userId=? AND idempotencyKey=?', [userId,key]))[0] ?? null; },
  async operationByQuote(id) { return (await sql.rows<OperationRecord>('SELECT * FROM billing_operations WHERE quoteId=?', [id]))[0] ?? null; },
  async openOperation(userId) { return (await sql.rows<OperationRecord>("SELECT * FROM billing_operations WHERE userId=? AND state NOT IN ('applied','expired') ORDER BY createdAt DESC LIMIT 1", [userId]))[0] ?? null; },
  async saveOperation(o, insert = false) {
    await this.assertOwnerLease?.(o.userId);
    if (insert) await sql.run('INSERT INTO billing_operations (id,quoteId,userId,idempotencyKey,state,mode,accountId,payload,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)', [o.id,o.quoteId,o.userId,o.idempotencyKey,o.state,o.mode,o.accountId,JSON.stringify(o.payload),o.createdAt,o.updatedAt]);
    else await sql.run('UPDATE billing_operations SET state=?,payload=?,updatedAt=? WHERE id=? AND userId=? AND mode=? AND accountId=?', [o.state,JSON.stringify(o.payload),o.updatedAt,o.id,o.userId,o.mode,o.accountId]);
  },
 };
}
export const durableBillingStore = createDurableBillingStore();

/** Wrap the WHOLE legacy mutation, including reads/EDU/account writes. Do not
 * enter after acquiring a user-row lock. Reentrancy is only for same-owner
 * Checkout -> EDU; it validates the existing token without releasing it.
 */
export async function withBillingOwnerMutation<T>(userId: number, work: () => Promise<T>, store: BillingStore = durableBillingStore): Promise<T> {
  return store.withOwnerLease(userId, async () => {
    if (await store.openOperation(userId)) throw new TRPCError({ code: 'CONFLICT', message: 'A plan change or renewal schedule is unresolved. Review its status with billing support before changing billing.' });
    await store.assertOwnerLease?.(userId);
    try { return await work(); } catch (error) {
      // Unknown dependency failures may follow an accepted provider mutation.
      // Without a durable operation journal we cannot safely retry/charge after
      // a timeout. Keep the token for reviewed recovery, even after its expiry.
      if (!(error instanceof TRPCError) && !(error instanceof Error && error.name === 'EduBillingBlocked')) store.retainOwnerLease?.(userId);
      throw error;
    }
  });
}
export function scopeMatches(record: Pick<QuoteRecord, 'mode' | 'accountId'>, scope: BillingScope) { return record.mode === scope.mode && record.accountId === scope.accountId; }
