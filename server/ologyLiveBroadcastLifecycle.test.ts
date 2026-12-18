import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import mysql, { type Pool, type RowDataPacket } from 'mysql2/promise';
import { drizzle } from 'drizzle-orm/mysql2';
import * as schema from '../drizzle/schema';
import { canonicalBroadcastEndedAt, publicLiveExperience } from './services/ologyLivePublicExperience';
// @ts-expect-error Reviewed standalone JS migration utility is exercised on real SQL below.
import { migrateBroadcastLifecycle } from '../scripts/migrate-ology-live-broadcast-lifecycle.mjs';

const isolated = vi.hoisted(() => ({ pool: null as Pool | null, db: null as any, checkout: vi.fn() }));
// Replace only database/provider transport: route, projection, reconciliation,
// schedule locking, capacity, and booking services all run their real code.
vi.mock('./db', () => ({ getDb: async () => isolated.db, getPool: () => isolated.pool }));
vi.mock('./stripe', () => ({ stripe: { checkout: { sessions: { create: isolated.checkout, expire: vi.fn() } } } }));
import { ologyLiveRouter } from './routers/ologyLive';
import { ologyLivePhase2Router } from './routers/ologyLivePhase2';

const source = 'https://youtube.com/live/AKT2wQMpC7c?feature=share';
const watch = 'https://www.youtube.com/watch?v=AKT2wQMpC7c';
const fixture = { id: 1, talentId: 1, title: 'Broadcast', duration: 15, price: '0.00', capacityType: 'broadcast', platform: 'youtube_live', platformLink: source, linkSentAfterBooking: false, isActive: true };

describe('broadcast lifecycle projection (offline)', () => {
  it('canonicalizes dates and treats legacy rows as ongoing with strict replay false', () => {
    expect(canonicalBroadcastEndedAt('2026-12-01 12:34:56')).toBe('2026-12-01T12:34:56.000Z');
    expect(canonicalBroadcastEndedAt('invalid')).toBeNull();
    expect(canonicalBroadcastEndedAt(1)).toBeNull();
    expect(publicLiveExperience(fixture as any)).toMatchObject({ broadcastEndedAt: null, broadcastReplayEnabled: false, publicBroadcastUrl: watch });
  });
  it.each([false, 0, null, undefined, 'true', '1', 2])('does not accept ambiguous replay %s', replay => {
    expect(publicLiveExperience({ ...fixture, broadcastEndedAt: new Date('2026-12-01T00:00:00Z'), broadcastReplayEnabled: replay } as any)).toMatchObject({ broadcastReplayEnabled: false, publicBroadcastUrl: null });
  });
  it.each([true, 1])('permits strict replay %s only for full public eligibility', replay => {
    const row = { ...fixture, broadcastEndedAt: '2026-12-01 00:00:00', broadcastReplayEnabled: replay };
    expect(publicLiveExperience(row as any)).toMatchObject({ broadcastReplayEnabled: true, broadcastEndedAt: '2026-12-01T00:00:00.000Z', publicBroadcastUrl: watch });
    for (const patch of [{ isActive: false }, { price: '1.00' }, { linkSentAfterBooking: true }, { platform: 'zoom' }, { capacityType: 'small_group' }, { platformLink: 'https://evil.test/video' }]) {
      const result = publicLiveExperience({ ...row, ...patch } as any);
      expect(result.publicBroadcastUrl).toBeNull();
      expect(result).not.toHaveProperty('platformLink');
      expect(result).not.toHaveProperty('recurringSchedule');
    }
  });
  it.each([true, 1])('fails closed on a legacy ended Twitch channel even with raw replay %s', replay => {
    const row = { ...fixture, platform: 'twitch', platformLink: 'https://twitch.tv/Creator_123', broadcastEndedAt: '2026-12-01 00:00:00', broadcastReplayEnabled: replay };
    expect(publicLiveExperience(row as any)).toMatchObject({ broadcastEndedAt: '2026-12-01T00:00:00.000Z', broadcastReplayEnabled: false, publicBroadcastUrl: null });
    expect(publicLiveExperience({ ...row, broadcastEndedAt: null } as any)).toMatchObject({ broadcastReplayEnabled: false, publicBroadcastUrl: 'https://www.twitch.tv/creator_123' });
  });
  it('permits a stable Twitch video replay only after explicit opt-in without publishing private source fields', () => {
    const row = { ...fixture, platform: 'twitch', platformLink: 'https://m.twitch.tv/videos/1234567890', broadcastEndedAt: '2026-12-01 00:00:00', broadcastReplayEnabled: false, recurringSchedule: { secret: true } };
    expect(publicLiveExperience(row as any)).toMatchObject({ broadcastReplayEnabled: false, publicBroadcastUrl: null });
    const replay = publicLiveExperience({ ...row, broadcastReplayEnabled: true } as any);
    expect(replay).toMatchObject({ broadcastReplayEnabled: true, publicBroadcastUrl: 'https://www.twitch.tv/videos/1234567890' });
    expect(replay).not.toHaveProperty('platformLink'); expect(replay).not.toHaveProperty('recurringSchedule');
    expect(publicLiveExperience({ ...row, platformLink: 'https://evil.test/videos/1234567890', broadcastReplayEnabled: true } as any)).toMatchObject({ broadcastReplayEnabled: false, publicBroadcastUrl: null });
  });
});

