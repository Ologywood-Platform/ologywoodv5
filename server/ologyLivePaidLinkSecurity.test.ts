import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/mysql2';
import * as schema from '../drizzle/schema';
import { resetScheduleSchemaForTests } from './services/scheduleSchemaService';
import { resetOlogyLiveBookingsSchemaForTests } from './services/ologyLiveSchemaService';
import { isLiveFanLinkEntitled, projectLiveFanBooking, savedLiveJoinLink } from './services/ologyLivePaidLinkPolicy';

const isolated = vi.hoisted(() => ({ db: null as any, pool: null as any, checkout: vi.fn(), expire: vi.fn() }));
// Only DB and Stripe transport are replaced. Real tRPC auth, Drizzle mappings,
// checkout reconciliation, schedule locks/validation and link policy execute.
vi.mock('./db', () => ({ getDb: async () => isolated.db, getPool: () => isolated.pool }));
vi.mock('./stripe', () => ({ stripe: { checkout: { sessions: { create: isolated.checkout, expire: isolated.expire } } } }));
import { ologyLiveRouter } from './routers/ologyLive';
import { ologyLivePhase2Router } from './routers/ologyLivePhase2';

const privateLink = 'https://meeting.example.test/private-room';
const customLink = 'https://meeting.example.test/custom-room';
const publicLink = 'https://www.twitch.tv/fixture_channel';
const scheduledAt = '2030-12-01 20:00:00';
const experience = () => ({
  id: 21, talentId: 9, title: 'Private paid session', description: 'Display text', duration: 30,
  price: '25.00', capacityType: 'one_on_one', maxAttendees: 1, platform: 'zoom',
  platformLink: privateLink, linkSentAfterBooking: 0, category: 'music', tags: null, coverImageUrl: null,
  recurringSchedule: null, isActive: 1, broadcastEndedAt: null, broadcastReplayEnabled: 0,
});
const receipt = (patch: Record<string, unknown> = {}) => ({
  id: 101, experienceId: 21, fanId: 7, talentId: 9, scheduledAt, duration: 30,
  status: 'confirmed', paymentStatus: 'paid', amount: '25.00', platformFee: '3.75',
  stripePaymentIntentId: 'pi_fixture', joinLink: privateLink, cancelledAt: null, refundedAt: null,
  platform: 'zoom', notes: 'Fan note', createdAt: '2026-12-22 15:00:00', ...patch,
});
const caller = (id = 7, role = 'user') => ologyLiveRouter.createCaller({ user: { id, role } } as any);
const phase2 = (id = 7) => ologyLivePhase2Router.createCaller({ user: { id, role: 'user' } } as any);

/** Transport fixture, not a SQL-engine or concurrency validation. Unknown SQL
 * fails. Existing schema initialization is recorded but never executed in SQL.
 */
