import express from 'express';
import request from 'supertest';
import sharp from 'sharp';
import { TRPCError } from '@trpc/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const f = vi.hoisted(() => ({ auth: vi.fn(), put: vi.fn(), reserve: vi.fn(), lease: vi.fn(), profile: vi.fn(), subscription: vi.fn(), release: vi.fn() }));
vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: f.auth } }));
vi.mock('./storage', () => ({ storagePut: f.put }));
vi.mock('./db', () => ({ getArtistProfileByUserId: f.profile, getSubscriptionByUserId: f.subscription }));
// Expand the transport fixture only; atomic SQL is exercised by the SQL suite.
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: f.reserve, reserveSecurityBudgets: async (policies: any[]) => { for (const policy of policies) await f.reserve(policy); }, acquireSecurityLease: f.lease }));
import releaseUpload from './routes/releaseUpload';
import { inspectUploadBase64, reserveUploadResources, withUploadAdmission } from './services/resourceUploadSecurity';
import { uploadBoundedProfilePhoto } from './services/profilePhotoSecurity';

function app() { const app = express(); app.use(express.json({ limit: '2mb' })); app.use('/upload', releaseUpload); return app; }
const body = { fileData: 'YWJj', fileName: 'song.mp3', mimeType: 'audio/mpeg' };
beforeEach(() => {
  vi.clearAllMocks();
  f.auth.mockResolvedValue({ id: 41, role: 'artist' });
  f.profile.mockResolvedValue({ id: 5, userId: 41, artistName: 'Creator' });
  f.subscription.mockResolvedValue({ tier: 'starter', status: 'active' });
  f.reserve.mockResolvedValue(undefined); f.release.mockResolvedValue(undefined); f.lease.mockResolvedValue(f.release);
  f.put.mockImplementation(async key => ({ key, url: `/manus-storage/${key}` }));
});