const suite = process.env.OLOGY_LIVE_BROADCAST_SQL_TEST_OPT_IN === '1' ? describe : describe.skip;
async function rows(statement: string, values: any[] = []) {
  const [result] = await isolated.pool!.query<RowDataPacket[]>(statement, values);
  return result;
}
async function run(statement: string, values: any[] = []) { await isolated.pool!.execute(statement, values); }
const caller = (id = 1, role = 'artist') => ologyLiveRouter.createCaller({ user: { id, role } } as any);
const anonymous = () => ologyLiveRouter.createCaller({ user: null } as any);
async function experience() { return (await rows('SELECT * FROM ology_live_experiences WHERE id=1'))[0]!; }
async function snapshot() {
  const result: Record<string, RowDataPacket[]> = {};
  for (const table of ['ology_live_bookings', 'ology_live_time_slots', 'artist_earnings', 'provider_settings', 'bookings', 'payments']) result[table] = await rows(`SELECT * FROM \`${table}\` ORDER BY id`);
  return result;
}

suite('broadcast lifecycle: real disposable MariaDB route and service behavior', () => {
  beforeAll(async () => {
    if (process.env.DATABASE_URL || process.env.DOTENV_CONFIG_PATH || process.env.STRIPE_SECRET_KEY) throw new Error('Refusing ambient database/provider secrets.');
    const raw = process.env.OLOGY_LIVE_BROADCAST_SQL_TEST_URL || '';
    if (!/^mysql:\/\/broadcast_lifecycle_test:[^@]+@127\.0\.0\.1:\d+\/ologywood_broadcast_lifecycle_test_[a-zA-Z0-9_]+$/.test(raw)) throw new Error('Requires exact disposable loopback URL/user/schema.');
    isolated.pool = mysql.createPool({ uri: raw, timezone: 'Z', connectionLimit: 8, multipleStatements: false });
    isolated.db = drizzle(isolated.pool, { schema, mode: 'default' });
    if ((await rows('SHOW TABLES')).length) throw new Error('Refusing nonempty fixture schema.');
    for (const statement of [
      `CREATE TABLE users (id INT PRIMARY KEY,name VARCHAR(100),role VARCHAR(20)) ENGINE=InnoDB`,
      `CREATE TABLE ology_live_experiences (id INT AUTO_INCREMENT PRIMARY KEY,talentId INT NOT NULL,title VARCHAR(255) NOT NULL,description TEXT,duration INT NOT NULL,price DECIMAL(10,2) NOT NULL,capacityType ENUM('one_on_one','small_group','broadcast') NOT NULL,maxAttendees INT DEFAULT 100,platform VARCHAR(50) NOT NULL,platformLink VARCHAR(512),linkSentAfterBooking BOOLEAN DEFAULT FALSE,category VARCHAR(50) NOT NULL,tags JSON,coverImageUrl VARCHAR(512),recurringSchedule JSON,isActive BOOLEAN NOT NULL DEFAULT TRUE,totalBookings INT DEFAULT 0,averageRating DECIMAL(3,2),createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP) ENGINE=InnoDB`,
      `CREATE TABLE artist_profiles (id INT PRIMARY KEY,userId INT,artistName VARCHAR(255)) ENGINE=InnoDB`,
      `CREATE TABLE venue_profiles (id INT PRIMARY KEY,userId INT,organizationName VARCHAR(255)) ENGINE=InnoDB`,
      `CREATE TABLE availability (id INT PRIMARY KEY,artistId INT,date DATE,status VARCHAR(20)) ENGINE=InnoDB`,
      `CREATE TABLE venue_blocked_dates (id INT PRIMARY KEY,venueId INT,date DATE) ENGINE=InnoDB`,
      `CREATE TABLE venue_recurring_blocks (id INT PRIMARY KEY,venueId INT,dayOfWeek INT,isActive BOOLEAN) ENGINE=InnoDB`,
      `CREATE TABLE bookings (id INT PRIMARY KEY,artistId INT,venueId INT,eventDate DATETIME,status VARCHAR(20),bookingType VARCHAR(20),bookingSource VARCHAR(30),venueName VARCHAR(255),updatedAt DATETIME,amount DECIMAL(10,2)) ENGINE=InnoDB`,
      `CREATE TABLE artist_earnings (id INT PRIMARY KEY,amount DECIMAL(10,2)) ENGINE=InnoDB`,
      `CREATE TABLE payments (id INT PRIMARY KEY,amount DECIMAL(10,2),status VARCHAR(20)) ENGINE=InnoDB`,
      `CREATE TABLE provider_settings (id INT PRIMARY KEY,setting VARCHAR(100)) ENGINE=InnoDB`,
    ]) await run(statement);
    // Seed legacy row before the reviewed migration; confirm no backfill.
    await run("INSERT INTO ology_live_experiences (id,talentId,title,duration,price,capacityType,platform,platformLink,category) VALUES (1,1,'Legacy',15,0,'broadcast','youtube_live',?,'music')", [source]);
    const before = await experience();
    expect(await migrateBroadcastLifecycle(isolated.pool, 'dry-run')).toMatchObject({ missing: ['broadcastEndedAt', 'broadcastReplayEnabled'], applied: [] });
    expect(await migrateBroadcastLifecycle(isolated.pool, 'apply')).toMatchObject({ applied: ['broadcastEndedAt', 'broadcastReplayEnabled'], verified: true });
    expect(await experience()).toMatchObject({ ...before, broadcastEndedAt: null, broadcastReplayEnabled: 0 });
    expect(await migrateBroadcastLifecycle(isolated.pool, 'apply')).toMatchObject({ applied: [], missing: [], verified: true });
    expect(await migrateBroadcastLifecycle(isolated.pool, 'verify')).toMatchObject({ verified: true });
    console.log(`ISOLATED_BROADCAST_SQL engine=${(await rows('SELECT VERSION() version'))[0]!.version} providerCalls=0`);
    // Initialize only existing real schedule/booking service additive fixtures.
    const { ensureScheduleSchema } = await import('./services/scheduleSchemaService');
    const { ensureOlogyLiveBookingsSchema } = await import('./services/ologyLiveSchemaService');
    await ensureScheduleSchema();
    await ensureOlogyLiveBookingsSchema(isolated.db);
  }, 30000);
  afterAll(async () => { await isolated.pool?.end(); isolated.pool = null; isolated.db = null; });
  beforeEach(async () => {
    for (const table of (await rows('SHOW TABLES')).map(row => String(Object.values(row)[0]))) await run(`TRUNCATE TABLE \`${table}\``);
    isolated.checkout.mockReset();
    await run("INSERT INTO users VALUES (1,'Owner','artist'),(2,'Fan','fan'),(3,'Outsider','artist'),(4,'Admin','admin')");
    await run("INSERT INTO artist_profiles VALUES (11,1,'Owner')");
    await run("INSERT INTO ology_live_experiences (id,talentId,title,duration,price,capacityType,platform,platformLink,category,recurringSchedule,totalBookings) VALUES (1,1,'Broadcast',15,0,'broadcast','youtube_live',?,'music','{\"privateSchedulingData\":true}',2)", [source]);
    await run("INSERT INTO ology_live_time_slots (id,experienceId,talentId,startTime,endTime,scheduleTimezone,spotsTotal,spotsTaken,isAvailable) VALUES (1,1,1,'2030-12-01 20:00:00','2030-12-01 20:15:00','UTC',100,2,1)");
    await run("INSERT INTO ology_live_bookings (id,experienceId,fanId,talentId,scheduledAt,duration,status,amount,platformFee,paymentStatus,stripePaymentIntentId,platform,joinLink) VALUES (1,1,2,1,'2030-12-01 20:00:00',15,'confirmed',0,0,'paid','pi_historical','youtube_live',?),(2,1,3,1,'2030-12-01 20:00:00',15,'pending',0,0,'paid','pi_historical_pending','youtube_live',?)", [source, source]);
    await run("INSERT INTO artist_earnings VALUES (1,85)");
    await run("INSERT INTO payments VALUES (1,100,'paid')");
    await run("INSERT INTO provider_settings VALUES (1,'unchanged')");
    await run("INSERT INTO bookings (id,artistId,venueId,eventDate,status,updatedAt,amount) VALUES (1,11,2,'2030-12-02','pending',NOW(),100)");
  });

  it('denies anonymous, fan, outsider, nonowner admin, nonexistent and invalid input', async () => {
    const baseline = await experience();
    await expect(anonymous().markBroadcastEnded({ id: 1, replayEnabled: false })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller(2, 'fan').markBroadcastEnded({ id: 1, replayEnabled: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const c of [caller(3), caller(4, 'admin')]) await expect(c.markBroadcastEnded({ id: 1, replayEnabled: true })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller().markBroadcastEnded({ id: 9, replayEnabled: false })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const input of [{ id: 0, replayEnabled: false }, { id: Number.MAX_SAFE_INTEGER + 1, replayEnabled: false }, { id: 1, replayEnabled: 'true' }, { id: 1, replayEnabled: false, isActive: true }]) await expect(caller().markBroadcastEnded(input as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await experience()).toEqual(baseline);
  });
  it.each([
    ['price', '1.00'], ['linkSentAfterBooking', 1], ['linkSentAfterBooking', null], ['capacityType', 'small_group'], ['platform', 'zoom'],
    ['platformLink', 'https://youtube.com.evil.test/live/AKT2wQMpC7c'], ['platformLink', 'https://youtube.com/@owner'], ['platformLink', 'http://youtube.com/live/AKT2wQMpC7c'], ['platformLink', 'https://user:password@youtube.com/live/AKT2wQMpC7c'],
  ])('rejects ineligible actual row %s=%s', async (key, value) => {
    await run(`UPDATE ology_live_experiences SET \`${key}\`=? WHERE id=1`, [value]);
    const baseline = await experience();
    await expect(caller().markBroadcastEnded({ id: 1, replayEnabled: true })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await experience()).toEqual(baseline);
  });
  it('keeps first UTC timestamp on retries and replay changes without financial/booking/slot/provider mutation', async () => {
    const baseline = await snapshot();
    const first = await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    expect(first.broadcastEndedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(Math.abs(Date.now() - Date.parse(first.broadcastEndedAt!))).toBeLessThan(5000);
    expect(await caller().markBroadcastEnded({ id: 1, replayEnabled: true })).toEqual({ ...first, broadcastReplayEnabled: true });
    expect(await caller().markBroadcastEnded({ id: 1, replayEnabled: false })).toEqual(first);
    expect(await snapshot()).toEqual(baseline);
    expect(await experience()).toMatchObject({ isActive: 1, totalBookings: 2, platform: 'youtube_live', platformLink: source });
    expect(isolated.checkout).not.toHaveBeenCalled();
  });
  it('serializes simultaneous replay changes under real owner/experience locks', async () => {
    const results = await Promise.all([false, true, false, true].map(replayEnabled => caller().markBroadcastEnded({ id: 1, replayEnabled })));
    expect(new Set(results.map(result => result.broadcastEndedAt)).size).toBe(1);
    expect((await experience()).broadcastEndedAt).toBeInstanceOf(Date);
  });
  it('preserves first end timestamp even across a later timestamp tick', async () => {
    const first = await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    await new Promise(resolve => setTimeout(resolve, 1100));
    expect(await caller().markBroadcastEnded({ id: 1, replayEnabled: true })).toEqual({ ...first, broadcastReplayEnabled: true });
  });
  it('never permits a simultaneous incompatible edit to leave an ended paid row', async () => {
    await Promise.allSettled([
      caller().markBroadcastEnded({ id: 1, replayEnabled: true }),
      caller().updateExperience({ id: 1, price: 10 }),
    ]);
    const row = await experience();
    expect(row.broadcastEndedAt == null || Number(row.price) === 0).toBe(true);
    if (row.broadcastEndedAt != null) await expect(caller().updateExperience({ id: 1, price: 10 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    else await expect(caller().markBroadcastEnded({ id: 1, replayEnabled: true })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
  it('marks paused owner row without activating it; Pause alone never ends an event', async () => {
    await caller().toggleActive({ id: 1, isActive: false });
    expect(await experience()).toMatchObject({ isActive: 0, broadcastEndedAt: null });
    const baseline = await snapshot();
    await caller().markBroadcastEnded({ id: 1, replayEnabled: true });
    expect(await experience()).toMatchObject({ isActive: 0, broadcastReplayEnabled: 1 });
    expect(await snapshot()).toEqual(baseline);
    await expect(anonymous().getExperienceById({ id: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await anonymous().getTalentExperiences({ talentId: 1 })).toEqual([]);
    expect(await anonymous().browseExperiences()).toEqual([]);
  });
  it('preserves active ended shared pages through all three reads and only exposes eligible opted-in replay', async () => {
    await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    const read = async () => [await anonymous().getExperienceById({ id: 1 }), ...(await anonymous().getTalentExperiences({ talentId: 1 })), ...(await anonymous().browseExperiences())];
    for (const value of await read()) {
      expect(value).toMatchObject({ id: 1, isActive: true, publicBroadcastUrl: null, broadcastReplayEnabled: false });
      expect(value.broadcastEndedAt).toMatch(/Z$/);
      expect(value).not.toHaveProperty('platformLink'); expect(value).not.toHaveProperty('recurringSchedule');
    }
    await caller().markBroadcastEnded({ id: 1, replayEnabled: true });
    for (const value of await read()) expect(value.publicBroadcastUrl).toBe(watch);
    await run('UPDATE ology_live_experiences SET linkSentAfterBooking=1 WHERE id=1');
    for (const value of await read()) expect(value.publicBroadcastUrl).toBeNull();
  });
  it.each([{ price: 1 }, { linkSentAfterBooking: true }, { capacityType: 'small_group' }, { platform: 'zoom' }, { platformLink: 'https://evil.test/video' }, { platformLink: '' }])('prevents merged ended-row conversion %j', async patch => {
    await caller().markBroadcastEnded({ id: 1, replayEnabled: true });
    const baseline = await experience();
    await expect(caller().updateExperience({ id: 1, ...patch } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(await experience()).toEqual(baseline);
  });
  it('permits ordinary title/description and safe public YouTube edits after ending, preserving lifecycle and paused state', async () => {
    await run('UPDATE ology_live_experiences SET isActive=0 WHERE id=1');
    const ended = await caller().markBroadcastEnded({ id: 1, replayEnabled: true });
    await caller().updateExperience({ id: 1, title: 'Archive', description: 'Replay', platform: 'youtube', platformLink: 'https://youtu.be/ABCDEFGHIJK', tags: ['archive'] });
    expect(await experience()).toMatchObject({ title: 'Archive', description: 'Replay', isActive: 0, broadcastReplayEnabled: 1, platformLink: 'https://youtu.be/ABCDEFGHIJK', tags: '["archive"]' });
    expect(canonicalBroadcastEndedAt((await experience()).broadcastEndedAt)).toBe(ended.broadcastEndedAt);
    await expect(caller(3).updateExperience({ id: 1, title: 'No' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
  it('blocks ended reservations under authoritative row lock before slot/booking/Checkout changes and returns no available slots', async () => {
    expect(await anonymous().getAvailableSlots({ experienceId: 1 })).toHaveLength(1);
    await caller().markBroadcastEnded({ id: 1, replayEnabled: true });
    const baseline = await snapshot();
    // Even a wrong slot ID must encounter the terminal experience first.
    for (const slotId of [1, 999]) await expect(caller(4, 'fan').bookExperience({ experienceId: 1, slotId })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('ended') });
    expect(await anonymous().getAvailableSlots({ experienceId: 1 })).toEqual([]);
    expect(await snapshot()).toEqual(baseline);
    expect(isolated.checkout).not.toHaveBeenCalled();
    // Corrupted legacy paid ended row must still block before Checkout.
    await run('UPDATE ology_live_experiences SET price=10 WHERE id=1');
    await expect(caller(4, 'fan').bookExperience({ experienceId: 1, slotId: 1 })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('ended') });
    expect(isolated.checkout).not.toHaveBeenCalled();
  });
  it('rechecks a newly committed end marker after an ongoing outside lookup and real lock wait', async () => {
    const baseline = await snapshot();
    const conn = await isolated.pool!.getConnection();
    let booking: Promise<unknown> | undefined;
    try {
      await conn.beginTransaction();
      await conn.execute('SELECT id FROM users WHERE id=1 FOR UPDATE');
      // Fictional fixture writes only: outside reads still see ongoing until commit.
      await conn.execute('UPDATE ology_live_experiences SET broadcastEndedAt=UTC_TIMESTAMP(),broadcastReplayEnabled=1 WHERE id=1');
      expect((await experience()).broadcastEndedAt).toBeNull();
      booking = caller(4, 'fan').bookExperience({ experienceId: 1, slotId: 1 });
      const asserted = expect(booking).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('ended') });
      await new Promise(resolve => setTimeout(resolve, 50));
      await conn.commit();
      await asserted;
      expect(await snapshot()).toEqual(baseline);
      expect(isolated.checkout).not.toHaveBeenCalled();
    } finally {
      await conn.rollback(); conn.release();
      if (booking) await booking.catch(() => undefined);
    }
  });
  it('preserves confirmed/pending attendee history and existing confirm/cancel actions', async () => {
    await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    expect(await caller(2, 'fan').getMyBookingsAsFan()).toMatchObject([{ id: 1, status: 'confirmed', joinLink: source }]);
    expect(await caller().getMyBookingsAsTalent()).toHaveLength(2);
    const phase2 = ologyLivePhase2Router.createCaller({ user: { id: 2, role: 'fan' } } as any);
    expect(await phase2.getMyFanSessions()).toMatchObject([{ id: 1, joinLink: source }]);
    await caller().confirmBooking({ bookingId: 2 });
    expect((await rows('SELECT status FROM ology_live_bookings WHERE id=2'))[0]!.status).toBe('confirmed');
    await caller(2, 'fan').cancelBooking({ bookingId: 1, reason: 'Fan decision' });
    expect((await rows('SELECT status,paymentStatus FROM ology_live_bookings WHERE id=1'))[0]).toMatchObject({ status: 'cancelled', paymentStatus: 'paid' });
  });
  it('verifies exact existing migration definitions and refuses repair of mismatches', async () => {
    await run('ALTER TABLE ology_live_experiences MODIFY broadcastReplayEnabled BOOLEAN NOT NULL DEFAULT TRUE');
    try { await expect(migrateBroadcastLifecycle(isolated.pool, 'apply')).rejects.toMatchObject({ code: 'BROADCAST_COLUMN_MISMATCH' }); }
    finally { await run('ALTER TABLE ology_live_experiences MODIFY broadcastReplayEnabled BOOLEAN NOT NULL DEFAULT FALSE'); }
    expect(await migrateBroadcastLifecycle(isolated.pool, 'verify')).toMatchObject({ verified: true });
  });
});
