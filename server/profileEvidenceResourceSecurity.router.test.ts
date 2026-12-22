import sharp from 'sharp';
import { TRPCError } from '@trpc/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ getDb: vi.fn(), getPool: vi.fn(), venue: vi.fn(), artist: vi.fn(), updateVenue: vi.fn(), updateArtist: vi.fn(), dispute: vi.fn(), put: vi.fn(), reserve: vi.fn(), lease: vi.fn(), release: vi.fn(), secret: 'fixture-secret-not-live' }));
vi.mock('./db', () => new Proxy({ getDb: f.getDb, getPool: f.getPool, getVenueProfileByUserId: f.venue, getArtistProfileByUserId: f.artist, updateVenueProfile: f.updateVenue, updateArtistProfile: f.updateArtist, getDisputeById: f.dispute }, { get(target, key) { if (key === 'then') return undefined; if (key in target) return target[key as keyof typeof target]; return () => { throw new Error(`Unexpected fixture DB: ${String(key)}`); }; } }));
vi.mock('./_core/env', () => ({ ENV: { get cookieSecret() { return f.secret; }, forgeApiUrl: '', forgeApiKey: '' } }));
vi.mock('./storage', () => ({ storagePut: f.put, storageGet: () => { throw new Error('Unexpected storage read'); } }));
vi.mock('./email', () => new Proxy({}, { get: (_, key) => key === 'then' ? undefined : () => { throw new Error('Unexpected email'); } }));
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: f.reserve, reserveSecurityBudgets: async (policies: any[]) => { for (const policy of policies) await f.reserve(policy); }, acquireSecurityLease: f.lease }));
import { venueRouter } from './routers/venue';
import { disputeRouter } from './routers/dispute';
import { appRouter } from './routers';

