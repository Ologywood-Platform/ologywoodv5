-- Additive billing foundation. APPLIED/VERIFIED IN TiDB AND RUNTIME RDS 2026-12-04.
-- Do not replay in either provisioned database. Parent reviewed/applied the DDL.
-- Provider IDs and mode/account provenance are immutable on quotes/operations.
CREATE TABLE IF NOT EXISTS billing_owner_locks (
 userId INT NOT NULL PRIMARY KEY, token VARCHAR(64) NULL, expiresAt BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS billing_quotes (
 id VARCHAR(64) NOT NULL PRIMARY KEY, userId INT NOT NULL, fingerprint VARCHAR(64) NOT NULL,
 mode VARCHAR(8) NOT NULL, accountId VARCHAR(191) NOT NULL, payload JSON NOT NULL,
 expiresAt BIGINT NOT NULL, createdAt BIGINT NOT NULL, INDEX billing_quote_owner(userId)
);
CREATE TABLE IF NOT EXISTS billing_operations (
 id VARCHAR(64) NOT NULL PRIMARY KEY, quoteId VARCHAR(64) NOT NULL, userId INT NOT NULL,
 idempotencyKey VARCHAR(100) NOT NULL, state VARCHAR(32) NOT NULL,
 mode VARCHAR(8) NOT NULL, accountId VARCHAR(191) NOT NULL, payload JSON NOT NULL,
 createdAt BIGINT NOT NULL, updatedAt BIGINT NOT NULL,
 UNIQUE KEY billing_operation_quote(quoteId), UNIQUE KEY billing_operation_owner_key(userId,idempotencyKey),
 INDEX billing_operation_state(userId,state)
);
CREATE TABLE IF NOT EXISTS billing_projections (
 userId INT NOT NULL PRIMARY KEY, subscriptionId VARCHAR(191) NOT NULL,
 mode VARCHAR(8) NOT NULL, accountId VARCHAR(191) NOT NULL, providerStatus VARCHAR(32) NOT NULL,
 priceId VARCHAR(191) NOT NULL, payload JSON NOT NULL, authorizationRevision INT NOT NULL DEFAULT 1,
 observedAt BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS billing_event_inbox (
 scopeKey VARCHAR(255) NOT NULL PRIMARY KEY, eventId VARCHAR(191) NOT NULL,
 mode VARCHAR(8) NOT NULL, accountId VARCHAR(191) NOT NULL, eventType VARCHAR(100) NOT NULL,
 subscriptionId VARCHAR(191) NOT NULL, state VARCHAR(24) NOT NULL, attempts INT NOT NULL DEFAULT 0,
 token VARCHAR(64) NULL, leaseUntil BIGINT NOT NULL DEFAULT 0, retryAt BIGINT NOT NULL DEFAULT 0,
 receivedAt BIGINT NOT NULL, completedAt BIGINT NULL
);
