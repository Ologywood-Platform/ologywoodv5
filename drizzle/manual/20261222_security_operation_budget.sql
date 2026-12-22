-- REVIEWED ADDITIVE MANUAL MIGRATION CANDIDATE: security operation admission.
-- Install only after owner/parent review and disposable SQL validation. No runtime DDL.
-- No users, credentials, sessions, purchases or existing application tables are changed.
-- Missing tables intentionally disable protected spending/uploads (fail closed).
-- IF NOT EXISTS permits replay; it does NOT certify an existing table's shape/engine.
-- All three tables must use InnoDB and the exact binary primary keys below.
CREATE TABLE IF NOT EXISTS security_operation_budgets (
  operation VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  subjectId VARCHAR(192) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  windowSeconds INT UNSIGNED NOT NULL,
  windowStartedAt BIGINT UNSIGNED NOT NULL,
  usedUnits BIGINT UNSIGNED NOT NULL DEFAULT 0,
  PRIMARY KEY (operation, subjectId)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS security_operation_lease_scopes (
  operation VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  subjectId VARCHAR(192) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  PRIMARY KEY (operation, subjectId)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS security_operation_leases (
  operation VARCHAR(96) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  subjectId VARCHAR(192) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  leaseId CHAR(48) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  expiresAt BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (operation, subjectId, leaseId),
  INDEX security_operation_lease_expiry (expiresAt)
) ENGINE=InnoDB;

-- Counters reuse their scope row across windows. Expired leases are cleaned during
-- admission for that scope; no scheduled cleanup is required for correctness.
-- Operations accepting arbitrary high-cardinality subjects need bounded admission
-- before inventing new subjects. Retain lifetime/cumulative budget scopes forever.
-- Any manual expiry/retention job must NOT delete active or lifetime budget rows.
