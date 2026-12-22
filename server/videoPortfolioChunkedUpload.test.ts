import express from 'express';
import { browserUploadRequest as request } from './testSupport/uploadOriginFixture';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(),
  getArtistProfileByUserId: vi.fn(),
  getPool: vi.fn(),
  storagePut: vi.fn(),
  storageGet: vi.fn(),
  reserveSecurityBudget: vi.fn(),
  acquireSecurityLease: vi.fn(),
  releaseSecurityLease: vi.fn(),
}));

vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: mocks.authenticateRequest } }));
vi.mock('./db', () => ({
  getArtistProfileByUserId: mocks.getArtistProfileByUserId,
  getPool: mocks.getPool,
  updateArtistProfile: vi.fn(),
}));
vi.mock('./storage', () => ({ storagePut: mocks.storagePut, storageGet: mocks.storageGet }));
// Isolate the shared durable quota transport, not admission or upload services.
vi.mock('./services/securityOperationBudget', () => ({
  reserveSecurityBudget: mocks.reserveSecurityBudget,
  acquireSecurityLease: mocks.acquireSecurityLease,
}));

import videoUploadRouter from './routes/videoUpload';

const videoBytes = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 0, 0, 0, 0]);
const thumbnailBytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);

function buildApp() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));
  app.use('/api/video', videoUploadRouter);
  return app;
}

