import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/mysql2';
import * as schema from '../drizzle/schema';

const isolated = vi.hoisted(() => ({ db: null as any, getDb: vi.fn(), authenticate: vi.fn(), fetch: vi.fn() }));
// Real handler, cron guard, Drizzle projection and paid-link policy execute.
// Only DB transport, upstream authentication and email transport are fixtures.
vi.mock('./db', () => ({ getDb: isolated.getDb }));
vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: isolated.authenticate } }));
import { sessionRemindersHandler } from './handlers/sessionReminders';

const now = new Date('2030-12-01T20:00:00Z');
const taskUid = 'fixture_reminder_task';
const privateLink = 'https://meeting.example.test/private-reminder-room';
const publicLink = 'https://www.twitch.tv/fixture_channel';
const fanEmail = 'fan@example.test';
const hostEmail = 'host@example.test';
const receipt = (patch: Record<string, unknown> = {}) => ({
  id: 101, experienceId: 21, fanId: 7, talentId: 9,
  scheduledAt: '2030-12-01 20:30:00', joinLink: privateLink,
  status: 'confirmed', paymentStatus: 'paid', cancelledAt: null, refundedAt: null,
  amount: '25.00', stripePaymentIntentId: 'cs_fixture', ...patch,
});

/** Strict in-memory transport for actual Drizzle. It never opens a database
 * connection and rejects unknown SQL. This is not SQL-engine validation.
 */
class ReminderTransport {
  bookings: any[] = [receipt()];
  experience: Record<string, unknown> = {
    id: 21, title: 'Private session', platform: 'zoom', duration: 30,
    price: '25.00', platformLink: privateLink, linkSentAfterBooking: 0,
  };
  users = [
    { id: 7, email: fanEmail, name: 'Fixture Fan' },
    { id: 9, email: hostEmail, name: 'Fixture Host' },
  ];
  calls: Array<{ sql: string; values: unknown[] }> = [];
  async query(input: { sql: string; rowsAsArray?: boolean }, values: any[] = []): Promise<any> {
    const q = input.sql.replace(/\s+/g, ' ').trim();
    this.calls.push({ sql: q, values: [...values] });
    if (q.startsWith('SELECT COUNT(*) AS total FROM edu_verifications')) return [[{ total: 0 }], []];

    let rows: any[];
    if (q.includes(' from `ology_live_bookings`')) {
      if (!q.includes(' left join `ology_live_experiences` on ') ||
          !q.includes('`ology_live_bookings`.`scheduledAt` >= ?') ||
          !q.includes('`ology_live_bookings`.`scheduledAt` <= ?') ||
          !q.includes('`ology_live_bookings`.`status` = ?') ||
          !q.includes('`ology_live_bookings`.`status` <> ?') ||
          !q.endsWith(' limit ?')) throw new Error(`Unexpected reminder guards: ${q}`);
      const date = (value: string) => new Date(value.replace(' ', 'T') + (value.endsWith('Z') ? '' : 'Z')).getTime();
      rows = this.bookings.filter(row => row.scheduledAt != null &&
        date(row.scheduledAt) >= date(values[0]) && date(row.scheduledAt) <= date(values[1]) &&
        row.status === values[2] && row.status !== values[3]).slice(0, values[4]);
    } else if (q.includes(' from `users` where `users`.`id` = ? limit ?')) {
      rows = this.users.filter(user => user.id === values[0]).slice(0, values[1]);
    } else throw new Error(`Unexpected reminder fixture SQL: ${q}`);

    const columns = q.slice(7, q.indexOf(' from ')).split(', ').map(column => {
      const match = /(?:`([a-z_]+)`\.)?`([A-Za-z0-9_]+)`$/.exec(column);
      if (!match) throw new Error(`Unexpected fixture projection: ${column}`);
      return { table: match[1], key: match[2] };
    });
    return [rows.map(row => columns.map(({ table, key }) =>
      (table === 'ology_live_experiences' ? this.experience : row)[key] ?? null)), []];
  }
}

