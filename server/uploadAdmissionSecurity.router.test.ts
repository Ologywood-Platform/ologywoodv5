import express from 'express';
import { browserUploadRequest as request } from './testSupport/uploadOriginFixture';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  authenticateRequest: vi.fn(), profile: vi.fn(), subscription: vi.fn(), update: vi.fn(),
  execute: vi.fn(), pool: vi.fn(), put: vi.fn(), get: vi.fn(), user: vi.fn(),
  reserve: vi.fn(), acquire: vi.fn(), release: vi.fn(), convert: vi.fn(),
}));
vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: mocks.authenticateRequest } }));
vi.mock('./db', () => ({ getArtistProfileByUserId: mocks.profile, getBillingSubscriptionByUserId: mocks.subscription, getUserById: mocks.user, updateArtistProfile: mocks.update, getPool: mocks.pool }));
vi.mock('./storage', () => ({ storagePut: mocks.put, storageGet: mocks.get }));
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: mocks.reserve, acquireSecurityLease: mocks.acquire }));
vi.mock('./services/videoPortfolioConversion', () => ({ convertPortfolioVideo: mocks.convert, convertPerformanceVideo: mocks.convert }));

import videos from './routes/videoUpload';
import books from './routes/bookFiles';

const mp4 = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 0, 0, 0, 0]);
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const pdf = Buffer.from('%PDF-1.7');
const pendingCleanup = async () => {
  await vi.waitFor(() => expect(mocks.release.mock.calls.length).toBe(mocks.acquire.mock.calls.length));
  await new Promise((resolve) => setTimeout(resolve, 5));
};
function app() {
  const result = express();
  result.use(express.json({ limit: '16kb' }));
  result.use('/api/video', videos);
  result.use('/api/books', books);
  return result;
}
function multipart(path: string) {
  const req = request(app()).post(path);
  if (path.includes('/books/')) return req.field('rightsConfirmed', 'true').attach('ebook', pdf, { filename: 'book.pdf', contentType: 'application/pdf' });
  if (path.endsWith('/portfolio')) return req.field('title', 'Clip').field('category', 'other').field('durationSeconds', '30')
    .attach('video', mp4, { filename: 'clip.mp4', contentType: 'video/mp4' })
    .attach('thumbnail', jpg, { filename: 'thumb.jpg', contentType: 'image/jpeg' });
  return req.field('durationSeconds', '30').attach('video', mp4, { filename: 'main.mp4', contentType: 'video/mp4' });
}
async function start(kind: 'portfolio' | 'performance', currentApp = app()) {
  return request(currentApp).post(`/api/video/${kind}/start`).send({ title: 'Clip', category: 'other', durationSeconds: 30, sourceFormat: 'mp4', videoSize: mp4.length, thumbnailSize: jpg.length, videoMimeType: 'video/mp4', thumbnailMimeType: 'image/jpeg' });
}

