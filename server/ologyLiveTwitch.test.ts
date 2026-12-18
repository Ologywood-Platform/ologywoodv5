import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/mysql2';
import * as schema from '../drizzle/schema';
import {
  buildTwitchEmbedUrl, getPublicBroadcastView, isPublicFreeBroadcast,
  isPublicFreeYoutubeBroadcast, parsePublicBroadcastUrl, parseTwitchBroadcastUrl,
} from '../shared/ologyLiveBroadcast';
import { publicLiveExperience } from './services/ologyLivePublicExperience';
import { resetScheduleSchemaForTests } from './services/scheduleSchemaService';
import { resetOlogyLiveBookingsSchemaForTests } from './services/ologyLiveSchemaService';

const isolated = vi.hoisted(() => ({ pool: null as any, db: null as any, checkout: vi.fn(), expire: vi.fn() }));
// Only transport/storage is isolated. The router, tRPC permissions, projection,
// reconciliation, schedule lock, and authoritative booking checks remain real.
vi.mock('./db', () => ({ getDb: async () => isolated.db, getPool: () => isolated.pool }));
vi.mock('./stripe', () => ({ stripe: { checkout: { sessions: { create: isolated.checkout, expire: isolated.expire } } } }));
import { ologyLiveRouter } from './routers/ologyLive';

const channel = 'https://www.twitch.tv/creator_123';
const video = 'https://www.twitch.tv/videos/1234567890';
const endedAt = '2026-12-17 20:30:00';
const fixture = {
  id: 1, talentId: 7, title: 'Twitch broadcast', description: 'Public listening party', duration: 15,
  price: '0.00', capacityType: 'broadcast', maxAttendees: 100, platform: 'twitch',
  platformLink: channel, linkSentAfterBooking: 0, category: 'music', tags: null, coverImageUrl: null,
  recurringSchedule: '{"privateSchedulingData":true}', isActive: 1,
  broadcastEndedAt: null, broadcastReplayEnabled: 0, totalBookings: 2, averageRating: null,
  createdAt: '2026-12-01 12:00:00', updatedAt: '2026-12-01 12:00:00',
};
const patchRow = (patch: Record<string, unknown> = {}) => ({ ...fixture, ...patch });
const caller = (id = 7, role = 'artist') => ologyLiveRouter.createCaller({ user: { id, role } } as any);
const anonymous = () => ologyLiveRouter.createCaller({ user: null } as any);

/** In-memory MySQL transport, including real Drizzle SQL/driver mappings.
 * Unknown statements fail rather than silently accepting a new route write.
 * This is not a SQL-engine validation or a provider playback certification.
 */
