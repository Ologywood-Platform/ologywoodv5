import {
  getArtistProfileByUserId,
  getEventById,
  getVenueProfileByUserId,
} from '../db';

export type EventAccessRow = {
  artistId: number;
  venueId?: number | null;
  isPublic: boolean;
};

export type EventHistoryAccessRow = {
  artistId: number;
  eventId: number | null;
  bookingId?: number | null;
};

type AccessRepository = {
  getEventById: typeof getEventById;
  getArtistProfileByUserId: typeof getArtistProfileByUserId;
  getVenueProfileByUserId: typeof getVenueProfileByUserId;
};

/**
 * Request-scoped read policy. Account IDs must never be compared with artist or
 * venue profile IDs. Child records inherit the current parent event's policy,
 * not the denormalized artist ID on a history record or a saved bookmark.
 *
 * Unlinked, manually published portfolio entries remain public. A booking-only
 * entry without an event has no public-event consent, so only its artist owner
 * can read it. Dangling event references fail closed even for history owners.
 */
export function createPrivateEventAccess(
  userId: number | null,
  repository: AccessRepository = {
    getEventById,
    getArtistProfileByUserId,
    getVenueProfileByUserId,
  },
) {
  const authenticated = Number.isSafeInteger(userId) && (userId ?? 0) > 0;
  let profiles: Promise<{
    artist: Awaited<ReturnType<typeof getArtistProfileByUserId>>;
    venue: Awaited<ReturnType<typeof getVenueProfileByUserId>>;
  }> | undefined;
  const parents = new Map<number, ReturnType<typeof getEventById>>();

  function ownedProfiles() {
    profiles ??= Promise.all([
      repository.getArtistProfileByUserId(userId!),
      repository.getVenueProfileByUserId(userId!),
    ]).then(([artist, venue]) => ({ artist, venue }));
    return profiles;
  }

  function parentEvent(eventId: number) {
    let pending = parents.get(eventId);
    if (!pending) {
      pending = repository.getEventById(eventId);
      parents.set(eventId, pending);
    }
    return pending;
  }

  async function canReadEvent(event: EventAccessRow | null | undefined): Promise<boolean> {
    if (!event) return false;
    if (event.isPublic === true) return true;
    if (!authenticated) return false;
    const { artist, venue } = await ownedProfiles();
    return (artist != null && artist.id === event.artistId) ||
      (venue != null && venue.id === event.venueId);
  }

  async function canReadEventId(eventId: number): Promise<boolean> {
    if (!Number.isSafeInteger(eventId) || eventId <= 0) return false;
    return canReadEvent(await parentEvent(eventId));
  }

  async function canReadHistory(history: EventHistoryAccessRow | null | undefined): Promise<boolean> {
    if (!history) return false;
    if (history.eventId != null) return canReadEventId(history.eventId);
    if (history.bookingId == null) return true;
    if (!authenticated) return false;
    const { artist } = await ownedProfiles();
    return artist != null && artist.id === history.artistId;
  }

  async function filterReadable<T>(rows: T[], allowed: (row: T) => Promise<boolean>): Promise<T[]> {
    const decisions = await Promise.all(rows.map(allowed));
    return rows.filter((_, index) => decisions[index]);
  }

  return {
    canReadEvent,
    canReadEventId,
    canReadHistory,
    filterEvents: <T extends EventAccessRow>(rows: T[]) => filterReadable(rows, canReadEvent),
    filterHistory: <T extends EventHistoryAccessRow>(rows: T[]) => filterReadable(rows, canReadHistory),
  };
}
