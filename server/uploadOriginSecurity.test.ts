import express from 'express';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const budgets = vi.hoisted(() => ({ reserve: vi.fn(), acquire: vi.fn(), release: vi.fn() }));
vi.mock('./services/securityOperationBudget', () => ({ reserveSecurityBudget: budgets.reserve, acquireSecurityLease: budgets.acquire }));
import { hasTrustedUploadOrigin } from './services/uploadTrustedOrigin';
import { admittedUpload, uploadOriginBoundary, uploadRequestSignal } from './middleware/uploadAdmission';
import { getOAuthSessionCookieOptions, getSessionCookieOptions } from './_core/cookies';

const APP = 'https://www.ologywood.com';
const PREVIEW = 'https://3000-approved-preview.us5.manus.computer';
const req = (origin?: unknown, headers: Record<string, unknown> = {}, rawHeaders: string[] = []) => ({ headers: { ...headers, origin }, rawHeaders }) as any;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('BASE_URL', '');
  vi.stubEnv('VITE_OAUTH_REDIRECT_BASE_URL', '');
  vi.stubEnv('UPLOAD_TRUSTED_ORIGINS', '');
  budgets.reserve.mockResolvedValue(undefined);
  budgets.acquire.mockResolvedValue(budgets.release);
  budgets.release.mockResolvedValue(undefined);
});
afterEach(() => vi.unstubAllEnvs());

describe('mxywx7qp-2 exact upload origin policy', () => {
  it.each([APP, 'https://ologywood.com'])('accepts only the fixed HTTPS production origin %s without configuration', (origin) => {
    expect(hasTrustedUploadOrigin(req(origin))).toBe(true);
  });
  it.each([
    undefined, null, '', 'null', 'undefined', 'https://attacker.example',
    'https://www.ologywood.com.attacker.example', 'https://attacker.ologywood.com',
    'https://www.ologywood.com:444', 'http://www.ologywood.com',
    'https://www.ologywood.com/', 'https://www.ologywood.com/path',
    'https://www.ologywood.com?x=1', 'https://www.ologywood.com#fragment',
    'https://attacker@www.ologywood.com', 'https://www.ologywood.com@attacker.example',
    ' https://www.ologywood.com', 'https://www.ologywood.com ',
    'https://www.ologywood.com https://attacker.example',
    'https://www.ologywood.com,https://attacker.example',
    'https:\\www.ologywood.com', 'https://www.ologywood.com\\path',
    'https://www.ologywood.com.', 'https://%77ww.ologywood.com',
    'file://www.ologywood.com', 'javascript:void(0)', 'https://[',
    ['https://www.ologywood.com'], 'x'.repeat(301),
  ])('fails closed for a non-origin or untrusted value: %j', (origin) => {
    expect(hasTrustedUploadOrigin(req(origin))).toBe(false);
  });
  it('rejects duplicate Origin fields even when their values are identical', () => {
    expect(hasTrustedUploadOrigin(req(APP, {}, ['Origin', APP, 'origin', APP]))).toBe(false);
    expect(hasTrustedUploadOrigin(req(APP, {}, ['Host', 'internal', 'Origin', APP]))).toBe(true);
  });
  it('does not substitute request host, public proxy headers, Referer or Fetch Metadata for Origin', () => {
    const headers = { host: 'www.ologywood.com', 'x-original-host': 'www.ologywood.com', 'x-forwarded-host': 'www.ologywood.com', 'x-forwarded-proto': 'https', referer: `${APP}/creator`, 'sec-fetch-site': 'same-origin', authorization: 'Bearer unverified' };
    expect(hasTrustedUploadOrigin(req(undefined, headers))).toBe(false);
    expect(hasTrustedUploadOrigin(req('https://attacker.example', headers))).toBe(false);
  });
  it.each(['BASE_URL', 'VITE_OAUTH_REDIRECT_BASE_URL', 'UPLOAD_TRUSTED_ORIGINS'])('trusts an exact configured Preview through %s, never its neighbors', (field) => {
    vi.stubEnv(field, PREVIEW);
    expect(hasTrustedUploadOrigin(req(PREVIEW, { host: 'internal:3000', 'x-forwarded-host': new URL(PREVIEW).host }))).toBe(true);
    for (const origin of ['https://3000-other-preview.us5.manus.computer', `${PREVIEW}.attacker.example`, 'https://other-app.manus.space', 'https://manus.im', PREVIEW.replace('https:', 'http:'), `${PREVIEW}:444`]) {
      expect(hasTrustedUploadOrigin(req(origin, { host: new URL(origin).host, 'x-forwarded-host': new URL(origin).host, 'sec-fetch-site': 'same-site' }))).toBe(false);
    }
  });
  it('supports distinct configured production, published app and Preview origins together', () => {
    vi.stubEnv('BASE_URL', 'https://app.ologywood.example/');
    vi.stubEnv('VITE_OAUTH_REDIRECT_BASE_URL', 'https://ologywood-mp6flm6c.manus.space');
    vi.stubEnv('UPLOAD_TRUSTED_ORIGINS', ` ${PREVIEW}, https://second-preview.manus.computer `);
    for (const origin of [APP, 'https://app.ologywood.example', 'https://ologywood-mp6flm6c.manus.space', PREVIEW, 'https://second-preview.manus.computer']) {
      expect(hasTrustedUploadOrigin(req(origin))).toBe(true);
    }
  });
  it.each(['8328', '3000'])('permits the exact approved current %s Preview only in development', (port) => {
    const origin = `https://${port}-i09t1yivmb3qxrmbswed0-f4cc1d98.us5.manus.computer`;
    vi.stubEnv('NODE_ENV', 'development');
    expect(hasTrustedUploadOrigin(req(origin))).toBe(true);
    for (const foreign of [origin.replace('i09t1yivmb3qxrmbswed0', 'other-sandbox'), `${origin}.attacker.example`, origin.replace('https:', 'http:'), origin.replace(`${port}-`, '3001-')]) {
      expect(hasTrustedUploadOrigin(req(foreign, { 'x-forwarded-host': new URL(foreign).host }))).toBe(false);
    }
    for (const mode of ['production', 'test']) {
      vi.stubEnv('NODE_ENV', mode);
      expect(hasTrustedUploadOrigin(req(origin))).toBe(false);
    }
  });
  it.each(['development', 'production', 'test'])('requires explicit loopback scheme/host/port configuration in %s, with no dev bypass', (mode) => {
    vi.stubEnv('NODE_ENV', mode);
    for (const origin of ['http://localhost:3000', 'http://127.0.0.1:3000', 'http://[::1]:3000']) {
      expect(hasTrustedUploadOrigin(req(origin))).toBe(false);
      vi.stubEnv('UPLOAD_TRUSTED_ORIGINS', origin);
      expect(hasTrustedUploadOrigin(req(origin))).toBe(true);
      expect(hasTrustedUploadOrigin(req(origin.replace(':3000', ':3001')))).toBe(false);
      vi.stubEnv('UPLOAD_TRUSTED_ORIGINS', '');
    }
  });
  it.each(['*', 'https://*.manus.computer', 'http://app.example', 'https://good.example/path', 'https://user:pass@good.example', 'https://good.example?x=1', 'https://good.example#x', 'https://good.example https://other.example'])('does not grant trust from malformed or unsafe configuration %s', (configured) => {
    vi.stubEnv('BASE_URL', configured);
    vi.stubEnv('VITE_OAUTH_REDIRECT_BASE_URL', configured);
    vi.stubEnv('UPLOAD_TRUSTED_ORIGINS', configured);
    expect(hasTrustedUploadOrigin(req('https://good.example'))).toBe(false);
    expect(hasTrustedUploadOrigin(req('http://app.example'))).toBe(false);
    expect(hasTrustedUploadOrigin(req(configured))).toBe(false);
    expect(hasTrustedUploadOrigin(req(APP))).toBe(true);
  });
  it('retains SameSite=None; Secure cookies for embedded HTTPS Preview and OAuth', () => {
    const embedded = { headers: { host: 'internal:3000', 'x-forwarded-host': new URL(PREVIEW).host, 'x-forwarded-proto': 'https' }, protocol: 'http' } as any;
    expect(getSessionCookieOptions(embedded)).toMatchObject({ sameSite: 'none', secure: true, httpOnly: true });
    expect(getOAuthSessionCookieOptions(embedded)).toMatchObject({ sameSite: 'none', secure: true, httpOnly: true });
  });
});