class StorageTransport {
  experience: any = patchRow();
  slots = [{ id: 1, experienceId: 1, talentId: 7, startTime: '2030-12-01 20:00:00', endTime: '2030-12-01 20:15:00', scheduleTimezone: 'UTC', spotsTotal: 100, spotsTaken: 2, isAvailable: 1 }];
  bookings = [{ id: 1, experienceId: 1, fanId: 8, talentId: 7, scheduledAt: '2030-12-01 20:00:00', duration: 15, status: 'confirmed', paymentStatus: 'paid', amount: '0.00', platformFee: '0.00', stripePaymentIntentId: 'pi_historical', platform: 'twitch', joinLink: channel, createdAt: '2026-12-01 12:00:00' }];
  protectedRecords = { payments: [{ id: 1, amount: '100.00', status: 'paid' }], earnings: [{ id: 1, amount: '85.00' }], providerSettings: [{ id: 1, setting: 'untouched' }], ordinaryBookings: [{ id: 1, status: 'pending' }] };
  calls: Array<{ sql: string; values: unknown[] }> = [];
  events: string[] = [];
  private tail: Promise<void> = Promise.resolve();
  // Storage-side hook to emulate ending winning an outside lookup/lock race.
  onBegin: (() => void) | null = null;
  snapshot() { return structuredClone({ experience: this.experience, slots: this.slots, bookings: this.bookings, protectedRecords: this.protectedRecords }); }
  async getConnection() {
    const transport = this;
    let unlock: (() => void) | undefined;
    let saved: ReturnType<StorageTransport['snapshot']> | undefined;
    return {
      execute: transport.execute.bind(transport),
      async beginTransaction() {
        const previous = transport.tail;
        transport.tail = new Promise<void>(resolve => { unlock = resolve; });
        await previous;
        transport.onBegin?.(); transport.onBegin = null;
        saved = transport.snapshot(); transport.events.push('begin');
      },
      async commit() { transport.events.push('commit'); unlock?.(); unlock = undefined; },
      async rollback() {
        if (saved) Object.assign(transport, saved);
        transport.events.push('rollback'); unlock?.(); unlock = undefined;
      },
      release() { transport.events.push('release'); unlock?.(); },
    };
  }
  async execute(sql: string, values: unknown[] = []): Promise<any> {
    const q = sql.replace(/\s+/g, ' ').trim();
    this.calls.push({ sql: q, values: [...values] });
    if (q.startsWith('SET ')) return [{}, []];
    if (q.startsWith('SHOW COLUMNS')) {
      return [[...['scheduleStartAt', 'scheduleEndAt', 'scheduleTimezone', 'scheduleAllDay', 'preparationMinutes', 'travelMinutes'].map(Field => ({ Field }))], []];
    }
    if (q.startsWith('CREATE TABLE IF NOT EXISTS')) return [{ affectedRows: 0 }, []];
    if (q.startsWith('SELECT id FROM users WHERE id IN')) return [values.filter(id => [7, 8, 9, 10].includes(Number(id))).map(id => ({ id })), []];
    if (q === 'SELECT * FROM ology_live_experiences WHERE id=? AND talentId=? LIMIT 1 FOR UPDATE') {
      return [this.experience && this.experience.id === values[0] && this.experience.talentId === values[1] ? [structuredClone(this.experience)] : [], []];
    }
    if (q.startsWith('UPDATE ology_live_experiences SET ')) {
      const row = this.experience;
      if (!row || row.id !== values.at(-2) || row.talentId !== values.at(-1)) return [{ affectedRows: 0 }, []];
      if (q.includes('broadcastEndedAt=COALESCE')) {
        row.broadcastEndedAt ??= new Date().toISOString().slice(0, 19).replace('T', ' ');
        row.broadcastReplayEnabled = values[0];
      } else if (q.includes('SET isActive=')) {
        row.isActive = q.includes('SET isActive=1 ') ? 1 : values[0];
      } else {
        const fields = [...q.matchAll(/`([A-Za-z]+)`=\?/g)].map(match => match[1]);
        if (!fields.length) throw new Error(`Unexpected fixture update: ${q}`);
        fields.forEach((key, index) => { row[key] = values[index]; });
      }
      return [{ affectedRows: 1 }, []];
    }
    if (q.startsWith('SELECT * FROM ology_live_time_slots WHERE experienceId=? AND talentId=?')) return [structuredClone(this.slots.filter(slot => slot.experienceId === values[0] && slot.talentId === values[1])), []];
    if (q.startsWith('SELECT COUNT(*) AS count FROM ology_live_bookings')) return [[{ count: this.bookings.filter(row => ['pending', 'confirmed'].includes(row.status)).length }], []];
    if (q.startsWith('UPDATE ology_live_time_slots SET spotsTaken=')) {
      const slot = this.slots.find(row => row.id === values[2]);
      if (slot) { slot.spotsTaken = Number(values[0]); slot.isAvailable = Number(values[1]); }
      return [{ affectedRows: slot ? 1 : 0 }, []];
    }
    if (q.startsWith('SELECT id, stripePaymentIntentId FROM ology_live_bookings WHERE')) return [[], []];
    // Real schedule conflict source reads for reactivation (no conflicting fixtures).
    if (/^SELECT .* FROM (schedule_appointments|bookings b|ology_live_time_slots s JOIN|ology_live_bookings lb LEFT JOIN|availability av JOIN|venue_blocked_dates bd JOIN|venue_recurring_blocks rb JOIN)/.test(q)) return [[], []];
    throw new Error(`Unexpected fixture SQL: ${q}`);
  }
  async query(input: { sql: string; rowsAsArray?: boolean }, values: unknown[] = []): Promise<any> {
    const q = input.sql.replace(/\s+/g, ' ').trim();
    if (q.startsWith('CREATE TABLE IF NOT EXISTS')) return this.execute(q, values);
    this.calls.push({ sql: q, values: [...values] });
    let rows: any[];
    if (q.includes(' from `ology_live_experiences`')) {
      rows = this.experience ? [this.experience] : [];
      const where = q.split(' where ')[1] ?? '';
      let index = 0;
      for (const match of where.matchAll(/`ology_live_experiences`\.`(id|talentId|isActive)` = \?/g)) {
        const expected = values[index++];
        rows = rows.filter(row => match[1] === 'isActive'
          ? Number(row.isActive) === Number(expected) : row[match[1]] === expected);
      }
    } else if (q.includes(' from `ology_live_time_slots`')) {
      rows = this.experience?.broadcastEndedAt != null && q.includes('broadcastEndedAt IS NULL') ? [] : this.slots;
    } else if (q.includes(' from `ology_live_bookings`')) {
      const key = q.includes('`fanId` = ?') ? 'fanId' : 'talentId';
      rows = this.bookings.filter(row => row[key] === values[0]);
    } else throw new Error(`Unexpected fixture Drizzle SQL: ${q}`);
    const columns = q.slice(7, q.indexOf(' from ')).split(', ').map(column => {
      const match = /`([A-Za-z]+)`$/.exec(column);
      if (!match) throw new Error(`Unexpected fixture selected column: ${column}`);
      return match[1];
    });
    return [rows.map(row => columns.map(key => {
      const value = row[key] ?? null;
      return ['tags', 'recurringSchedule'].includes(key) && typeof value === 'string' ? JSON.parse(value) : value;
    })), []];
  }
}

