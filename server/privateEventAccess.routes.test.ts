import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  getEventById: vi.fn(),
  getArtistProfileByUserId: vi.fn(),
  getVenueProfileByUserId: vi.fn(),
  getArtistEvents: vi.fn(),
  getArtistPublicEvents: vi.fn(),
  getArtistUpcomingEvents: vi.fn(),
  searchPublicEvents: vi.fn(),
  getEventRecurrence: vi.fn(),
  getEventHistoryById: vi.fn(),
  getArtistEventHistory: vi.fn(),
  getEventPhotos: vi.fn(),
  getUserSavedEvents: vi.fn(),
  isEventSaved: vi.fn(),
  saveEvent: vi.fn(),
}));

vi.mock('./db', () => mocks);
vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: mocks.authenticateRequest } }));

import eventRoutes from './routes/events';

const publicEvent = {
  id: 100,
  artistId: 30,
  venueId: 40,
  isPublic: true,
  eventTitle: 'Public concert',
  location: 'Public concert hall',
};
const privateEvent = {
  ...publicEvent,
  id: 101,
  isPublic: false,
  eventTitle: 'Private wedding',
  location: 'Private home',
  rate: '6500.00',
  bookingId: 999,
};
const histories = [
  { id: 200, artistId: 30, eventId: 100, bookingId: null, notes: 'Public show' },
  { id: 201, artistId: 30, eventId: 101, bookingId: 999, notes: 'Private recap' },
  { id: 202, artistId: 30, eventId: null, bookingId: null, notes: 'Manual portfolio entry' },
  { id: 203, artistId: 30, eventId: 404, bookingId: null, notes: 'Dangling parent' },
  { id: 204, artistId: 30, eventId: null, bookingId: 999, notes: 'Booking-only recap' },
  // A stale or malicious denormalized history owner cannot override its parent.
  { id: 205, artistId: 50, eventId: 101, bookingId: 999, notes: 'Mismatched child artist' },
];

function app() {
  const instance = express();
  instance.use(express.json());
  instance.use(eventRoutes);
  return instance;
}

function get(path: string, identity?: string) {
  const pending = request(app()).get(path);
  return identity ? pending.set('Cookie', `app_session_id=${identity}`) : pending;
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.authenticateRequest.mockImplementation(async req => {
    const identity = String(req.headers.cookie).split('=').at(-1);
    if (identity === 'artist-owner') return { id: 7, role: 'artist' };
    if (identity === 'venue-owner') return { id: 8, role: 'venue' };
    if (identity === 'colliding-account') return { id: 30, role: 'artist' };
    if (identity === 'unrelated-admin') return { id: 9, role: 'admin' };
    if (identity === 'history-only-owner') return { id: 10, role: 'artist' };
    throw new Error('Invalid or revoked session');
  });
  mocks.getArtistProfileByUserId.mockImplementation(async id => {
    if (id === 7) return { id: 30, userId: 7 };
    if (id === 10) return { id: 50, userId: 10 };
    return { id: 90, userId: id };
  });
  mocks.getVenueProfileByUserId.mockImplementation(async id => id === 8 ? { id: 40, userId: 8 } : null);
  mocks.getEventById.mockImplementation(async id => id === 100 ? publicEvent : id === 101 ? privateEvent : undefined);
  mocks.getArtistEvents.mockResolvedValue([publicEvent, privateEvent]);
  mocks.getArtistUpcomingEvents.mockResolvedValue([publicEvent, privateEvent]);
  // Deliberately return an unsafe mixed transport result to prove defense in depth.
  mocks.getArtistPublicEvents.mockResolvedValue([publicEvent, privateEvent]);
  mocks.searchPublicEvents.mockResolvedValue([publicEvent, privateEvent]);
  mocks.getEventHistoryById.mockImplementation(async id => histories.find(history => history.id === id) ?? null);
  mocks.getArtistEventHistory.mockResolvedValue(histories.slice(0, 5));
  mocks.getEventRecurrence.mockImplementation(async id => ({ eventId: id, frequency: 'weekly', daysOfWeek: 'MON' }));
  mocks.getEventPhotos.mockImplementation(async id => [{ id: 300 + id, eventHistoryId: id, photoUrl: `https://images.example/${id}.jpg` }]);
  mocks.getUserSavedEvents.mockResolvedValue([
    { id: 400, userId: 30, eventId: 100 },
    { id: 401, userId: 30, eventId: 101 },
    { id: 402, userId: 30, eventId: 404 },
  ]);
  mocks.isEventSaved.mockResolvedValue(false);
  mocks.saveEvent.mockResolvedValue({ id: 500, userId: 7, eventId: 101 });
});

