import { and, count, desc, eq, getTableColumns, isNotNull, isNull, lt, or } from 'drizzle-orm';
import { artistProfiles, eventHistory, eventPhotos, events } from '../../drizzle/schema';
import { getArtistProfileByUserId, getDb, getVenueProfileByUserId } from '../db';

export const PORTFOLIO_PHOTO_DEFAULT_LIMIT = 12;
export const PORTFOLIO_PHOTO_MAX_LIMIT = 24;

export type PortfolioPhoto = {
  id: number;
  photoUrl: string;
  caption: string | null;
};

export type PortfolioPhotoPage = {
  photos: PortfolioPhoto[];
  nextCursor: number | null;
  totalCount: number;
};

export type PortfolioPhotoPageInput = {
  artistId: number;
  cursor?: number;
  limit: number;
};

/** SQL equivalent of createPrivateEventAccess.canReadHistory. The viewer is an
 * authenticated account ID supplied by the server, never a caller's profile ID.
 * Parent ownership wins over stale history artist/venue fields. Missing linked
 * events fail closed; only truly unlinked manual portfolio entries are public.
 */
async function readableArtistHistory(artistId: number, userId: number | null) {
  const authenticated = Number.isSafeInteger(userId) && (userId ?? 0) > 0;
  const [artist, venue] = authenticated
    ? await Promise.all([getArtistProfileByUserId(userId!), getVenueProfileByUserId(userId!)])
    : [null, null];
  return and(
    eq(eventHistory.artistId, artistId),
    eq(artistProfiles.id, artistId),
    or(
      and(
        isNotNull(eventHistory.eventId),
        isNotNull(events.id),
        or(
          eq(events.isPublic, true),
          artist != null ? eq(events.artistId, artist.id) : undefined,
          venue != null ? eq(events.venueId, venue.id) : undefined,
        ),
      ),
      and(
        isNull(eventHistory.eventId),
        or(
          isNull(eventHistory.bookingId),
          artist != null ? eq(eventHistory.artistId, artist.id) : undefined,
        ),
      ),
    ),
  );
}

async function requireDatabase() {
  const database = await getDb();
  if (!database) throw new Error('Database unavailable');
  return database;
}

/** Photo ID is the stable ordering/cursor key. Visibility is applied in the
 * identical base predicate for both queries, before pagination and counting.
 */
export async function getPortfolioPhotos({
  artistId,
  cursor,
  limit,
}: PortfolioPhotoPageInput, userId: number | null = null): Promise<PortfolioPhotoPage> {
  const database = await requireDatabase();
  const matchingArtistPhotos = await readableArtistHistory(artistId, userId);
  const pageCondition = cursor
    ? and(matchingArtistPhotos, lt(eventPhotos.id, cursor))
    : matchingArtistPhotos;

  const [rows, total] = await Promise.all([
    database
      .select({
        id: eventPhotos.id,
        photoUrl: eventPhotos.photoUrl,
        caption: eventPhotos.caption,
      })
      .from(eventPhotos)
      .innerJoin(eventHistory, eq(eventPhotos.eventHistoryId, eventHistory.id))
      .innerJoin(artistProfiles, eq(artistProfiles.id, eventHistory.artistId))
      .leftJoin(events, eq(events.id, eventHistory.eventId))
      .where(pageCondition)
      .orderBy(desc(eventPhotos.id))
      .limit(limit + 1),
    database
      .select({ totalCount: count() })
      .from(eventPhotos)
      .innerJoin(eventHistory, eq(eventPhotos.eventHistoryId, eventHistory.id))
      .innerJoin(artistProfiles, eq(artistProfiles.id, eventHistory.artistId))
      .leftJoin(events, eq(events.id, eventHistory.eventId))
      .where(matchingArtistPhotos),
  ]);

  const hasNextPage = rows.length > limit;
  const photos = rows.slice(0, limit);
  return {
    photos,
    nextCursor: hasNextPage ? photos.at(-1)?.id ?? null : null,
    totalCount: Number(total[0]?.totalCount ?? 0),
  };
}

export async function getReadablePortfolioStats(artistId: number, userId: number | null = null) {
  const database = await requireDatabase();
  const matchingHistory = await readableArtistHistory(artistId, userId);
  const [histories, photos] = await Promise.all([
    database.select({ totalCount: count() })
      .from(eventHistory)
      .innerJoin(artistProfiles, eq(artistProfiles.id, eventHistory.artistId))
      .leftJoin(events, eq(events.id, eventHistory.eventId))
      .where(matchingHistory),
    database.select({ totalCount: count() })
      .from(eventPhotos)
      .innerJoin(eventHistory, eq(eventPhotos.eventHistoryId, eventHistory.id))
      .innerJoin(artistProfiles, eq(artistProfiles.id, eventHistory.artistId))
      .leftJoin(events, eq(events.id, eventHistory.eventId))
      .where(matchingHistory),
  ]);
  return {
    historyCount: Number(histories[0]?.totalCount ?? 0),
    photoCount: Number(photos[0]?.totalCount ?? 0),
  };
}

export async function getReadableRecentPortfolioPhotos(artistId: number, limit: number, userId: number | null = null) {
  const database = await requireDatabase();
  const matchingHistory = await readableArtistHistory(artistId, userId);
  return database.select(getTableColumns(eventPhotos))
    .from(eventPhotos)
    .innerJoin(eventHistory, eq(eventPhotos.eventHistoryId, eventHistory.id))
    .innerJoin(artistProfiles, eq(artistProfiles.id, eventHistory.artistId))
    .leftJoin(events, eq(events.id, eventHistory.eventId))
    .where(matchingHistory)
    .orderBy(desc(eventPhotos.createdAt), desc(eventPhotos.id))
    .limit(limit);
}
