import express from 'express';
import request from 'supertest';
import { readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  auth: vi.fn(), profile: vi.fn(), subscription: vi.fn(), update: vi.fn(), user: vi.fn(),
  pool: vi.fn(), execute: vi.fn(), put: vi.fn(), get: vi.fn(), reserve: vi.fn(), acquire: vi.fn(), release: vi.fn(),
}));
vi.mock('./_core/sdk', () => ({ sdk: { authenticateRequest: mocks.auth } }));
vi.mock('./db', () => ({ getArtistProfileByUserId: mocks.profile, getBillingSubscriptionByUserId: mocks.subscription, getUserById: mocks.user, updateArtistProfile: mocks.update, getPool: mocks.pool }));
vi.mock('./storage', () => ({ storagePut: mocks.put, storageGet: mocks.get }));
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: mocks.reserve, acquireSecurityLease: mocks.acquire }));
import videos from './routes/videoUpload';
import books from './routes/bookFiles';
import { uploadOriginBoundary } from './middleware/uploadAdmission';

const APP = 'https://www.ologywood.com';
const PREVIEW = 'https://3000-approved-preview.us5.manus.computer';
const paths = ['/api/video/upload', '/api/video/portfolio', '/api/books/upload/12'];
const mp4 = Buffer.from([0, 0, 0, 20, 102, 116, 121, 112, 0, 0, 0, 0]);
const jpg = Buffer.from([0xff, 0xd8, 0xff, 0xe0]);
const pdf = Buffer.from('%PDF-1.7');
const dirs = async () => (await readdir(tmpdir())).filter((name) => name.startsWith(`ologywood-admitted-upload-${process.pid}-`));
let beforeDirs: string[];

function buildApp(preGuard = false) {
  const app = express();
  const parsed = vi.fn();
  if (preGuard) app.use(['/api/video', '/api/books'], uploadOriginBoundary);
  const json = express.json({ limit: '16kb' });
  const form = express.urlencoded({ limit: '16kb', extended: false });
  app.use((req, res, next) => { parsed(); json(req, res, next); });
  app.use(form);
  app.use('/api/video', videos);
  app.use('/api/books', books);
  return { app, parsed };
}
function multipart(app: express.Express, path: string, origin?: string) {
  const upload = request(app).post(path).set('Cookie', 'app_session_id=controlled-fixture');
  if (origin !== undefined) upload.set('Origin', origin);
  if (path.includes('/books/')) return upload.field('rightsConfirmed', 'true').attach('ebook', pdf, { filename: 'book.pdf', contentType: 'application/pdf' });
  if (path.endsWith('/portfolio')) return upload.field('title', 'Clip').field('category', 'other').field('durationSeconds', '30')
    .attach('video', mp4, { filename: 'clip.mp4', contentType: 'video/mp4' }).attach('thumbnail', jpg, { filename: 'thumb.jpg', contentType: 'image/jpeg' });
  return upload.field('durationSeconds', '30').attach('video', mp4, { filename: 'main.mp4', contentType: 'video/mp4' });
}
function noSideEffects() {
  for (const [name, mock] of Object.entries(mocks)) expect(mock, name).not.toHaveBeenCalled();
}
beforeEach(async () => {
  vi.resetAllMocks();
  vi.stubEnv('BASE_URL', APP);
  vi.stubEnv('VITE_OAUTH_REDIRECT_BASE_URL', 'https://ologywood-mp6flm6c.manus.space');
  vi.stubEnv('UPLOAD_TRUSTED_ORIGINS', PREVIEW);
  beforeDirs = await dirs();
  mocks.auth.mockResolvedValue({ id: 7, role: 'artist', emailVerified: true });
  mocks.profile.mockResolvedValue({ id: 11, userId: 7 });
  mocks.user.mockResolvedValue({ id: 7, emailVerified: true });
  mocks.subscription.mockResolvedValue({ tier: 'professional', status: 'active' });
  mocks.pool.mockReturnValue({ execute: mocks.execute });
  mocks.execute.mockImplementation(async (sql: string) => {
    if (sql.includes('complimentary_access_grants')) return [[]];
    if (sql.includes('COUNT(*)')) return [[{ cnt: 0 }]];
    if (sql.includes('SELECT id, userId')) return [[{ id: 12, userId: 7, productCategory: 'book', bookFormat: 'ebook' }]];
    if (sql.startsWith('INSERT')) return [{ insertId: 77 }];
    if (sql.includes('UPDATE')) return [{ affectedRows: 1 }];
    throw new Error('Unexpected fixture SQL');
  });
  mocks.reserve.mockResolvedValue(undefined);
  mocks.acquire.mockResolvedValue(mocks.release);
  mocks.release.mockResolvedValue(undefined);
  mocks.put.mockImplementation(async (key, _bytes, _mime, options) => {
    expect(options.signal.aborted).toBe(false);
    return { key, url: `/manus-storage/${key}` };
  });
});
afterEach(async () => {
  await vi.waitFor(() => expect(mocks.release).toHaveBeenCalledTimes(mocks.acquire.mock.calls.length));
  await vi.waitFor(async () => expect(await dirs()).toEqual(beforeDirs));
  vi.unstubAllEnvs();
});