describe('legacy event parent visibility on actual Express routes', () => {
  it.each([undefined, 'colliding-account', 'unrelated-admin', 'invalid', 'history-only-owner'])(
    'conceals private IDs and associated recurrence/history/photos for %s', async identity => {
      const paths = [
        '/api/events/101',
        '/api/events/101/recurrence',
        '/api/events/history/201',
        '/api/events/history/201/photos',
        '/api/events/history/205',
        '/api/events/history/205/photos',
      ];
      for (const path of paths) {
        const result = await get(path, identity);
        expect(result.status, path).toBe(404);
        expect(JSON.stringify(result.body), path).not.toMatch(/Private home|6500|Private recap|images\.example|weekly|999/);
      }
      expect(mocks.getEventRecurrence).not.toHaveBeenCalled();
      expect(mocks.getEventPhotos).not.toHaveBeenCalled();
    },
  );

  it.each(['artist-owner', 'venue-owner'])('preserves actual %s private-event access', async identity => {
    const event = await get('/api/events/101', identity);
    expect(event.status).toBe(200);
    expect(event.body).toMatchObject(privateEvent);
    expect((await get('/api/events/101/recurrence', identity)).body).toMatchObject({ eventId: 101 });
    expect((await get('/api/events/history/201', identity)).body).toMatchObject({ id: 201 });
    expect((await get('/api/events/history/201/photos', identity)).body).toEqual([
      { id: 501, eventHistoryId: 201, photoUrl: 'https://images.example/201.jpg' },
    ]);
    expect(mocks.authenticateRequest).toHaveBeenCalledTimes(4);
  });

  it.each(['/api/events/artist/30', '/api/events/artist/30/upcoming'])(
    'filters private records on %s while retaining owner dashboard reads', async path => {
      for (const identity of [undefined, 'colliding-account', 'invalid', 'unrelated-admin']) {
        const result = await get(path, identity);
        expect(result.status).toBe(200);
        expect(result.body).toEqual([publicEvent]);
      }
      expect((await get(path, 'artist-owner')).body).toEqual([publicEvent, privateEvent]);
      expect((await get(path, 'venue-owner')).body).toEqual([publicEvent, privateEvent]);
    },
  );

  it('keeps explicit public lists and search public-only even with an owner cookie', async () => {
    for (const path of ['/api/events/artist/30/public', '/api/events/search?search=concert']) {
      expect((await get(path)).body).toEqual([publicEvent]);
      expect((await get(path, 'artist-owner')).body).toEqual([publicEvent]);
    }
    expect(mocks.searchPublicEvents).toHaveBeenCalledWith({
      query: 'concert', category: undefined, city: undefined, startDate: undefined, endDate: undefined,
    });
    expect(mocks.authenticateRequest).not.toHaveBeenCalled();
  });

  it('keeps public event, recurrence, recap, photos, and manual portfolio functional anonymously', async () => {
    expect((await get('/api/events/100')).body).toEqual(publicEvent);
    expect((await get('/api/events/100/recurrence')).body).toMatchObject({ eventId: 100 });
    expect((await get('/api/events/history/200')).body).toMatchObject({ id: 200 });
    expect((await get('/api/events/history/200/photos')).body).toHaveLength(1);
    expect((await get('/api/events/history/202')).body).toMatchObject({ id: 202 });
    expect((await get('/api/events/history/202/photos')).body).toHaveLength(1);
    expect(mocks.authenticateRequest).not.toHaveBeenCalled();
    expect(mocks.getArtistProfileByUserId).not.toHaveBeenCalled();
  });

  it('applies current parent visibility to artist history and preserves owner historical access', async () => {
    expect((await get('/api/artists/30/history')).body.map((entry: any) => entry.id)).toEqual([200, 202]);
    expect((await get('/api/artists/30/history', 'colliding-account')).body.map((entry: any) => entry.id)).toEqual([200, 202]);
    expect((await get('/api/artists/30/history', 'artist-owner')).body.map((entry: any) => entry.id)).toEqual([200, 201, 202, 204]);
    expect((await get('/api/artists/30/history', 'venue-owner')).body.map((entry: any) => entry.id)).toEqual([200, 201, 202]);
  });

  it.each([undefined, 'artist-owner'])('fails closed for missing parent/history for %s', async identity => {
    for (const path of [
      '/api/events/404', '/api/events/404/recurrence',
      '/api/events/history/404', '/api/events/history/404/photos',
      '/api/events/history/203', '/api/events/history/203/photos',
    ]) {
      expect((await get(path, identity)).status, path).toBe(404);
    }
    expect(mocks.getEventPhotos).not.toHaveBeenCalled();
    expect(mocks.getEventRecurrence).not.toHaveBeenCalled();
  });

  it('treats booking-only history as owner-only without inferring public consent', async () => {
    expect((await get('/api/events/history/204')).status).toBe(404);
    expect((await get('/api/events/history/204/photos')).status).toBe(404);
    expect((await get('/api/events/history/204', 'artist-owner')).status).toBe(200);
    expect((await get('/api/events/history/204/photos', 'artist-owner')).status).toBe(200);
  });

  it('rechecks parent visibility after a formerly public event becomes private', async () => {
    mocks.getEventById.mockResolvedValueOnce({ ...privateEvent, isPublic: true });
    expect((await get('/api/events/101/recurrence')).status).toBe(200);
    expect((await get('/api/events/101/recurrence')).status).toBe(404);
    expect((await get('/api/events/history/201/photos')).status).toBe(404);
    expect(mocks.getEventRecurrence).toHaveBeenCalledOnce();
  });

  it('fails closed without leaking records when an authorization dependency fails', async () => {
    mocks.getArtistProfileByUserId.mockRejectedValue(new Error('fixture database unavailable'));
    const response = await get('/api/events/101', 'artist-owner');
    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: 'Failed to fetch event' });
  });

  it('requires authentication for saved-event history and does not treat bookmarks as access grants', async () => {
    expect((await get('/api/user/saved-events')).status).toBe(401);
    const response = await get('/api/user/saved-events', 'colliding-account');
    expect(response.status).toBe(200);
    expect(response.body).toEqual([{ id: 400, userId: 30, eventId: 100 }]);
    expect((await get('/api/user/saved-events', 'artist-owner')).body.map((saved: any) => saved.eventId)).toEqual([100, 101]);
  });

  it('does not write a bookmark for a private parent without actual owner access', async () => {
    const denied = await request(app()).post('/api/events/101/save').set('Cookie', 'app_session_id=colliding-account');
    expect(denied.status).toBe(404);
    expect(mocks.saveEvent).not.toHaveBeenCalled();
    expect(mocks.isEventSaved).not.toHaveBeenCalled();
    const allowed = await request(app()).post('/api/events/101/save').set('Cookie', 'app_session_id=artist-owner');
    expect(allowed.status).toBe(200);
    expect(mocks.saveEvent).toHaveBeenCalledWith(101, 7);
  });

  it.each(['/api/events/not-an-id', '/api/events/0', '/api/events/artist/no', '/api/events/history/0/photos'])(
    'rejects invalid identifiers before auth/database access: %s', async path => {
      expect((await get(path, 'artist-owner')).status).toBe(400);
      expect(mocks.authenticateRequest).not.toHaveBeenCalled();
      expect(mocks.getEventById).not.toHaveBeenCalled();
      expect(mocks.getEventHistoryById).not.toHaveBeenCalled();
    },
  );
});