describe('real release upload routes and durable upload admission', () => {
  it('rejects missing auth before ownership, quotas and storage', async () => {
    f.auth.mockRejectedValueOnce(new Error('not signed in'));
    expect((await request(app()).post('/upload/audio').send(body)).status).toBe(401);
    expect(f.profile).not.toHaveBeenCalled(); expect(f.put).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
  });
  it.each([{ role: 'user' }, { role: 'venue' }])('requires creator role (%j)', async change => {
    f.auth.mockResolvedValueOnce({ id: 41, ...change });
    expect((await request(app()).post('/upload/audio').send(body)).status).toBe(403);
    expect(f.put).not.toHaveBeenCalled(); expect(f.reserve).not.toHaveBeenCalled();
  });
  it.each([null, { id: 5, userId: 99, artistName: 'Other' }, { id: 5, userId: 41, artistName: 'Legacy Team Member' }])('requires owned non-team profile (%j)', async profile => {
    f.profile.mockResolvedValueOnce(profile);
    expect((await request(app()).post('/upload/audio').send(body)).status).toBe(403);
    expect(f.put).not.toHaveBeenCalled();
  });
  it.each([null, { tier: 'free', status: 'active' }, { tier: 'professional', status: 'cancelled' }, { tier: 'starter', status: 'trialing', trialEndsAt: '2000-01-01' }])('denies missing/inactive paid entitlement (%j)', async sub => {
    f.subscription.mockResolvedValueOnce(sub);
    expect((await request(app()).post('/upload/audio').send(body)).status).toBe(403); expect(f.put).not.toHaveBeenCalled();
  });
  it('reserves daily and cumulative bytes/count before storage and returns legacy shape', async () => {
    const result = await request(app()).post('/upload/audio').send(body);
    expect(result.status).toBe(200); expect(result.body).toMatchObject({ success: true, fileSizeBytes: 3, fileFormat: 'MP3' });
    expect(f.reserve).toHaveBeenCalledTimes(6);
    expect(f.reserve).toHaveBeenCalledWith(expect.objectContaining({ operation: 'uploads:owner:bytes:cumulative', subjectId: '41', units: 3, limit: 2147483648, windowSeconds: 315360000 }));
    expect(f.reserve.mock.invocationCallOrder.at(-1)).toBeLessThan(f.put.mock.invocationCallOrder[0]);
    expect(f.put).toHaveBeenCalledWith(expect.stringMatching(/^releases\/audio\/41\//), Buffer.from('abc'), 'audio/mpeg', { signal: expect.any(AbortSignal) });
    expect(f.release).toHaveBeenCalledTimes(2);
  });
  it('protects cover uploads using the same cumulative owner scope', async () => {
    expect((await request(app()).post('/upload/cover').send({ ...body, fileName: 'cover.png', mimeType: 'image/png' })).status).toBe(200);
    expect(f.reserve).toHaveBeenCalledWith(expect.objectContaining({ operation: 'uploads:owner:cumulative', subjectId: '41' }));
  });
  it.each(['bad!', 'YR==', 'YQ=', 'data:image/png;base64,YWJj'])('rejects malformed and noncanonical base64 before budgets (%s)', async fileData => {
    expect((await request(app()).post('/upload/audio').send({ ...body, fileData })).status).toBe(400);
    expect(f.reserve).not.toHaveBeenCalled(); expect(f.put).not.toHaveBeenCalled();
  });
  it.each(['TOO_MANY_REQUESTS', 'SERVICE_UNAVAILABLE'] as const)('fails closed on %s and releases both leases', async code => {
    f.reserve.mockRejectedValueOnce(new TRPCError({ code, message: 'Usage unavailable' }));
    const result = await request(app()).post('/upload/audio').send(body);
    expect(result.status).toBe(code === 'TOO_MANY_REQUESTS' ? 429 : 503); expect(f.put).not.toHaveBeenCalled(); expect(f.release).toHaveBeenCalledTimes(2);
  });
  it('does not refund conservative reservations when storage fails', async () => {
    f.put.mockRejectedValueOnce(new Error('fixture storage failure'));
    expect((await request(app()).post('/upload/audio').send(body)).status).toBe(500); expect(f.reserve).toHaveBeenCalledTimes(6); expect(f.release).toHaveBeenCalledTimes(2);
  });
  it('rejects overlapping owner allocation and allows a later retry', async () => {
    let done!: () => void;
    const active = withUploadAdmission(411, () => new Promise<void>(resolve => { done = resolve; }));
    await vi.waitFor(() => expect(done).toBeTypeOf('function'));
    await expect(withUploadAdmission(411, async () => {})).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    done(); await active; await expect(withUploadAdmission(411, async () => 1)).resolves.toBe(1);
  });
  it('bounds decoded length without allocating decoded data', () => {
    expect(inspectUploadBase64('YQ==', 'image/png', 1)).toEqual({ encoded: 'YQ==', bytes: 1 });
    expect(() => inspectUploadBase64('YWJj', 'image/png', 2)).toThrow();
  });
  it('uses actual shared quotas cumulatively across independent purposes', async () => {
    let count = 0;
    f.reserve.mockImplementation(async policy => { if (policy.operation === 'uploads:owner:cumulative' && ++count > 1) throw new TRPCError({ code: 'TOO_MANY_REQUESTS' }); });
    await reserveUploadResources(41, 1);
    await expect(reserveUploadResources(41, 1)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
  });
});

describe('actual bounded profile image service', () => {
  it('reuses exactly one normalized object key per owner/type for replacements', async () => {
    const image = await sharp({ create: { width: 2, height: 2, channels: 3, background: 'red' } }).png().toBuffer();
    for (let i = 0; i < 2; i++) await uploadBoundedProfilePhoto({ fileData: image.toString('base64'), mimeType: 'image/png' }, 41, 'venue');
    expect(f.put.mock.calls.map(call => call[0])).toEqual(['venue-profile-photos/41/current.webp', 'venue-profile-photos/41/current.webp']);
    expect(f.put.mock.calls[0][2]).toBe('image/webp');
  });
  it('denies quota before image processing/storage and rejects malformed images safely', async () => {
    f.reserve.mockRejectedValueOnce(new TRPCError({ code: 'TOO_MANY_REQUESTS' }));
    await expect(uploadBoundedProfilePhoto({ fileData: 'YWJj', mimeType: 'image/png' }, 41, 'artist')).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(f.put).not.toHaveBeenCalled();
    await expect(uploadBoundedProfilePhoto({ fileData: 'YWJj', mimeType: 'image/png' }, 41, 'artist')).rejects.toMatchObject({ code: 'BAD_REQUEST' });
  });
});
