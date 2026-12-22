import { beforeEach, describe, expect, it, vi } from 'vitest';
import { drizzle } from 'drizzle-orm/mysql-proxy';
import { createPrivateEventAccess } from './services/privateEventAccess';

const f = vi.hoisted(() => ({ getDb: vi.fn(), getArtistProfileByUserId: vi.fn(), getVenueProfileByUserId: vi.fn(), getEventById: vi.fn() }));
vi.mock('./db', () => f);
import { getPortfolioPhotos, getReadablePortfolioStats, getReadableRecentPortfolioPhotos } from './services/portfolioPhotoService';

// No connection or SQL engine: Drizzle's actual MySQL compiler sends SQL and
// bound parameters to this in-memory transport. The deliberately small parser
// evaluates only its emitted WHERE boolean grammar against synthetic rows. It
// rejects unrecognised grammar instead of silently emulating new SQL features.
type Row = Record<string, unknown>;
type Joined = Record<string, Row>;
type Check = (row: Joined) => boolean;
function predicate(sql: string, params: unknown[]): Check {
  const where = sql.match(/\bwhere (.*?)(?: order by| limit|$)/)?.[1];
  if (!where) throw new Error('Missing WHERE');
  const tokens = where.match(/`[^`]+`\.`[^`]+`|\(|\)|\?|=|<|\b(?:is|not|null|and|or)\b/g) ?? [];
  if (tokens.join('').replace(/\s/g, '') !== where.replace(/\s/g, '')) throw new Error(`Unsupported WHERE grammar: ${where}`);
  let position = 0;
  let binding = 0;
  function take(expected: string) {
    if (tokens[position++] !== expected) throw new Error(`Expected ${expected}`);
  }
  function atom(): Check {
    if (tokens[position] === '(') { take('('); const check = disjunction(); take(')'); return check; }
    const field = tokens[position++]?.match(/^`([^`]+)`\.`([^`]+)`$/);
    if (!field) throw new Error('Expected qualified column');
    const value = (row: Joined) => row[field[1]]?.[field[2]];
    if (tokens[position] === 'is') {
      take('is'); const negate = tokens[position] === 'not'; if (negate) take('not'); take('null');
      return row => negate ? value(row) != null : value(row) == null;
    }
    const operator = tokens[position++];
    if (operator !== '=' && operator !== '<') throw new Error('Unsupported comparison');
    take('?'); const expected = params[binding++];
    return row => value(row) != null && (operator === '=' ? Number(value(row)) === Number(expected) : Number(value(row)) < Number(expected));
  }
  function conjunction(): Check {
    let left = atom();
    while (tokens[position] === 'and') { take('and'); const previous = left; const right = atom(); left = row => previous(row) && right(row); }
    return left;
  }
  function disjunction(): Check {
    let left = conjunction();
    while (tokens[position] === 'or') { take('or'); const previous = left; const right = conjunction(); left = row => previous(row) || right(row); }
    return left;
  }
  const result = disjunction();
  if (position !== tokens.length) throw new Error('Unconsumed SQL grammar');
  return result;
}

const parents = [
  { id: 100, artistId: 30, venueId: 40, isPublic: true },
  { id: 101, artistId: 30, venueId: 40, isPublic: false },
  { id: 102, artistId: 50, venueId: 60, isPublic: false },
];
const histories = [
  { id: 200, artistId: 30, eventId: 100, bookingId: 999 },
  { id: 201, artistId: 30, eventId: 101, bookingId: 999 },
  { id: 202, artistId: 30, eventId: null, bookingId: null },
  { id: 203, artistId: 30, eventId: 404, bookingId: null },
  { id: 204, artistId: 30, eventId: null, bookingId: 999 },
  { id: 205, artistId: 50, eventId: 101, bookingId: 999 },
  { id: 206, artistId: 30, eventId: 102, bookingId: 999 },
  { id: 207, artistId: 30, eventId: 405, bookingId: 999 },
];
const photos = [
  { id: 90, eventHistoryId: 203, createdAt: new Date('2026-12-22'), photoUrl: 'dangling', caption: null, uploadedBy: 7 },
  { id: 89, eventHistoryId: 201, createdAt: new Date('2026-12-21'), photoUrl: 'private', caption: null, uploadedBy: 7 },
  { id: 88, eventHistoryId: 204, createdAt: new Date('2026-12-20'), photoUrl: 'booking-only', caption: null, uploadedBy: 7 },
  { id: 87, eventHistoryId: 206, createdAt: new Date('2026-12-19'), photoUrl: 'other-owner', caption: null, uploadedBy: 10 },
  { id: 86, eventHistoryId: 202, createdAt: new Date('2026-12-18'), photoUrl: 'manual-new', caption: null, uploadedBy: 7 },
  { id: 85, eventHistoryId: 200, createdAt: new Date('2026-12-17'), photoUrl: 'public', caption: 'public', uploadedBy: 7 },
  { id: 84, eventHistoryId: 202, createdAt: new Date('2026-12-18'), photoUrl: 'manual-old', caption: null, uploadedBy: 7 },
];
const queries: { sql: string; params: unknown[] }[] = [];
function join(history: typeof histories[number], photo?: typeof photos[number]): Joined {
  return { event_history: history, artist_profiles: { id: history.artistId }, events: parents.find(parent => parent.id === history.eventId) ?? {}, event_photos: photo ?? {} };
}
function publicSQL() {
  return '((`event_history`.`eventId` is not null and `events`.`id` is not null and `events`.`isPublic` = ?) or (`event_history`.`eventId` is null and `event_history`.`bookingId` is null))';
}
function where(sql: string) { return sql.split(' where ')[1].split(' order by ')[0].split(' limit ')[0]; }
function installTransport() {
  f.getDb.mockResolvedValue(drizzle(async (sql, params) => {
    queries.push({ sql, params });
    const check = predicate(sql, params);
    if (sql.includes('count(')) {
      const matches = sql.includes('from `event_photos`')
        ? photos.filter(photo => check(join(histories.find(history => history.id === photo.eventHistoryId)!, photo)))
        : histories.filter(history => check(join(history)));
      return { rows: [[matches.length]] };
    }
    const matches = photos.filter(photo => check(join(histories.find(history => history.id === photo.eventHistoryId)!, photo)));
    const recent = sql.includes('order by `event_photos`.`createdAt`');
    matches.sort((a, b) => recent ? b.createdAt.getTime() - a.createdAt.getTime() || b.id - a.id : b.id - a.id);
    const page = matches.slice(0, Number(params.at(-1)));
    return { rows: page.map(photo => recent
      ? [photo.id, photo.eventHistoryId, photo.photoUrl, photo.caption, photo.uploadedBy, photo.createdAt.toISOString()]
      : [photo.id, photo.photoUrl, photo.caption]) };
  }));
}

