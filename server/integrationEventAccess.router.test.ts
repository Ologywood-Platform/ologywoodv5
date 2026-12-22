import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/mysql-proxy';

const f = vi.hoisted(() => ({
  getDb: vi.fn(), getEventById: vi.fn(), getArtistProfileByUserId: vi.fn(), getVenueProfileByUserId: vi.fn(),
  getEventRecurrence: vi.fn(), getArtistEventHistory: vi.fn(), getEventHistoryById: vi.fn(), getEventPhotos: vi.fn(),
  getArtistUpcomingEvents: vi.fn(), getUserSavedEvents: vi.fn(), saveEvent: vi.fn(),
  getArtistEvents: vi.fn(), getEventsByVenueProfileId: vi.fn(), searchPublicEvents: vi.fn(),
  getArtistProfileById: vi.fn(), getArtistPortfolioStats: vi.fn(), getArtistRecentPhotos: vi.fn(),
}));
vi.mock('./db', () => f);
vi.mock('./services/fanNotificationService', () => ({ notifyFansNewEvent: vi.fn(() => { throw new Error('No provider operations'); }) }));
import { eventsRouter } from './routers/events';

const publicEvent = { id: 100, artistId: 30, venueId: 40, isPublic: true, eventTitle: 'Public concert' };
const privateEvent = { ...publicEvent, id: 101, isPublic: false, eventTitle: 'Private home show' };
const histories = [
  { id: 200, artistId: 30, eventId: 100, bookingId: null },
  { id: 201, artistId: 30, eventId: 101, bookingId: 999 },
  { id: 202, artistId: 30, eventId: null, bookingId: null },
  { id: 203, artistId: 30, eventId: 404, bookingId: null },
  { id: 204, artistId: 30, eventId: null, bookingId: 999 },
  { id: 205, artistId: 50, eventId: 101, bookingId: 999 },
];
const queries: { sql: string; params: unknown[] }[] = [];
function caller(id: number | null = null, role = 'artist') {
  return eventsRouter.createCaller({ user: id === null ? null : { id, role }, req: { headers: {} }, res: {} } as any);
}
function photo(id: number) { return { id: id + 300, eventHistoryId: id, photoUrl: `https://photos.example.invalid/${id}.jpg` }; }

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  queries.length = 0;
  f.getDb.mockResolvedValue(drizzle(async (sql, params) => {
    queries.push({ sql, params });
    return { rows: sql.includes('count(') ? [[0]] : [] };
  }));
  f.getEventById.mockImplementation(async id => id === 100 ? publicEvent : id === 101 ? privateEvent : null);
  f.getArtistProfileByUserId.mockImplementation(async id => id === 7 ? { id: 30, userId: id } : id === 10 ? { id: 50, userId: id } : null);
  f.getVenueProfileByUserId.mockImplementation(async id => id === 8 ? { id: 40, userId: id } : null);
  f.getEventRecurrence.mockImplementation(async id => ({ eventId: id, frequency: 'weekly' }));
  f.getArtistEventHistory.mockImplementation(async id => histories.filter(h => h.artistId === id));
  f.getEventHistoryById.mockImplementation(async id => histories.find(h => h.id === id) ?? null);
  f.getEventPhotos.mockImplementation(async id => [photo(id)]);
  f.getArtistUpcomingEvents.mockResolvedValue([publicEvent, privateEvent]);
  f.getArtistEvents.mockResolvedValue([publicEvent, privateEvent]);
  f.getEventsByVenueProfileId.mockResolvedValue([publicEvent, privateEvent]);
  f.searchPublicEvents.mockResolvedValue([publicEvent]);
  f.getArtistProfileById.mockResolvedValue({ id: 30, artistName: 'Fixture Artist' });
  f.getUserSavedEvents.mockResolvedValue([
    { id: 400, userId: 7, eventId: 100 }, { id: 401, userId: 7, eventId: 101 }, { id: 402, userId: 7, eventId: 404 },
  ]);
  f.saveEvent.mockImplementation(async (eventId, userId) => ({ id: 500, eventId, userId }));
});
afterEach(() => vi.restoreAllMocks());

