import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { COOKIE_NAME, ONE_YEAR_MS } from '@shared/const';

const mocks = vi.hoisted(() => ({
  getDb: vi.fn(), mint: vi.fn(), verifySession: vi.fn(), manusExchange: vi.fn(),
  googleIdentity: vi.fn(), avatar: vi.fn(), trial: vi.fn(), subscription: vi.fn(), provider: vi.fn(),
}));
vi.mock('./db', () => ({ getDb: mocks.getDb }));
vi.mock('./_core/sdk', () => ({ sdk: {
  createSessionToken: mocks.mint, verifySession: mocks.verifySession, createSessionFromOAuthCode: mocks.manusExchange,
} }));
vi.mock('./_core/env', () => ({ ENV: { appId: 'fixture-project', cookieSecret: 'fixture-state-only' } }));
vi.mock('./services/googleIdentityService', () => ({ authenticateGoogleIdentity: mocks.googleIdentity }));
vi.mock('./services/freeTrialService', () => ({ FreeTrialService: { assignFreeTrialIfEligible: mocks.trial } }));
vi.mock('./services/pricingTierService', () => ({ getUserSubscription: mocks.subscription }));
vi.mock('./utils/persistAvatar', () => ({ persistAvatarToS3: mocks.avatar }));

import google from './routes/googleAuth';
import spotify from './routes/spotifyAuth';
import manus from './routes/manusAuth';
import { exchangeSessionTokenFromHash } from '../client/src/lib/sessionTokenExchange';
import { safeOAuthReturnPath } from './services/oauthState';

const app = express();
app.use(express.json());
app.use('/api/auth', google, spotify);
app.use('/api', manus);
const origin = 'https://callback.example.test';
const headers = { 'X-Forwarded-Proto': 'https', 'X-Forwarded-Host': 'callback.example.test' };
// Deliberately includes reserved fragment characters: this is fixture data, not a real JWT.
const sessionToken = 'fixture.session+token/with=encoding&tail';
const user = { id: 7, openId: 'fixture-provider-id', name: 'Fixture', sessionVersion: 4 };
type Provider = 'google' | 'spotify' | 'manus';
const providers: Provider[] = ['google', 'spotify', 'manus'];
let select: ReturnType<typeof vi.fn>;
let update: ReturnType<typeof vi.fn>;