beforeEach(() => {
  vi.resetAllMocks(); queries.length = 0;
  f.getArtistProfileByUserId.mockImplementation(async id => id === 7 ? { id: 30, userId: id } : id === 10 ? { id: 50, userId: id } : null);
  f.getVenueProfileByUserId.mockImplementation(async id => id === 8 ? { id: 40, userId: id } : id === 11 ? { id: 60, userId: id } : null);
  f.getEventById.mockImplementation(async id => parents.find(parent => parent.id === id));
  installTransport();
});

describe('portfolio actual compiled MySQL predicates (no SQL engine or connection)', () => {
  it('uses exactly the same public parent/manual predicate for page and total, ahead of pagination', async () => {
    await getPortfolioPhotos({ artistId: 30, limit: 2 });
    expect(queries).toHaveLength(2);
    const [page, total] = queries;
    expect(where(page.sql)).toBe(where(total.sql));
    expect(where(total.sql)).toBe('(`event_history`.`artistId` = ? and `artist_profiles`.`id` = ? and ' + publicSQL() + ')');
    expect(page.params).toEqual([30, 30, true, 3]);
    expect(total.params).toEqual([30, 30, true]);
    for (const query of queries) {
      expect(query.sql).toContain('inner join `event_history` on `event_photos`.`eventHistoryId` = `event_history`.`id`');
      expect(query.sql).toContain('inner join `artist_profiles` on `artist_profiles`.`id` = `event_history`.`artistId`');
      expect(query.sql).toContain('left join `events` on `events`.`id` = `event_history`.`eventId`');
    }
    expect(page.sql.indexOf(' where ')).toBeLessThan(page.sql.indexOf(' order by '));
    expect(page.sql).toContain('order by `event_photos`.`id` desc limit ?');
    expect(total.sql).not.toMatch(/limit|order by/);
  });

  it('a cursor extends only the page predicate, never the visibility/count predicate', async () => {
    await getPortfolioPhotos({ artistId: 30, cursor: 86, limit: 2 }, 7);
    const [page, total] = queries;
    expect(where(page.sql)).toBe(`(${where(total.sql)} and \`event_photos\`.\`id\` < ?)`);
    expect(page.params).toEqual([...total.params, 86, 3]);
    expect(total.params).toEqual([30, 30, true, 30, 30]);
  });

  it.each([null, 7, 8, 9, 10, 11, 30, 40])('matches existing helper truth table for viewer %s across public/private/manual/booking/dangling/stale histories', async userId => {
    const access = createPrivateEventAccess(userId);
    for (const artistId of [30, 50]) {
      queries.length = 0;
      await getPortfolioPhotos({ artistId, limit: 24 }, userId);
      const compiled = queries.find(query => query.sql.includes('count('))!;
      const readable = predicate(compiled.sql, compiled.params);
      for (const history of histories) {
        const expected = history.artistId === artistId && await access.canReadHistory(history);
        expect(readable(join(history)), `viewer=${userId}; artist=${artistId}; history=${history.id}`).toBe(expected);
      }
    }
  });

  it('never infers parent ownership from history.artistId for owner or venue queries', async () => {
    await getPortfolioPhotos({ artistId: 50, limit: 12 }, 7);
    expect(queries[1].params).toEqual([50, 50, true, 30, 30]);
    expect(queries[1].sql).toContain('(`events`.`isPublic` = ? or `events`.`artistId` = ?)');
    queries.length = 0;
    await getPortfolioPhotos({ artistId: 50, limit: 12 }, 8);
    expect(queries[1].params).toEqual([50, 50, true, 40]);
    expect(queries[1].sql).toContain('(`events`.`isPublic` = ? or `events`.`venueId` = ?)');
    expect(queries[1].sql).not.toContain('`event_history`.`venueId`');
  });

  it('returns full public pages and accurate public totals despite newest private/dangling photos', async () => {
    const first = await getPortfolioPhotos({ artistId: 30, limit: 2 });
    expect(first.photos.map(photo => photo.id)).toEqual([86, 85]);
    expect(first).toMatchObject({ totalCount: 3, nextCursor: 85 });
    const second = await getPortfolioPhotos({ artistId: 30, cursor: first.nextCursor!, limit: 2 });
    expect(second.photos.map(photo => photo.id)).toEqual([84]);
    expect(second).toMatchObject({ totalCount: 3, nextCursor: null });
  });

  it.each([[7, [89, 88, 86, 85, 84]], [8, [89, 86, 85, 84]], [10, [87, 86, 85, 84]], [9, [86, 85, 84]]] as const)(
    'preserves only viewer %s owned and public photos, excluding dangling and unrelated parents', async (userId, expected) => {
      const page = await getPortfolioPhotos({ artistId: 30, limit: 24 }, userId);
      expect(page.photos.map(photo => photo.id)).toEqual(expected);
      expect(page.totalCount).toBe(expected.length);
      expect(page.nextCursor).toBeNull();
    },
  );

  it.each([[null, 2, 3], [7, 4, 5], [8, 3, 4], [10, 3, 4], [9, 2, 3]])(
    'counts only readable histories and their photos for viewer %s', async (userId, historyCount, photoCount) => {
      await expect(getReadablePortfolioStats(30, userId)).resolves.toEqual({ historyCount, photoCount });
      expect(where(queries[0].sql)).toBe(where(queries[1].sql));
      expect(queries[0].params).toEqual(queries[1].params);
    },
  );

  it('filters recent photos before createdAt ordering and limit, with a stable ID tiebreaker and original photo shape', async () => {
    const rows = await getReadableRecentPortfolioPhotos(30, 2);
    expect(rows.map(photo => photo.id)).toEqual([86, 84]);
    expect(rows[0]).toMatchObject({ eventHistoryId: 202, photoUrl: 'manual-new', uploadedBy: 7 });
    expect(rows[0].createdAt).toBeInstanceOf(Date);
    const query = queries[0];
    expect(query.sql).toContain('order by `event_photos`.`createdAt` desc, `event_photos`.`id` desc limit ?');
    expect(query.sql.indexOf(' where ')).toBeLessThan(query.sql.indexOf(' order by '));
    expect(query.params).toEqual([30, 30, true, 2]);
  });

  it('returns the same empty page for an artist without matching histories/photos', async () => {
    await expect(getPortfolioPhotos({ artistId: 404, limit: 12 })).resolves.toEqual({ photos: [], totalCount: 0, nextCursor: null });
    await expect(getReadablePortfolioStats(404)).resolves.toEqual({ historyCount: 0, photoCount: 0 });
    await expect(getReadableRecentPortfolioPhotos(404, 3)).resolves.toEqual([]);
  });

  it('requires the publicly resolvable artist profile even for unlinked manual histories', async () => {
    await getPortfolioPhotos({ artistId: 30, limit: 12 });
    const compiled = queries[1];
    const row = join(histories[2]);
    row.artist_profiles = {};
    expect(predicate(compiled.sql, compiled.params)(row)).toBe(false);
  });

  it.each([null, 0, -1, Number.NaN])('invalid/absent identity %s has public-only SQL without ownership lookup', async userId => {
    await getPortfolioPhotos({ artistId: 30, limit: 12 }, userId);
    expect(where(queries[0].sql)).toContain(publicSQL());
    expect(f.getArtistProfileByUserId).not.toHaveBeenCalled();
    expect(f.getVenueProfileByUserId).not.toHaveBeenCalled();
  });

  it('ownership errors fail closed before executing SQL; no public-only retry or silent empty result', async () => {
    f.getVenueProfileByUserId.mockRejectedValue(new Error('Fixture lookup failure'));
    await expect(getPortfolioPhotos({ artistId: 30, limit: 12 }, 7)).rejects.toThrow('Fixture lookup failure');
    await expect(getReadablePortfolioStats(30, 7)).rejects.toThrow('Fixture lookup failure');
    await expect(getReadableRecentPortfolioPhotos(30, 3, 7)).rejects.toThrow('Fixture lookup failure');
    expect(queries).toEqual([]);
  });

  it('missing database fails closed for every service method without a fallback', async () => {
    f.getDb.mockResolvedValue(null);
    await expect(getPortfolioPhotos({ artistId: 30, limit: 12 })).rejects.toThrow('Database unavailable');
    await expect(getReadablePortfolioStats(30)).rejects.toThrow('Database unavailable');
    await expect(getReadableRecentPortfolioPhotos(30, 3)).rejects.toThrow('Database unavailable');
    expect(queries).toEqual([]);
  });
});
