import { existsSync, readFileSync, statSync } from 'node:fs';
import mysql from 'mysql2/promise';
import { getTableConfig } from 'drizzle-orm/mysql-core';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { bookings } from '../drizzle/schema';

const f = vi.hoisted(() => ({ pool: null as any, fault: '', connections: new Set<number>(), effects: [] as string[] }));
// Actual creator/Drizzle insert/locks and canonical lifecycle SQL are unchanged.
// Only pool transport and unrelated PDF/workflow schema/capture boundaries are
// fixtures. Their writes use the SAME real transaction, proving creator rollback.
vi.mock('./db', async original => ({
  ...await original<typeof import('./db')>(),
  getDb: async () => ({}),
  getPool: () => ({
    execute: (...args: any[]) => f.pool.execute(...args),
    getConnection: async () => {
      const connection = await f.pool.getConnection();
      f.connections.add(connection.threadId);
      return new Proxy(connection, { get(target, key) {
        if (key === 'execute' || key === 'query') return async (...args: any[]) => {
          const text = typeof args[0] === 'string' ? args[0] : args[0].sql;
          const result = await (target[key] as any)(...args);
          if (f.fault && text.startsWith(f.fault)) { f.fault = ''; throw new Error('injected post-write SQL failure'); }
          return result;
        };
        const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
      } });
    },
  }),
}));
vi.mock('./services/riderDocumentSchemaService', () => ({ ensureRiderDocumentSchema: async () => {} }));
vi.mock('./services/bookingWorkflowSchemaService', () => ({ ensureBookingWorkflowSchema: async () => {} }));
vi.mock('./services/bookingRiderDocumentService', () => ({
  captureDefaultRiderDocumentForBooking: async () => ({ documentId: 8, versionId: 9, ownerUserId: 101, title: 'Fixture PDF' }),
  persistDefaultRiderDocumentForBooking: async (connection: any, bookingId: number) => {
    await connection.execute('INSERT INTO fixture_links (bookingId) VALUES (?)', [bookingId]);
  },
}));
vi.mock('./services/bookingWorkflowService', () => ({
  enrollNewBookingOnConnection: async (connection: any, booking: any) => {
    await connection.execute('INSERT INTO fixture_workflows (bookingId) VALUES (?)', [booking.id]);
  },
}));
import { createBookingWithRiderDocument } from './services/bookingRiderCreationService';
import { issueVenueEmailVerification, consumeVenueEmailVerification } from './db';
import { issueEmailVerification, consumeEmailVerification } from './services/authLifecycleService';
import { authVerificationAccountLimiter } from './services/authLifecycleLimits';
import { emailConfirmationService } from './services/emailConfirmationService';

const configPath = new URL('../.request-verification-lifecycle-sql.json', import.meta.url);
const suite = existsSync(configPath) ? describe : describe.skip;
async function sql(statement: string, args: any[] = []): Promise<any> { return (await f.pool.execute(statement, args))[0]; }
const request = { artistId: 61, venueId: 71, eventDate: new Date('2027-05-12T00:00:00.000Z'), eventTime: '18:00', bookingSource: 'artist_request', status: 'pending' as const, eventDetails: 'Fixture request', totalFee: '100.00' };
async function account() { return (await sql('SELECT * FROM users WHERE id=201'))[0]; }
async function venue() { return (await sql('SELECT * FROM venue_profiles WHERE id=71'))[0]; }
async function issue() { return issueVenueEmailVerification(201, 71, 'venue@example.test'); }