let transport: ReminderTransport;
beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  transport = new ReminderTransport();
  isolated.db = drizzle(transport as any, { schema, mode: 'default' });
  isolated.getDb.mockImplementation(async () => isolated.db);
  isolated.authenticate.mockResolvedValue({ isCron: true, taskUid });
  // Dummy fixture values only; global fetch is replaced before invoking handler.
  vi.stubEnv('SENDGRID_API_KEY', 'fixture-not-a-provider-key');
  vi.stubEnv('SENDGRID_FROM_EMAIL', 'no-reply@example.test');
  vi.stubGlobal('fetch', isolated.fetch);
  isolated.fetch.mockResolvedValue({ ok: true, status: 202 });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function invoke(headers: Record<string, unknown> = {}) {
  const response = { status: vi.fn().mockReturnThis(), json: vi.fn() };
  await sessionRemindersHandler({ headers } as any, response as any);
  return response;
}
function deliveries() {
  return isolated.fetch.mock.calls.map(([url, init]) => {
    expect(url).toBe('https://api.sendgrid.com/v3/mail/send');
    expect(init.method).toBe('POST');
    const payload = JSON.parse(init.body);
    return { to: payload.personalizations[0].to[0].email, body: payload.content[0].value, payload };
  });
}
function reminderQuery() {
  return transport.calls.find(call => call.sql.includes(' from `ology_live_bookings`'))!;
}

const deniedStates = [
  { label: 'confirmed unpaid', paymentStatus: 'unpaid' },
  { label: 'confirmed refunded', paymentStatus: 'refunded' },
  { label: 'missing payment', paymentStatus: null },
  { label: 'unknown payment', paymentStatus: 'unexpected' },
  { label: 'differently cased payment', paymentStatus: 'PAID' },
  { label: 'stale cancellation marker', cancelledAt: '2030-12-01 19:00:00' },
  { label: 'stale refund marker', refundedAt: '2030-12-01 19:00:00' },
  { label: 'both stale markers', cancelledAt: '2030-12-01 19:00:00', refundedAt: '2030-12-01 19:05:00' },
];

describe('actual reminder handler fan-link entitlement', () => {
  it.each(deniedStates)('withholds the stored private link from the fan for $label, retaining host delivery', async ({ label: _label, ...patch }) => {
    transport.bookings = [receipt(patch)];
    const response = await invoke();
    expect(response.status).not.toHaveBeenCalled();
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ ok: true, upcomingSessionsFound: 1, remindersSent: 2 }));
    const sent = deliveries();
    expect(sent).toHaveLength(2);
    const fan = sent.find(message => message.to === fanEmail)!;
    const host = sent.find(message => message.to === hostEmail)!;
    expect(JSON.stringify(fan.payload)).not.toContain(privateLink);
    expect(fan.body).not.toContain('Join Link:');
    expect(fan.body).toContain('The host will share the join link shortly');
    expect(host.body).toContain(`Join Link: ${privateLink}`);
    expect(transport.bookings[0].joinLink).toBe(privateLink);
  });

  it('selects all persisted policy evidence and retains the original one-hour bounded query', async () => {
    await invoke();
    const query = reminderQuery();
    const projection = query.sql.slice(0, query.sql.indexOf(' from '));
    for (const name of ['status', 'paymentStatus', 'cancelledAt', 'refundedAt', 'joinLink']) {
      expect(projection).toContain(`\`ology_live_bookings\`.\`${name}\``);
    }
    expect(query.values).toEqual(['2030-12-01 20:00:00.000', '2030-12-01 21:00:00.000', 'confirmed', 'cancelled', 100]);
  });

  it('delivers a confirmed paid private link to the entitled fan and host', async () => {
    await invoke();
    expect(deliveries()).toEqual([
      expect.objectContaining({ to: fanEmail, body: expect.stringContaining(`Join Link: ${privateLink}`) }),
      expect.objectContaining({ to: hostEmail, body: expect.stringContaining(`Join Link: ${privateLink}`) }),
    ]);
    expect(deliveries()[0].body).toContain('starts in 30 minutes');
  });

  it('preserves a legitimately confirmed zero-price session using its paid bookkeeping state', async () => {
    transport.experience.price = '0.00';
    transport.bookings = [receipt({ amount: '0.00', stripePaymentIntentId: null })];
    await invoke();
    expect(deliveries().find(message => message.to === fanEmail)!.body).toContain(privateLink);
  });

  it('does not infer entitlement from zero price, a checkout identifier, or public playback', async () => {
    transport.experience = { ...transport.experience, price: '0.00', platform: 'twitch', platformLink: publicLink };
    transport.bookings = [receipt({ amount: '0.00', paymentStatus: 'unpaid', joinLink: publicLink })];
    await invoke();
    expect(deliveries().find(message => message.to === fanEmail)!.body).not.toContain(publicLink);
    expect(deliveries().find(message => message.to === hostEmail)!.body).toContain(publicLink);
  });

  it('preserves booked free public-broadcast reminders without adding a booking for anonymous viewers', async () => {
    transport.experience = { ...transport.experience, price: '0.00', platform: 'twitch', platformLink: publicLink };
    transport.bookings = [receipt({ amount: '0.00', stripePaymentIntentId: null, joinLink: publicLink })];
    await invoke();
    expect(deliveries().find(message => message.to === fanEmail)!.body).toContain(publicLink);
    expect(transport.bookings).toHaveLength(1);
    transport.bookings = [];
    isolated.fetch.mockClear();
    await invoke();
    expect(deliveries()).toEqual([]);
  });

  it.each([null, ''])('retains manual delivery when an entitled booking has joinLink=%s', async joinLink => {
    transport.bookings = [receipt({ joinLink })];
    await invoke();
    expect(deliveries().find(message => message.to === fanEmail)!.body).toContain('The host will share the join link shortly');
    expect(deliveries().find(message => message.to === hostEmail)!.body).toContain('Please share the join link with your guest');
    expect(JSON.stringify(deliveries())).not.toContain(privateLink);
  });
});

