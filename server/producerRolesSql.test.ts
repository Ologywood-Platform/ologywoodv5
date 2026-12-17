import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
// Reviewed standalone JS migration; no application database imports.
import { migrateProducerRoles, PRODUCER_ROLES_ALTER } from '../scripts/migrate-artist-producer-roles.mjs';

const cli = fileURLToPath(new URL('../scripts/migrate-artist-producer-roles.mjs', import.meta.url));
const exec = promisify(execFile);
const suite = process.env.PRODUCER_ROLES_SQL_TEST_OPT_IN === '1' ? describe : describe.skip;
let connection: Connection | undefined;
let target = '';
const statements: string[] = [];
const traced = {
  execute: async (sql: string, values?: any[]) => { statements.push(sql); return connection!.execute(sql, values); },
  query: async (sql: string, values?: any[]) => { statements.push(sql); return connection!.query(sql, values); },
};
async function rows(sql: string, values: any[] = []) {
  const [result] = await connection!.query<RowDataPacket[]>(sql, values);
  return result;
}
async function run(sql: string, values: any[] = []) { await connection!.execute(sql, values); }
async function createProfiles(extra = '') {
  await run(`CREATE TABLE artist_profiles (
    id INT PRIMARY KEY,userId INT NOT NULL,artistName VARCHAR(255) NOT NULL,
    description TEXT,genres JSON,createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY artist_user_unique(userId),
    CONSTRAINT artist_user_fk FOREIGN KEY(userId) REFERENCES users(id)
    ${extra ? `,${extra}` : ''}
  ) ENGINE=InnoDB`);
  await run("INSERT INTO artist_profiles(id,userId,artistName,description,genres) VALUES (11,1,'Legacy artist','Unchanged biography','[\"music\"]')");
}
async function profiles() { return rows('SELECT * FROM artist_profiles ORDER BY id'); }
async function ddl(table: 'artist_profiles' | 'users' | 'account_roles') {
  return (await rows(`SHOW CREATE TABLE ${table}`))[0]!['Create Table'];
}
async function structuralSnapshot() {
  return {
    columns: await rows("SELECT TABLE_NAME,COLUMN_NAME,ORDINAL_POSITION,DATA_TYPE,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT,EXTRA,CHARACTER_SET_NAME,COLLATION_NAME FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND COLUMN_NAME<>'producerRoles' ORDER BY TABLE_NAME,ORDINAL_POSITION"),
    indexes: await rows('SELECT TABLE_NAME,INDEX_NAME,NON_UNIQUE,SEQ_IN_INDEX,COLUMN_NAME,INDEX_TYPE FROM information_schema.STATISTICS WHERE TABLE_SCHEMA=DATABASE() ORDER BY TABLE_NAME,INDEX_NAME,SEQ_IN_INDEX'),
    references: await rows('SELECT TABLE_NAME,CONSTRAINT_NAME,REFERENCED_TABLE_NAME,UPDATE_RULE,DELETE_RULE FROM information_schema.REFERENTIAL_CONSTRAINTS WHERE CONSTRAINT_SCHEMA=DATABASE() ORDER BY TABLE_NAME,CONSTRAINT_NAME'),
    usersDdl: await ddl('users'), accountRolesDdl: await ddl('account_roles'),
    users: await rows('SELECT * FROM users ORDER BY id'), accountRoles: await rows('SELECT * FROM account_roles ORDER BY userId'),
  };
}
function assertReviewedStatements(readOnly = false) {
  for (const sql of statements) {
    expect(sql.startsWith('SELECT ') && sql.includes(' FROM information_schema.')
      || sql === 'SHOW CREATE TABLE artist_profiles'
      || !readOnly && ['SET SESSION lock_wait_timeout=15', PRODUCER_ROLES_ALTER].includes(sql)).toBe(true);
  }
}
const cleanEnv = (extra: Record<string, string> = {}) => ({ PATH: process.env.PATH!, HOME: process.env.HOME!, NODE_ENV: 'test', ...extra });