let transport: StorageTransport;
beforeEach(() => {
  vi.clearAllMocks();
  resetScheduleSchemaForTests(); resetOlogyLiveBookingsSchemaForTests();
  transport = new StorageTransport(); isolated.pool = transport;
  isolated.db = drizzle(transport as any, { schema, mode: 'default' });
});
const writes = () => transport.calls.filter(call => /^(UPDATE|INSERT|DELETE) /.test(call.sql));
const protectedSnapshot = () => structuredClone({ slots: transport.slots, bookings: transport.bookings, protectedRecords: transport.protectedRecords });

async function readPublic(endpoint: string): Promise<any> {
  if (endpoint === 'getExperienceById') return anonymous().getExperienceById({ id: 1 });
  if (endpoint === 'getTalentExperiences') return (await anonymous().getTalentExperiences({ talentId: 7 }))[0];
  return (await anonymous().browseExperiences({ limit: 4 }))[0];
}

describe('strict Twitch watch URL parsing', () => {
  it.each(['twitch.tv', 'www.twitch.tv', 'm.twitch.tv'])('canonicalizes channel and video from %s without importing provider options', host => {
    expect(parseTwitchBroadcastUrl(`https://${host}/Creator_123?channel=evil&video=v999&parent=evil.test&autoplay=true#chat`)).toEqual({ provider: 'twitch', watchUrl: channel, embedUrl: 'https://player.twitch.tv/?channel=creator_123&autoplay=false', replaySupported: false });
    expect(parseTwitchBroadcastUrl(`https://${host}/videos/1234567890?t=5s`)).toEqual({ provider: 'twitch', watchUrl: video, embedUrl: 'https://player.twitch.tv/?video=v1234567890&autoplay=false', replaySupported: true });
  });
  it.each(['a', 'a'.repeat(25), '_legacy_123'])('accepts bounded canonical username %s', name => {
    expect(parseTwitchBroadcastUrl(`https://twitch.tv/${name}`)?.watchUrl).toBe(`https://www.twitch.tv/${name}`);
  });
  it.each(['1', '9'.repeat(20)])('accepts bounded positive numeric video ID %s', id => {
    expect(parseTwitchBroadcastUrl(`https://twitch.tv/videos/${id}`)?.embedUrl).toBe(`https://player.twitch.tv/?video=v${id}&autoplay=false`);
  });
  it.each([
    null, undefined, 1, {}, '', 'javascript:alert(1)', '//twitch.tv/creator_123',
    'http://twitch.tv/creator_123', 'https://twitch.tv.evil.test/creator_123',
    'https://evil.test/?channel=creator_123', 'https://clips.twitch.tv/ClipName',
    'https://player.twitch.tv/?channel=creator_123', '<iframe src="https://player.twitch.tv"></iframe>',
    'https://user:pass@twitch.tv/creator_123', 'https://user@twitch.tv/creator_123',
    'https://twitch.tv:8443/creator_123', 'https://twitch.tv:443/creator_123',
    'https://twitch.tv./creator_123', 'https://twitch.tv', 'https://twitch.tv/',
    'https://twitch.tv/?channel=creator_123', 'https://twitch.tv/creator_123/',
    'https://twitch.tv//creator_123', 'https://twitch.tv/creator_123/extra',
    'https://twitch.tv/creator_123/clip/ClipName', 'https://twitch.tv/videos/1/extra',
    'https://twitch.tv/videos/0', 'https://twitch.tv/videos/01', 'https://twitch.tv/videos/-1',
    'https://twitch.tv/videos/1e3', 'https://twitch.tv/videos/1.5', 'https://twitch.tv/videos/v123',
    'https://twitch.tv/videos/' + '1'.repeat(21), 'https://twitch.tv/' + 'a'.repeat(26),
    'https://twitch.tv/user-name', 'https://twitch.tv/сreator', 'https://twitch.tv/%63reator_123',
    'https://twitch.tv/videos/%31', 'https://twitch.tv/a/../creator_123',
    'https://twitch.tv/./creator_123', 'https://twitch.tv\\creator_123',
    ' https://twitch.tv/creator_123', 'https://twitch.tv/creator_123\n',
    'https://twitch.tv/crea\ttor_123', 'https://twitch.tv/creator_123?' + 'x'.repeat(512),
  ])('rejects unsafe or non-watch input %j', input => {
    expect(parseTwitchBroadcastUrl(input)).toBeNull();
    expect(parsePublicBroadcastUrl('twitch', input)).toBeNull();
    expect(publicLiveExperience(patchRow({ platformLink: input }) as any).publicBroadcastUrl).toBeNull();
  });
  it.each(['directory', 'browse', 'videos', 'clips', 'collections', 'settings', 'login', 'signup', 'search', 'downloads', 'jobs', 'legal', 'payments', 'player', 'embed', 'popout', 'teams', 'turbo', 'inventory'])('rejects reserved site route %s case-insensitively', route => {
    expect(parseTwitchBroadcastUrl(`https://twitch.tv/${route.toUpperCase()}`)).toBeNull();
  });
  it('selects a provider only from the exact platform, preserving the YouTube API', () => {
    const youtube = 'https://youtu.be/AKT2wQMpC7c';
    for (const platform of ['youtube_live', 'youtube']) expect(parsePublicBroadcastUrl(platform, youtube)).toMatchObject({ provider: 'youtube', replaySupported: true });
    for (const platform of [undefined, null, 'Twitch', 'zoom', 'youtube_live']) expect(parsePublicBroadcastUrl(platform, channel)).toBeNull();
    expect(parsePublicBroadcastUrl('twitch', youtube)).toBeNull();
    expect(isPublicFreeYoutubeBroadcast(fixture)).toBe(false);
  });
});

