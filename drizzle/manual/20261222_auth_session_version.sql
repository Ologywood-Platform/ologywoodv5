-- Reviewed deployment prerequisite. Do not execute from application runtime.
-- Apply once with a migration/admin identity BEFORE deploying session-version code.
-- Existing sessions remain compatible only while their account stays at version 0.
ALTER TABLE `users` ADD COLUMN `sessionVersion` INT NOT NULL DEFAULT 0;
-- No data rewrite, token values, destructive statements or runtime grants required.
-- Rollback: keep this additive column. Never reset versions to 0 to roll back code:
-- that would re-enable previously revoked legacy sessions.
