import { mysqlTable, varchar, int, bigint, json, uniqueIndex, index } from 'drizzle-orm/mysql-core';
const ms = (name: string) => bigint(name, { mode: 'number' });
export const billingOwnerLocks = mysqlTable('billing_owner_locks', {
  userId: int('userId').primaryKey(), token: varchar('token', { length: 64 }), expiresAt: ms('expiresAt').notNull().default(0),
});
export const billingQuotes = mysqlTable('billing_quotes', {
  id: varchar('id', { length: 64 }).primaryKey(), userId: int('userId').notNull(), fingerprint: varchar('fingerprint', { length: 64 }).notNull(),
  mode: varchar('mode', { length: 8 }).notNull(), accountId: varchar('accountId', { length: 191 }).notNull(),
  payload: json('payload').notNull(), expiresAt: ms('expiresAt').notNull(), createdAt: ms('createdAt').notNull(),
}, t => [index('billing_quote_owner').on(t.userId)]);
export const billingOperations = mysqlTable('billing_operations', {
  id: varchar('id', { length: 64 }).primaryKey(), quoteId: varchar('quoteId', { length: 64 }).notNull(), userId: int('userId').notNull(),
  idempotencyKey: varchar('idempotencyKey', { length: 100 }).notNull(), state: varchar('state', { length: 32 }).notNull(),
  mode: varchar('mode', { length: 8 }).notNull(), accountId: varchar('accountId', { length: 191 }).notNull(),
  payload: json('payload').notNull(), createdAt: ms('createdAt').notNull(), updatedAt: ms('updatedAt').notNull(),
}, t => [uniqueIndex('billing_operation_quote').on(t.quoteId), uniqueIndex('billing_operation_owner_key').on(t.userId, t.idempotencyKey), index('billing_operation_state').on(t.userId, t.state)]);
export const billingProjections = mysqlTable('billing_projections', {
  userId: int('userId').primaryKey(), subscriptionId: varchar('subscriptionId', { length: 191 }).notNull(),
  mode: varchar('mode', { length: 8 }).notNull(), accountId: varchar('accountId', { length: 191 }).notNull(),
  providerStatus: varchar('providerStatus', { length: 32 }).notNull(), priceId: varchar('priceId', { length: 191 }).notNull(),
  payload: json('payload').notNull(), authorizationRevision: int('authorizationRevision').notNull().default(1), observedAt: ms('observedAt').notNull(),
});
export const billingEventInbox = mysqlTable('billing_event_inbox', {
  scopeKey: varchar('scopeKey', { length: 255 }).primaryKey(), eventId: varchar('eventId', { length: 191 }).notNull(),
  mode: varchar('mode', { length: 8 }).notNull(), accountId: varchar('accountId', { length: 191 }).notNull(),
  eventType: varchar('eventType', { length: 100 }).notNull(), subscriptionId: varchar('subscriptionId', { length: 191 }).notNull(),
  state: varchar('state', { length: 24 }).notNull(), attempts: int('attempts').notNull().default(0), token: varchar('token', { length: 64 }),
  leaseUntil: ms('leaseUntil').notNull().default(0), retryAt: ms('retryAt').notNull().default(0), receivedAt: ms('receivedAt').notNull(), completedAt: ms('completedAt'),
});
