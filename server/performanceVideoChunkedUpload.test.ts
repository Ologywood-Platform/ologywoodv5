import express from 'express';
import { browserUploadRequest as request } from './testSupport/uploadOriginFixture';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  getArtistProfileByUserId: vi.fn(),
  getUserById: vi.fn(),
  getBillingSubscriptionByUserId: vi.fn(),
  updateArtistProfile: vi.fn(),
  getPool: vi.fn(),
  execute: vi.fn(),
  reserveSecurityBudget: vi.fn(),
  acquireSecurityLease: vi.fn(),
  releaseSecurityLease: vi.fn(),
  storagePut: vi.fn(),
  storageGet: vi.fn(),
}));

vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: mocks.authenticateRequest } }));
vi.mock('./db', () => ({
  getArtistProfileByUserId: mocks.getArtistProfileByUserId,
  getUserById: mocks.getUserById,
  getBillingSubscriptionByUserId: mocks.getBillingSubscriptionByUserId,
  updateArtistProfile: mocks.updateArtistProfile,
  getPool: mocks.getPool,
}));
vi.mock('./services/securityOperationBudget', () => ({
  reserveSecurityBudget: mocks.reserveSecurityBudget,
  acquireSecurityLease: mocks.acquireSecurityLease,
}));
vi.mock('./storage', () => ({ storagePut: mocks.storagePut, storageGet: mocks.storageGet }));

import videoUploadRouter from './routes/videoUpload';

const videoBytes = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 0, 0, 0, 0]);
const thumbnailBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
let aviBytes: Buffer;

function buildApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/video', videoUploadRouter);
  return app;
}

