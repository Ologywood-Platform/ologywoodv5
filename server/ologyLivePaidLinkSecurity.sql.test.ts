import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import * as schema from '../drizzle/schema';

const fixture = vi.hoisted(() => ({ db: null as any, pool: null as any, checkout: vi.fn(), expire: vi.fn() }));
// Real SQL, router auth, reconciliation and participant scheduling locks. Only
// DB initialization boundary and Stripe transport use disposable fixtures.
vi.mock('./db', () => ({ getDb: async () => fixture.db, getPool: () => fixture.pool }));
vi.mock('./stripe', () => ({ stripe: { checkout: { sessions: { create: fixture.checkout, expire: fixture.expire } } } }));
import { ologyLiveRouter } from './routers/ologyLive';
import { ologyLivePhase2Router } from './routers/ologyLivePhase2';

const configPath = path.resolve(import.meta.dirname, '../.issue-04-paid-link-sql.json');
const enabled = process.env.CONTROLLED_TEST_NO_EXTERNAL === '1' && existsSync(configPath);
const suite = enabled ? describe : describe.skip;
const privateLink = 'https://meeting.example.test/private-room';
const customLink = 'https://meeting.example.test/custom-room';
const owner = () => ologyLiveRouter.createCaller({ user: { id: 9, role: 'artist' } } as any);
const fan = (id = 7) => ologyLiveRouter.createCaller({ user: { id, role: 'user' } } as any);
const phase2 = () => ologyLivePhase2Router.createCaller({ user: { id: 7, role: 'user' } } as any);
async function run(statement: string, values: any[] = []) { return (await fixture.pool.execute(statement, values))[0] as any; }
async function booking() { return (await run('SELECT * FROM ology_live_bookings ORDER BY id'))[0]; }
async function seedBooking(status = 'confirmed', paymentStatus = 'paid', link: string | null = privateLink) {
  await run("INSERT INTO ology_live_bookings (id,experienceId,fanId,talentId,scheduledAt,duration,status,amount,platformFee,paymentStatus,joinLink,platform) VALUES (101,21,7,9,'2030-12-01 20:00:00',30,?,25,3.75,?,?,'zoom')", [status, paymentStatus, link]);
}