describe('issue 10 actual upload route admission', () => {
  const stored = new Map<string, Buffer>();
  let beforeDirectories: string[];
  beforeEach(async () => {
    vi.clearAllMocks();
    stored.clear();
    beforeDirectories = (await readdir(tmpdir())).filter((name) => name.startsWith(`ologywood-admitted-upload-${process.pid}-`));
    mocks.authenticateRequest.mockResolvedValue({ id: 7, role: 'artist', emailVerified: true });
    mocks.profile.mockResolvedValue({ id: 11, userId: 7 });
    mocks.user.mockResolvedValue({ id: 7, emailVerified: true });
    mocks.subscription.mockResolvedValue({ tier: 'professional', status: 'active' });
    mocks.pool.mockReturnValue({ execute: mocks.execute });
    mocks.execute.mockImplementation(async (sql: string) => {
      if (sql.includes('complimentary_access_grants')) return [[]];
      if (sql.includes('COUNT(*)')) return [[{ cnt: 0 }]];
      if (sql.includes('SELECT id FROM video_portfolio')) return [[]];
      if (sql.includes('SELECT id, userId')) return [[{ id: 12, userId: 7, productCategory: 'book', bookFormat: 'ebook' }]];
      if (sql.startsWith('INSERT')) return [{ insertId: 77 }];
      if (sql.includes('UPDATE')) return [{ affectedRows: 1 }];
      throw new Error('Unexpected fixture SQL');
    });
    mocks.reserve.mockResolvedValue(undefined);
    mocks.acquire.mockResolvedValue(mocks.release);
    mocks.release.mockResolvedValue(undefined);
    mocks.put.mockImplementation(async (key: string, bytes: Buffer, _mime: string, options: any) => {
      expect(options.signal).toBeInstanceOf(AbortSignal);
      expect(options.signal.aborted).toBe(false);
      stored.set(key, Buffer.from(bytes));
      return { url: `/manus-storage/${key}`, key };
    });
    mocks.get.mockImplementation(async (key: string) => ({ key, url: `https://storage.test/${encodeURIComponent(key)}` }));
    mocks.convert.mockResolvedValue({ video: mp4, thumbnail: jpg, duration: 30 });
    vi.stubGlobal('fetch', vi.fn(async (url: string, options: any) => {
      expect(options.redirect).toBe('error');
      expect(options.signal).toBeInstanceOf(AbortSignal);
      const bytes = stored.get(decodeURIComponent(new URL(url).pathname.slice(1)));
      return bytes ? new Response(bytes) : new Response('missing', { status: 404 });
    }));
  });
  afterEach(async () => {
    await pendingCleanup();
    expect((await readdir(tmpdir())).filter((name) => name.startsWith(`ologywood-admitted-upload-${process.pid}-`))).toEqual(beforeDirectories);
    vi.unstubAllGlobals();
  });

  it.each(['/api/video/upload', '/api/video/portfolio', '/api/books/upload/12'])(
    'rejects anonymous malformed multipart before parsing, quota or disk allocation at %s', async (path) => {
      mocks.authenticateRequest.mockRejectedValue(new Error('no session'));
      const response = await request(app()).post(path).set('Content-Type', 'multipart/form-data; boundary=invalid').send('not-multipart');
      expect(response.status).toBe(401);
      expect(mocks.profile).not.toHaveBeenCalled();
      expect(mocks.execute).not.toHaveBeenCalled();
      expect(mocks.reserve).not.toHaveBeenCalled();
      expect(mocks.acquire).not.toHaveBeenCalled();
      expect(mocks.put).not.toHaveBeenCalled();
    });
  it('rejects a non-creator and unpaid creator before the performance parser', async () => {
    mocks.profile.mockResolvedValueOnce(null);
    expect((await multipart('/api/video/upload')).status).toBe(404);
    mocks.subscription.mockResolvedValue({ tier: 'free', status: 'active' });
    expect((await multipart('/api/video/upload')).status).toBe(403);
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });
  it.each(['cancelled', 'paused', 'past_due'])('rejects a %s paid label before the parser using effective access', async (status) => {
    mocks.subscription.mockResolvedValue({ tier: 'professional', status });
    expect((await multipart('/api/video/upload')).status).toBe(403);
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });
  it('fails closed if complimentary-access preparation is unavailable and never performs runtime DDL', async () => {
    mocks.execute.mockRejectedValue(new Error('missing fixture grant table'));
    expect((await multipart('/api/video/upload')).status).toBe(503);
    expect(mocks.reserve).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
    expect(mocks.execute.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
  });
  it('preserves active complimentary paid upload access without runtime DDL', async () => {
    mocks.subscription.mockResolvedValue(null);
    mocks.execute.mockResolvedValueOnce([[{ userId: 7, tier: 'professional', expiresAt: null, revokedAt: null }]]);
    const response = await multipart('/api/video/upload');
    expect(response.status, response.text).toBe(200);
    expect(mocks.execute.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
  });
  it('checks portfolio capacity before multipart or quota allocation', async () => {
    mocks.execute.mockResolvedValue([[{ cnt: 10 }]]);
    const response = await request(app()).post('/api/video/portfolio').set('Content-Type', 'multipart/form-data; boundary=x').send('invalid');
    expect(response.status).toBe(400);
    expect(response.body.error).toMatch(/Maximum 10/);
    expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it('checks immutable book owner and item format before multipart or quota allocation', async () => {
    mocks.execute.mockResolvedValueOnce([[{ id: 12, userId: 8, productCategory: 'book', bookFormat: 'ebook' }]]);
    expect((await multipart('/api/books/upload/12')).status).toBe(404);
    mocks.execute.mockResolvedValueOnce([[{ id: 12, userId: 7, productCategory: 'merch' }]]);
    expect((await multipart('/api/books/upload/12')).status).toBe(400);
    expect(mocks.reserve).not.toHaveBeenCalled();
  });
  it.each(['/api/video/upload', '/api/video/portfolio', '/api/books/upload/12'])(
    'rejects excessive declared length without reading a multipart file at %s', async (path) => {
      const response = await request(app()).post(path).set('Content-Type', 'multipart/form-data; boundary=x').set('Content-Length', '600000000').send('x');
      expect(response.status).toBe(413);
      expect(mocks.reserve).not.toHaveBeenCalled();
      expect(mocks.put).not.toHaveBeenCalled();
    });
  it('fails closed on unavailable budget schema before multipart parsing', async () => {
    mocks.reserve.mockRejectedValue(new Error('missing secret-free fixture table'));
    const response = await multipart('/api/video/upload');
    expect(response.status).toBe(503);
    expect(response.text).not.toContain('fixture table');
    expect(mocks.acquire).not.toHaveBeenCalled();
    expect(mocks.put).not.toHaveBeenCalled();
  });
  it('returns retryable quota exhaustion and never stores bytes', async () => {
    mocks.reserve.mockRejectedValue(Object.assign(new Error('Upload allowance exhausted'), { status: 429, retryAfterSeconds: 45 }));
    const response = await multipart('/api/books/upload/12');
    expect(response.status).toBe(429);
    expect(response.headers['retry-after']).toBe('45');
    expect(mocks.put).not.toHaveBeenCalled();
  });
  it('uses account and trusted socket IP for quota subjects, never the forwarded header prefix', async () => {
    const response = await multipart('/api/video/upload').set('X-Forwarded-For', '203.0.113.8');
    expect(response.status, response.text).toBe(200);
    expect(mocks.reserve).toHaveBeenCalledWith(expect.objectContaining({ operation: 'upload.bytes.account', subjectId: '7' }));
    const ipCall = mocks.reserve.mock.calls.find(([input]) => input.operation === 'upload.bytes.ip')![0];
    expect(ipCall.subjectId).not.toBe('203.0.113.8');
    expect(ipCall.subjectId).toMatch(/127\.0\.0\.1|::1/);
    expect(mocks.acquire).toHaveBeenCalledWith(expect.objectContaining({ operation: 'upload.concurrent.heavy.global', subjectId: 'global', limit: 2 }));
  });
  it.each(['/api/video/upload', '/api/video/portfolio', '/api/books/upload/12'])(
    'retains the existing admitted multipart client protocol at %s', async (path) => {
      const response = await multipart(path);
      expect(response.status, response.text).toBe(200);
      expect(response.body.success).toBe(true);
      expect(mocks.put).toHaveBeenCalled();
      expect(mocks.execute.mock.calls.some(([sql]) => /ALTER |CREATE TABLE|SHOW COLUMNS/.test(sql))).toBe(false);
    });
  it('cleans disk-spooled invalid contents and rejected fields without storage side effects', async () => {
    const response = await request(app()).post('/api/books/upload/12').field('rightsConfirmed', 'true')
      .attach('ebook', Buffer.from('not a PDF'), { filename: 'book.pdf', contentType: 'application/pdf' });
    expect(response.status).toBe(400);
    expect(mocks.put).not.toHaveBeenCalled();
    await pendingCleanup();
    const fields = await request(app()).post('/api/books/upload/12').field('rightsConfirmed', 'true').field('unexpected', 'x')
      .attach('ebook', pdf, { filename: 'book.pdf', contentType: 'application/pdf' });
    expect(fields.status).toBe(400);
    expect(mocks.put).not.toHaveBeenCalled();
  });
  it.each(['portfolio', 'performance'] as const)('preserves the current %s start/chunk/finalize workflow under admission', async (kind) => {
    const currentApp = app();
    const started = await start(kind, currentApp);
    expect(started.status).toBe(200);
    await pendingCleanup();
    for (const [part, bytes] of [['video', mp4], ['thumbnail', jpg]] as const) {
      const response = await request(currentApp).post(`/api/video/${kind}/chunk`).set('Content-Type', 'application/octet-stream')
        .set(`x-${kind}-upload-token`, started.body.token).set(`x-${kind}-upload-kind`, part).set(`x-${kind}-upload-index`, '0').send(bytes);
      expect(response.status).toBe(200);
      await pendingCleanup();
    }
    const finalized = await request(currentApp).post(`/api/video/${kind}/finalize`).send({ token: started.body.token });
    expect(finalized.status).toBe(200);
    expect(finalized.body.success).toBe(true);
    const assemblyCharge = mocks.reserve.mock.calls.filter(([input]) => input.operation === 'upload.bytes.account').at(-1)![0];
    expect(assemblyCharge.units).toBe(mp4.length + jpg.length);
  });
  it.each(['portfolio', 'performance'] as const)('preserves the current %s conversion workflow and server-generated thumbnail', async (kind) => {
    const currentApp = app();
    const avi = Buffer.from('RIFFxxxxAVI ');
    const started = await request(currentApp).post(`/api/video/${kind}/start`).send({
      title: 'Converted clip', category: 'other', durationSeconds: 0, sourceFormat: 'avi', videoSize: avi.length,
      thumbnailSize: 0, videoMimeType: 'video/x-msvideo', thumbnailMimeType: '',
    });
    expect(started.status, started.text).toBe(200);
    expect(started.body.requiresConversion).toBe(true);
    await pendingCleanup();
    const uploaded = await request(currentApp).post(`/api/video/${kind}/chunk`).set('Content-Type', 'application/octet-stream')
      .set(`x-${kind}-upload-token`, started.body.token).set(`x-${kind}-upload-kind`, 'video').set(`x-${kind}-upload-index`, '0').send(avi);
    expect(uploaded.status).toBe(200);
    await pendingCleanup();
    const finalized = await request(currentApp).post(`/api/video/${kind}/finalize`).send({ token: started.body.token });
    expect(finalized.status, finalized.text).toBe(200);
    expect(finalized.body).toMatchObject({ success: true, converted: true });
    expect(mocks.convert).toHaveBeenCalledWith({ source: avi, sourceFormat: 'avi' });
  });
  it.each(['portfolio', 'performance'] as const)('rejects anonymous and wrong-owner %s chunks before raw buffering', async (kind) => {
    const started = await start(kind);
    await pendingCleanup();
    mocks.authenticateRequest.mockRejectedValueOnce(new Error('no session'));
    expect((await request(app()).post(`/api/video/${kind}/chunk`).set('Content-Type', 'application/octet-stream').send(mp4)).status).toBe(401);
    mocks.authenticateRequest.mockResolvedValue({ id: 8 });
    mocks.profile.mockResolvedValue({ id: 12, userId: 8 });
    const response = await request(app()).post(`/api/video/${kind}/chunk`).set('Content-Type', 'application/octet-stream')
      .set(`x-${kind}-upload-token`, started.body.token).set(`x-${kind}-upload-kind`, 'video').set(`x-${kind}-upload-index`, '0').send(mp4);
    expect(response.status).toBe(403);
    expect(mocks.put).not.toHaveBeenCalled();
  });
  it('rejects an oversized raw chunk and compressed multipart before allocating', async () => {
    const started = await start('performance');
    await pendingCleanup();
    const response = await request(app()).post('/api/video/performance/chunk').set('Content-Type', 'application/octet-stream')
      .set('x-performance-upload-token', started.body.token).set('x-performance-upload-kind', 'video').set('x-performance-upload-index', '0')
      .set('Content-Length', '4194305').send('x');
    expect(response.status).toBe(413);
    const compressed = await request(app()).post('/api/video/upload').set('Content-Encoding', 'gzip').send('x');
    expect(compressed.status).toBe(415);
    expect(mocks.put).not.toHaveBeenCalled();
  });
});