describe('Performance Video authenticated chunked upload route', () => {
  const stored = new Map<string, Buffer>();
  const profile: Record<string, any> = { id: 11, userId: 7, artistName: 'Validation Artist', performanceVideoUrl: null };

  beforeAll(() => {
    // Use real local media and the real conversion service, not a service stub.
    const directory = mkdtempSync(join(tmpdir(), 'ologywood-performance-test-'));
    try {
      const source = join(directory, 'source.avi');
      execFileSync('ffmpeg', [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=5:d=2',
        '-c:v', 'mpeg4', '-threads', '1', source,
      ], { timeout: 20_000, stdio: ['ignore', 'pipe', 'pipe'] });
      aviBytes = readFileSync(source);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  beforeEach(() => {
    vi.resetAllMocks();
    stored.clear();
    profile.performanceVideoUrl = null;
    profile.performanceVideoThumbnail = null;
    mocks.authenticateRequest.mockResolvedValue({ id: 7, role: 'artist' });
    mocks.getArtistProfileByUserId.mockImplementation(async () => profile);
    mocks.getUserById.mockImplementation(async (id: number) => ({
      id, role: 'artist', email: `artist-${id}@example.test`, emailVerified: true,
    }));
    mocks.getBillingSubscriptionByUserId.mockImplementation(async (userId: number) => ({
      id: userId, userId, tier: 'professional', status: 'active',
    }));
    mocks.getPool.mockReturnValue({ execute: mocks.execute });
    mocks.execute.mockImplementation(async (sql: string) => {
      if (sql === 'SELECT * FROM complimentary_access_grants WHERE userId=? LIMIT 1') return [[], []];
      throw new Error(`Unexpected SQL in upload fixture: ${sql}`);
    });
    mocks.reserveSecurityBudget.mockResolvedValue(undefined);
    mocks.releaseSecurityLease.mockResolvedValue(undefined);
    mocks.acquireSecurityLease.mockResolvedValue(mocks.releaseSecurityLease);
    mocks.updateArtistProfile.mockImplementation(async (_id: number, changes: Record<string, unknown>) => Object.assign(profile, changes));
    mocks.storagePut.mockImplementation(async (key: string, data: Buffer, _mimeType: string, options: { signal: AbortSignal }) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal.aborted).toBe(false);
      stored.set(key, Buffer.from(data));
      return { key, url: `/manus-storage/${key}` };
    });
    mocks.storageGet.mockImplementation(async (key: string, options: { signal: AbortSignal }) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal.aborted).toBe(false);
      return { key, url: `https://storage.test/${encodeURIComponent(key)}` };
    });
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
      expect(new URL(url).origin).toBe('https://storage.test');
      expect(options.redirect).toBe('error');
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal?.aborted).toBe(false);
      const key = decodeURIComponent(new URL(url).pathname.slice(1));
      const bytes = stored.get(key);
      return bytes ? new Response(bytes, { status: 200 }) : new Response('missing', { status: 404 });
    }));
  });

  afterEach(() => vi.unstubAllGlobals());

  async function startSession(app = buildApp()) {
    return request(app).post('/api/video/performance/start').send({
      durationSeconds: 45,
      sourceFormat: 'mp4',
      videoSize: videoBytes.length,
      thumbnailSize: thumbnailBytes.length,
      videoMimeType: 'video/mp4',
      thumbnailMimeType: 'image/jpeg',
    });
  }

  async function uploadChunk(app: express.Express, token: string, kind: 'video' | 'thumbnail', bytes: Buffer) {
    return request(app)
      .post('/api/video/performance/chunk')
      .set('Content-Type', 'application/octet-stream')
      .set('x-performance-upload-token', token)
      .set('x-performance-upload-kind', kind)
      .set('x-performance-upload-index', '0')
      .send(bytes);
  }

  function expectNoMediaEffects() {
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(mocks.updateArtistProfile).not.toHaveBeenCalled();
  }

  it('assembles valid chunks, stores final media, updates only the owner profile, and rejects replay', async () => {
    const app = buildApp();
    const started = await startSession(app);
    expect(started.status).toBe(200);
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledWith({
      operation: 'upload.requests.account', subjectId: '7', units: 1, limit: 1200, windowSeconds: 3600,
    });
    expect(mocks.acquireSecurityLease).toHaveBeenCalledWith({
      operation: 'upload.concurrent.light.account', subjectId: '7', limit: 2, ttlSeconds: 600,
    });
    expect((await uploadChunk(app, started.body.token, 'video', videoBytes)).status).toBe(200);
    expect((await uploadChunk(app, started.body.token, 'thumbnail', thumbnailBytes)).status).toBe(200);
    const finalized = await request(app).post('/api/video/performance/finalize').send({ token: started.body.token });
    expect(finalized.status).toBe(200);
    expect(finalized.body.url).toMatch(/^\/manus-storage\/performance-videos\/7\/uploads\//);
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledWith({
      operation: 'upload.bytes.account', subjectId: '7', units: videoBytes.length + thumbnailBytes.length,
      limit: 2 * 1024 * 1024 * 1024, windowSeconds: 86400,
    });
    expect(mocks.acquireSecurityLease).toHaveBeenCalledWith({
      operation: 'upload.concurrent.heavy.account', subjectId: '7', limit: 1, ttlSeconds: 600,
    });
    expect(stored.get(finalized.body.url.replace('/manus-storage/', ''))).toEqual(videoBytes);
    expect(stored.get(finalized.body.thumbnailUrl.replace('/manus-storage/', ''))).toEqual(thumbnailBytes);
    expect(mocks.updateArtistProfile).toHaveBeenCalledTimes(1);
    expect(mocks.updateArtistProfile).toHaveBeenCalledWith(11, expect.objectContaining({
      performanceVideoStatus: 'approved',
      performanceVideoDuration: 45,
      performanceVideoFlagCount: 0,
    }));
    const storageWrites = mocks.storagePut.mock.calls.length;
    const storageReads = mocks.storageGet.mock.calls.length;
    const replay = await request(app).post('/api/video/performance/finalize').send({ token: started.body.token });
    expect(replay.status).toBe(409);
    expect(mocks.storagePut).toHaveBeenCalledTimes(storageWrites);
    expect(mocks.storageGet).toHaveBeenCalledTimes(storageReads);
    expect(mocks.updateArtistProfile).toHaveBeenCalledTimes(1);
    expect(mocks.releaseSecurityLease).toHaveBeenCalledTimes(mocks.acquireSecurityLease.mock.calls.length);
  });

  it('converts AVI to browser-ready MP4 and generates its thumbnail', async () => {
    const app = buildApp();
    const started = await request(app).post('/api/video/performance/start').send({
      durationSeconds: 0,
      sourceFormat: 'avi',
      videoSize: aviBytes.length,
      thumbnailSize: 0,
      videoMimeType: 'video/x-msvideo',
      thumbnailMimeType: '',
    });
    expect(started.status).toBe(200);
    expect(started.body.requiresConversion).toBe(true);
    expect((await uploadChunk(app, started.body.token, 'video', aviBytes)).status).toBe(200);
    const finalized = await request(app).post('/api/video/performance/finalize').send({ token: started.body.token });
    expect(finalized.status).toBe(200);
    expect(finalized.body).toMatchObject({ success: true, converted: true });
    expect(finalized.body.url).toMatch(/\/video\.mp4$/);
    expect(finalized.body.thumbnailUrl).toMatch(/\/thumbnail\.jpg$/);
    const converted = stored.get(finalized.body.url.replace('/manus-storage/', ''))!;
    const thumbnail = stored.get(finalized.body.thumbnailUrl.replace('/manus-storage/', ''))!;
    expect(converted).not.toEqual(aviBytes);
    expect(converted.subarray(4, 8).toString()).toBe('ftyp');
    expect(thumbnail.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    expect(mocks.storagePut).toHaveBeenCalledWith(expect.stringMatching(/\/video\.mp4$/), converted, 'video/mp4', { signal: expect.any(AbortSignal) });
    expect(mocks.storagePut).toHaveBeenCalledWith(expect.stringMatching(/\/thumbnail\.jpg$/), thumbnail, 'image/jpeg', { signal: expect.any(AbortSignal) });
    expect(mocks.updateArtistProfile).toHaveBeenCalledTimes(1);
    expect(mocks.updateArtistProfile).toHaveBeenCalledWith(11, expect.objectContaining({
      performanceVideoStatus: 'approved', performanceVideoDuration: 2,
    }));
  });

  it('rejects tampered chunks, a different profile, free-tier access, and missing authentication', async () => {
    const app = buildApp();
    const started = await startSession(app);
    expect(started.status).toBe(200);
    mocks.reserveSecurityBudget.mockClear();
    mocks.acquireSecurityLease.mockClear();
    expect((await uploadChunk(app, `${started.body.token}x`, 'video', videoBytes)).status).toBe(400);

    mocks.authenticateRequest.mockResolvedValue({ id: 8, role: 'artist' });
    mocks.getArtistProfileByUserId.mockResolvedValue({ id: 12, userId: 8 });
    expect((await uploadChunk(app, started.body.token, 'video', videoBytes)).status).toBe(403);

    mocks.authenticateRequest.mockResolvedValue({ id: 7, role: 'artist' });
    mocks.getArtistProfileByUserId.mockResolvedValue({ id: 12, userId: 7 });
    expect((await uploadChunk(app, started.body.token, 'video', videoBytes)).status).toBe(403);

    mocks.getArtistProfileByUserId.mockImplementation(async () => profile);
    mocks.getBillingSubscriptionByUserId.mockResolvedValue({ userId: 7, tier: 'free', status: 'active' });
    const freeTier = await startSession(app);
    expect(freeTier.status).toBe(403);

    mocks.authenticateRequest.mockRejectedValue(new Error('no session'));
    const unauthorized = await startSession(app);
    expect(unauthorized.status).toBe(401);
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expectNoMediaEffects();
  });

  it.each(['cancelled', 'paused', 'past_due'])('rejects a professional billing label with ineffective %s status', async (status) => {
    mocks.getBillingSubscriptionByUserId.mockResolvedValue({ userId: 7, tier: 'professional', status });
    expect((await startSession()).status).toBe(403);
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expectNoMediaEffects();
  });

  it('fails closed when the read-only complimentary grant lookup is unavailable', async () => {
    mocks.execute.mockRejectedValue(new Error('grant table unavailable'));
    expect((await startSession()).status).toBe(503);
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expectNoMediaEffects();
  });

  it('rejects budget exhaustion before storing a valid signed chunk and returns retry timing', async () => {
    const app = buildApp();
    const started = await startSession(app);
    expect(started.status).toBe(200);
    mocks.acquireSecurityLease.mockClear();
    mocks.reserveSecurityBudget.mockRejectedValueOnce(Object.assign(new Error('Upload allowance exhausted'), {
      code: 'TOO_MANY_REQUESTS', retryAfterSeconds: 37,
    }));
    const denied = await uploadChunk(app, started.body.token, 'video', videoBytes);
    expect(denied.status).toBe(429);
    expect(denied.headers['retry-after']).toBe('37');
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expectNoMediaEffects();
  });

  it('fails closed on unavailable shared budgets without media effects', async () => {
    mocks.reserveSecurityBudget.mockRejectedValueOnce(new Error('budget database unavailable'));
    expect((await startSession()).status).toBe(503);
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expectNoMediaEffects();
  });

  it('releases the acquired account lease when the shared global lease is denied', async () => {
    mocks.acquireSecurityLease
      .mockResolvedValueOnce(mocks.releaseSecurityLease)
      .mockRejectedValueOnce(Object.assign(new Error('Concurrent upload limit reached'), { code: 'TOO_MANY_REQUESTS' }));
    const denied = await startSession();
    expect(denied.status).toBe(429);
    expect(denied.headers['retry-after']).toBe('60');
    expect(mocks.releaseSecurityLease).toHaveBeenCalledTimes(1);
    expectNoMediaEffects();
  });
});