suite('Issue 4 paid-session links — disposable MariaDB actual routes', () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL) throw new Error('Refusing inherited DATABASE_URL');
    if ((statSync(configPath).mode & 0o077) !== 0) throw new Error('Disposable SQL configuration permissions must be private');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    if (config.host !== '127.0.0.1' || config.user !== 'paid_link_test' || !/^ologywood_paid_link_test_[0-9_]+$/.test(config.database)
      || !Number.isSafeInteger(config.port) || config.port < 1024 || config.port > 65535) throw new Error('Not the guarded disposable issue-04 DB');
    fixture.pool = mysql.createPool({ ...config, timezone: 'Z', connectionLimit: 8, multipleStatements: false });
    fixture.db = drizzle(fixture.pool, { schema, mode: 'default' });
    if ((await run('SHOW TABLES')).length !== 0) throw new Error('Refusing nonempty fixture schema');
    for (const statement of [
      'CREATE TABLE users (id INT PRIMARY KEY,name VARCHAR(100),role VARCHAR(20)) ENGINE=InnoDB',
      `CREATE TABLE ology_live_experiences (id INT AUTO_INCREMENT PRIMARY KEY,talentId INT NOT NULL,title VARCHAR(255) NOT NULL,description TEXT,duration INT NOT NULL,price DECIMAL(10,2) NOT NULL,capacityType ENUM('one_on_one','small_group','broadcast') NOT NULL,maxAttendees INT DEFAULT 1,platform VARCHAR(50) NOT NULL,platformLink VARCHAR(512),linkSentAfterBooking BOOLEAN DEFAULT FALSE,category VARCHAR(50) NOT NULL,tags JSON,coverImageUrl VARCHAR(512),recurringSchedule JSON,isActive BOOLEAN NOT NULL DEFAULT TRUE,broadcastEndedAt TIMESTAMP NULL,broadcastReplayEnabled BOOLEAN NOT NULL DEFAULT FALSE,totalBookings INT DEFAULT 0,averageRating DECIMAL(3,2),createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB`,
      'CREATE TABLE artist_profiles (id INT PRIMARY KEY,userId INT,artistName VARCHAR(255)) ENGINE=InnoDB',
      'CREATE TABLE venue_profiles (id INT PRIMARY KEY,userId INT,organizationName VARCHAR(255)) ENGINE=InnoDB',
      'CREATE TABLE availability (id INT PRIMARY KEY,artistId INT,date DATE,status VARCHAR(20)) ENGINE=InnoDB',
      'CREATE TABLE venue_blocked_dates (id INT PRIMARY KEY,venueId INT,date DATE) ENGINE=InnoDB',
      'CREATE TABLE venue_recurring_blocks (id INT PRIMARY KEY,venueId INT,dayOfWeek INT,isActive BOOLEAN) ENGINE=InnoDB',
      'CREATE TABLE bookings (id INT PRIMARY KEY,artistId INT,venueId INT,eventDate DATETIME,status VARCHAR(20),bookingType VARCHAR(20),bookingSource VARCHAR(30),venueName VARCHAR(255),updatedAt DATETIME,amount DECIMAL(10,2)) ENGINE=InnoDB',
    ]) await run(statement);
    // Existing schema preparations execute only inside this disposable fixture.
    const { ensureScheduleSchema } = await import('./services/scheduleSchemaService');
    const { ensureOlogyLiveBookingsSchema } = await import('./services/ologyLiveSchemaService');
    await ensureScheduleSchema(); await ensureOlogyLiveBookingsSchema(fixture.db);
    console.log(`ISSUE_04_ISOLATED_SQL engine=${(await run('SELECT VERSION() AS version'))[0].version}; Stripe transport fixture only`);
  }, 30000);
  afterAll(async () => { await fixture.pool?.end(); fixture.pool = null; fixture.db = null; });
  beforeEach(async () => {
    for (const table of ['ology_live_bookings', 'ology_live_experiences', 'ology_live_time_slots', 'users', 'artist_profiles']) await run(`TRUNCATE TABLE \`${table}\``);
    fixture.checkout.mockReset(); fixture.checkout.mockResolvedValue({ id: 'cs_fixture', url: 'https://checkout.example.test/fixture' });
    await run("INSERT INTO users VALUES (7,'Fan','user'),(8,'Other fan','user'),(9,'Host','artist')");
    await run("INSERT INTO artist_profiles VALUES (19,9,'Host')");
    await run("INSERT INTO ology_live_experiences (id,talentId,title,duration,price,capacityType,platform,platformLink,category) VALUES (21,9,'Paid session',30,25,'one_on_one','zoom',?,'music')", [privateLink]);
    await run("INSERT INTO ology_live_time_slots (id,experienceId,talentId,startTime,endTime,scheduleTimezone,spotsTotal,spotsTaken,isAvailable) VALUES (31,21,9,'2030-12-01 20:00:00','2030-12-01 20:30:00','UTC',1,0,1)");
  });

  it('inserts an unpaid hold without a saved link; exposes it only after verified-payment fixture plus host confirmation', async () => {
    fixture.checkout.mockImplementation(async () => {
      expect(await booking()).toMatchObject({ status: 'pending', paymentStatus: 'unpaid', joinLink: null });
      return { id: 'cs_fixture', url: 'https://checkout.example.test/fixture' };
    });
    const reserved = await fan().bookExperience({ experienceId: 21, slotId: 31 });
    expect(await booking()).toMatchObject({ id: reserved.bookingId, status: 'pending', paymentStatus: 'unpaid', joinLink: null });
    expect((await fan().getMyBookingsAsFan())[0].joinLink).toBeNull();
    expect((await phase2().getMyFanSessions())[0].joinLink).toBeNull();
    await run("UPDATE ology_live_bookings SET paymentStatus='paid',paidAt=UTC_TIMESTAMP(),stripePaymentIntentId='pi_fixture' WHERE id=?", [reserved.bookingId]);
    expect((await fan().getMyBookingsAsFan())[0].joinLink).toBeNull();
    await owner().confirmBooking({ bookingId: reserved.bookingId });
    expect(await booking()).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', joinLink: privateLink });
    expect((await fan().getMyBookingsAsFan())[0].joinLink).toBe(privateLink);
    expect((await phase2().getMyFanSessions())[0].joinLink).toBe(privateLink);
  });
  it.each([
    ['pending', 'unpaid'], ['pending', 'paid'], ['confirmed', 'unpaid'], ['cancelled', 'paid'],
    ['cancelled', 'unpaid'], ['confirmed', 'refunded'], ['cancelled', 'refunded'], ['completed', 'paid'], ['no_show', 'paid'],
  ])('withholds a legacy stored link in %s/%s from both real fan routes', async (status, paymentStatus) => {
    await seedBooking(status, paymentStatus);
    for (const result of [await fan().getMyBookingsAsFan(), await phase2().getMyFanSessions({ status: 'all' })]) {
      expect(result).toHaveLength(1); expect(result[0].joinLink).toBeNull(); expect(JSON.stringify(result)).not.toContain(privateLink);
    }
    expect((await owner().getMyBookingsAsTalent())[0].joinLink).toBe(privateLink);
    expect((await booking()).joinLink).toBe(privateLink);
  });
  it.each(['cancelledAt', 'refundedAt'])('withholds inconsistent confirmed/paid rows with %s evidence', async marker => {
    await seedBooking(); await run(`UPDATE ology_live_bookings SET \`${marker}\`=UTC_TIMESTAMP() WHERE id=101`);
    expect((await fan().getMyBookingsAsFan())[0].joinLink).toBeNull();
    expect((await phase2().getMyFanSessions())[0].joinLink).toBeNull();
  });
  it('preserves per-booking links on COALESCE fallback and explicit owner link overrides', async () => {
    await seedBooking('pending', 'paid', customLink);
    await owner().confirmBooking({ bookingId: 101 }); expect((await booking()).joinLink).toBe(customLink);
    await run("UPDATE ology_live_bookings SET status='pending' WHERE id=101");
    await owner().confirmBooking({ bookingId: 101, joinLink: privateLink }); expect((await booking()).joinLink).toBe(privateLink);
  });
  it('keeps genuine zero-price confirmed reservation delivery and after-booking manual delivery', async () => {
    await run('UPDATE ology_live_experiences SET price=0 WHERE id=21');
    await fan().bookExperience({ experienceId: 21, slotId: 31 });
    expect(await booking()).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', joinLink: privateLink });
    expect(fixture.checkout).not.toHaveBeenCalled();
    await run('TRUNCATE TABLE ology_live_bookings'); await run('UPDATE ology_live_experiences SET price=25,linkSentAfterBooking=1 WHERE id=21');
    await seedBooking('pending', 'paid', null); await owner().confirmBooking({ bookingId: 101 });
    expect((await booking()).joinLink).toBeNull();
  });
  it('serializes host confirmations so a second confirmation cannot replace the link', async () => {
    await seedBooking('pending', 'paid', null);
    const results = await Promise.allSettled([
      owner().confirmBooking({ bookingId: 101, joinLink: customLink }),
      owner().confirmBooking({ bookingId: 101, joinLink: privateLink }),
    ]);
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected')).toHaveLength(1);
    expect(await booking()).toMatchObject({ status: 'confirmed', paymentStatus: 'paid' });
    expect([customLink, privateLink]).toContain((await booking()).joinLink);
  });
  it('makes concurrent cancellation terminal for subsequent fan reads regardless of confirmation ordering', async () => {
    await seedBooking('pending', 'paid', null);
    await Promise.allSettled([owner().confirmBooking({ bookingId: 101 }), fan().cancelBooking({ bookingId: 101 })]);
    expect(await booking()).toMatchObject({ status: 'cancelled' });
    expect((await fan().getMyBookingsAsFan())[0].joinLink).toBeNull();
    expect((await phase2().getMyFanSessions())[0].joinLink).toBeNull();
  });
  it('does not expose another fan account receipt', async () => {
    await seedBooking(); expect(await fan(8).getMyBookingsAsFan()).toEqual([]);
  });
});
