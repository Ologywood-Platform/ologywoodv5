import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({
  resolve4: vi.fn(), resolve6: vi.fn(), profile: vi.fn(), schedule: vi.fn(),
}));
vi.mock('node:dns/promises', () => ({ resolve4: f.resolve4, resolve6: f.resolve6 }));
vi.mock('./db', () => new Proxy({ getVenueProfileByUserId: f.profile }, {
  get(target, key) {
    if (key === 'then') return undefined;
    if (key in target) return target[key as keyof typeof target];
    return () => { throw new Error('Unexpected DB access in calendar fixture'); };
  },
}));
vi.mock('./services/bookingScheduleService', () => ({
  setVenueScheduledDates: f.schedule,
  setVenueScheduledRecurringBlock: () => { throw new Error('Unexpected recurring block'); },
}));
vi.mock('./email', () => new Proxy({}, { get: (_, key) => key === 'then' ? undefined : () => { throw new Error('Unexpected email side effect'); } }));
vi.mock('./storage', () => ({ storagePut: () => { throw new Error('Unexpected storage side effect'); } }));
import { venueRouter } from './routers/venue';
import { publicFetchTransportFixture } from './testSupport/publicFetchFixture';

let wire: ReturnType<typeof publicFetchTransportFixture>;
const source = 'https://calendar.example.test/feed.ics';
const event = (date: string, summary = 'Fixture event') => `BEGIN:VEVENT\r\nDTSTART;VALUE=DATE:${date}\r\nSUMMARY:${summary}\r\nEND:VEVENT`;
const calendar = (...events: string[]) => `BEGIN:VCALENDAR\r\nVERSION:2.0\r\n${events.join('\r\n')}\r\nEND:VCALENDAR\r\n`;
function caller(user: any = { id: 71, role: 'venue', emailVerified: true }) {
  return venueRouter.createCaller({ user, req: { headers: {}, socket: {} }, res: {} } as any);
}
function feed(text: string) { wire.fixtures.set(source, { headers: { 'content-type': 'text/calendar' }, chunks: [Buffer.from(text)] }); }
beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-12-22T12:00:00Z'));
  f.resolve4.mockResolvedValue(['93.184.216.34']);
  f.resolve6.mockResolvedValue([]);
  f.profile.mockResolvedValue({ id: 19, userId: 71 });
  f.schedule.mockResolvedValue(undefined);
  wire = publicFetchTransportFixture();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('actual venue.importCalendarBlocked public fetch boundary', () => {
  it('requires authentication and the venue role before DNS, network or scheduling', async () => {
    await expect(caller(null).importCalendarBlocked({ icalUrl: source })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller({ id: 71, role: 'artist' }).importCalendarBlocked({ icalUrl: source })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(f.profile).not.toHaveBeenCalled();
    expect(f.resolve4).not.toHaveBeenCalled();
    expect(wire.calls).toHaveLength(0);
  });

  it.each(['http://[::1]/a', 'http://127.1/a', 'http://169.254.169.254/a', 'https://user:pass@calendar.example.test/a', 'file:///tmp/a'])('rejects unsafe URL %s before any side effects', async icalUrl => {
    await expect(caller().importCalendarBlocked({ icalUrl })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.profile).not.toHaveBeenCalled();
    expect(f.resolve4).not.toHaveBeenCalled();
    expect(f.schedule).not.toHaveBeenCalled();
    expect(wire.calls).toHaveLength(0);
  });

  it('rejects public-name/private-DNS destinations before socket creation', async () => {
    f.resolve6.mockResolvedValue(['fd00::1']);
    await expect(caller().importCalendarBlocked({ icalUrl: source })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(wire.calls).toHaveLength(0);
    expect(f.schedule).not.toHaveBeenCalled();
  });

  it('refuses a redirect to a private service without a second request', async () => {
    wire.fixtures.set(source, { status: 302, headers: { location: 'http://169.254.169.254/private' } });
    await expect(caller().importCalendarBlocked({ icalUrl: source })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(wire.calls).toHaveLength(1);
    expect(f.schedule).not.toHaveBeenCalled();
  });

  it('enforces streamed 1 MB cap even when content-length is absent', async () => {
    wire.fixtures.set(source, { chunks: [Buffer.alloc(700_000), Buffer.alloc(700_000)] });
    await expect(caller().importCalendarBlocked({ icalUrl: source })).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(wire.calls[0].response.destroy).toHaveBeenCalled();
    expect(f.schedule).not.toHaveBeenCalled();
  });

  it('enforces the actual ten-second import deadline', async () => {
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
    wire.fixtures.set(source, { hang: true });
    const pending = expect(caller().importCalendarBlocked({ icalUrl: source })).rejects.toMatchObject({ code: 'TIMEOUT' });
    await vi.advanceTimersByTimeAsync(10_001);
    await pending;
    expect(f.schedule).not.toHaveBeenCalled();
    expect(wire.calls[0].request.destroy).toHaveBeenCalled();
  });

  it('rejects more than 500 events before any scheduling writes, including old events', async () => {
    feed(calendar(...Array.from({ length: 501 }, () => event('20200101'))));
    await expect(caller().importCalendarBlocked({ icalUrl: source })).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    expect(f.schedule).not.toHaveBeenCalled();
  });

  it('accepts exactly 500 events but deduplicates dates and bounds the stored summary', async () => {
    feed(calendar(...Array.from({ length: 500 }, () => event('20261223', 'A'.repeat(1000)))));
    expect(await caller().importCalendarBlocked({ icalUrl: source })).toMatchObject({ success: true, imported: 1, skipped: 0 });
    expect(f.schedule).toHaveBeenCalledTimes(1);
    expect(f.schedule.mock.calls[0]).toEqual([71, 19, ['2026-12-23'], true, `Calendar: ${'A'.repeat(245)}`]);
  });

  it('retains ordinary public-calendar import, upcoming-window checks and existing commitment protection', async () => {
    feed(calendar(
      event('20261223', 'Morning\\, music'), event('20261223', 'Duplicate'),
      event('20261224', 'Conflict'), event('20200101'), event('20300101'), event('20260230'),
    ));
    f.schedule.mockImplementation(async (_user, _venue, dates) => { if (dates[0] === '2026-12-24') throw new Error('Existing commitment'); });
    expect(await caller().importCalendarBlocked({ icalUrl: source })).toMatchObject({ imported: 1, skipped: 1 });
    expect(f.schedule).toHaveBeenCalledTimes(2);
    expect(f.schedule).toHaveBeenNthCalledWith(1, 71, 19, ['2026-12-23'], true, 'Calendar: Duplicate');
    expect(wire.calls[0].options).toMatchObject({ agent: false, rejectUnauthorized: true });
  });

  it.each(['<html>not a calendar</html>', calendar('BEGIN:VEVENT\r\nDTSTART:20261223')])('rejects malformed calendar before writes', async text => {
    feed(text);
    await expect(caller().importCalendarBlocked({ icalUrl: source })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.schedule).not.toHaveBeenCalled();
  });

  it('keeps zero-upcoming-events behavior without scheduling writes', async () => {
    feed(calendar(event('20200101')));
    expect(await caller().importCalendarBlocked({ icalUrl: source })).toMatchObject({ imported: 0 });
    expect(f.schedule).not.toHaveBeenCalled();
  });
});