describe('actual reminder handler preserved scheduler boundaries', () => {
  it.each(['pending', 'cancelled', 'completed', 'no_show', 'unexpected'])('does not select or email %s bookings', async status => {
    transport.bookings = [receipt({ status })];
    const response = await invoke();
    expect(deliveries()).toEqual([]);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ upcomingSessionsFound: 0, remindersSent: 0 }));
  });

  it.each(['2030-12-01 19:59:59', '2030-12-01 21:00:01', null])('does not email out-of-window or unscheduled sessions: %s', async scheduledAt => {
    transport.bookings = [receipt({ scheduledAt })];
    await invoke();
    expect(deliveries()).toEqual([]);
  });

  it.each(['2030-12-01 20:00:00', '2030-12-01 21:00:00'])('retains the inclusive reminder boundary %s', async scheduledAt => {
    transport.bookings = [receipt({ scheduledAt })];
    await invoke();
    expect(deliveries()).toHaveLength(2);
  });

  it('preserves the existing 100-booking fanout bound and makes no booking or receipt writes', async () => {
    transport.bookings = Array.from({ length: 101 }, (_, index) => receipt({ id: 101 + index }));
    const response = await invoke();
    expect(deliveries()).toHaveLength(200);
    expect(response.json).toHaveBeenCalledWith(expect.objectContaining({ upcomingSessionsFound: 100, remindersSent: 200 }));
    expect(transport.calls.every(call => /^select /i.test(call.sql))).toBe(true);
  });

  it.each([
    { label: 'ordinary user', identity: { id: 7 }, headers: {} },
    { label: 'missing signed task', identity: { isCron: true }, headers: {} },
    { label: 'duplicate task header', identity: { isCron: true, taskUid }, headers: { 'x-manus-cron-task-uid': [taskUid, taskUid] } },
  ])('rejects $label before DB reads or email', async ({ identity, headers }) => {
    isolated.authenticate.mockResolvedValue(identity);
    const response = await invoke(headers);
    expect(response.status).toHaveBeenCalledWith(403);
    expect(isolated.getDb).not.toHaveBeenCalled();
    expect(transport.calls).toEqual([]);
    expect(deliveries()).toEqual([]);
  });

  it('stops a mismatched task header before any DB reads or email, without reporting success', async () => {
    const response = await invoke({ 'x-manus-cron-task-uid': 'other_fixture_task' });
    expect(isolated.getDb).not.toHaveBeenCalled();
    expect(transport.calls).toEqual([]);
    expect(deliveries()).toEqual([]);
    // Existing cronAuth returns null without writing a response on mismatch.
    // Preserve that fail-closed boundary; response completion is parent-owned.
    expect(response.json).not.toHaveBeenCalled();
  });

  it('rejects upstream authentication failure before any reminder work', async () => {
    isolated.authenticate.mockRejectedValue(new Error('Fixture signed-session verification failure'));
    const response = await invoke();
    expect(response.status).toHaveBeenCalledWith(403);
    expect(isolated.getDb).not.toHaveBeenCalled();
    expect(deliveries()).toEqual([]);
  });

  it('accepts a matching canonical task header without altering its guard', async () => {
    const response = await invoke({ 'x-manus-cron-task-uid': taskUid });
    expect(response.status).not.toHaveBeenCalled();
    expect(deliveries()).toHaveLength(2);
  });
});