describe('Video Portfolio authenticated chunked upload route', () => {
  const stored = new Map<string, Buffer>();
  let fixtureDirectory: string;
  let aviBytes: Buffer;
  let catalogInserted = false;
  let activeCount = 0;
  const execute = vi.fn(async (sql: string) => {
    if (sql.includes('SELECT COUNT(*) AS cnt')) return [[{ cnt: activeCount }], []];
    if (sql.includes('SELECT id FROM video_portfolio')) {
      return [catalogInserted ? [{ id: 77 }] : [], []];
    }
    if (sql.includes('INSERT INTO video_portfolio')) {
      catalogInserted = true;
      return [{ insertId: 77 }, []];
    }
    throw new Error(`Unexpected SQL: ${sql}`);
  });

  beforeAll(async () => {
    // A real, bounded source keeps conversion, probing and media validation under test.
    fixtureDirectory = await mkdtemp(join(tmpdir(), 'ologywood-portfolio-chunk-fixture-'));
    const sourcePath = join(fixtureDirectory, 'source.avi');
    await promisify(execFile)('ffmpeg', [
      '-nostdin', '-hide_banner', '-loglevel', 'error', '-y',
      '-f', 'lavfi', '-i', 'color=c=blue:s=32x32:r=5:d=2',
      '-an', '-c:v', 'mpeg4', '-threads', '1', sourcePath,
    ], { timeout: 20_000 });
    aviBytes = await readFile(sourcePath);
  }, 30_000);

  afterAll(async () => {
    if (fixtureDirectory) await rm(fixtureDirectory, { recursive: true, force: true });
  });

  beforeEach(() => {
    vi.resetAllMocks();
    stored.clear();
    catalogInserted = false;
    activeCount = 0;
    execute.mockImplementation(async (sql: string) => {
      if (sql.includes('SELECT COUNT(*) AS cnt')) return [[{ cnt: activeCount }], []];
      if (sql.includes('SELECT id FROM video_portfolio')) return [catalogInserted ? [{ id: 77 }] : [], []];
      if (sql.includes('INSERT INTO video_portfolio')) {
        catalogInserted = true;
        return [{ insertId: 77 }, []];
      }
      throw new Error(`Unexpected SQL: ${sql}`);
    });
    mocks.authenticateRequest.mockResolvedValue({ id: 7, role: 'artist', emailVerified: true });
    mocks.getArtistProfileByUserId.mockResolvedValue({ id: 11, userId: 7, artistName: 'Validation Artist' });
    mocks.getPool.mockReturnValue({ execute });
    mocks.reserveSecurityBudget.mockResolvedValue(undefined);
    mocks.acquireSecurityLease.mockResolvedValue(mocks.releaseSecurityLease);
    mocks.releaseSecurityLease.mockResolvedValue(undefined);
    mocks.storagePut.mockImplementation(async (key: string, data: Buffer, _mime: string, options: { signal: AbortSignal }) => {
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
      expect(new URL(url).hostname).toBe('storage.test');
      expect(options.redirect).toBe('error');
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal?.aborted).toBe(false);
      const key = decodeURIComponent(new URL(url).pathname.slice(1));
      const bytes = stored.get(key);
      return bytes ? new Response(bytes, { status: 200 }) : new Response('missing', { status: 404 });
    }));
  });

  afterEach(async () => {
    try {
      await vi.waitFor(() => {
        expect(mocks.releaseSecurityLease).toHaveBeenCalledTimes(mocks.acquireSecurityLease.mock.calls.length);
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  async function startSession(app = buildApp()) {
    return request(app)
      .post('/api/video/portfolio/start')
      .send({
        title: 'Real MOV class',
        category: 'other',
        durationSeconds: 15,
        sourceFormat: 'mp4',
        videoSize: videoBytes.length,
        thumbnailSize: thumbnailBytes.length,
        videoMimeType: 'video/mp4',
        thumbnailMimeType: 'image/jpeg',
      });
  }

  async function uploadChunk(app: express.Express, token: string, kind: 'video' | 'thumbnail', bytes: Buffer) {
    return request(app)
      .post('/api/video/portfolio/chunk')
      .set('Content-Type', 'application/octet-stream')
      .set('x-portfolio-upload-token', token)
      .set('x-portfolio-upload-kind', kind)
      .set('x-portfolio-upload-index', '0')
      .send(bytes);
  }

  async function startConversionSession(app = buildApp()) {
    return request(app)
      .post('/api/video/portfolio/start')
      .send({
        title: 'AVI conversion',
        category: 'other',
        durationSeconds: 0,
        sourceFormat: 'avi',
        videoSize: aviBytes.length,
        thumbnailSize: 0,
        videoMimeType: 'video/x-msvideo',
        thumbnailMimeType: '',
      });
  }

  function expectNoCatalogInsert() {
    expect(execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO video_portfolio'))).toHaveLength(0);
  }

  it('assembles valid chunks, stores final media, inserts once, and rejects replay', async () => {
    const app = buildApp();
    const started = await startSession(app);
    expect(started.status).toBe(200);
    expect(started.body.videoChunkCount).toBe(1);
    expect(started.body.thumbnailChunkCount).toBe(1);
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledWith({
      operation: 'upload.requests.account', subjectId: '7', units: 1, limit: 1200, windowSeconds: 3600,
    });
    expect(mocks.acquireSecurityLease).toHaveBeenCalledWith({
      operation: 'upload.concurrent.light.account', subjectId: '7', limit: 2, ttlSeconds: 600,
    });

    expect((await uploadChunk(app, started.body.token, 'video', videoBytes)).status).toBe(200);
    expect((await uploadChunk(app, started.body.token, 'thumbnail', thumbnailBytes)).status).toBe(200);

    const finalized = await request(app)
      .post('/api/video/portfolio/finalize')
      .send({ token: started.body.token });
    expect(finalized.status).toBe(200);
    expect(finalized.body).toMatchObject({ success: true, id: 77 });
    expect(finalized.body.url).toMatch(/^\/manus-storage\/video-portfolio\/7\/uploads\//);
    expect(finalized.body.url).toMatch(/\/video\.mp4$/);
    expect(finalized.body.thumbnailUrl).toMatch(/\/thumbnail\.jpg$/);
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledWith({
      operation: 'upload.bytes.account', subjectId: '7', units: videoBytes.length + thumbnailBytes.length,
      limit: 2 * 1024 * 1024 * 1024, windowSeconds: 86400,
    });
    expect(mocks.acquireSecurityLease).toHaveBeenCalledWith({
      operation: 'upload.concurrent.heavy.account', subjectId: '7', limit: 1, ttlSeconds: 600,
    });

    const finalVideoKey = finalized.body.url.replace('/manus-storage/', '');
    const finalThumbnailKey = finalized.body.thumbnailUrl.replace('/manus-storage/', '');
    expect(stored.get(finalVideoKey)).toEqual(videoBytes);
    expect(stored.get(finalThumbnailKey)).toEqual(thumbnailBytes);
    const putCount = mocks.storagePut.mock.calls.length;
    const getCount = mocks.storageGet.mock.calls.length;

    const replay = await request(app)
      .post('/api/video/portfolio/finalize')
      .send({ token: started.body.token });
    expect(replay.status).toBe(409);
    expect(replay.body.error).toContain('already added');
    expect(mocks.storagePut).toHaveBeenCalledTimes(putCount);
    expect(mocks.storageGet).toHaveBeenCalledTimes(getCount);
    expect(execute.mock.calls.filter(([sql]) => sql.includes('INSERT INTO video_portfolio'))).toHaveLength(1);
  });

  it('converts an authenticated AVI source and stores only browser-ready MP4/JPEG outputs', async () => {
    const app = buildApp();
    const started = await startConversionSession(app);
    expect(started.status).toBe(200);
    expect(started.body.requiresConversion).toBe(true);
    expect(started.body.thumbnailChunkCount).toBe(0);
    expect((await uploadChunk(app, started.body.token, 'video', aviBytes)).status).toBe(200);

    const finalized = await request(app)
      .post('/api/video/portfolio/finalize')
      .send({ token: started.body.token });
    expect(finalized.status).toBe(200);
    expect(finalized.body).toMatchObject({ success: true, id: 77, converted: true });
    expect(finalized.body.url).toMatch(/\/video\.mp4$/);
    expect(finalized.body.thumbnailUrl).toMatch(/\/thumbnail\.jpg$/);
    const outputVideo = stored.get(finalized.body.url.replace('/manus-storage/', ''))!;
    const outputThumbnail = stored.get(finalized.body.thumbnailUrl.replace('/manus-storage/', ''))!;
    expect(outputVideo.subarray(4, 8).toString('ascii')).toBe('ftyp');
    expect(outputVideo).not.toEqual(aviBytes);
    expect(outputThumbnail.subarray(0, 3)).toEqual(Buffer.from([0xff, 0xd8, 0xff]));
    const finalWrites = mocks.storagePut.mock.calls.filter(([key]) => !key.includes('/chunks/'));
    expect(finalWrites).toHaveLength(2);
    expect(finalWrites.map(([, , mime]) => mime).sort()).toEqual(['image/jpeg', 'video/mp4']);
    expect(execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO video_portfolio'), [
      11, 'AVI conversion', finalized.body.url, finalized.body.thumbnailUrl, 'other', 2, 0, 'active',
    ]);
  }, 30_000);

  it('rejects wrong chunk sizes and tampered upload tokens', async () => {
    const app = buildApp();
    const started = await startSession(app);
    expect(started.status).toBe(200);
    const wrongSize = await uploadChunk(app, started.body.token, 'video', videoBytes.subarray(0, 8));
    expect(wrongSize.status).toBe(400);
    expect(wrongSize.body.error).toContain('size');
    expect(mocks.storagePut).not.toHaveBeenCalled();
    const reservationCount = mocks.reserveSecurityBudget.mock.calls.length;
    const leaseCount = mocks.acquireSecurityLease.mock.calls.length;

    const tampered = await uploadChunk(app, `${started.body.token}x`, 'video', videoBytes);
    expect(tampered.status).toBe(400);
    expect(tampered.body.error).toContain('Invalid upload confirmation');
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledTimes(reservationCount);
    expect(mocks.acquireSecurityLease).toHaveBeenCalledTimes(leaseCount);
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expectNoCatalogInsert();
  });

  it('binds a session to the authenticated artist profile', async () => {
    const app = buildApp();
    const started = await startSession(app);
    expect(started.status).toBe(200);
    const reservationCount = mocks.reserveSecurityBudget.mock.calls.length;
    const leaseCount = mocks.acquireSecurityLease.mock.calls.length;
    mocks.authenticateRequest.mockResolvedValue({ id: 8, role: 'artist', emailVerified: true });
    mocks.getArtistProfileByUserId.mockResolvedValue({ id: 12, userId: 8, artistName: 'Different Artist' });
    const response = await uploadChunk(app, started.body.token, 'video', videoBytes);
    expect(response.status).toBe(403);
    expect(response.body.error).toContain('does not belong');
    const finalize = await request(app).post('/api/video/portfolio/finalize').send({ token: started.body.token });
    expect(finalize.status).toBe(403);
    expect(finalize.body.error).toContain('does not belong');
    expect(mocks.reserveSecurityBudget).toHaveBeenCalledTimes(reservationCount);
    expect(mocks.acquireSecurityLease).toHaveBeenCalledTimes(leaseCount);
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expectNoCatalogInsert();
  });

  it('enforces the ten-video capacity before issuing a session', async () => {
    activeCount = 10;
    const response = await startSession();
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Maximum 10 videos');
    expect(response.body).not.toHaveProperty('token');
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expectNoCatalogInsert();
  });

  it('requires authentication before starting, uploading chunks, or finalizing', async () => {
    const app = buildApp();
    mocks.authenticateRequest.mockRejectedValue(new Error('no session'));
    const responses = [
      await startSession(app),
      await uploadChunk(app, 'unauthenticated', 'video', videoBytes),
      await request(app).post('/api/video/portfolio/finalize').send({ token: 'unauthenticated' }),
    ];
    for (const response of responses) {
      expect(response.status).toBe(401);
      expect(response.body.error).toBe('Unauthorized');
    }
    expect(mocks.getArtistProfileByUserId).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(mocks.reserveSecurityBudget).not.toHaveBeenCalled();
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
  });

  it('fails closed when durable budget admission is unavailable', async () => {
    mocks.reserveSecurityBudget.mockRejectedValueOnce(new Error('Budget tables not prepared'));
    const response = await startSession();
    expect(response.status).toBe(503);
    expect(response.body.error).toContain('Upload admission temporarily unavailable');
    expect(response.body).not.toHaveProperty('token');
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expectNoCatalogInsert();
  });

  it('rejects exhausted durable budgets with retry guidance before issuing a session', async () => {
    mocks.reserveSecurityBudget.mockRejectedValueOnce(Object.assign(new Error('Upload quota exhausted'), {
      code: 'TOO_MANY_REQUESTS', retryAfterSeconds: 90,
    }));
    const response = await startSession();
    expect(response.status).toBe(429);
    expect(response.headers['retry-after']).toBe('90');
    expect(response.body).not.toHaveProperty('token');
    expect(mocks.acquireSecurityLease).not.toHaveBeenCalled();
    expect(mocks.storagePut).not.toHaveBeenCalled();
    expect(mocks.storageGet).not.toHaveBeenCalled();
    expectNoCatalogInsert();
  });
});