describe('browser-derived Twitch parent safety', () => {
  it('lowercases and deduplicates hostname parents, discarding all provider-input parameters', () => {
    const result = buildTwitchEmbedUrl(channel + '?parent=evil.test&video=v999&autoplay=true', ['WWW.OLOGYWOOD.COM', 'preview.manus.computer', 'www.ologywood.com']);
    const url = new URL(result!);
    expect(url.origin).toBe('https://player.twitch.tv');
    expect([...url.searchParams]).toEqual([['channel', 'creator_123'], ['autoplay', 'false'], ['parent', 'www.ologywood.com'], ['parent', 'preview.manus.computer']]);
    expect(new URL(buildTwitchEmbedUrl(video, ['ologywood.com'])!).searchParams.get('video')).toBe('v1234567890');
    expect(buildTwitchEmbedUrl(channel, ['localhost'])).toContain('parent=localhost');
  });
  it.each([
    [], [''], [' https://ologywood.com'], ['https://ologywood.com'], ['ologywood.com/path'],
    ['ologywood.com:443'], ['user@ologywood.com'], ['ologywood.com?parent=evil.test'],
    ['ologywood.com#fragment'], ['*.ologywood.com'], ['ologywood.com.'], ['ologywood..com'],
    ['-ologywood.com'], ['ologywood-.com'], ['bad_name.com'], ['ołogywood.com'],
    ['xn--ologywood-example.com'], ['javascript:alert(1)'], ['127.0.0.1'], ['2130706433'],
    ['0x7f.1'], ['0x7f.0x1'], ['0177.01'], ['[::1]'], ['null'], ['undefined'], ['com'], ['localhost/path'],
    ['ologywood.com\n'], ['ologywood.com\\evil.test'], ['a'.repeat(64) + '.com'],
    ['a.'.repeat(127) + 'com'], ['ologywood.com', null], ['ologywood.com', 1],
    Array.from({ length: 11 }, (_, index) => `p${index}.example.com`),
  ])('fails closed for no parent, invalid values, or excess count: %j', parents => {
    expect(buildTwitchEmbedUrl(channel, parents as any)).toBeNull();
  });
  it('rejects invalid parent collections or unsupported URL sources', () => {
    for (const parents of [null, undefined, 'ologywood.com', {}]) expect(buildTwitchEmbedUrl(channel, parents as any)).toBeNull();
    expect(buildTwitchEmbedUrl('https://evil.test/creator', ['ologywood.com'])).toBeNull();
    expect(buildTwitchEmbedUrl('https://player.twitch.tv/?channel=creator_123', ['ologywood.com'])).toBeNull();
    expect(buildTwitchEmbedUrl(channel, Array.from({ length: 10 }, (_, i) => `p${i}.example.com`))).not.toBeNull();
  });
});