function json(value: unknown) { return new Response(JSON.stringify(value), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
function destinationFromHtml(html: string): string {
  // Inspect HTML and parse only the JSON argument. Never evaluate callback scripts or fixture markup.
  expect(html.match(/<script\b/gi)).toHaveLength(1);
  expect(html.match(/<\/script\s*>/gi)).toHaveLength(1);
  const script = html.match(/<script>([\s\S]*?)<\/script>/i)?.[1];
  expect(script).toBeDefined();
  expect(script).not.toMatch(/[<\u2028\u2029]/);
  const argument = script!.match(/^window\.location\.replace\(([\s\S]*)\);$/)?.[1];
  expect(argument).toBeDefined();
  return JSON.parse(argument!);
}
function expectSessionCookie(response: request.Response) {
  const cookies = response.headers['set-cookie'] as unknown as string[];
  const cookie = cookies.find(value => value.startsWith(`${COOKIE_NAME}=`));
  expect(cookie).toContain(`${COOKIE_NAME}=${encodeURIComponent(sessionToken)}`);
  expect(cookie).toContain('Path=/');
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('Secure');
  expect(cookie).toContain('SameSite=None');
  expect(cookie).toContain(`Max-Age=${ONE_YEAR_MS / 1000}`);
}
async function start(provider: Provider, returnPath: string) {
  const response = await request(app).get(`/api/auth/${provider}`).set(headers).query({ returnPath });
  expect(response.status).toBe(302);
  const authorize = new URL(response.headers.location);
  const state = authorize.searchParams.get('state')!;
  expect(state).toBeTruthy();
  const cookie = (response.headers['set-cookie'] as unknown as string[] | undefined)
    ?.find(value => value.startsWith('ologywood_manus_oauth_state='))?.split(';')[0];
  return { state, cookie };
}
async function callback(provider: Provider, state: string, cookie?: string, query: Record<string, string> = { code: 'fixture-code' }) {
  let req = request(app).get(provider === 'manus' ? '/api/oauth/callback' : `/api/auth/${provider}/callback`).set(headers);
  if (cookie) req = req.set('Cookie', cookie);
  return req.query({ state, ...query });
}
async function signIn(provider: Provider, returnPath: string) {
  const { state, cookie } = await start(provider, returnPath);
  return callback(provider, state, cookie);
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv('JWT_SECRET', 'fixture-oauth-state-signing-only');
  vi.stubEnv('BASE_URL', origin);
  vi.stubEnv('GOOGLE_CLIENT_ID', 'fixture-google-client');
  vi.stubEnv('GOOGLE_CLIENT_SECRET', 'fixture-google-secret');
  vi.stubEnv('SPOTIFY_CLIENT_ID', 'fixture-spotify-client');
  vi.stubEnv('SPOTIFY_CLIENT_SECRET', 'fixture-spotify-secret');
  select = vi.fn(() => ({ from: () => ({ where: () => ({ limit: async () => [user] }) }) }));
  update = vi.fn(() => ({ set: () => ({ where: async () => ({ affectedRows: 1 }) }) }));
  mocks.getDb.mockResolvedValue({ select, update });
  mocks.googleIdentity.mockResolvedValue(user);
  mocks.mint.mockResolvedValue(sessionToken);
  mocks.manusExchange.mockResolvedValue(sessionToken);
  mocks.verifySession.mockResolvedValue({ openId: user.openId, sessionVersion: user.sessionVersion });
  mocks.provider.mockImplementation(async (input: string | URL | Request) => {
    const url = String(input);
    if (url === 'https://oauth2.googleapis.com/token' || url === 'https://accounts.spotify.com/api/token') return json({ access_token: 'fixture-provider-access' });
    if (url === 'https://www.googleapis.com/oauth2/v2/userinfo') return json({ id: 'google-fixture', email: 'fixture@example.test', name: 'Fixture', verified_email: true });
    if (url === 'https://api.spotify.com/v1/me') return json({ id: 'spotify-fixture', email: 'fixture@example.test', display_name: 'Fixture' });
    throw new Error('Unexpected mocked provider request');
  });
  vi.stubGlobal('fetch', mocks.provider);
});
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

const paths = [
  { label: 'plain internal route', value: '/dashboard' },
  { label: 'literal script-end markup', value: '/help?label=</script><script type="application/json">fixture</script>' },
  { label: 'mixed-case script end', value: '/help?label=</ScRiPt><p data-fixture="marker">text</p>' },
  { label: 'script-end whitespace', value: '/help?label=</script ><p>fixture</p>' },
  { label: 'HTML comment and script opener', value: '/help?label=<!--<script>fixture</script>-->' },
  { label: 'Unicode path and query', value: '/artist/café?label=日本語🎵' },
  { label: 'encoded invitation and query delimiters', value: '/team/accept?token=fixture%2Btoken%3D&ref=abc%26def' },
  { label: 'encoded query and nested local destination', value: '/browse?genre=R%26B&location=New%20York&next=%2Fteam%2Faccept%3Ftoken%3Dabc%26ref%3Ddef' },
  { label: 'encoded script delimiters remain encoded', value: '/help?label=%3C%2Fscript%3E%3Cp%3Efixture%3C%2Fp%3E' },
];

describe.each(providers)('%s local callback HTML sink', provider => {
  it.each(paths)('keeps one script and round-trips $label', async ({ value }) => {
    expect(safeOAuthReturnPath(value)).toBe(value);
    const response = await signIn(provider, value);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/^text\/html/);
    const destination = destinationFromHtml(response.text);
    expect(destination).toBe(`${provider === 'manus' ? '' : origin}${value}#__session_token=${encodeURIComponent(sessionToken)}`);
    expect(new URL(destination, origin).origin).toBe(origin);
    expectSessionCookie(response);
    if (value.includes('<')) expect(response.text).toContain('\\u003c');
    if (provider === 'manus') {
      expect(mocks.manusExchange).toHaveBeenCalledWith('fixture-code', `${origin}/api/oauth/callback`);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(mocks.mint).not.toHaveBeenCalled();
    } else {
      expect(mocks.provider).toHaveBeenCalledTimes(2);
      expect(mocks.mint).toHaveBeenCalledWith(user.openId, expect.objectContaining({ sessionVersion: 4 }));
    }
  });

  it('preserves existing rejection of external return paths', async () => {
    const response = await signIn(provider, 'https://other.example.test/accept');
    expect(response.status).toBe(200);
    expect(destinationFromHtml(response.text)).toBe(`${provider === 'manus' ? '' : origin}/#__session_token=${encodeURIComponent(sessionToken)}`);
  });

  it('rejects invalid state before provider, identity, database or session work', async () => {
    const response = await callback(provider, 'invalid-state');
    expect(response.status).toBe(302);
    expect(response.headers.location).toContain('oauth_error=INVALID_STATE');
    expect(mocks.provider).not.toHaveBeenCalled();
    expect(mocks.getDb).not.toHaveBeenCalled();
    expect(mocks.googleIdentity).not.toHaveBeenCalled();
    expect(mocks.mint).not.toHaveBeenCalled();
    expect(mocks.manusExchange).not.toHaveBeenCalled();
  });

  it('preserves provider-denial handling without minting a session', async () => {
    const { state, cookie } = await start(provider, '/dashboard');
    const response = await callback(provider, state, cookie, { error: 'access_denied' });
    expect(response.status).toBe(302);
    expect(response.headers.location).toContain('oauth_error=PROVIDER_DENIED');
    expect(mocks.provider).not.toHaveBeenCalled();
    expect(mocks.mint).not.toHaveBeenCalled();
    expect(mocks.manusExchange).not.toHaveBeenCalled();
    expect(String(response.headers['set-cookie'])).not.toContain(`${COOKIE_NAME}=`);
  });

  it('round-trips the callback hash through the unchanged mobile client and real exchange handler', async () => {
    const returnPath = '/team/accept?token=fixture%2Btoken%3D&ref=abc%26def';
    const response = await signIn(provider, returnPath);
    expect(response.status).toBe(200);
    const destination = new URL(destinationFromHtml(response.text), origin);
    const replaceState = vi.fn();
    const reload = vi.fn();
    // Use the real URL parser plus only the browser methods exercised by the unchanged client.
    vi.stubGlobal('window', { location: { pathname: destination.pathname, search: destination.search, hash: destination.hash, reload }, history: { replaceState } });
    const exchangeFetch = vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe('/api/auth/exchange-token');
      expect(init).toMatchObject({ method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' } });
      // The client cleans the fragment before sending anything to the server.
      expect(replaceState).toHaveBeenCalledWith(null, '', returnPath);
      const body = JSON.parse(init.body as string);
      expect(body).toEqual({ token: sessionToken });
      const exchangeResponse = await request(app).post(url).set(headers).send(body);
      expect(exchangeResponse.status).toBe(200);
      expect(exchangeResponse.body).toEqual({ success: true });
      expectSessionCookie(exchangeResponse);
      return { ok: exchangeResponse.status === 200 };
    });
    vi.stubGlobal('fetch', exchangeFetch);
    expect(await exchangeSessionTokenFromHash()).toBe(true);
    expect(exchangeFetch).toHaveBeenCalledTimes(1);
    expect(mocks.verifySession).toHaveBeenCalledWith(sessionToken);
    expect(reload).toHaveBeenCalledOnce();
  });
});