suite('request and venue lifecycle — guarded fresh disposable MariaDB', () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL || process.env.CONTROLLED_TEST_NO_EXTERNAL !== '1') throw new Error('Controlled env-cleared SQL runner required');
    if ((statSync(configPath).mode & 0o077) !== 0) throw new Error('SQL fixture config must be private');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    if (config.host !== '127.0.0.1' || config.user !== 'request_verify_test' || !/^ologywood_request_verify_test_[0-9_]+$/.test(config.database) || !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error('Refusing non-disposable target');
    f.pool = mysql.createPool({ ...config, timezone: 'Z', connectionLimit: 12, multipleStatements: false });
    if ((await sql('SHOW TABLES')).length) throw new Error('SQL fixture must start empty');
    await sql(`CREATE TABLE users (id INT PRIMARY KEY, openId VARCHAR(64), email VARCHAR(320), name TEXT, passwordHash VARCHAR(255), loginMethod VARCHAR(64),
      sessionVersion INT NOT NULL DEFAULT 0, emailVerified BOOLEAN NOT NULL DEFAULT FALSE, emailVerificationToken VARCHAR(255), emailVerificationSentAt TIMESTAMP(3) NULL) ENGINE=InnoDB`);
    await sql('CREATE TABLE artist_profiles (id INT PRIMARY KEY,userId INT NOT NULL) ENGINE=InnoDB');
    await sql(`CREATE TABLE venue_profiles (id INT PRIMARY KEY,userId INT NOT NULL UNIQUE,organizationName VARCHAR(255), email VARCHAR(320),
      emailVerified BOOLEAN NOT NULL DEFAULT FALSE,emailVerificationToken VARCHAR(255),emailVerificationSentAt TIMESTAMP(3) NULL) ENGINE=InnoDB`);
    // Exact actual Drizzle column SQL types, all optional unrelated fields nullable.
    const columns = getTableConfig(bookings).columns.map(column => column.name === 'id' ? '`id` INT AUTO_INCREMENT PRIMARY KEY' : `\`${column.name}\` ${column.getSQLType()} NULL`);
    await sql(`CREATE TABLE bookings (${columns.join(',')},KEY(artistId,status),KEY(venueId,status)) ENGINE=InnoDB`);
    await sql('CREATE TABLE fixture_links (bookingId INT PRIMARY KEY) ENGINE=InnoDB');
    await sql('CREATE TABLE fixture_workflows (bookingId INT PRIMARY KEY) ENGINE=InnoDB');
    await sql('CREATE TABLE fan_email_consents (id INT PRIMARY KEY,followerUserId INT,optIn BOOLEAN,revision INT,revokedAt TIMESTAMP NULL,consentVersion VARCHAR(64)) ENGINE=InnoDB');
    console.log('REQUEST_VERIFICATION_DISPOSABLE_SQL_ENGINE=' + (await sql('SELECT VERSION() AS v'))[0].v);
  }, 30_000);
  afterAll(async () => { await f.pool?.end(); });
  beforeEach(async () => {
    f.fault = ''; f.connections.clear(); authVerificationAccountLimiter.destroy();
    for (const table of ['fixture_links', 'fixture_workflows', 'bookings', 'fan_email_consents', 'artist_profiles', 'venue_profiles', 'users']) await sql(`DELETE FROM ${table}`);
    await sql("INSERT INTO users(id,email) VALUES (101,'artist@example.test'),(102,'artist2@example.test'),(201,'venue@example.test'),(202,'venue2@example.test')");
    await sql('INSERT INTO artist_profiles VALUES (61,101),(62,102)');
    await sql("INSERT INTO venue_profiles(id,userId,organizationName,email) VALUES (71,201,'Fixture Venue','venue@example.test'),(72,202,'Second Venue','venue2@example.test')");
    await sql("INSERT INTO fan_email_consents VALUES (1,201,TRUE,0,NULL,'fixture')");
  });

  it('real creator admits one of 12 concurrent same-identity requests on independent connections', async () => {
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => createBookingWithRiderDocument({ ...request, eventTime: i % 2 ? '21:00' : '18:00', eventDetails: `Changed ${i}`, totalFee: `${100 + i}.00` })));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected').every(result => (result as PromiseRejectedResult).reason.code === 'CONFLICT')).toBe(true);
    expect(f.connections.size).toBeGreaterThan(1);
    for (const table of ['bookings', 'fixture_links', 'fixture_workflows']) expect((await sql(`SELECT COUNT(*) AS n FROM ${table}`))[0].n).toBe(1);
  });
  it('pending identity ignores time/content/fee but separates artist, venue and UTC date', async () => {
    await createBookingWithRiderDocument(request);
    await expect(createBookingWithRiderDocument({ ...request, eventDate: new Date('2027-05-12T23:59:59.000Z'), eventTime: '23:00', eventDetails: 'changed', totalFee: '999.00' })).rejects.toMatchObject({ code: 'CONFLICT' });
    for (const input of [{ ...request, artistId: 62 }, { ...request, venueId: 72 }, { ...request, eventDate: new Date('2027-05-13T00:00:00.000Z') }]) await createBookingWithRiderDocument(input);
    expect((await sql('SELECT COUNT(*) AS n FROM bookings'))[0].n).toBe(4);
  });
  it.each(['cancelled', 'confirmed', 'completed'])('a %s request releases the pending-only gate', async status => {
    const row = await createBookingWithRiderDocument(request); await sql('UPDATE bookings SET status=? WHERE id=?', [status, row.id]);
    await expect(createBookingWithRiderDocument(request)).resolves.toMatchObject({ status: 'pending' });
  });
  it('ordinary venue/client bookings do not count as artist requests', async () => {
    await createBookingWithRiderDocument({ ...request, bookingSource: 'venue_dashboard' });
    await createBookingWithRiderDocument({ ...request, bookingSource: 'client_booking', venueId: 201 });
    await expect(createBookingWithRiderDocument(request)).resolves.toMatchObject({ bookingSource: 'artist_request' });
  });
  it.each(['INSERT INTO fixture_links', 'INSERT INTO fixture_workflows'])('failure after %s rolls back booking, PDF and workflow then permits retry', async fault => {
    f.fault = fault; await expect(createBookingWithRiderDocument(request)).rejects.toThrow('injected');
    for (const table of ['bookings', 'fixture_links', 'fixture_workflows']) expect((await sql(`SELECT COUNT(*) AS n FROM ${table}`))[0].n).toBe(0);
    await expect(createBookingWithRiderDocument(request)).resolves.toMatchObject({ status: 'pending' });
  });

  it('issuance persists the identical purpose-bound capability and timestamp in both records', async () => {
    const token = await issue(); expect(token).toMatch(/^venue\.[a-f0-9]{64}\.[a-f0-9]{64}$/);
    expect(await account()).toMatchObject({ emailVerificationToken: token, emailVerified: 0 });
    expect(await venue()).toMatchObject({ emailVerificationToken: token, emailVerified: 0 });
    expect((await account()).emailVerificationSentAt).toBeInstanceOf(Date); expect((await venue()).emailVerificationSentAt).toBeInstanceOf(Date);
  });
  it('only one of concurrent canonical and venue redemption wins and both verification flags commit', async () => {
    const token = await issue();
    const results = await Promise.all([consumeVenueEmailVerification(token), consumeEmailVerification(token), consumeVenueEmailVerification(token)]);
    expect(results.filter(result => result && (!('valid' in result) || result.valid))).toHaveLength(1);
    expect(await account()).toMatchObject({ emailVerified: 1, emailVerificationToken: null, emailVerificationSentAt: null });
    expect(await venue()).toMatchObject({ emailVerified: 1, emailVerificationToken: null, emailVerificationSentAt: null });
    expect(await consumeVenueEmailVerification(token)).toBeNull();
  });
  it('the existing canonical confirmation service redeems a venue issuance atomically', async () => {
    const token = await issue(); expect(await emailConfirmationService.verifyConfirmationToken(token)).toMatchObject({ valid: true, userId: 201 });
    expect((await venue()).emailVerified).toBe(1);
  });
  it('resends replace the account and venue marker and invalidate the old token', async () => {
    const old = await issue(); const current = await issue(); expect(current).not.toBe(old);
    expect(await consumeVenueEmailVerification(old)).toBeNull(); expect(await consumeVenueEmailVerification(current)).toMatchObject({ email: 'venue@example.test' });
  });
  it.each(['NULL', 'DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 24 HOUR)', 'DATE_SUB(CURRENT_TIMESTAMP(3), INTERVAL 25 HOUR)', 'DATE_ADD(CURRENT_TIMESTAMP(3), INTERVAL 1 HOUR)'])('canonical clock rejects missing/expired/future issuance %s without venue changes', async timestamp => {
    const token = await issue(); await sql(`UPDATE users SET emailVerificationSentAt=${timestamp} WHERE id=201`);
    expect(await consumeVenueEmailVerification(token)).toBeNull(); expect((await account()).emailVerified).toBe(0); expect((await venue()).emailVerified).toBe(0);
  });
  it('current-email mismatch and cleared issuance reject stale tokens without verifying either row', async () => {
    const token = await issue(); await sql("UPDATE users SET email='changed@example.test' WHERE id=201");
    expect(await consumeVenueEmailVerification(token)).toBeNull();
    await sql("UPDATE users SET email='venue@example.test',emailVerificationToken=NULL,emailVerificationSentAt=NULL WHERE id=201");
    expect(await consumeVenueEmailVerification(token)).toBeNull(); expect((await venue()).emailVerified).toBe(0);
  });
  it('a different public venue contact address is not falsely verified by account-mailbox proof', async () => {
    await sql("UPDATE venue_profiles SET email='unproved@example.test' WHERE id=71");
    const token = await issue(); expect(await consumeVenueEmailVerification(token)).toMatchObject({ email: 'venue@example.test' });
    expect((await account()).emailVerified).toBe(1); expect(await venue()).toMatchObject({ emailVerified: 0, emailVerificationToken: null });
  });
  it('an empty venue contact address retains account-mailbox venue semantics', async () => {
    await sql('UPDATE venue_profiles SET email=NULL WHERE id=71'); const token = await issue();
    await consumeVenueEmailVerification(token); expect((await venue()).emailVerified).toBe(1);
  });
  it('a generic account token cannot be used as a venue-purpose issuance', async () => {
    const token = await issueEmailVerification('venue@example.test', 201);
    expect(await consumeVenueEmailVerification(token)).toBeNull();
    expect(await consumeEmailVerification(token)).toMatchObject({ valid: true }); expect((await venue()).emailVerified).toBe(0);
  });
  it.each(['UPDATE users SET emailVerificationToken=', 'UPDATE venue_profiles SET emailVerificationToken='])('issuance failure after %s rolls back both capability records', async fault => {
    f.fault = fault; await expect(issue()).rejects.toThrow('injected');
    expect((await account()).emailVerificationToken).toBeNull(); expect((await venue()).emailVerificationToken).toBeNull();
  });
  it.each(['UPDATE users SET emailVerified=TRUE', 'UPDATE fan_email_consents', 'UPDATE venue_profiles SET emailVerified='])('consume failure after %s rolls back account, venue, token and consent together', async fault => {
    const token = await issue(); f.fault = fault; await expect(consumeVenueEmailVerification(token)).rejects.toThrow('injected');
    expect(await account()).toMatchObject({ emailVerified: 0, emailVerificationToken: token });
    expect(await venue()).toMatchObject({ emailVerified: 0, emailVerificationToken: token });
    expect((await sql('SELECT optIn,revision FROM fan_email_consents'))[0]).toMatchObject({ optIn: 1, revision: 0 });
    await expect(consumeVenueEmailVerification(token)).resolves.toMatchObject({ email: 'venue@example.test' });
  });
  it('missing purpose marker fails closed and rolls back canonical confirmation', async () => {
    const token = await issue(); await sql('UPDATE venue_profiles SET emailVerificationToken=NULL WHERE id=71');
    await expect(consumeEmailVerification(token)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await account()).toMatchObject({ emailVerified: 0, emailVerificationToken: token });
  });
});