describe('provider-neutral strict public policy and replay projections', () => {
  it.each(['0', '0.0', '0.00', 0])('accepts exact zero %s for all supported providers', price => {
    for (const platform of ['twitch', 'youtube', 'youtube_live']) expect(isPublicFreeBroadcast(patchRow({ price, platform }))).toBe(true);
  });
  it.each([
    { price: '0.01' }, { price: '10.00' }, { price: '' }, { price: null }, { price: '0e0' },
    { price: '0x0' }, { price: ' 0' }, { price: '0.000' }, { price: '0evil' }, { price: NaN }, { price: Infinity },
    { capacityType: 'small_group' }, { capacityType: 'one_on_one' }, { isActive: false }, { isActive: 'true' }, { isActive: null },
    { linkSentAfterBooking: true }, { linkSentAfterBooking: null }, { linkSentAfterBooking: undefined }, { linkSentAfterBooking: 'false' },
    { platform: 'zoom' }, { platform: 'Twitch' },
  ])('never weakens public/free/private guards: %j', patch => {
    const row = patchRow(patch);
    expect(isPublicFreeBroadcast(row)).toBe(false);
    expect(publicLiveExperience(row as any).publicBroadcastUrl).toBeNull();
    expect(getPublicBroadcastView({ ...row, publicBroadcastUrl: channel })).toBeNull();
  });
  it('uses only the explicit public field and never infers availability or replay from a channel', () => {
    expect(getPublicBroadcastView(fixture)).toBeNull();
    expect(getPublicBroadcastView({ ...fixture, publicBroadcastUrl: channel })).toEqual(parseTwitchBroadcastUrl(channel));
    for (const replay of [true, 1, false, 0, 'true']) {
      const row = patchRow({ broadcastEndedAt: endedAt, broadcastReplayEnabled: replay });
      expect(publicLiveExperience(row as any)).toMatchObject({ publicBroadcastUrl: null, broadcastReplayEnabled: false });
      expect(getPublicBroadcastView({ ...row, publicBroadcastUrl: channel })).toBeNull();
    }
  });
  it.each([false, 0, null, undefined, 'true', '1', 2])('stable video requires strict explicit replay opt-in %j', replay => {
    const row = patchRow({ platformLink: video, broadcastEndedAt: endedAt, broadcastReplayEnabled: replay });
    expect(publicLiveExperience(row as any)).toMatchObject({ publicBroadcastUrl: null, broadcastReplayEnabled: false });
    expect(getPublicBroadcastView({ ...row, publicBroadcastUrl: video })).toBeNull();
  });
  it.each([true, 1])('stable video supports explicitly opted-in replay %j', replay => {
    const projected = publicLiveExperience(patchRow({ platformLink: video, broadcastEndedAt: endedAt, broadcastReplayEnabled: replay }) as any);
    expect(projected).toMatchObject({ publicBroadcastUrl: video, broadcastReplayEnabled: true, broadcastEndedAt: '2026-12-17T20:30:00.000Z' });
    expect(getPublicBroadcastView(projected)).toEqual(parseTwitchBroadcastUrl(video));
    expect(projected).not.toHaveProperty('platformLink'); expect(projected).not.toHaveProperty('recurringSchedule');
  });
});

