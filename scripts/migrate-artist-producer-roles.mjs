#!/usr/bin/env node
/**
 * Reviewed additive migration only. Never reads .env, DATABASE_URL, or row data.
 * node scripts/migrate-artist-producer-roles.mjs --dry-run | --apply | --verify
 * Explicit secret target: PRODUCER_ROLES_DATABASE_URL.
 * Optional TLS: PRODUCER_ROLES_TLS_REQUIRED=1 / PRODUCER_ROLES_TLS_CA_FILE.
 * DDL auto-commits; no backfill, default roles, repair, or migration journal.
 */
import mysql from 'mysql2/promise';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const table = 'artist_profiles';
const columnName = 'producerRoles';
export const PRODUCER_ROLES_ALTER = 'ALTER TABLE artist_profiles ADD COLUMN producerRoles JSON NULL DEFAULT NULL';
const fail = (message, code) => Object.assign(new Error(message), { code });

function nullDefault(value) {
  // MariaDB reports SQL NULL as the unquoted string NULL; quoted 'NULL' is not SQL NULL.
  return value == null || String(value).toUpperCase() === 'NULL';
}

// Tokenize SHOW CREATE, not rows. Ignore comments and string literals so neither a
// comment nor CHECK(json_valid(...)=0 OR 1) can impersonate an actual JSON check.
function ddlTokens(ddl) {
  const tokens = [];
  const pattern = /\s+|\/\*[\s\S]*?\*\/|--[^\n]*|#[^\n]*|`(?:``|[^`])*`|'(?:''|\\.|[^'\\])*'|"(?:""|\\.|[^"\\])*"|[A-Za-z_][A-Za-z0-9_$]*|./g;
  for (const match of ddl.matchAll(pattern)) {
    const text = match[0];
    if (/^\s|^\/\*|^--|^#/.test(text)) continue;
    if (text.startsWith('`')) tokens.push({ kind: 'identifier', text: text.slice(1, -1).replaceAll('``', '`') });
    else if (/^["']/.test(text)) tokens.push({ kind: 'literal', text });
    else tokens.push({ kind: /^[A-Za-z_]/.test(text) ? 'word' : 'symbol', text });
  }
  return tokens;
}
function unwrap(tokens) {
  while (tokens[0]?.text === '(' && tokens.at(-1)?.text === ')') {
    let depth = 0;
    const enclosesAll = tokens.every((token, index) => {
      if (token.kind === 'symbol' && token.text === '(') depth++;
      if (token.kind === 'symbol' && token.text === ')') depth--;
      return depth !== 0 || index === tokens.length - 1;
    });
    if (!enclosesAll) break;
    tokens = tokens.slice(1, -1);
  }
  return tokens;
}
function hasJsonColumnCheck(ddl) {
  const tokens = ddlTokens(ddl);
  for (let index = 0; index < tokens.length; index++) {
    if (tokens[index].kind !== 'word' || tokens[index].text.toUpperCase() !== 'CHECK' || tokens[index + 1]?.text !== '(') continue;
    let depth = 1;
    let end = index + 2;
    for (; end < tokens.length && depth; end++) {
      if (tokens[end].kind === 'symbol' && tokens[end].text === '(') depth++;
      if (tokens[end].kind === 'symbol' && tokens[end].text === ')') depth--;
    }
    if (depth) continue;
    if (tokens[end]?.text.toUpperCase() === 'NOT' && tokens[end + 1]?.text.toUpperCase() === 'ENFORCED') continue;
    const expression = unwrap(tokens.slice(index + 2, end - 1));
    if (expression[0]?.kind !== 'word' || expression[0].text.toLowerCase() !== 'json_valid' || expression[1]?.text !== '(' || expression.at(-1)?.text !== ')') continue;
    const argument = unwrap(expression.slice(2, -1));
    if (argument.length === 1 && ['identifier', 'word'].includes(argument[0].kind) && argument[0].text === columnName) return true;
  }
  return false;
}

/** Caller owns the dedicated connection lifetime; no runtime application imports. */
export async function migrateProducerRoles(connection, mode = 'dry-run') {
  if (!['dry-run', 'apply', 'verify'].includes(mode)) throw fail('Invalid migration mode.', 'PRODUCER_ROLES_BAD_MODE');
  const [tables] = await connection.execute(
    'SELECT TABLE_NAME,TABLE_TYPE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=?', [table],
  );
  if (tables.length !== 1 || tables[0].TABLE_NAME !== table || tables[0].TABLE_TYPE !== 'BASE TABLE') {
    throw fail('Selected database lacks the artist_profiles base table.', 'PRODUCER_ROLES_TABLE_MISSING');
  }
  const inspect = async () => {
    const [columns] = await connection.execute(
      'SELECT COLUMN_NAME,DATA_TYPE,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME=? AND COLUMN_NAME=?',
      [table, columnName],
    );
    if (!columns.length) return [columnName];
    const column = columns[0];
    const dataType = String(column.DATA_TYPE).toLowerCase();
    const type = String(column.COLUMN_TYPE).toLowerCase();
    let valid = columns.length === 1 && column.COLUMN_NAME === columnName
      && column.IS_NULLABLE === 'YES' && nullDefault(column.COLUMN_DEFAULT)
      && String(column.EXTRA || '') === '';
    if (dataType === 'json' && type === 'json') {
      // True MySQL JSON is validated by its native type.
    } else if (dataType === 'longtext' && type === 'longtext'
      && column.CHARACTER_SET_NAME === 'utf8mb4' && column.COLLATION_NAME === 'utf8mb4_bin') {
      // MariaDB normalizes JSON to this alias signature. Plain TEXT/LONGTEXT
      // without the actual column's json_valid CHECK must never be accepted.
      const [variableTables] = await connection.execute(
        'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?',
        ['information_schema', 'SYSTEM_VARIABLES'],
      );
      if (variableTables.length !== 1) throw fail('Existing producerRoles is not native JSON or a verified MariaDB JSON alias.', 'PRODUCER_ROLES_COLUMN_MISMATCH');
      const [versions] = await connection.execute(
        'SELECT GLOBAL_VALUE FROM information_schema.SYSTEM_VARIABLES WHERE VARIABLE_NAME=?', ['VERSION'],
      );
      valid = valid && versions.length === 1 && /MariaDB/i.test(String(versions[0].GLOBAL_VALUE));
      const [definitions] = await connection.query('SHOW CREATE TABLE artist_profiles');
      valid = valid && definitions.length === 1 && hasJsonColumnCheck(String(definitions[0]['Create Table'] || ''));
    } else valid = false;
    if (!valid) throw fail('Existing producerRoles does not match reviewed JSON/type/nullability/default/check; no automatic repair is permitted.', 'PRODUCER_ROLES_COLUMN_MISMATCH');
    return [];
  };
  const missing = await inspect();
  if (mode === 'verify' && missing.length) throw fail('producerRoles is missing.', 'PRODUCER_ROLES_COLUMN_MISSING');
  const applied = [];
  if (mode === 'apply' && missing.length) {
    // Validate before any write; metadata locks fail promptly on this connection.
    await connection.execute('SET SESSION lock_wait_timeout=15');
    for (let attempt = 0; attempt < 3; attempt++) {
      if (!(await inspect()).length) break;
      try {
        await connection.execute(PRODUCER_ROLES_ALTER);
        applied.push(columnName);
        break;
      } catch (error) {
        // A concurrent additive operator must still pass the exact inspection.
        if (error?.code !== 'ER_DUP_FIELDNAME' && error?.errno !== 1060) throw error;
      }
    }
    if ((await inspect()).length) throw fail('producerRoles remains missing.', 'PRODUCER_ROLES_COLUMN_MISSING');
  }
  return { mode, missing, applied, verified: mode !== 'dry-run' || missing.length === 0 };
}

async function main() {
  let connection;
  try {
    const args = process.argv.slice(2);
    if (args.length > 1 || (args.length && !['--dry-run', '--apply', '--verify'].includes(args[0]))) throw fail('Expected --dry-run, --apply, or --verify.', 'PRODUCER_ROLES_BAD_ARGUMENT');
    const rawUrl = process.env.PRODUCER_ROLES_DATABASE_URL;
    if (!rawUrl) throw fail('Explicit target secret is required.', 'PRODUCER_ROLES_TARGET_REQUIRED');
    let url;
    try { url = new URL(rawUrl); } catch { throw fail('Invalid target URL.', 'PRODUCER_ROLES_TARGET_INVALID'); }
    if (url.protocol !== 'mysql:' || !url.hostname || !url.username || !/^\/[A-Za-z0-9_$-]+$/.test(url.pathname) || url.search || url.hash) throw fail('Invalid target URL.', 'PRODUCER_ROLES_TARGET_INVALID');
    const caFile = process.env.PRODUCER_ROLES_TLS_CA_FILE;
    const ssl = caFile ? { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true }
      : process.env.PRODUCER_ROLES_TLS_REQUIRED === '1' ? { rejectUnauthorized: true } : undefined;
    connection = await mysql.createConnection({ uri: rawUrl, timezone: 'Z', multipleStatements: false, connectTimeout: 10000, ...(ssl ? { ssl } : {}) });
    console.log(JSON.stringify(await migrateProducerRoles(connection, args[0]?.slice(2) || 'dry-run')));
  } catch (error) {
    const safeCode = /^[A-Z0-9_]+$/.test(String(error?.code)) ? error.code : 'PRODUCER_ROLES_MIGRATION_FAILED';
    console.error(`Producer roles migration failed (${safeCode}); inspect the selected database securely.`);
    process.exitCode = 1;
  } finally {
    if (connection) {
      try { await connection.end(); }
      catch { console.error('Producer roles migration connection close failed.'); process.exitCode = 1; }
    }
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