it.each(['missing', 'other-browser'])('retains Manus %s browser-binding rejection after helper migration', async kind => {
  const { state } = await start('manus', '/dashboard');
  const cookie = kind === 'missing' ? undefined : `ologywood_manus_oauth_state=${'0'.repeat(64)}`;
  const response = await callback('manus', state, cookie);
  expect(response.status).toBe(302);
  expect(response.headers.location).toContain('INVALID_STATE');
  expect(mocks.manusExchange).not.toHaveBeenCalled();
});

it.each([false, undefined, 'true'])('still requires authoritative Google mailbox verification (%s)', async verified_email => {
  mocks.provider.mockReset().mockResolvedValueOnce(json({ access_token: 'fixture-access' }))
    .mockResolvedValueOnce(json({ id: 'google-fixture', email: 'fixture@example.test', name: 'Fixture', verified_email }));
  const response = await signIn('google', '/dashboard');
  expect(response.headers.location).toContain('UNVERIFIED_EMAIL');
  expect(mocks.getDb).not.toHaveBeenCalled();
  expect(mocks.mint).not.toHaveBeenCalled();
});

it('still refuses Spotify mailbox-only linking without provider identity proof', async () => {
  let queries = 0;
  select.mockImplementation(() => ({ from: () => ({ where: () => ({ limit: async () => ++queries === 1 ? [] : [user] }) }) }));
  const response = await signIn('spotify', '/dashboard');
  expect(response.headers.location).toContain('EMAIL_SIGN_IN_REQUIRED');
  expect(update).not.toHaveBeenCalled();
  expect(mocks.mint).not.toHaveBeenCalled();
});

it('keeps invalid mobile exchange tokens from setting a session cookie', async () => {
  mocks.verifySession.mockResolvedValue(null);
  const response = await request(app).post('/api/auth/exchange-token').set(headers).send({ token: sessionToken });
  expect(response.status).toBe(401);
  expect(response.headers['set-cookie']).toBeUndefined();
});