class LinkStorageTransport {
  experience: any = experience();
  bookings: any[] = [];
  slot = { id: 31, experienceId: 21, talentId: 9, startTime: scheduledAt, endTime: '2030-12-01 20:30:00', scheduleTimezone: 'UTC', spotsTotal: 1, spotsTaken: 0, isAvailable: 1 };
  calls: Array<{ sql: string; values: any[] }> = [];
  events: string[] = [];
  missingBookings = false;
  conflict = false;
  async getConnection() {
    const transport = this;
    let saved: any;
    return {
      execute: transport.execute.bind(transport),
      async beginTransaction() { saved = structuredClone(transport.bookings); transport.events.push('begin'); },
      async commit() { transport.events.push('commit'); },
      async rollback() { transport.bookings = saved; transport.events.push('rollback'); },
      release() { transport.events.push('release'); },
    };
  }
  async execute(statement: string, values: any[] = []): Promise<any> {
    const q = statement.replace(/\s+/g, ' ').trim();
    this.calls.push({ sql: q, values: [...values] });
    if (q.startsWith('SET ')) return [{}, []];
    if (q.startsWith('SHOW COLUMNS')) return [['scheduleStartAt', 'scheduleEndAt', 'scheduleTimezone', 'scheduleAllDay', 'preparationMinutes', 'travelMinutes'].map(Field => ({ Field })), []];
    if (q.startsWith('CREATE TABLE IF NOT EXISTS')) return [{ affectedRows: 0 }, []];
    if (this.missingBookings && /ology_live_bookings/.test(q)) throw new Error('Fixture bookings table unavailable');
    if (q.startsWith('SELECT id FROM users WHERE id IN')) return [values.map(id => ({ id })), []];
    if (q.startsWith('SELECT id, stripePaymentIntentId FROM ology_live_bookings WHERE')) return [[], []];
    if (q.startsWith('SELECT talentId,fanId FROM ology_live_bookings')) return [this.bookings.filter(row => row.id === values[0]).map(({ talentId, fanId }) => ({ talentId, fanId })), []];
    if (q.startsWith('SELECT * FROM ology_live_experiences')) return [this.experience.id === values[0] && this.experience.talentId === values[1] ? [{ ...this.experience }] : [], []];
    if (q.startsWith('SELECT * FROM ology_live_bookings')) return [this.bookings.filter(row => row.id === values[0]).map(row => ({ ...row })), []];
    if (q.startsWith('SELECT * FROM ology_live_time_slots')) return [[{ ...this.slot }], []];
    if (q.startsWith('SELECT id FROM ology_live_bookings WHERE')) return [this.bookings.filter(row => row.experienceId === values[0] && row.fanId === values[1] && ['pending', 'confirmed'].includes(row.status)).map(row => ({ id: row.id })), []];
    if (q.startsWith('SELECT COUNT(*) AS count FROM ology_live_bookings')) return [[{ count: this.bookings.filter(row => ['pending', 'confirmed'].includes(row.status)).length }], []];
    if (q.startsWith('INSERT INTO ology_live_bookings')) {
      const names = q.match(/\(([^)]+)\) VALUES/)![1].split(',');
      this.bookings.push(receipt({ id: 102, stripePaymentIntentId: null, ...Object.fromEntries(names.map((name, index) => [name, values[index]])) }));
      return [{ insertId: 102, affectedRows: 1 }, []];
    }
    if (q.startsWith('UPDATE ology_live_time_slots SET spotsTaken=')) return [{ affectedRows: 1 }, []];
    if (q.startsWith('UPDATE ology_live_bookings SET stripePaymentIntentId=')) {
      const row = this.bookings.find(row => row.id === values[1]);
      if (!row || row.status !== 'pending' || row.paymentStatus !== 'unpaid' || row.stripePaymentIntentId != null) return [{ affectedRows: 0 }, []];
      row.stripePaymentIntentId = values[0]; return [{ affectedRows: 1 }, []];
    }
    if (q.startsWith("UPDATE ology_live_bookings SET status='confirmed'")) {
      const row = this.bookings.find(row => row.id === values.at(-2) && row.talentId === values.at(-1));
      if (!row || row.status !== 'pending' || row.paymentStatus !== 'paid') return [{ affectedRows: 0 }, []];
      row.status = 'confirmed';
      if (q.includes('joinLink=COALESCE')) row.joinLink ??= values[0];
      else if (q.includes('joinLink=?')) row.joinLink = values[0];
      return [{ affectedRows: 1 }, []];
    }
    // Real schedule conflict reads: all unrelated sources are empty except
    // an explicitly requested real appointment conflict fixture.
    if (q.startsWith('SELECT * FROM schedule_appointments')) return [this.conflict ? [{ id: 900, startAt: Date.parse('2030-12-01T20:00:00Z'), endAt: Date.parse('2030-12-01T20:30:00Z'), timezone: 'UTC', date: '2030-12-01', preparationMinutes: 0, travelMinutes: 0 }] : [], []];
    if (/^SELECT .* FROM (bookings b|ology_live_time_slots s JOIN|ology_live_bookings lb LEFT JOIN|availability av JOIN|venue_blocked_dates bd JOIN|venue_recurring_blocks rb JOIN)/.test(q)) return [[], []];
    throw new Error(`Unexpected fixture SQL: ${q}`);
  }
  async query(input: { sql: string; rowsAsArray?: boolean }, values: any[] = []): Promise<any> {
    const q = input.sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('CREATE TABLE IF NOT EXISTS')) return this.execute(q, values);
    this.calls.push({ sql: q, values: [...values] });
    let rows: any[];
    if (q.includes(' from `ology_live_bookings`')) {
      if (this.missingBookings) throw new Error('Fixture bookings table unavailable');
      rows = this.bookings.filter(row => row[q.includes('`fanId` = ?') ? 'fanId' : 'talentId'] === values[0]);
      if (q.includes('`scheduledAt` >= ?')) rows = rows.filter(row => new Date(row.scheduledAt) >= values[1]);
      if (q.includes('`scheduledAt` <= ?')) rows = rows.filter(row => new Date(row.scheduledAt) <= values[1]);
    } else if (q.includes(' from `ology_live_experiences`')) rows = this.experience ? [this.experience] : [];
    else throw new Error(`Unexpected Drizzle fixture SQL: ${q}`);
    const columns = q.slice(7, q.indexOf(' from ')).split(', ').map(column => {
      const match = /(?:`([a-z_]+)`\.)?`([A-Za-z]+)`$/.exec(column);
      if (!match) throw new Error(`Unexpected fixture column: ${column}`);
      return { table: match[1], key: match[2] };
    });
    return [rows.map(row => columns.map(({ table, key }) => {
      const source = table === 'ology_live_experiences' ? this.experience : table === 'users' ? { name: 'Fixture host' } : row;
      return source[key] ?? null;
    })), []];
  }
}

