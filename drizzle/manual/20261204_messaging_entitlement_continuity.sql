-- ADDITIVE, OFFLINE-REVIEWED ONLY. Parent must inspect/apply to tooling/runtime
-- and fresh isolated QA before deploying continuity-aware source writers.
-- No historical journal replay, ALTER, backfill, runtime DDL or db:push.
-- Missing rows bootstrap into a new epoch: legacy delegation requires explicit
-- review. This is intentional fail-closed behavior, NOT silent data restoration.
CREATE TABLE IF NOT EXISTS messaging_entitlement_continuity (
 userId INT NOT NULL PRIMARY KEY,
 epoch VARCHAR(64) NOT NULL,
 generation INT NOT NULL,
 evidence JSON NOT NULL
);
