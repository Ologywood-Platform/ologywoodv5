import { Router, type Request } from 'express';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { parse } from 'cookie';
import { sdk } from '../_core/sdk';
import { ENV } from '../_core/env';
import { COOKIE_NAME, ONE_YEAR_MS } from '@shared/const';
import { getOAuthSessionCookieOptions } from '../_core/cookies';
import { safeOAuthReturnPath } from '../services/oauthState';
import { singleQueryString } from './routeInput';
import { htmlSafeJson } from '../utils/htmlSafeJson';

const router = Router();
const STATE_COOKIE = 'ologywood_manus_oauth_state';
const TTL_MS = 10 * 60 * 1000;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

/** Use the public host supplied by the gateway, never an unchecked redirect. */
export function manusRequestOrigin(req: Request): string | null {
  const original = req.headers['x-original-host'];
  const forwarded = req.headers['x-forwarded-host'];
  const host = original === undefined ? (forwarded ?? req.headers.host) : original;
  if (typeof host !== 'string' || !host || host.includes(',') || /[\s\\/@?#]/.test(host)) return null;
  const protoHeader = req.headers['x-forwarded-proto'];
  const proto = typeof protoHeader === 'string' ? protoHeader.split(',')[0].trim().toLowerCase()
    : original ? 'https' : req.protocol;
  if (proto !== 'http' && proto !== 'https') return null;
  let origin: URL;
  try { origin = new URL(`${proto}://${host}`); } catch { return null; }
  const configured = new Set(['https://www.ologywood.com', 'https://ologywood.com', 'https://ologywood-mp6flm6c.manus.space']);
  for (const candidate of [process.env.BASE_URL, process.env.VITE_OAUTH_REDIRECT_BASE_URL]) {
    try { if (candidate) configured.add(new URL(candidate).origin); } catch { /* ignore malformed configuration */ }
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname);
  const preview = process.env.NODE_ENV !== 'production' && proto === 'https' && origin.hostname.endsWith('.manus.computer');
  if (configured.has(origin.origin) || (process.env.NODE_ENV !== 'production' && local) || preview) return origin.origin;
  return null;
}

router.get('/auth/manus', (req, res) => {
  const origin = manusRequestOrigin(req);
  const suppliedOrigin = singleQueryString(req.query.origin, 300);
  if (!origin || (suppliedOrigin && suppliedOrigin !== origin)) return res.status(400).json({ error: 'Invalid sign-in origin' });
  const appId = process.env.MANUS_PROJECT_ID || ENV.appId;
  const portal = process.env.MANUS_OAUTH_PORTAL_URL || process.env.VITE_OAUTH_PORTAL_URL || 'https://manus.im';
  let authorize: URL;
  try {
    authorize = new URL('/app-auth', portal);
    if (authorize.protocol !== 'https:' || authorize.username || authorize.password || !appId) throw new Error();
  } catch { return res.status(503).json({ error: 'Sign-in is not configured' }); }
  const redirectUri = `${origin}/api/oauth/callback`;
  const state = Buffer.from(JSON.stringify({ redirectUri, nonce: randomBytes(32).toString('hex'),
    returnPath: safeOAuthReturnPath(req.query.returnPath), issuedAt: Date.now() })).toString('base64');
  res.setHeader('Cache-Control', 'no-store');
  res.cookie(STATE_COOKIE, digest(state), { ...getOAuthSessionCookieOptions(req), maxAge: TTL_MS });
  authorize.search = new URLSearchParams({ appId, redirectUri, state, responseType: 'code' }).toString();
  return res.redirect(302, authorize.href);
});

router.get('/oauth/callback', async (req, res) => {
  const cookieOptions = getOAuthSessionCookieOptions(req);
  const state = singleQueryString(req.query.state, 4096);
  const code = singleQueryString(req.query.code, 4096);
  const origin = manusRequestOrigin(req);
  let expected: string | undefined;
  try { expected = parse(req.headers.cookie || '')[STATE_COOKIE]; } catch { /* reject below */ }
  res.clearCookie(STATE_COOKIE, cookieOptions);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Referrer-Policy', 'no-referrer');
  let payload: { redirectUri?: unknown; nonce?: unknown; returnPath?: unknown; issuedAt?: unknown };
  try {
    if (!origin || !state || !expected || !/^[a-f0-9]{64}$/.test(expected) ||
        !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(digest(state), 'hex'))) throw new Error();
    payload = JSON.parse(Buffer.from(state, 'base64').toString('utf8'));
    if (payload.redirectUri !== `${origin}/api/oauth/callback` || typeof payload.nonce !== 'string' ||
        !/^[a-f0-9]{64}$/.test(payload.nonce) || !Number.isSafeInteger(payload.issuedAt) ||
        Date.now() - Number(payload.issuedAt) < 0 || Date.now() - Number(payload.issuedAt) > TTL_MS) throw new Error();
  } catch { return res.redirect(302, '/?oauth_error=INVALID_STATE'); }
  if (!code || req.query.error) return res.redirect(302, '/?oauth_error=PROVIDER_DENIED');
  try {
    // This is fresh authorization-code proof, not an old JWT upgrade path.
    const token = await sdk.createSessionFromOAuthCode(code, payload.redirectUri as string);
    res.cookie(COOKIE_NAME, token, { ...cookieOptions, maxAge: ONE_YEAR_MS });
    const destination = `${safeOAuthReturnPath(payload.returnPath)}#__session_token=${encodeURIComponent(token)}`;
    const scriptDestination = htmlSafeJson(destination);
    return res.status(200).type('html').send(`<!doctype html><html><head><meta charset="utf-8"><title>Signing in</title></head><body><p>Signing you in…</p><script>window.location.replace(${scriptDestination});</script></body></html>`);
  } catch {
    console.error('[Manus OAuth] Sign-in failed');
    return res.redirect(302, '/?oauth_error=SESSION_CREATION_FAILED');
  }
});

export default router;