describe('real public Twitch router projections', () => {
  it.each(['getExperienceById', 'getTalentExperiences', 'browseExperiences'])('%s projects canonical watch data and never raw links/recurrence', async endpoint => {
    transport.experience.platformLink = 'https://m.twitch.tv/Creator_123?parent=evil.test';
    const result = await readPublic(endpoint);
    expect(result).toMatchObject({ id: 1, talentId: 7, publicBroadcastUrl: channel, broadcastReplayEnabled: false });
    expect(getPublicBroadcastView(result)).toMatchObject({ provider: 'twitch', embedUrl: 'https://player.twitch.tv/?channel=creator_123&autoplay=false' });
    expect(result).not.toHaveProperty('platformLink'); expect(result).not.toHaveProperty('recurringSchedule');
    expect(writes()).toEqual([]); expect(isolated.checkout).not.toHaveBeenCalled();
  });
  it.each(['getExperienceById', 'getTalentExperiences', 'browseExperiences'])('%s hides private/paid links and legacy channel replay', async endpoint => {
    for (const patch of [{ price: '10.00' }, { linkSentAfterBooking: 1 }, { capacityType: 'small_group' }, { platformLink: 'https://evil.test/creator' }, { broadcastEndedAt: endedAt, broadcastReplayEnabled: 1 }]) {
      transport.experience = patchRow(patch);
      const result = await readPublic(endpoint);
      expect(result.publicBroadcastUrl).toBeNull();
      expect(result).not.toHaveProperty('platformLink'); expect(result).not.toHaveProperty('recurringSchedule');
      if (patch.broadcastEndedAt) expect(result.broadcastReplayEnabled).toBe(false);
    }
    transport.experience = patchRow({ platformLink: video, broadcastEndedAt: endedAt, broadcastReplayEnabled: 1 });
    expect((await readPublic(endpoint)).publicBroadcastUrl).toBe(video);
    transport.experience.broadcastReplayEnabled = 0;
    expect((await readPublic(endpoint)).publicBroadcastUrl).toBeNull();
  });
  it('preserves owner raw management access and paused/nonowner visibility boundaries', async () => {
    expect((await caller().getMyExperiences())[0]).toMatchObject({ platformLink: channel, recurringSchedule: { privateSchedulingData: true } });
    await expect(anonymous().getMyExperiences()).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(await caller(9).getMyExperiences()).toEqual([]);
    transport.experience.isActive = 0;
    await expect(anonymous().getExperienceById({ id: 1 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(await anonymous().getTalentExperiences({ talentId: 7 })).toEqual([]);
    expect(await anonymous().browseExperiences()).toEqual([]);
  });
});

describe('real locked Twitch ending and edit transitions', () => {
  it('enforces anonymous, role, ownership, IDs, and strict mutation input before any write', async () => {
    await expect(anonymous().markBroadcastEnded({ id: 1, replayEnabled: false })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller(8, 'fan').markBroadcastEnded({ id: 1, replayEnabled: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    for (const c of [caller(9), caller(10, 'admin')]) await expect(c.markBroadcastEnded({ id: 1, replayEnabled: false })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller().markBroadcastEnded({ id: 999, replayEnabled: false })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const input of [{ id: 0, replayEnabled: false }, { id: Number.MAX_SAFE_INTEGER + 1, replayEnabled: false }, { id: 1, replayEnabled: 'true' }, { id: 1, replayEnabled: false, isActive: true }]) await expect(caller().markBroadcastEnded(input as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(writes()).toEqual([]); expect(transport.experience.broadcastEndedAt).toBeNull();
  });
  it.each([{ price: '1.00' }, { linkSentAfterBooking: 1 }, { linkSentAfterBooking: null }, { capacityType: 'small_group' }, { platform: 'zoom' }, { platformLink: 'https://twitch.tv/directory' }, { platformLink: 'http://twitch.tv/creator_123' }, { platformLink: 'https://twitch.tv.evil.test/creator_123' }])('rejects the actual ineligible locked row %j', async patch => {
    transport.experience = patchRow(patch);
    const before = transport.snapshot();
    await expect(caller().markBroadcastEnded({ id: 1, replayEnabled: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(transport.snapshot()).toEqual(before); expect(writes()).toEqual([]);
  });
  it('rejects channel replay before stamping or writing and allows ending with replay off', async () => {
    await expect(caller().markBroadcastEnded({ id: 1, replayEnabled: true })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('stable Twitch video') });
    expect(writes()).toEqual([]); expect(transport.experience.broadcastEndedAt).toBeNull();
    const baseline = protectedSnapshot();
    const first = await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    expect(first).toMatchObject({ success: true, broadcastReplayEnabled: false, broadcastEndedAt: expect.stringMatching(/Z$/) });
    expect(await caller().markBroadcastEnded({ id: 1, replayEnabled: false })).toEqual(first);
    expect(protectedSnapshot()).toEqual(baseline);
    expect(transport.experience).toMatchObject({ isActive: 1, platform: 'twitch', platformLink: channel, totalBookings: 2 });
    expect(writes().every(call => call.sql === 'UPDATE ology_live_experiences SET broadcastEndedAt=COALESCE(broadcastEndedAt,UTC_TIMESTAMP()), broadcastReplayEnabled=? WHERE id=? AND talentId=?')).toBe(true);
    const lock = transport.calls.findIndex(call => call.sql.startsWith('SELECT id FROM users'));
    const row = transport.calls.findIndex(call => call.sql.includes('FROM ology_live_experiences') && call.sql.endsWith('FOR UPDATE'));
    const write = transport.calls.findIndex(call => call.sql.startsWith('UPDATE '));
    expect(lock).toBeGreaterThan(-1); expect(row).toBeGreaterThan(lock); expect(write).toBeGreaterThan(row);
    expect(transport.events).toContain('commit'); expect(transport.events).toContain('rollback');
    expect(isolated.checkout).not.toHaveBeenCalled(); expect(isolated.expire).not.toHaveBeenCalled();
  });
  it('preserves the first stamp across concurrent replay changes and Pause/Activate', async () => {
    transport.experience.platformLink = video;
    const results = await Promise.all([false, true, false, true].map(replayEnabled => caller().markBroadcastEnded({ id: 1, replayEnabled })));
    expect(new Set(results.map(result => result.broadcastEndedAt)).size).toBe(1);
    const first = results[0].broadcastEndedAt;
    await caller().toggleActive({ id: 1, isActive: false });
    expect(transport.experience.isActive).toBe(0);
    expect((await caller().markBroadcastEnded({ id: 1, replayEnabled: false })).broadcastEndedAt).toBe(first);
    expect(transport.experience.isActive).toBe(0);
    await caller().toggleActive({ id: 1, isActive: true });
    expect((await caller().markBroadcastEnded({ id: 1, replayEnabled: true })).broadcastEndedAt).toBe(first);
  });
  it('allows ended channel to stable video edit while replay is off, then requires an explicit replay action', async () => {
    const first = await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    const baseline = protectedSnapshot();
    await caller().updateExperience({ id: 1, title: 'Archive', platformLink: video });
    expect(transport.experience.broadcastReplayEnabled).toBe(0);
    expect((await anonymous().getExperienceById({ id: 1 })).publicBroadcastUrl).toBeNull();
    expect(await caller().markBroadcastEnded({ id: 1, replayEnabled: true })).toEqual({ ...first, broadcastReplayEnabled: true });
    expect((await anonymous().getExperienceById({ id: 1 })).publicBroadcastUrl).toBe(video);
    expect(protectedSnapshot()).toEqual(baseline);
    const before = transport.snapshot();
    await expect(caller().updateExperience({ id: 1, platformLink: channel })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('Turn replay off') });
    expect(transport.snapshot()).toEqual(before);
    await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    await caller().updateExperience({ id: 1, platformLink: channel });
    expect(transport.experience).toMatchObject({ platformLink: channel, broadcastReplayEnabled: 0 });
    expect((await caller().markBroadcastEnded({ id: 1, replayEnabled: false })).broadcastEndedAt).toBe(first.broadcastEndedAt);
  });
  it('honors raw legacy replay flags rather than the normalized public flag when validating ended edits', async () => {
    transport.experience = patchRow({ broadcastEndedAt: endedAt, broadcastReplayEnabled: 1 });
    expect((await anonymous().getExperienceById({ id: 1 })).broadcastReplayEnabled).toBe(false);
    await expect(caller().updateExperience({ id: 1, title: 'Still enabled in storage' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller().markBroadcastEnded({ id: 1, replayEnabled: true })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(writes()).toEqual([]);
    await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    await caller().updateExperience({ id: 1, title: 'Replay off first', platformLink: video });
    expect(transport.experience.broadcastReplayEnabled).toBe(0);
    expect((await caller().markBroadcastEnded({ id: 1, replayEnabled: true })).broadcastEndedAt).toBe('2026-12-17T20:30:00.000Z');
  });
  it.each([true, 1])('requires explicit replay-off before a stale channel flag %s can acquire a stable video', async broadcastReplayEnabled => {
    transport.experience = patchRow({ broadcastEndedAt: endedAt, broadcastReplayEnabled });
    const before = transport.snapshot();
    expect((await anonymous().getExperienceById({ id: 1 })).publicBroadcastUrl).toBeNull();
    await expect(caller().updateExperience({ id: 1, platformLink: video })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('Turn replay off') });
    expect(transport.snapshot()).toEqual(before);
    expect(writes()).toEqual([]);
    const first = await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    await caller().updateExperience({ id: 1, platformLink: video });
    expect((await anonymous().getExperienceById({ id: 1 })).publicBroadcastUrl).toBeNull();
    expect((await caller().markBroadcastEnded({ id: 1, replayEnabled: true })).broadcastEndedAt).toBe(first.broadcastEndedAt);
    expect((await anonymous().getExperienceById({ id: 1 })).publicBroadcastUrl).toBe(video);
  });
  it.each([{ price: 1 }, { capacityType: 'small_group' }, { capacityType: 'one_on_one' }, { linkSentAfterBooking: true }, { platform: 'zoom' }, { platformLink: 'https://twitch.tv/directory' }, { platformLink: '' }])('keeps ended merged rows eligible and terminal: %j', async patch => {
    await caller().markBroadcastEnded({ id: 1, replayEnabled: false });
    const before = transport.snapshot(); const count = writes().length;
    await expect(caller().updateExperience({ id: 1, ...patch } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(transport.snapshot()).toEqual(before); expect(writes()).toHaveLength(count);
  });
  it('allows safe ended cross-provider edits and rejects channel conversion while YouTube replay is enabled', async () => {
    transport.experience = patchRow({ platform: 'youtube_live', platformLink: 'https://youtu.be/AKT2wQMpC7c' });
    const first = await caller().markBroadcastEnded({ id: 1, replayEnabled: true });
    await expect(caller().updateExperience({ id: 1, platform: 'twitch', platformLink: channel })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await caller().updateExperience({ id: 1, platform: 'twitch', platformLink: video, description: 'Stable recording' });
    expect((await anonymous().getExperienceById({ id: 1 })).publicBroadcastUrl).toBe(video);
    await expect(caller(9).updateExperience({ id: 1, title: 'No' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect((await caller().markBroadcastEnded({ id: 1, replayEnabled: true })).broadcastEndedAt).toBe(first.broadcastEndedAt);
  });
  it('does not allow simultaneous ending and an incompatible edit to leave an ended paid row', async () => {
    await Promise.allSettled([caller().markBroadcastEnded({ id: 1, replayEnabled: false }), caller().updateExperience({ id: 1, price: 10 })]);
    expect(transport.experience.broadcastEndedAt == null || transport.experience.price === '0.00').toBe(true);
  });
});

describe('real terminal Twitch booking and attendee-history behavior', () => {
  it.each([channel, video])('rejects new reservations before slot/receipt/Checkout writes for %s', async platformLink => {
    transport.experience.platformLink = platformLink;
    expect(await anonymous().getAvailableSlots({ experienceId: 1 })).toHaveLength(1);
    await caller().markBroadcastEnded({ id: 1, replayEnabled: platformLink === video });
    const baseline = transport.snapshot(); const count = writes().length;
    for (const slotId of [1, 999]) await expect(caller(10, 'fan').bookExperience({ experienceId: 1, slotId })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('ended') });
    expect(await anonymous().getAvailableSlots({ experienceId: 1 })).toEqual([]);
    expect(transport.snapshot()).toEqual(baseline); expect(writes()).toHaveLength(count);
    expect(isolated.checkout).not.toHaveBeenCalled(); expect(isolated.expire).not.toHaveBeenCalled();
    expect((await caller(8, 'fan').getMyBookingsAsFan())[0]).toMatchObject({ status: 'confirmed', paymentStatus: 'paid', joinLink: channel, stripePaymentIntentId: 'pi_historical' });
    expect(await caller().getMyBookingsAsTalent()).toHaveLength(1);
    transport.experience.price = '10.00';
    await expect(caller(10, 'fan').bookExperience({ experienceId: 1, slotId: 1 })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('ended') });
    expect(isolated.checkout).not.toHaveBeenCalled();
  });
  it('rechecks the end marker under the real lock after an ongoing outside lookup', async () => {
    const baseline = protectedSnapshot();
    transport.onBegin = () => { transport.experience.broadcastEndedAt = endedAt; };
    await expect(caller(10, 'fan').bookExperience({ experienceId: 1, slotId: 1 })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('ended') });
    expect(writes()).toEqual([]); expect(protectedSnapshot()).toEqual(baseline);
    expect(transport.calls.find(call => call.sql.startsWith('SELECT id FROM users'))?.values).toEqual([7, 10]);
    expect(isolated.checkout).not.toHaveBeenCalled();
  });
});
