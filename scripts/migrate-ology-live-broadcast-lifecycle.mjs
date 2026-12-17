#!/usr/bin/env node
/**
 * Reviewed additive migration ONLY; never reads .env or runs migration history.
 * Review: node scripts/migrate-ology-live-broadcast-lifecycle.mjs --dry-run
 * Apply:  node scripts/migrate-ology-live-broadcast-lifecycle.mjs --apply
 * Verify: node scripts/migrate-ology-live-broadcast-lifecycle.mjs --verify
 * Supply the explicitly selected runtime target as the secret environment variable
 * OLOGY_LIVE_BROADCAST_DATABASE_URL (no fallback to managed DATABASE_URL).
 * Optional TLS: OLOGY_LIVE_BROADCAST_TLS_REQUIRED=1 and/or
 * OLOGY_LIVE_BROADCAST_TLS_CA_FILE=/secure/path/to/ca.pem.
 * DDL auto-commits. No backfill, row UPDATE, DROP, MODIFY, or migration journal.
 */
import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const BROADCAST_LIFECYCLE_COLUMNS = Object.freeze({
  broadcastEndedAt: 'timestamp NULL DEFAULT NULL',
  broadcastReplayEnabled: 'boolean NOT NULL DEFAULT FALSE',
});
const names = Object.keys(BROADCAST_LIFECYCLE_COLUMNS);
const table = 'ology_live_experiences';

function normalizedDefault(value) {
  if (value == null || String(value).toUpperCase() === 'NULL') return null;
  return String(value).replace(/^'(.*)'$/, '$1');
}
function validateColumn(column) {
  const name = column.COLUMN_NAME;
  const type = String(column.COLUMN_TYPE).toLowerCase();
  const extra = String(column.EXTRA || '').toLowerCase();
  const defaultValue = normalizedDefault(column.COLUMN_DEFAULT);
  const valid = name === 'broadcastEndedAt'
    ? column.DATA_TYPE === 'timestamp' && type === 'timestamp' && Number(column.DATETIME_PRECISION) === 0
      && column.IS_NULLABLE === 'YES' && defaultValue === null && extra === ''
    : name === 'broadcastReplayEnabled' && column.DATA_TYPE === 'tinyint' && type === 'tinyint(1)'
      && column.IS_NULLABLE === 'NO' && defaultValue === '0' && extra === '';
  if (!valid) throw Object.assign(new Error(`Existing ${name} does not match reviewed type/nullability/default; no automatic repair is permitted.`), { code: 'BROADCAST_COLUMN_MISMATCH' });
}

/** Caller owns connection lifetime; exported for disposable real-SQL tests. */
export async function migrateBroadcastLifecycle(connection, mode = 'dry-run') {
  if (!['dry-run', 'apply', 'verify'].includes(mode)) throw new Error('Invalid migration mode.');
  const [tables] = await connection.execute(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [table],
  );
  if (tables.length !== 1) throw Object.assign(new Error('Selected database lacks ology_live_experiences.'), { code: 'BROADCAST_TABLE_MISSING' });
  const inspect = async () => {
    const [columns] = await connection.execute(
      'SELECT COLUMN_NAME,DATA_TYPE,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,DATETIME_PRECISION FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME IN (?,?)',
      [table, ...names],
    );
    // Check all existing definitions BEFORE any DDL; incompatible types fail closed.
    for (const column of columns) validateColumn(column);
    return names.filter(name => !columns.some(column => column.COLUMN_NAME === name));
  };
  const missing = await inspect();
  if (mode === 'verify' && missing.length) throw Object.assign(new Error('Lifecycle columns are missing.'), { code: 'BROADCAST_COLUMNS_MISSING' });
  const applied = [];
  if (mode === 'apply') {
    // Use a dedicated connection for CLI deployment; blocked metadata locks fail promptly.
    await connection.execute('SET SESSION lock_wait_timeout=15');
    for (let attempt = 0; attempt < 3; attempt++) {
      const pending = await inspect();
      if (!pending.length) break;
      try {
        await connection.execute(`ALTER TABLE \`${table}\` ${pending.map(name => `ADD COLUMN \`${name}\` ${BROADCAST_LIFECYCLE_COLUMNS[name]}`).join(', ')}`);
        applied.push(...pending);
      } catch (error) {
        // Concurrent operator may have added a column after metadata inspection.
        if (error?.code !== 'ER_DUP_FIELDNAME' && error?.errno !== 1060) throw error;
      }
    }
    if ((await inspect()).length) throw Object.assign(new Error('Lifecycle columns remain missing.'), { code: 'BROADCAST_COLUMNS_MISSING' });
  }
  return { mode, missing, applied, verified: mode !== 'dry-run' || missing.length === 0 };
}

async function main() {
  let connection;
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && !['--dry-run', '--apply', '--verify'].includes(args[0]))) throw Object.assign(new Error('Expected --dry-run, --apply, or --verify.'), { code: 'BROADCAST_BAD_ARGUMENT' });
    const rawUrl = process.env.OLOGY_LIVE_BROADCAST_DATABASE_URL;
    if (!rawUrl) throw Object.assign(new Error('Explicit target secret is required.'), { code: 'BROADCAST_TARGET_REQUIRED' });
    const url = new URL(rawUrl);
    if (url.protocol !== 'mysql:' || !url.pathname.slice(1)) throw Object.assign(new Error('Invalid target URL.'), { code: 'BROADCAST_TARGET_INVALID' });
    const caFile = process.env.OLOGY_LIVE_BROADCAST_TLS_CA_FILE;
    const ssl = caFile ? { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true }
      : process.env.OLOGY_LIVE_BROADCAST_TLS_REQUIRED === '1' ? { rejectUnauthorized: true } : undefined;
    connection = await mysql.createConnection({ uri: rawUrl, timezone: 'Z', multipleStatements: false, connectTimeout: 10000, ...(ssl ? { ssl } : {}) });
    const mode = args[0]?.slice(2) || 'dry-run';
    const result = await migrateBroadcastLifecycle(connection, mode);
    console.log(JSON.stringify(result)); // Only reviewed column names/status; never target URL or row data.
  } catch (error) {
    const safeCode = /^[A-Z0-9_]+$/.test(String(error?.code)) ? error.code : 'BROADCAST_MIGRATION_FAILED';
    console.error(`Broadcast lifecycle migration failed (${safeCode}); inspect the selected database securely.`);
    process.exitCode = 1;
  } finally {
    if (connection) await connection.end();
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