// These tests never import Drizzle, server/db, routers, providers, or .env loaders.
suite('producer roles: guarded disposable actual MariaDB SQL', () => {
  beforeAll(async () => {
    if (process.env.CONTROLLED_TEST_NO_EXTERNAL !== '1') throw new Error('Requires controlled offline test environment.');
    const forbidden = Object.keys(process.env).filter(key => /^(?:DATABASE_URL|DRIZZLE_DATABASE_URL|DOTENV.*|NODE_OPTIONS|REDIS.*|.*(?:DATABASE_URL|API_KEY|SECRET_KEY|ACCESS_TOKEN|PRIVATE_KEY)|STRIPE.*|AWS.*|BUILT_IN_FORGE.*|OAUTH.*|OPENAI.*|ANTHROPIC.*|SENDGRID.*|TWILIO.*|PAYPAL.*|PRODUCER_ROLES_DATABASE_URL)$/.test(key));
    if (forbidden.length) throw new Error('Refusing ambient database/provider variables.');
    target = process.env.PRODUCER_ROLES_SQL_TEST_URL || '';
    if (!/^mysql:\/\/producer_roles_test:[a-f0-9]{48}@127\.0\.0\.1:[1-9]\d{0,4}\/ologywood_producer_roles_test_[0-9]+_[0-9]+$/.test(target)) throw new Error('Requires exact guarded disposable loopback URL/user/schema.');
    if (Number(new URL(target).port) > 65535) throw new Error('Invalid disposable loopback port.');
    connection = await mysql.createConnection({ uri: target, timezone: 'Z', multipleStatements: false, connectTimeout: 10000 });
    if ((await rows('SHOW TABLES')).length) throw new Error('Refusing nonempty fixture schema.');
    const identity = (await rows('SELECT DATABASE() selectedSchema,CURRENT_USER() selectedUser,VERSION() engine'))[0]!;
    if (identity.selectedSchema !== new URL(target).pathname.slice(1) || identity.selectedUser !== 'producer_roles_test@127.0.0.1' || !String(identity.engine).includes('MariaDB')) throw new Error('Disposable database identity mismatch.');
    await run("CREATE TABLE users (id INT PRIMARY KEY,name VARCHAR(100),role ENUM('artist','venue','admin','fan') NOT NULL) ENGINE=InnoDB");
    await run('CREATE TABLE account_roles (userId INT PRIMARY KEY,accountRole VARCHAR(40) NOT NULL) ENGINE=InnoDB');
    await run("INSERT INTO users VALUES (1,'Legacy owner','artist'),(2,'Venue owner','venue'),(3,'Administrator','admin'),(4,'Listener','fan')");
    await run("INSERT INTO account_roles VALUES (1,'artist'),(2,'venue'),(3,'admin'),(4,'fan')");
    console.log(`ISOLATED_PRODUCER_ROLES_SQL engine=${identity.engine} providerCalls=0 runtimeDatabaseConnections=0`);
  }, 30000);
  afterAll(async () => { if (connection) { await connection.end(); connection = undefined; } });
  beforeEach(async () => { await run('DROP TABLE IF EXISTS artist_profiles'); statements.length = 0; });

  it('refuses missing table without issuing SET or ALTER', async () => {
    for (const mode of ['dry-run', 'apply', 'verify']) await expect(migrateProducerRoles(traced, mode)).rejects.toMatchObject({ code: 'PRODUCER_ROLES_TABLE_MISSING' });
    expect((await rows('SHOW TABLES')).map(row => Object.values(row)[0]).sort()).toEqual(['account_roles', 'users']);
    assertReviewedStatements(true);
  });
  it('refuses a view instead of an artist_profiles base table', async () => {
    await run('CREATE VIEW artist_profiles AS SELECT id,name FROM users');
    try { await expect(migrateProducerRoles(traced, 'apply')).rejects.toMatchObject({ code: 'PRODUCER_ROLES_TABLE_MISSING' }); assertReviewedStatements(true); }
    finally { await run('DROP VIEW artist_profiles'); }
  });
  it('dry-run is read-only and verify refuses a missing column', async () => {
    await createProfiles();
    const baseline = await ddl('artist_profiles');
    expect(await migrateProducerRoles(traced)).toEqual({ mode: 'dry-run', missing: ['producerRoles'], applied: [], verified: false });
    await expect(migrateProducerRoles(traced, 'verify')).rejects.toMatchObject({ code: 'PRODUCER_ROLES_COLUMN_MISSING' });
    expect(await ddl('artist_profiles')).toBe(baseline);
    assertReviewedStatements(true);
  });
  it('applies the exact single ALTER, keeps legacy row unassigned, verifies and is idempotent', async () => {
    await createProfiles();
    const before = await profiles();
    const beforeDdl = await ddl('artist_profiles');
    const structure = await structuralSnapshot();
    expect(await migrateProducerRoles(traced, 'apply')).toEqual({ mode: 'apply', missing: ['producerRoles'], applied: ['producerRoles'], verified: true });
    expect(statements.filter(sql => sql === PRODUCER_ROLES_ALTER)).toEqual(['ALTER TABLE artist_profiles ADD COLUMN producerRoles JSON NULL DEFAULT NULL']);
    expect(statements.filter(sql => sql.startsWith('SET '))).toEqual(['SET SESSION lock_wait_timeout=15']);
    expect(await profiles()).toEqual(before.map(row => ({ ...row, producerRoles: null })));
    expect(await structuralSnapshot()).toEqual(structure);
    const appliedDdl = await ddl('artist_profiles');
    expect(String(appliedDdl).split('\n').filter(line => !/^\s*`producerRoles` /.test(line)).join('\n')).toBe(beforeDdl);
    statements.length = 0;
    for (const mode of ['apply', 'verify', 'dry-run']) expect(await migrateProducerRoles(traced, mode)).toEqual({ mode, missing: [], applied: [], verified: true });
    expect(await ddl('artist_profiles')).toBe(appliedDdl);
    assertReviewedStatements(true);
  });
  it('concurrent disposable connections converge on the single compatible column', async () => {
    await createProfiles();
    const other = await mysql.createConnection({ uri: target, timezone: 'Z', multipleStatements: false });
    try {
      const result = await Promise.all([migrateProducerRoles(traced, 'apply'), migrateProducerRoles(other, 'apply')]);
      expect(result.every(value => value.verified)).toBe(true);
      expect(result.flatMap(value => value.applied)).toEqual(['producerRoles']);
      expect(await migrateProducerRoles(traced, 'verify')).toMatchObject({ verified: true });
      expect((await profiles())[0]!.producerRoles).toBeNull();
      assertReviewedStatements();
    } finally { await other.end(); }
  });
  it('stores multiple roles, omits without losing values, explicitly clears [], and queries JSON membership', async () => {
    await createProfiles();
    const structure = await structuralSnapshot();
    await migrateProducerRoles(traced, 'apply');
    await run('UPDATE artist_profiles SET producerRoles=? WHERE id=11', [JSON.stringify(['Music Producer', 'Event Producer'])]);
    const roles = (await profiles())[0]!.producerRoles;
    expect(JSON.parse(roles)).toEqual(['Music Producer', 'Event Producer']);
    await run('UPDATE artist_profiles SET description=? WHERE id=11', ['Ordinary edit omitting producerRoles']);
    expect((await profiles())[0]!.producerRoles).toBe(roles);
    await run("INSERT INTO artist_profiles(id,userId,artistName,producerRoles) VALUES(12,2,'Second producer',?)", [JSON.stringify(['Film Producer'])]);
    await run("INSERT INTO artist_profiles(id,userId,artistName) VALUES(13,4,'Unassigned artist')");
    expect((await profiles())[2]!.producerRoles).toBeNull();
    expect(await rows('SELECT id FROM artist_profiles WHERE JSON_CONTAINS(producerRoles, ?) = 1 ORDER BY id', [JSON.stringify('Event Producer')])).toEqual([{ id: 11 }]);
    expect(await rows('SELECT id FROM artist_profiles WHERE JSON_CONTAINS(producerRoles, ?) = 1 ORDER BY id', [JSON.stringify('Film Producer')])).toEqual([{ id: 12 }]);
    expect(await rows('SELECT id FROM artist_profiles WHERE JSON_CONTAINS(producerRoles, ?) = 1', [JSON.stringify('Event')])).toEqual([]);
    await run('UPDATE artist_profiles SET producerRoles=? WHERE id=11', [JSON.stringify([])]);
    expect(JSON.parse((await profiles())[0]!.producerRoles)).toEqual([]);
    expect(await rows('SELECT id FROM artist_profiles WHERE JSON_CONTAINS(producerRoles, ?) = 1', [JSON.stringify('Event Producer')])).toEqual([]);
    expect(await structuralSnapshot()).toEqual(structure);
    expect(await migrateProducerRoles(traced, 'verify')).toMatchObject({ verified: true });
    assertReviewedStatements();
  });
  it('actual MariaDB alias has an enforcing json_valid check, nullable SQL NULL and no default roles', async () => {
    await createProfiles(); await migrateProducerRoles(traced, 'apply');
    const metadata = (await rows("SELECT DATA_TYPE,COLUMN_TYPE,IS_NULLABLE,COLUMN_DEFAULT FROM information_schema.COLUMNS WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME='artist_profiles' AND COLUMN_NAME='producerRoles'"))[0]!;
    expect(metadata).toMatchObject({ DATA_TYPE: 'longtext', COLUMN_TYPE: 'longtext', IS_NULLABLE: 'YES' });
    expect(metadata.COLUMN_DEFAULT == null || metadata.COLUMN_DEFAULT === 'NULL').toBe(true);
    expect(await ddl('artist_profiles')).toMatch(/CHECK\s*\(json_valid\(`producerRoles`\)\)/i);
    const before = await profiles();
    await expect(run('UPDATE artist_profiles SET producerRoles=? WHERE id=11', ['not-json'])).rejects.toMatchObject({ errno: 4025 });
    expect(await profiles()).toEqual(before);
  });
  it.each([
    ['plain TEXT', 'producerRoles TEXT NULL DEFAULT NULL'],
    ['plain LONGTEXT alias shape without check', 'producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT NULL'],
    ['plain TEXT even with json_valid check', 'producerRoles TEXT NULL DEFAULT NULL CHECK(json_valid(producerRoles))'],
    ['wrong alias collation', 'producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci NULL DEFAULT NULL CHECK(json_valid(producerRoles))'],
    ['required JSON', 'producerRoles JSON NOT NULL'],
    ['default empty roles', "producerRoles JSON NULL DEFAULT ('[]')"],
    ['default JSON null not SQL NULL', "producerRoles JSON NULL DEFAULT ('null')"],
    ['quoted NULL not SQL NULL', "producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT 'NULL' CHECK(json_valid(producerRoles))"],
    ['wrong check target', 'producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT NULL, CHECK(json_valid(genres))'],
    ['non-enforcing tautological check', 'producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT NULL CHECK(json_valid(producerRoles) OR 1)'],
    ['inverted check', 'producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT NULL CHECK(json_valid(producerRoles)=0)'],
    ['literal impersonating check', "producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT NULL CHECK('json_valid(producerRoles)' <> '')"],
    ['comment impersonating check', "producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT NULL COMMENT 'CHECK(json_valid(`producerRoles`))'"],
    ['wrong column-name casing', 'producerroles JSON NULL DEFAULT NULL'],
    ['generated JSON', 'producerRoles JSON GENERATED ALWAYS AS (JSON_ARRAY(artistName)) VIRTUAL'],
  ])('refuses incompatible %s in every mode without any alteration', async (_label, definition) => {
    // Do not seed potentially invalid NOT NULL/default/generated fixtures.
    await run(`CREATE TABLE artist_profiles(id INT PRIMARY KEY,artistName VARCHAR(255),genres JSON,${definition}) ENGINE=InnoDB`);
    const before = await ddl('artist_profiles');
    for (const mode of ['dry-run', 'apply', 'verify']) await expect(migrateProducerRoles(traced, mode)).rejects.toMatchObject({ code: 'PRODUCER_ROLES_COLUMN_MISMATCH' });
    expect(await ddl('artist_profiles')).toBe(before);
    expect(await profiles()).toEqual([]);
    assertReviewedStatements(true);
  });
  it('accepts an actual standalone json_valid column constraint, not just inline JSON spelling', async () => {
    await createProfiles('producerRoles LONGTEXT CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL DEFAULT NULL, CONSTRAINT roles_json CHECK(json_valid(producerRoles))');
    const before = await ddl('artist_profiles');
    expect(await migrateProducerRoles(traced, 'apply')).toMatchObject({ missing: [], applied: [], verified: true });
    expect(await ddl('artist_profiles')).toBe(before);
    assertReviewedStatements(true);
  });
  it('CLI uses only its explicit target for dry-run/apply/verify and emits status, never DSN/rows', async () => {
    await createProfiles();
    for (const [mode, applied] of [['dry-run', []], ['apply', ['producerRoles']], ['verify', []]] as const) {
      const result = await exec(process.execPath, [cli, `--${mode}`], { env: cleanEnv({ PRODUCER_ROLES_DATABASE_URL: target }), timeout: 20000 });
      expect(result.stderr).toBe('');
      expect(JSON.parse(result.stdout)).toMatchObject({ mode, applied });
      expect(result.stdout).not.toContain(target);
      expect(result.stdout).not.toContain('Legacy artist');
    }
    expect((await profiles())[0]!.producerRoles).toBeNull();
  }, 60000);
  it('CLI refuses absent explicit target even with ambient DATABASE_URL, and refuses invalid arguments', async () => {
    const baseline = await rows('SHOW TABLES');
    for (const [args, env, code] of [
      [['--apply'], cleanEnv({ DATABASE_URL: 'sentinel-never-connect' }), 'PRODUCER_ROLES_TARGET_REQUIRED'],
      [['--apply'], cleanEnv({ PRODUCER_ROLES_DATABASE_URL: 'not-a-url' }), 'PRODUCER_ROLES_TARGET_INVALID'],
      [['--apply', '--verify'], cleanEnv(), 'PRODUCER_ROLES_BAD_ARGUMENT'],
    ] as const) {
      try { await exec(process.execPath, [cli, ...args], { env, timeout: 10000 }); throw new Error('Expected CLI refusal.'); }
      catch (error: any) { expect(error.code).toBe(1); expect(error.stdout).toBe(''); expect(error.stderr).toContain(code); expect(error.stderr).not.toContain('sentinel-never-connect'); expect(error.stderr).not.toContain(target); }
    }
    expect(await rows('SHOW TABLES')).toEqual(baseline);
  });
  it('invalid exported mode fails before executing SQL', async () => {
    await expect(migrateProducerRoles(traced, 'repair')).rejects.toMatchObject({ code: 'PRODUCER_ROLES_BAD_MODE' });
    expect(statements).toEqual([]);
  });
});

