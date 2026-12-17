import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import mysql, { type Connection } from 'mysql2/promise';
import { getTableColumns } from 'drizzle-orm';
import { artistProfiles } from '../drizzle/schema';
import { migrateProducerRoles } from '../scripts/migrate-artist-producer-roles.mjs';

const suite = process.env.PRODUCER_ROLES_SQL_TEST_OPT_IN === '1' ? describe : describe.skip;
let connection: Connection;
let repository: typeof import('./db');
const target = process.env.PRODUCER_ROLES_SQL_TEST_URL || '';
const scalar = (value: unknown) => typeof value === 'boolean' ? String(Number(value)) : typeof value === 'number' ? String(value) : `'${String(value).replaceAll("'", "''")}'`;
suite('actual profile repository on guarded disposable SQL', () => {
  beforeAll(async () => {
    if (process.env.CONTROLLED_TEST_NO_EXTERNAL !== '1' || process.env.DATABASE_URL || process.env.DRIZZLE_DATABASE_URL || !/^mysql:\/\/producer_roles_test:[a-f0-9]{48}@127\.0\.0\.1:[1-9]\d{0,4}\/ologywood_producer_roles_test_[0-9]+_[0-9]+$/.test(target)) throw new Error('Refusing non-disposable persistence target');
    connection = await mysql.createConnection({ uri: target, timezone: 'Z', multipleStatements: false });
    const [tables] = await connection.query('SHOW TABLES');
    if ((tables as any[]).length) throw new Error('Persistence tests require an empty disposable database');
    const [identity] = await connection.query('SELECT DATABASE() selectedSchema, CURRENT_USER() selectedUser');
    const row = (identity as any[])[0];
    if (row.selectedSchema !== new URL(target).pathname.slice(1) || row.selectedUser !== 'producer_roles_test@127.0.0.1') throw new Error('Disposable identity mismatch');
    await connection.execute("CREATE TABLE users (id INT PRIMARY KEY,role VARCHAR(20),emailVerified BOOLEAN NOT NULL DEFAULT TRUE)");
    await connection.execute("INSERT INTO users VALUES (1,'artist',TRUE),(2,'artist',TRUE),(3,'artist',TRUE),(4,'artist',TRUE)");
    await connection.execute('CREATE TABLE artist_team_members (id INT PRIMARY KEY,userId INT NOT NULL,teamRole VARCHAR(20))');
    await connection.execute("INSERT INTO artist_team_members VALUES (1,4,'member')");
    // Use actual schema columns/types while leaving the new column to the exact migration.
    const columns = Object.values(getTableColumns(artistProfiles)).filter(c => c.name !== 'producerRoles').map(c => {
      let sql = `\`${c.name}\` ${c.getSQLType()}`;
      if (c.name === 'id') return sql + ' AUTO_INCREMENT PRIMARY KEY';
      if (c.notNull) sql += ' NOT NULL';
      if (c.hasDefault && c.default !== undefined) sql += ' DEFAULT ' + (typeof c.default === 'object' ? 'CURRENT_TIMESTAMP' : scalar(c.default));
      if (c.name === 'userId') sql += ' UNIQUE';
      return sql;
    });
    await connection.execute(`CREATE TABLE artist_profiles (${columns.join(',')})`);
    expect((await migrateProducerRoles(connection, 'apply')).applied).toEqual(['producerRoles']);
    process.env.DATABASE_URL = target; // Exact guarded disposable URL, never a runtime credential.
    repository = await import('./db');
  }, 30000);
  afterAll(async () => {
    if (repository?.getPool()) await repository.getPool()!.end();
    delete process.env.DATABASE_URL;
    if (connection) await connection.end();
  });
  it('creates and reloads canonical multi-role JSON with original category and genres', async () => {
    const row = await repository.createArtistProfile({ userId: 1, artistName: 'Music And Film Fixture', talentType: 'artist', genre: ['Jazz'], city: 'Atlanta', producerRoles: ['film_tv_producer','music_producer','music_producer'] });
    expect(row.producerRoles).toEqual(['music_producer','film_tv_producer']);
    const reloaded = await repository.getArtistProfileByUserId(1);
    expect(reloaded?.producerRoles).toEqual(row.producerRoles);
    expect(reloaded?.talentType).toBe('artist'); expect(reloaded?.genre).toEqual(['Jazz']);
    const [stored] = await connection.execute('SELECT producerRoles FROM artist_profiles WHERE userId=1');
    expect(JSON.parse((stored as any[])[0].producerRoles)).toEqual(row.producerRoles);
  });
  it('omitted specialties stay SQL NULL but read as no assigned specialties', async () => {
    const row = await repository.createArtistProfile({ userId: 2, artistName: 'Film Producer Legacy Name', talentType: 'filmmaker', genre: ['Documentaries'], city: 'Atlanta' });
    expect(row.producerRoles).toEqual([]);
    const [stored] = await connection.execute('SELECT producerRoles FROM artist_profiles WHERE userId=2');
    expect((stored as any[])[0].producerRoles).toBeNull();
  });
  it('preserves omitted role values through an unrelated profile edit', async () => {
    const row = await repository.getArtistProfileByUserId(1);
    const updated = await repository.updateArtistProfile(row!.id, { bio: 'Updated biography' });
    expect(updated?.producerRoles).toEqual(['music_producer','film_tv_producer']);
    expect(updated?.bio).toBe('Updated biography');
  });
  it('filters specialty independently across existing categories and with genre/city filters', async () => {
    await repository.createArtistProfile({ userId: 3, artistName: 'Cross Category Fixture', talentType: 'filmmaker', genre: ['Documentaries'], city: 'Atlanta', producerRoles: ['music_producer','video_content_producer'] });
    expect((await repository.searchArtists({ producerRole: 'music_producer' })).map(r => r.userId).sort()).toEqual([1,3]);
    expect((await repository.searchArtists({ producerRole: 'music_producer', genre: ['Jazz'], city: 'Atlanta' })).map(r => r.userId)).toEqual([1]);
    expect((await repository.searchArtists({ producerRole: 'film_tv_producer' })).map(r => r.userId)).toEqual([1]);
    expect(await repository.searchArtists({ producerRole: 'music_producer', city: 'Chicago' })).toEqual([]);
  });
  it('keeps existing team-member exclusions under producer specialty filtering', async () => {
    await repository.createArtistProfile({ userId: 4, artistName: 'Excluded Fixture', talentType: 'artist', producerRoles: ['music_producer'] });
    expect((await repository.searchArtists({ producerRole: 'music_producer' })).map(r => r.userId).sort()).toEqual([1,3]);
  });
  it('explicit [] clears persisted specialties and removes membership from discovery', async () => {
    const row = await repository.getArtistProfileByUserId(1);
    expect((await repository.updateArtistProfile(row!.id, { producerRoles: [] }))?.producerRoles).toEqual([]);
    expect((await repository.getArtistProfileById(row!.id))?.producerRoles).toEqual([]);
    const [stored] = await connection.execute('SELECT producerRoles FROM artist_profiles WHERE userId=1');
    expect(JSON.parse((stored as any[])[0].producerRoles)).toEqual([]);
    expect((await repository.searchArtists({ producerRole: 'music_producer' })).map(r => r.userId)).toEqual([3]);
  });
  it('normalizes malformed stored JSON shapes safely without rewriting them or account roles', async () => {
    await connection.execute('UPDATE artist_profiles SET producerRoles=? WHERE userId=2', ['{"role":"admin"}']);
    expect((await repository.getArtistProfileByUserId(2))?.producerRoles).toEqual([]);
    const [accounts] = await connection.execute('SELECT id,role FROM users ORDER BY id');
    expect(accounts).toEqual([1,2,3,4].map(id => ({ id,role: 'artist' })));
  });
});