let transport: LinkStorageTransport;
beforeEach(() => {
  vi.clearAllMocks(); resetScheduleSchemaForTests(); resetOlogyLiveBookingsSchemaForTests();
  transport = new LinkStorageTransport(); isolated.pool = transport;
  isolated.db = drizzle(transport as any, { schema, mode: 'default' });
  isolated.checkout.mockResolvedValue({ id: 'cs_fixture', url: 'https://checkout.example.test/fixture' });
});

const deniedStates = [
  { label: 'unpaid hold', status: 'pending', paymentStatus: 'unpaid' },
  { label: 'paid awaiting confirmation', status: 'pending', paymentStatus: 'paid' },
  { label: 'inconsistent confirmed unpaid', status: 'confirmed', paymentStatus: 'unpaid' },
  { label: 'cancelled paid', status: 'cancelled', paymentStatus: 'paid' },
  { label: 'cancelled unpaid', status: 'cancelled', paymentStatus: 'unpaid' },
  { label: 'refunded confirmed', status: 'confirmed', paymentStatus: 'refunded' },
  { label: 'refunded cancelled', status: 'cancelled', paymentStatus: 'refunded' },
  { label: 'completed', status: 'completed', paymentStatus: 'paid' },
  { label: 'no show', status: 'no_show', paymentStatus: 'paid' },
  { label: 'expired checkout', status: 'expired', paymentStatus: 'unpaid' },
  { label: 'unknown status', status: 'unexpected', paymentStatus: 'paid' },
  { label: 'missing payment', status: 'confirmed', paymentStatus: null },
  { label: 'cancel marker', status: 'confirmed', paymentStatus: 'paid', cancelledAt: '2026-12-22 15:00:00' },
  { label: 'refund marker', status: 'confirmed', paymentStatus: 'paid', refundedAt: '2026-12-22 15:00:00' },
];