describe('actual alternate event router: current parent visibility', () => {
  it.each([[null, 'artist'], [30, 'artist'], [40, 'venue'], [9, 'admin'], [10, 'artist']] as const)(
    'denies private children to account %s role %s before child reads', async (id, role) => {
      const api = caller(id, role);
      await expect(api.getRecurrence({ eventId: 101 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      for (const eventHistoryId of [201, 205]) {
        await expect(api.getPhotos({ eventHistoryId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
      }
      expect(f.getEventRecurrence).not.toHaveBeenCalled();
      expect(f.getEventPhotos).not.toHaveBeenCalled();
    },
  );

  it.each([7, 8])('allows actual artist/venue account %i despite stale history ownership', async id => {
    const api = caller(id, id === 8 ? 'venue' : 'artist');
    await expect(api.getRecurrence({ eventId: 101 })).resolves.toMatchObject({ eventId: 101 });
    await expect(api.getPhotos({ eventHistoryId: 201 })).resolves.toEqual([photo(201)]);
    await expect(api.getPhotos({ eventHistoryId: 205 })).resolves.toEqual([photo(205)]);
    expect(f.getEventById).toHaveBeenCalledWith(101);
  });

  it.each([null, 7, 8])('fails closed for missing and dangling parents even for owner %s', async id => {
    await expect(caller(id).getRecurrence({ eventId: 404 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    for (const eventHistoryId of [203, 404]) {
      await expect(caller(id).getPhotos({ eventHistoryId })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(f.getEventRecurrence).not.toHaveBeenCalled();
    expect(f.getEventPhotos).not.toHaveBeenCalled();
  });

  it('preserves public recurrence/photos and genuinely manual portfolio reads', async () => {
    await expect(caller().getRecurrence({ eventId: 100 })).resolves.toMatchObject({ eventId: 100 });
    for (const eventHistoryId of [200, 202]) {
      await expect(caller().getPhotos({ eventHistoryId })).resolves.toEqual([photo(eventHistoryId)]);
    }
    expect(f.getArtistProfileByUserId).not.toHaveBeenCalled();
    expect(f.getVenueProfileByUserId).not.toHaveBeenCalled();
  });

  it.each([null, 8, 9, 30])('denies booking-only photos without artist ownership for %s', async id => {
    await expect(caller(id, id === 9 ? 'admin' : 'artist').getPhotos({ eventHistoryId: 204 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.getEventPhotos).not.toHaveBeenCalled();
  });
  it('allows only the actual artist owner to read booking-only photos', async () => {
    await expect(caller(7).getPhotos({ eventHistoryId: 204 })).resolves.toEqual([photo(204)]);
  });

  it.each([
    [null, [200, 202]], [30, [200, 202]], [9, [200, 202]],
    [7, [200, 201, 202, 204]], [8, [200, 201, 202]],
  ] as const)('filters history using parent policy for account %s', async (id, ids) => {
    const rows = await caller(id, id === 9 ? 'admin' : 'artist').getHistory({ artistId: 30 });
    expect(rows.map(row => row.id)).toEqual(ids);
  });

  it('does not grant private history reads to a stale denormalized history owner', async () => {
    await expect(caller(10).getHistory({ artistId: 50 })).resolves.toEqual([]);
  });

  it.each([[null, [100]], [30, [100]], [9, [100]], [7, [100, 101]], [8, [100, 101]]] as const)(
    'filters upcoming rows for account %s', async (id, ids) => {
      const rows = await caller(id, id === 9 ? 'admin' : 'artist').getUpcomingEvents({ artistId: 30 });
      expect(rows.map(row => row.id)).toEqual(ids);
    },
  );

  it.each([[30, [400]], [9, [400]], [7, [400, 401]], [8, [400, 401]]] as const)(
    'filters bookmark rows through current parents for account %s', async (id, ids) => {
      const rows = await caller(id, id === 9 ? 'admin' : 'artist').getSavedEvents({});
      expect(rows.map(row => row.id)).toEqual(ids);
      expect(f.getUserSavedEvents).toHaveBeenCalledWith(id);
    },
  );

  it('checks current parent before bookmark writes and retains repository argument order', async () => {
    await expect(caller(30).saveEvent({ eventId: 101 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller(7).saveEvent({ eventId: 404 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.saveEvent).not.toHaveBeenCalled();
    await expect(caller(7).saveEvent({ eventId: 101 })).resolves.toMatchObject({ saved: { eventId: 101, userId: 7 } });
    expect(f.saveEvent).toHaveBeenCalledOnce();
    expect(f.saveEvent).toHaveBeenCalledWith(101, 7);
  });

  it('a public-to-private change invalidates next-request recurrence/photos/bookmark access', async () => {
    await caller().getRecurrence({ eventId: 100 });
    f.getEventById.mockImplementation(async id => id === 100 ? { ...publicEvent, isPublic: false } : null);
    f.getEventRecurrence.mockClear();
    await expect(caller().getRecurrence({ eventId: 100 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller().getPhotos({ eventHistoryId: 200 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(caller(9, 'admin').getSavedEvents({})).resolves.toEqual([]);
    await expect(caller(9, 'admin').saveEvent({ eventId: 100 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.getEventRecurrence).not.toHaveBeenCalled();
    expect(f.getEventPhotos).not.toHaveBeenCalled();
    expect(f.saveEvent).not.toHaveBeenCalled();
  });

  it('does not read children or write bookmarks when authorization dependencies fail', async () => {
    f.getArtistProfileByUserId.mockRejectedValue(new Error('Fixture ownership outage'));
    await expect(caller(7).getRecurrence({ eventId: 101 })).rejects.toThrow();
    await expect(caller(7).getPhotos({ eventHistoryId: 201 })).rejects.toThrow();
    await expect(caller(7).saveEvent({ eventId: 101 })).rejects.toThrow();
    expect(f.getEventRecurrence).not.toHaveBeenCalled();
    expect(f.getEventPhotos).not.toHaveBeenCalled();
    expect(f.saveEvent).not.toHaveBeenCalled();
  });

  it('preserves actual owner dashboards and public-only catalog behavior', async () => {
    await expect(caller(7).getMyEvents({})).resolves.toEqual([publicEvent, privateEvent]);
    await expect(caller(8, 'venue').getVenueEvents({})).resolves.toEqual([publicEvent, privateEvent]);
    await expect(caller(7).getByArtistId({ artistId: 30 })).resolves.toEqual([publicEvent]);
    await expect(caller(8, 'venue').getByVenueId({ venueId: 40 })).resolves.toEqual([publicEvent]);
    await expect(caller().search({})).resolves.toMatchObject([{ id: 100 }]);
    expect(f.getArtistEvents).toHaveBeenCalledWith(30);
    expect(f.getEventsByVenueProfileId).toHaveBeenCalledWith(40);
  });

  it('protected bookmark and dashboard routes still reject anonymous users before repository reads', async () => {
    await expect(caller().getSavedEvents({})).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller().saveEvent({ eventId: 100 })).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller().getMyEvents({})).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(caller().getVenueEvents({})).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    expect(f.getUserSavedEvents).not.toHaveBeenCalled();
    expect(f.getEventById).not.toHaveBeenCalled();
    expect(f.getArtistProfileByUserId).not.toHaveBeenCalled();
  });
});

describe('actual alternate portfolio routes: viewer integration with compiled queries, no DB', () => {
  it.each([null, 7, 8, 9, 30])('passes only authenticated server identity to portfolio queries for %s', async id => {
    const api = caller(id, id === 9 ? 'admin' : 'artist');
    await expect(api.getPortfolioPhotos({ artistId: 30, limit: 2, direction: 'forward' })).resolves.toEqual({ photos: [], totalCount: 0, nextCursor: null });
    await expect(api.getPortfolioStats({ artistId: 30 })).resolves.toEqual({ historyCount: 0, photoCount: 0 });
    await expect(api.getRecentPhotos({ artistId: 30, limit: 2 })).resolves.toEqual([]);
    expect(queries).toHaveLength(5);
    for (const query of queries) {
      expect(query.sql).toContain('left join `events` on `events`.`id` = `event_history`.`eventId`');
      expect(query.sql).toContain('`events`.`id` is not null');
      expect(query.sql.includes('`events`.`artistId` = ?')).toBe(id === 7);
      expect(query.sql.includes('`events`.`venueId` = ?')).toBe(id === 8);
    }
    expect(f.getArtistPortfolioStats).not.toHaveBeenCalled();
    expect(f.getArtistRecentPhotos).not.toHaveBeenCalled();
    if (id !== null) {
      expect(f.getArtistProfileByUserId).toHaveBeenCalledWith(id);
      expect(f.getVenueProfileByUserId).toHaveBeenCalledWith(id);
    } else {
      expect(f.getArtistProfileByUserId).not.toHaveBeenCalled();
    }
  });

  it('preserves public page defaults, max limit and forward cursor input', async () => {
    await expect(caller().getPortfolioPhotos({ artistId: 30 })).resolves.toEqual({ photos: [], nextCursor: null, totalCount: 0 });
    expect(queries[0].params.at(-1)).toBe(13);
    queries.length = 0;
    await caller().getPortfolioPhotos({ artistId: 30, cursor: 86, limit: 24, direction: 'forward' });
    expect(queries[0].params.slice(-2)).toEqual([86, 25]);
    expect(queries[0].sql).toContain('`event_photos`.`id` < ?');
    expect(queries[1].sql).not.toContain('`event_photos`.`id` < ?');
  });

  it.each([
    { artistId: 0 }, { artistId: -1 }, { artistId: 30, cursor: 0 },
    { artistId: 30, limit: 0 }, { artistId: 30, limit: 25 },
    { artistId: 30, direction: 'backward' },
  ])('rejects invalid portfolio page input %j before querying', async input => {
    await expect(caller().getPortfolioPhotos(input as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.getDb).not.toHaveBeenCalled();
  });

  it('retains safe portfolio outage errors without false empty responses', async () => {
    f.getDb.mockResolvedValue(null);
    await expect(caller().getPortfolioPhotos({ artistId: 30 })).rejects.toMatchObject({
      code: 'INTERNAL_SERVER_ERROR', message: 'Portfolio photos are temporarily unavailable. Please try again.',
    });
    expect(queries).toEqual([]);
  });

  it.each([[undefined, 3], [0, 3], [4, 4], [999, 24]])('preserves recent-photo limit %s as bounded %s', async (limit, expected) => {
    await caller().getRecentPhotos({ artistId: 30, limit });
    expect(queries[0].params.at(-1)).toBe(expected);
    expect(queries[0].sql).toContain('order by `event_photos`.`createdAt` desc, `event_photos`.`id` desc limit ?');
  });

  it('rejects viewer/profile spoofing and unsafe inputs before persistence', async () => {
    await expect(caller().getPortfolioPhotos({ artistId: 30, userId: 7 } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller().getPortfolioStats({ artistId: 30, privateOwnerId: 30 } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    await expect(caller().getRecentPhotos({ artistId: 30, limit: -1 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(f.getDb).not.toHaveBeenCalled();
  });

  it('fails closed on portfolio ownership lookup failure without executing queries', async () => {
    f.getArtistProfileByUserId.mockRejectedValue(new Error('Fixture profile outage'));
    await expect(caller(7).getPortfolioPhotos({ artistId: 30 })).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: 'Portfolio photos are temporarily unavailable. Please try again.' });
    await expect(caller(7).getPortfolioStats({ artistId: 30 })).rejects.toThrow();
    await expect(caller(7).getRecentPhotos({ artistId: 30 })).rejects.toThrow();
    expect(queries).toEqual([]);
  });
});