// Native MySQL metadata is also contract-tested offline; the disposable engine
// above is MariaDB, so this is not a claim of actual MySQL execution.
describe('producer roles migration native JSON inspection (offline)', () => {
  it('accepts true native MySQL JSON without SHOW CREATE or writes', async () => {
    const calls: string[] = [];
    const native = { execute: async (sql: string) => {
      calls.push(sql);
      return sql.includes('information_schema.TABLES')
        ? [[{ TABLE_NAME: 'artist_profiles', TABLE_TYPE: 'BASE TABLE' }]]
        : [[{ COLUMN_NAME: 'producerRoles', DATA_TYPE: 'json', COLUMN_TYPE: 'json', IS_NULLABLE: 'YES', COLUMN_DEFAULT: null, EXTRA: '' }]];
    } };
    expect(await migrateProducerRoles(native, 'verify')).toEqual({ mode: 'verify', missing: [], applied: [], verified: true });
    expect(calls).toHaveLength(2);
    expect(calls.every(sql => sql.startsWith('SELECT ') && sql.includes('information_schema.'))).toBe(true);
  });
  it('does not accept MySQL LONGTEXT even when it resembles a MariaDB alias', async () => {
    const calls: string[] = [];
    const notMariaDb = { execute: async (sql: string) => {
      calls.push(sql);
      if (sql.includes('information_schema.TABLES') && calls.length === 1) return [[{ TABLE_NAME: 'artist_profiles', TABLE_TYPE: 'BASE TABLE' }]];
      if (sql.includes('information_schema.COLUMNS')) return [[{ COLUMN_NAME: 'producerRoles', DATA_TYPE: 'longtext', COLUMN_TYPE: 'longtext', IS_NULLABLE: 'YES', COLUMN_DEFAULT: null, EXTRA: '', CHARACTER_SET_NAME: 'utf8mb4', COLLATION_NAME: 'utf8mb4_bin' }]];
      return [[]]; // MySQL has no MariaDB information_schema.SYSTEM_VARIABLES.
    } };
    await expect(migrateProducerRoles(notMariaDb, 'apply')).rejects.toMatchObject({ code: 'PRODUCER_ROLES_COLUMN_MISMATCH' });
    expect(calls).toHaveLength(3);
    expect(calls.every(sql => sql.startsWith('SELECT ') && sql.includes('information_schema.'))).toBe(true);
  });
});
