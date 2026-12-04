import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import { getDb, getPool } from '../db';
import type { BillingScope } from './billingCatalog';

export type QuoteRecord = { id: string; userId: number; fingerprint: string; mode: string; accountId: string; payload: unknown; expiresAt: number; createdAt: number };
export type OperationState = 'prepared' | 'processing' | 'awaiting_payment' | 'requires_action' | 'applied' | 'scheduled' | 'expired' | 'reconciliation_required';
export type OperationRecord = { id: string; quoteId: string; userId: number; idempotencyKey: string; state: OperationState; mode: string; accountId: string; payload: unknown; createdAt: number; updatedAt: number };
export interface BillingStore {
  withOwnerLease<T>(userId: number, work: () => Promise<T>): Promise<T>;
  assertOwnerLease?(userId: number): Promise<void>;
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
const leaseContext = new AsyncLocalStorage<{ userId: number; token: string }>();
export const durableBillingStore: BillingStore = {
  async withOwnerLease(userId, work) {
    const token = randomUUID(); const now = Date.now();
    await billingRun('INSERT IGNORE INTO billing_owner_locks (userId,expiresAt) VALUES (?,0)', [userId]);
    const acquired = await billingRun('UPDATE billing_owner_locks SET token=?,expiresAt=? WHERE userId=? AND expiresAt<?', [token, now + 900_000, userId, now]);
    if (acquired.affectedRows !== 1) throw new Error('Billing change already processing; refresh its status');
    try { return await leaseContext.run({ userId, token }, work); } finally { await billingRun('UPDATE billing_owner_locks SET token=NULL,expiresAt=0 WHERE userId=? AND token=?', [userId, token]); }
  },
  async assertOwnerLease(userId) {
    const lease = leaseContext.getStore();
    if (!lease || lease.userId !== userId) throw new Error('Billing lease unavailable');
    const now = Date.now();
    const result = await billingRun('UPDATE billing_owner_locks SET expiresAt=? WHERE userId=? AND token=? AND expiresAt>?', [now + 900_000, userId, lease.token, now]);
    if (result.affectedRows !== 1) throw new Error('Billing lease expired; reconcile before continuing');
  },
  async saveQuote(q) { await this.assertOwnerLease?.(q.userId); await billingRun('INSERT INTO billing_quotes (id,userId,fingerprint,mode,accountId,payload,expiresAt,createdAt) VALUES (?,?,?,?,?,?,?,?)', [q.id,q.userId,q.fingerprint,q.mode,q.accountId,JSON.stringify(q.payload),q.expiresAt,q.createdAt]); },
  async quote(id) { return (await billingRows<QuoteRecord>('SELECT * FROM billing_quotes WHERE id=?', [id]))[0] ?? null; },
  async operationByKey(userId,key) { return (await billingRows<OperationRecord>('SELECT * FROM billing_operations WHERE userId=? AND idempotencyKey=?', [userId,key]))[0] ?? null; },
  async operationByQuote(id) { return (await billingRows<OperationRecord>('SELECT * FROM billing_operations WHERE quoteId=?', [id]))[0] ?? null; },
  async openOperation(userId) { return (await billingRows<OperationRecord>("SELECT * FROM billing_operations WHERE userId=? AND state NOT IN ('applied','expired') ORDER BY createdAt DESC LIMIT 1", [userId]))[0] ?? null; },
  async saveOperation(o, insert = false) {
    await this.assertOwnerLease?.(o.userId);
    if (insert) await billingRun('INSERT INTO billing_operations (id,quoteId,userId,idempotencyKey,state,mode,accountId,payload,createdAt,updatedAt) VALUES (?,?,?,?,?,?,?,?,?,?)', [o.id,o.quoteId,o.userId,o.idempotencyKey,o.state,o.mode,o.accountId,JSON.stringify(o.payload),o.createdAt,o.updatedAt]);
    else await billingRun('UPDATE billing_operations SET state=?,payload=?,updatedAt=? WHERE id=? AND userId=? AND mode=? AND accountId=?', [o.state,JSON.stringify(o.payload),o.updatedAt,o.id,o.userId,o.mode,o.accountId]);
  },
};
export function scopeMatches(record: Pick<QuoteRecord, 'mode' | 'accountId'>, scope: BillingScope) { return record.mode === scope.mode && record.accountId === scope.accountId; }