describe('mxywx7qp-2 middleware ordering', () => {
  it.each([undefined, 'null', 'https://attacker.example', `${APP}/path`])('rejects %s in admission itself before authentication, parser, handler or quotas', async (origin) => {
    const app = express();
    const authorize = vi.fn(async () => ({ user: { id: 7 } }));
    const parse = vi.fn((_req, _res, next) => next());
    const handle = vi.fn(async (_req, res) => { res.json({ success: true }); });
    let observed: express.Request;
    app.use((req, _res, next) => { observed = req; next(); });
    app.post('/upload', admittedUpload({ authorize, maxBodyBytes: 100, disk: true }, parse, handle));
    const upload = request(app).post('/upload').set('Cookie', 'app_session_id=fixture').set('Authorization', 'Bearer unverified');
    if (origin !== undefined) upload.set('Origin', origin);
    const response = await upload.set('Content-Type', 'multipart/form-data; boundary=broken').send('not multipart');
    expect(response.status).toBe(403);
    expect(() => uploadRequestSignal(observed!)).toThrow('Upload was not admitted');
    expect(authorize).not.toHaveBeenCalled();
    expect(parse).not.toHaveBeenCalled();
    expect(handle).not.toHaveBeenCalled();
    expect(budgets.reserve).not.toHaveBeenCalled();
    expect(budgets.acquire).not.toHaveBeenCalled();
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
  });
  it.each(['get', 'head', 'options'] as const)('keeps %s outside the write-only pre-parser guard', async (method) => {
    const app = express();
    app.use(uploadOriginBoundary);
    app.all('/download', (_req, res) => { res.status(204).end(); });
    expect((await request(app)[method]('/download')).status).toBe(204);
  });
  it('installs the actual runtime guard ahead of JSON/form parsing and upload handlers', () => {
    const source = readFileSync('server/_core/index.ts', 'utf8');
    const boundary = source.indexOf("app.use(['/api/video', '/api/books'], uploadOriginBoundary)");
    expect(boundary).toBeGreaterThan(0);
    for (const needle of ['app.use(express.json(', 'app.use(express.urlencoded(', "app.use('/api/video', videoUploadRoutes)", "app.use('/api/books', bookFileRoutes)"]) {
      expect(source.indexOf(needle), needle).toBeGreaterThan(boundary);
    }
  });
});