describe('fail-closed shared live fan link policy', () => {
  it.each(deniedStates)('withholds historically stored links for $label', state => {
    expect(isLiveFanLinkEntitled(state)).toBe(false);
    expect(projectLiveFanBooking(receipt(state))).toMatchObject({ joinLink: null, notes: 'Fan note' });
  });
  it('only exact paid and confirmed state releases a nonempty saved link', () => {
    for (const patch of [{ status: 'Confirmed' }, { paymentStatus: 'PAID' }, { paymentStatus: true }, { status: true }]) expect(projectLiveFanBooking(receipt(patch)).joinLink).toBeNull();
    expect(projectLiveFanBooking(receipt()).joinLink).toBe(privateLink);
    expect(projectLiveFanBooking(receipt({ joinLink: '' })).joinLink).toBeNull();
    expect(projectLiveFanBooking(receipt({ joinLink: null })).joinLink).toBeNull();
  });
  it.each([null, undefined, true, 1, 'false'])('does not infer saved delivery from ambiguous flag %s', flag => {
    expect(savedLiveJoinLink({ platformLink: privateLink, linkSentAfterBooking: flag })).toBeNull();
  });
});

for (const route of ['getMyBookingsAsFan', 'getMyFanSessions'] as const) {
  const read = () => route === 'getMyBookingsAsFan' ? caller().getMyBookingsAsFan() : phase2().getMyFanSessions({ status: 'all' });
  describe(`actual ${route} fan response`, () => {
    it.each(deniedStates)('does not deliver a legacy private link for $label', async state => {
      transport.bookings = [receipt(state)];
      const result = await read();
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({ id: 101, status: state.status, paymentStatus: state.paymentStatus, joinLink: null });
      expect(JSON.stringify(result)).not.toContain(privateLink);
      expect(transport.bookings[0].joinLink).toBe(privateLink);
    });
    it('retains entitled confirmed delivery and scopes results to the fan account', async () => {
      transport.bookings = [receipt(), receipt({ id: 103, fanId: 88, joinLink: customLink })];
      expect(await read()).toMatchObject([{ id: 101, joinLink: privateLink }]);
      expect(JSON.stringify(await read())).not.toContain(customLink);
    });
    it('does not infer payment from a positive amount, checkout id, or zero price', async () => {
      transport.bookings = [receipt({ paymentStatus: 'unpaid', amount: '0.00', stripePaymentIntentId: 'cs_fixture' })];
      expect((await read())[0].joinLink).toBeNull();
    });
    it('fails closed when booking storage is unavailable', async () => {
      transport.missingBookings = true;
      await expect(read()).rejects.toThrow();
    });
    it('requires authentication before reading session links', async () => {
      const anonymous = route === 'getMyBookingsAsFan' ? ologyLiveRouter.createCaller({ user: null } as any) : ologyLivePhase2Router.createCaller({ user: null } as any);
      await expect((anonymous as any)[route]()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
      expect(transport.calls).toEqual([]);
    });
  });
}

describe('actual reservation and confirmation link lifecycle', () => {
  it('does not store or expose a paid link before checkout, after checkout attach, or after payment alone', async () => {
    isolated.checkout.mockImplementation(async () => {
      expect(transport.bookings[0]).toMatchObject({ status: 'pending', paymentStatus: 'unpaid', joinLink: null });
      return { id: 'cs_fixture', url: 'https://checkout.example.test/fixture' };
    });
    await expect(caller().bookExperience({ experienceId: 21, slotId: 31 })).resolves.toEqual({ bookingId: 102, checkoutUrl: 'https://checkout.example.test/fixture' });
    expect(transport.bookings[0]).toMatchObject({ status: 'pending', paymentStatus: 'unpaid', joinLink: null, stripePaymentIntentId: 'cs_fixture' });
    expect((await caller().getMyBookingsAsFan())[0].joinLink).toBeNull();
    expect((await phase2().getMyFanSessions())[0].joinLink).toBeNull();
    transport.bookings[0].paymentStatus = 'paid'; // Storage fixture for verified payment fulfillment.
    expect((await caller().getMyBookingsAsFan())[0].joinLink).toBeNull();
    await expect(caller(9, 'artist').confirmBooking({ bookingId: 102 })).resolves.toEqual({ success: true });
    expect(transport.bookings[0]).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', joinLink: privateLink });
    expect((await caller().getMyBookingsAsFan())[0].joinLink).toBe(privateLink);
    expect((await phase2().getMyFanSessions())[0].joinLink).toBe(privateLink);
  });
  it.each(['unpaid', 'refunded'])('does not let host confirmation release a %s booking', async paymentStatus => {
    transport.bookings = [receipt({ status: 'pending', paymentStatus, joinLink: null })];
    await expect(caller(9, 'artist').confirmBooking({ bookingId: 101 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(transport.bookings[0]).toMatchObject({ status: 'pending', joinLink: null });
  });
  it('does not release a link if actual scheduling validation fails', async () => {
    transport.bookings = [receipt({ status: 'pending', joinLink: null })]; transport.conflict = true;
    await expect(caller(9, 'artist').confirmBooking({ bookingId: 101 })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(transport.bookings[0]).toMatchObject({ status: 'pending', joinLink: null });
  });
  it('preserves explicit owner links and after-booking delivery instead of falling back', async () => {
    transport.experience.linkSentAfterBooking = 1;
    transport.bookings = [receipt({ status: 'pending', joinLink: null })];
    await caller(9, 'artist').confirmBooking({ bookingId: 101 });
    expect(transport.bookings[0].joinLink).toBeNull();
    transport.bookings[0].status = 'pending';
    await caller(9, 'artist').confirmBooking({ bookingId: 101, joinLink: customLink });
    expect(transport.bookings[0].joinLink).toBe(customLink);
  });
  it('preserves a historical per-booking custom link on confirmation without an override', async () => {
    transport.bookings = [receipt({ status: 'pending', joinLink: customLink })];
    await caller(9, 'artist').confirmBooking({ bookingId: 101 });
    expect(transport.bookings[0].joinLink).toBe(customLink);
  });
  it('keeps saved links on genuinely free confirmed reservations without Stripe', async () => {
    transport.experience.price = '0.00';
    await expect(caller().bookExperience({ experienceId: 21, slotId: 31 })).resolves.toEqual({ bookingId: 102, checkoutUrl: null });
    expect(transport.bookings[0]).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', joinLink: privateLink });
    expect(isolated.checkout).not.toHaveBeenCalled();
  });
  it('keeps intentional free public broadcasting and owner management separate from fan gating', async () => {
    Object.assign(transport.experience, { platform: 'twitch', platformLink: publicLink, capacityType: 'broadcast', price: '0.00' });
    expect(await ologyLiveRouter.createCaller({ user: null } as any).getExperienceById({ id: 21 })).toMatchObject({ publicBroadcastUrl: publicLink });
    expect((await caller(9, 'artist').getMyExperiences())[0]).toMatchObject({ platformLink: publicLink });
    transport.bookings = [receipt({ status: 'pending', paymentStatus: 'unpaid' })];
    expect((await caller(9, 'artist').getMyBookingsAsTalent())[0].joinLink).toBe(privateLink);
    expect((await caller().getMyBookingsAsFan())[0].joinLink).toBeNull();
  });
  it('does not weaken host-self-booking or ended reservation rules', async () => {
    await expect(caller(9, 'artist').bookExperience({ experienceId: 21, slotId: 31 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    transport.experience.broadcastEndedAt = new Date('2026-12-22T15:00:00Z');
    await expect(caller().bookExperience({ experienceId: 21, slotId: 31 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(transport.bookings).toEqual([]); expect(isolated.checkout).not.toHaveBeenCalled();
  });
});
