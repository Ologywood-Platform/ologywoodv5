import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';

const f = vi.hoisted(() => ({
  predicates: [] as any[],
  rows: [{ id: 71, artistId: 9, venueId: 42, bookingSource: 'venue_dashboard', eventDate: '2027-01-10', eventTime: '20:00', status: 'confirmed' }],
  createPool: vi.fn(), drizzle: vi.fn(), getConnection: vi.fn(), query: vi.fn(), release: vi.fn(),
}));
vi.mock('mysql2/promise', () => ({ default: { createPool: f.createPool } }));
vi.mock('drizzle-orm/mysql2', () => ({ drizzle: f.drizzle }));
vi.mock('./services/scheduleSchemaService', () => ({
  ensureScheduleSchema: () => { throw new Error('Booking party reads must not execute runtime DDL'); },
}));

let repository: typeof import('./db');
beforeAll(async () => {
  // No normal environment DB URL is consulted and no real connection exists.
  vi.stubEnv('DATABASE_URL', 'mysql://fixture:fixture@127.0.0.1:1/booking_party_fixture');
  f.createPool.mockImplementation(config => {
    expect(config.host).toBe('127.0.0.1');
    expect(config.database).toBe('booking_party_fixture');
    return { getConnection: f.getConnection };
  });
  f.query.mockImplementation(async query => {
    expect(query).toBe('SELECT 1 as test');
    return [[{ test: 1 }], []];
  });
  f.getConnection.mockResolvedValue({ query: f.query, release: f.release });
  f.drizzle.mockImplementation(() => ({
    select: () => ({ from: () => ({ where: async (predicate: any) => {
      f.predicates.push(predicate);
      return f.rows;
    } }) }),
  }));
  repository = await import('./db');
});
beforeEach(() => { f.predicates.length = 0; });
afterAll(() => vi.unstubAllEnvs());

const compiled = () => new MySqlDialect().sqlToQuery(f.predicates.at(-1));
describe('actual db.ts source-discriminated booking repository (transport isolated)', () => {
  it('binds venue profile identity and excludes both client sources in the SQL predicate', async () => {
    expect(await repository.getBookingsByVenueProfileId(42)).toBe(f.rows);
    expect(compiled()).toMatchObject({
      sql: "(`bookings`.`venueId` = ? and COALESCE(`bookings`.`bookingSource`, '') NOT IN ('client', 'client_booking'))",
      params: [42],
    });
  });

  it('retains legacy null/empty venue source compatibility without matching null as a client source', async () => {
    await repository.getBookingsByVenueProfileId(52);
    expect(compiled().sql).toContain("COALESCE(`bookings`.`bookingSource`, '') NOT IN");
    expect(compiled().params).toEqual([52]);
  });

  it('binds client user identity and includes only the two client sources', async () => {
    await repository.getBookingsByClientUserId(42);
    expect(compiled()).toMatchObject({
      sql: '(`bookings`.`venueId` = ? and `bookings`.`bookingSource` in (?, ?))',
      params: [42, 'client', 'client_booking'],
    });
  });

  it('makes the compatibility venue repository source-discriminated as well', async () => {
    await repository.getBookingsByVenueId(42);
    expect(compiled().sql).toContain("NOT IN ('client', 'client_booking')");
    expect(compiled().params).toEqual([42]);
    expect(f.query).toHaveBeenCalledTimes(1); // Connection probe only; no real database transport.
  });

  it('source-scopes the compatibility venue calendar before artist enrichment', async () => {
    const result = await repository.getVenueBookingsByDateRange(42, new Date('2027-01-01Z'), new Date('2027-01-31Z'));
    const query = new MySqlDialect().sqlToQuery(f.predicates[0]);
    expect(query.sql).toContain("COALESCE(`bookings`.`bookingSource`, '') NOT IN ('client', 'client_booking')");
    expect(query.sql).toContain('`bookings`.`venueId` = ?');
    expect(query.params).toEqual([42, '2027-01-01 00:00:00.000', '2027-01-31 00:00:00.000']);
    expect(result).toEqual([{ id: 71, artistId: 9, artistName: 'Unknown', eventDate: '2027-01-10', eventTime: '20:00', status: 'confirmed' }]);
    expect(f.predicates).toHaveLength(2);
  });
});
