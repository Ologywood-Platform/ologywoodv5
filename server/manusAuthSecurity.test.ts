import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
const mocks = vi.hoisted(() => ({ exchange: vi.fn() }));
vi.mock('./_core/sdk', () => ({ sdk: { createSessionFromOAuthCode: mocks.exchange } }));
vi.mock('./_core/env', () => ({ ENV: { appId: 'fixture-project' } }));
import router from './routes/manusAuth';
const app = express(); app.use('/api', router);
const host = { 'X-Original-Host': 'www.ologywood.com', 'X-Forwarded-Proto': 'https' };
const stateCookie = 'ologywood_manus_oauth_state';
async function start(returnPath = '/dashboard') {
  const response = await request(app).get('/api/auth/manus').set(host).query({ origin: 'https://www.ologywood.com', returnPath });
  const target = new URL(response.headers.location);
  const state = target.searchParams.get('state')!;
  const cookie = (response.headers['set-cookie'] as unknown as string[]).find(x => x.startsWith(stateCookie + '='))!.split(';')[0];
  return { response, target, state, cookie };
}
beforeEach(() => { vi.clearAllMocks(); mocks.exchange.mockResolvedValue('fixture-current-generation'); vi.stubEnv('NODE_ENV', 'test'); });

describe('browser-bound platform OAuth', () => {
  it('uses the documented authorization fields and keeps state bound in a Secure HttpOnly cookie', async () => {
    const { response, target, state } = await start();
    expect(response.status).toBe(302); expect(target.pathname).toBe('/app-auth');
    expect(target.searchParams.get('appId')).toBe('fixture-project');
    expect(target.searchParams.get('responseType')).toBe('code');
    const payload = JSON.parse(Buffer.from(state, 'base64').toString());
    expect(payload).toMatchObject({ redirectUri: 'https://www.ologywood.com/api/oauth/callback', returnPath: '/dashboard' });
    expect(payload.nonce).toMatch(/^[a-f0-9]{64}$/);
    expect(String(response.headers['set-cookie'])).toContain('HttpOnly');
    expect(String(response.headers['set-cookie'])).toContain('Secure');
  });
  it('mints only from a freshly exchanged authorization code and preserves the exact return path', async () => {
    const { state, cookie } = await start('/messages');
    const response = await request(app).get('/api/oauth/callback').set(host).set('Cookie', cookie).query({ state, code: 'single-use-code' });
    expect(response.status).toBe(200);
    expect(mocks.exchange).toHaveBeenCalledWith('single-use-code', 'https://www.ologywood.com/api/oauth/callback');
    expect(response.text).toContain('/messages#__session_token=fixture-current-generation');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(String(response.headers['set-cookie'])).toContain('Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  });
  it.each(['missing', 'other-browser', 'changed-state'])('rejects %s binding before any provider call', async kind => {
    const { state, cookie } = await start();
    let req = request(app).get('/api/oauth/callback').set(host);
    if (kind !== 'missing') req = req.set('Cookie', kind === 'other-browser' ? `${stateCookie}=${'0'.repeat(64)}` : cookie);
    const response = await req.query({ state: kind === 'changed-state' ? state + 'x' : state, code: 'unused' });
    expect(response.headers.location).toBe('/?oauth_error=INVALID_STATE'); expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it('rejects expired state even with its matching browser binding', async () => {
    const { state } = await start(); const payload = JSON.parse(Buffer.from(state, 'base64').toString());
    payload.issuedAt = Date.now() - 600001;
    const expired = Buffer.from(JSON.stringify(payload)).toString('base64');
    const hash = createHash('sha256').update(expired).digest('hex');
    const response = await request(app).get('/api/oauth/callback').set(host).set('Cookie', `${stateCookie}=${hash}`).query({ state: expired, code: 'unused' });
    expect(response.headers.location).toContain('INVALID_STATE'); expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it('shows provider refusal on the existing error surface without exchanging a code', async () => {
    const { state, cookie } = await start();
    const response = await request(app).get('/api/oauth/callback').set(host).set('Cookie', cookie).query({ state, error: 'access_denied' });
    expect(response.headers.location).toBe('/?oauth_error=PROVIDER_DENIED');
    expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it('shows exchange failure without disclosing provider details or setting a session', async () => {
    mocks.exchange.mockRejectedValue(new Error('private-provider-detail'));
    const { state, cookie } = await start();
    const response = await request(app).get('/api/oauth/callback').set(host).set('Cookie', cookie).query({ state, code: 'fixture' });
    expect(response.headers.location).toBe('/?oauth_error=SESSION_CREATION_FAILED');
    expect(response.text).not.toContain('private-provider-detail');
    expect(String(response.headers['set-cookie'])).not.toContain('app_session_id=');
  });
  it('does not accept a caller-selected origin or an ambiguous gateway host', async () => {
    expect((await request(app).get('/api/auth/manus?origin=https://other.example').set(host)).status).toBe(400);
    expect((await request(app).get('/api/auth/manus').set({ ...host, 'X-Original-Host': 'www.ologywood.com,evil.example' })).status).toBe(400);
    expect((await request(app).get('/api/auth/manus').set({ ...host, 'X-Original-Host': 'evil.example' })).status).toBe(400);
    expect(mocks.exchange).not.toHaveBeenCalled();
  });
  it('cannot redirect outside the site after a valid login', async () => {
    const { state, cookie } = await start('https://evil.example');
    const response = await request(app).get('/api/oauth/callback').set(host).set('Cookie', cookie).query({ state, code: 'fixture' });
    expect(response.status).toBe(200); expect(response.text).not.toContain('evil.example');
  });
  it('has an actual server mount and sends frontend sign-in through the initiation boundary', () => {
    expect(readFileSync('server/_core/index.ts', 'utf8')).toContain("app.use('/api', manusAuthRoutes)");
    expect(readFileSync('client/src/const.ts', 'utf8')).toContain('/api/auth/manus?');
  });
});