class SqlFixture {
  calls: Array<[string, any[]]> = [];
  missing = false; duplicate = false; existing = true; failUpdate = false;
  dispute: any = { id: 9, reporterId: 41, evidenceUrls: null, status: 'open' };
  async execute(sql: string, args: any[] = []): Promise<any> {
    this.calls.push([sql, args]);
    if (this.missing && sql.includes('security_venue_view_receipts')) throw new Error('Missing table');
    if (sql.startsWith('SET TRANSACTION')) return [{}, []];
    if (sql.startsWith('SELECT viewId')) return [[{ viewId: 300 }], []];
    if (sql.startsWith('DELETE ')) return [{ affectedRows: 1 }, []];
    if (sql.startsWith('SELECT id FROM venue_profiles')) return [this.existing ? [{ id: 5 }] : [], []];
    if (sql.startsWith('INSERT IGNORE')) return [{ affectedRows: this.duplicate ? 0 : 1 }, []];
    if (sql.startsWith('INSERT INTO venue_profile_views')) return [{ insertId: 301 }, []];
    if (sql.startsWith('UPDATE security_venue_view_receipts')) return [{ affectedRows: 1 }, []];
    if (sql.startsWith('SELECT id,reporterId')) return [this.dispute ? [this.dispute] : [], []];
    if (sql.startsWith('UPDATE booking_disputes')) { if (this.failUpdate) throw new Error('Persistence failed'); this.dispute.evidenceUrls = args[0]; return [{ affectedRows: 1 }, []]; }
    throw new Error(`Unexpected SQL fixture: ${sql}`);
  }
  async getConnection() { return this; }
  beginTransaction = vi.fn(async () => {}); commit = vi.fn(async () => {}); rollback = vi.fn(async () => {}); release = vi.fn();
}
let sql: SqlFixture;
function ctx(user: any = { id: 41, role: 'venue', emailVerified: true }, headers: Record<string, string> = {}) { return { user, req: { ip: '192.0.2.5', headers, socket: { remoteAddress: '192.0.2.6' } }, res: {} } as any; }
beforeEach(() => {
  vi.clearAllMocks(); vi.spyOn(console, 'log').mockImplementation(() => {}); vi.spyOn(console, 'error').mockImplementation(() => {});
  f.secret = 'fixture-secret-not-live'; sql = new SqlFixture(); f.getDb.mockResolvedValue({}); f.getPool.mockReturnValue(sql);
  f.venue.mockResolvedValue({ id: 5, userId: 41 }); f.artist.mockResolvedValue({ id: 6, userId: 41 }); f.dispute.mockResolvedValue(sql.dispute);
  f.reserve.mockResolvedValue(undefined); f.release.mockResolvedValue(undefined); f.lease.mockResolvedValue(f.release);
  f.put.mockImplementation(async key => ({ key, url: `/manus-storage/${key}` }));
  f.updateVenue.mockResolvedValue(undefined); f.updateArtist.mockResolvedValue(undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('actual venue profile photo router', () => {
  it('checks authentication, role and profile before storage/budgets', async () => {
    const input = { fileData: 'YWJj', fileName: 'photo.png', mimeType: 'image/png' as const };
    await expect(venueRouter.createCaller(ctx(null)).uploadProfilePhoto(input)).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(venueRouter.createCaller(ctx({ id: 41, role: 'user' })).uploadProfilePhoto(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    f.venue.mockResolvedValueOnce(null);
    await expect(venueRouter.createCaller(ctx()).uploadProfilePhoto(input)).rejects.toMatchObject({ code: 'NOT_FOUND' }); expect(f.put).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
  });
  it('normalizes image and updates resolved owner profile after quota reservation', async () => {
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer();
    const result = await venueRouter.createCaller(ctx()).uploadProfilePhoto({ fileData: image.toString('base64'), fileName: 'x.png', mimeType: 'image/png' });
    expect(result.url).toMatch(/^\/manus-storage\/venue-profile-photos\/41\/current\.webp\?v=/); expect(f.updateVenue).toHaveBeenCalledWith(5, { profilePhotoUrl: result.url }); expect(f.reserve).toHaveBeenCalledTimes(6);
  });
  it('checks missing artist profile before processing, budgets or object persistence in real appRouter', async () => {
    f.artist.mockResolvedValueOnce(null);
    await expect(appRouter.createCaller(ctx({ id: 41, role: 'artist' })).artist.uploadProfilePhoto({ fileData: 'YWJj', fileName: 'x.png', mimeType: 'image/png' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(f.put).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
  });
  it('updates only the resolved artist profile using a bounded fixed-key upload', async () => {
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'blue' } }).png().toBuffer();
    const result = await appRouter.createCaller(ctx({ id: 41, role: 'artist' })).artist.uploadProfilePhoto({ fileData: image.toString('base64'), fileName: 'x.png', mimeType: 'image/png' });
    expect(result.url).toMatch(/^\/manus-storage\/artist-profile-photos\/41\/current\.webp\?v=/); expect(f.updateArtist).toHaveBeenCalledWith(6, { profilePhotoUrl: result.url });
    expect(f.reserve).toHaveBeenCalledTimes(6);
  });
});

describe('actual venue.trackProfileView with real receipt service', () => {
  it('requires durable global/venue budget before SQL and records one receipt-linked view', async () => {
    const result = await venueRouter.createCaller(ctx(null, { 'x-forwarded-for': 'attacker' })).trackProfileView({ venueId: 5 });
    expect(result).toEqual({ success: true, recorded: true }); expect(f.reserve).toHaveBeenCalledTimes(2);
    expect(sql.calls.some(([q]) => q.includes('CREATE TABLE'))).toBe(false);
    const claim = sql.calls.find(([q]) => q.startsWith('INSERT IGNORE'))!;
    expect(claim[1][1]).toMatch(/^[a-f0-9]{64}$/); expect(JSON.stringify(sql.calls)).not.toContain('192.0.2.5'); expect(sql.commit).toHaveBeenCalledTimes(1);
    expect(sql.calls.find(([q]) => q.startsWith('DELETE FROM venue_profile_views'))?.[1]).toEqual([300]);
  });
  it('does not trust arbitrary forwarded headers for dedup identity', async () => {
    await venueRouter.createCaller(ctx(null, { 'x-forwarded-for': '198.51.100.1' })).trackProfileView({ venueId: 5 });
    await venueRouter.createCaller(ctx(null, { 'x-forwarded-for': '198.51.100.2' })).trackProfileView({ venueId: 5 });
    const claims = sql.calls.filter(([q]) => q.startsWith('INSERT IGNORE')); expect(claims[0][1][1]).toBe(claims[1][1][1]);
  });
  it('suppresses duplicate view insert when durable daily receipt already exists', async () => {
    sql.duplicate = true;
    expect(await venueRouter.createCaller(ctx(null)).trackProfileView({ venueId: 5 })).toEqual({ success: true, recorded: false });
    expect(sql.calls.some(([q]) => q.startsWith('INSERT INTO venue_profile_views'))).toBe(false);
  });
  it('does not record unknown venues', async () => {
    sql.existing = false; expect(await venueRouter.createCaller(ctx(null)).trackProfileView({ venueId: 5 })).toMatchObject({ recorded: false });
    expect(sql.calls.some(([q]) => q.startsWith('INSERT IGNORE'))).toBe(false);
  });
  it('fails closed on missing receipt table without inserting or falling back', async () => {
    sql.missing = true;
    await expect(venueRouter.createCaller(ctx(null)).trackProfileView({ venueId: 5 })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(sql.calls.some(([q]) => q.startsWith('INSERT INTO venue_profile_views'))).toBe(false); expect(sql.rollback).toHaveBeenCalledTimes(1);
  });
  it('denies exhausted budget or missing secret before SQL allocation', async () => {
    f.reserve.mockRejectedValueOnce(new TRPCError({ code: 'TOO_MANY_REQUESTS' }));
    await expect(venueRouter.createCaller(ctx(null)).trackProfileView({ venueId: 5 })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' }); expect(f.getDb).not.toHaveBeenCalled();
    f.secret = ''; await expect(venueRouter.createCaller(ctx(null)).trackProfileView({ venueId: 5 })).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
  });
});

const evidence = { disputeId: 9, fileData: 'YWJj', fileName: 'evidence.pdf', mimeType: 'application/pdf' as const };
describe('actual dispute evidence router and locked append service', () => {
  it('requires reporter before budgets, SQL or object persistence', async () => {
    f.dispute.mockResolvedValueOnce({ ...sql.dispute, reporterId: 99 });
    await expect(disputeRouter.createCaller(ctx()).uploadEvidence(evidence)).rejects.toMatchObject({ code: 'FORBIDDEN' }); expect(f.put).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
  });
  it('reserves per-owner and per-dispute count/bytes before storage, appends locked row', async () => {
    const result = await disputeRouter.createCaller(ctx()).uploadEvidence(evidence);
    expect(result.success).toBe(true); expect(f.reserve).toHaveBeenCalledTimes(8);
    expect(f.reserve).toHaveBeenCalledWith(expect.objectContaining({ operation: 'evidence:dispute:bytes', units: 3, limit: 50000000 }));
    expect(sql.calls[0][0]).toContain('FOR UPDATE'); expect(sql.dispute.evidenceUrls).toBe(JSON.stringify([result.url])); expect(sql.commit).toHaveBeenCalledTimes(2);
  });
  it.each([{ evidenceUrls: JSON.stringify(Array(10).fill('https://fixture.invalid/a')) }, { evidenceUrls: '{}' }, { evidenceUrls: 'malformed' }, { status: 'resolved' }])('rejects full/malformed/closed disputes before storage (%j)', async patch => {
    Object.assign(sql.dispute, patch);
    await expect(disputeRouter.createCaller(ctx()).uploadEvidence(evidence)).rejects.toThrow(); expect(f.put).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
  });
  it('rechecks reporter under the row lock', async () => {
    f.dispute.mockResolvedValueOnce({ ...sql.dispute }); sql.dispute.reporterId = 99;
    await expect(disputeRouter.createCaller(ctx()).uploadEvidence(evidence)).rejects.toMatchObject({ code: 'FORBIDDEN' }); expect(f.put).not.toHaveBeenCalled();
  });
  it('denies quota after releasing preflight connection and before object persistence', async () => {
    f.reserve.mockRejectedValueOnce(new TRPCError({ code: 'TOO_MANY_REQUESTS' }));
    await expect(disputeRouter.createCaller(ctx()).uploadEvidence(evidence)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' }); expect(f.put).not.toHaveBeenCalled(); expect(sql.release).toHaveBeenCalledTimes(1); expect(sql.rollback).not.toHaveBeenCalled();
  });
  it('does not return success if post-upload DB append fails (reservation retained)', async () => {
    sql.failUpdate = true;
    await expect(disputeRouter.createCaller(ctx()).uploadEvidence(evidence)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' }); expect(f.reserve).toHaveBeenCalledTimes(8); expect(sql.rollback).toHaveBeenCalledTimes(1);
  });
});