describe('mxywx7qp-2 actual admitted multipart handlers', () => {
  for (const path of paths) {
    it.each([undefined, 'null', 'https://attacker.example', `${APP}/path`, 'https://other-app.manus.space', 'https://other-preview.manus.computer'])('denies %s at ' + path + ' before auth, admission, disk, storage or mutation', async (origin) => {
      // No early guard in this app: exercise admittedUpload itself, not a mock.
      const { app } = buildApp();
      const response = await multipart(app, path, origin).set('Sec-Fetch-Site', 'same-site').set('Referer', `${APP}/creator`)
        .set('Host', 'attacker.example').set('X-Original-Host', 'attacker.example').set('X-Forwarded-Host', 'attacker.example');
      expect(response.status, response.text).toBe(403);
      expect(response.body.error).toMatch(/trusted application Origin/);
      noSideEffects();
      expect(await dirs()).toEqual(beforeDirs);
      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });
    it.each([APP, PREVIEW, 'https://ologywood-mp6flm6c.manus.space'])('preserves legitimate multipart from %s at ' + path, async (origin) => {
      const { app } = buildApp(true);
      const response = await multipart(app, path, origin).set('Host', 'internal:3000')
        .set('X-Forwarded-Host', new URL(origin).host).set('X-Forwarded-Proto', 'https');
      expect(response.status, response.text).toBe(200);
      expect(response.body.success).toBe(true);
      expect(mocks.auth).toHaveBeenCalledTimes(1);
      expect(mocks.reserve).toHaveBeenCalled();
      expect(mocks.put).toHaveBeenCalled();
      if (path.endsWith('/upload')) expect(mocks.update).toHaveBeenCalledWith(11, expect.objectContaining({ performanceVideoStatus: 'approved' }));
      if (path.endsWith('/portfolio')) expect(mocks.execute).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO video_portfolio'), expect.any(Array));
      if (path.includes('/books/')) expect(mocks.execute).toHaveBeenCalledWith(expect.stringContaining('UPDATE merch_items'), expect.arrayContaining([12, 7]));
    });
  }
  it.each(paths)('does not accept Cookie plus unverified Bearer or upload confirmation without Origin at %s', async (path) => {
    const { app } = buildApp();
    const response = await multipart(app, path).set('Authorization', 'Bearer arbitrary')
      .set('x-performance-upload-token', 'arbitrary').set('x-portfolio-upload-token', 'arbitrary').set('Sec-Fetch-Site', 'same-origin');
    expect(response.status).toBe(403);
    noSideEffects();
  });
  it.each(paths)('rejects malformed multipart before the real route parser at %s', async (path) => {
    const { app } = buildApp();
    const response = await request(app).post(path).set('Origin', 'https://attacker.example')
      .set('Content-Type', 'multipart/form-data; boundary=invalid').send('not multipart');
    expect(response.status).toBe(403);
    noSideEffects();
  });
});

describe('mxywx7qp-2 runtime pre-parser composition', () => {
  for (const origin of [undefined, 'null', 'https://attacker.example', `${APP}/path`]) {
    it.each(paths)('blocks form-urlencoded ' + String(origin) + ' before global parsing at %s', async (path) => {
      const { app, parsed } = buildApp(true);
      const call = request(app).post(path);
      if (origin !== undefined) call.set('Origin', origin);
      const response = await call.type('form').send({ rightsConfirmed: 'true', durationSeconds: '30' });
      expect(response.status).toBe(403);
      expect(parsed).not.toHaveBeenCalled();
      noSideEffects();
    });
    it.each(['performance', 'portfolio'])('blocks ' + String(origin) + ' in every %s JSON/raw phase before parsing, auth or storage', async (kind) => {
      const { app, parsed } = buildApp(true);
      for (const phase of ['start', 'chunk', 'finalize']) {
        const call = request(app).post(`/api/video/${kind}/${phase}`).set('Cookie', 'app_session_id=fixture');
        if (origin !== undefined) call.set('Origin', origin);
        if (phase === 'chunk') call.type('application/octet-stream').send(mp4);
        else call.type('application/json').send('{broken JSON');
        const response = await call;
        expect(response.status, phase).toBe(403);
        expect(parsed).not.toHaveBeenCalled();
        noSideEffects();
      }
    });
  }
  it.each(['Host', 'X-Original-Host', 'X-Forwarded-Host'])('does not reflect or trust an arbitrary %s matching the submitted Origin', async (header) => {
    const { app, parsed } = buildApp(true);
    const response = await multipart(app, '/api/video/upload', 'https://attacker.example')
      .set(header, 'attacker.example').set('Sec-Fetch-Site', 'same-origin');
    expect(response.status).toBe(403);
    expect(parsed).not.toHaveBeenCalled();
    noSideEffects();
  });
  it.each(paths)('does not confuse production proxy public host with internal Host at %s', async (path) => {
    const { app } = buildApp(true);
    const response = await multipart(app, path, APP).set('Host', 'internal:3000')
      .set('X-Original-Host', 'www.ologywood.com:443').set('X-Forwarded-Host', 'internal:3000');
    expect(response.status, response.text).toBe(200);
    expect(mocks.put).toHaveBeenCalled();
  });
  it.each(paths)('rejects a same-site sibling Origin even when the public host is approved at %s', async (path) => {
    const { app } = buildApp(true);
    const response = await multipart(app, path, 'https://untrusted.ologywood.com')
      .set('X-Original-Host', 'www.ologywood.com').set('Sec-Fetch-Site', 'same-site');
    expect(response.status).toBe(403);
      noSideEffects();
  });
  it('allows only the explicitly configured loopback port for real multipart uploads', async () => {
    vi.stubEnv('UPLOAD_TRUSTED_ORIGINS', 'http://localhost:3000');
    const { app } = buildApp(true);
    const denied = await multipart(app, '/api/books/upload/12', 'http://localhost:3001');
    expect(denied.status).toBe(403);
    noSideEffects();
    const response = await multipart(app, '/api/books/upload/12', 'http://localhost:3000');
    expect(response.status, response.text).toBe(200);
  });
});
