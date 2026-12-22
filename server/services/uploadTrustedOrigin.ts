import type { Request } from 'express';

// Reuse the app's public domains and configured frontend URLs, not the checkout
// helper's permissive redirect fallbacks. Every entry is a complete origin.
const PUBLIC_APP_ORIGINS = ['https://www.ologywood.com', 'https://ologywood.com'];
// Explicit current sandbox origins, verified against managed GET config and the
// bound primary Preview on 2026-12-22. Reconcile after runtime replacement. These
// are development-only public configuration, never a production CSRF exception.
const DEVELOPMENT_PREVIEW_ORIGINS = [
  'https://8328-i09t1yivmb3qxrmbswed0-f4cc1d98.us5.manus.computer',
  'https://3000-i09t1yivmb3qxrmbswed0-f4cc1d98.us5.manus.computer',
];
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function configuredOrigin(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 300 || value.includes('*')) return null;
  try {
    const url = new URL(value);
    // Reject URL-parser repairs, credentials, paths, queries and fragments.
    if (value !== url.origin && value !== `${url.origin}/`) return null;
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname))) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function trustedOrigins(): Set<string> {
  const origins = new Set(PUBLIC_APP_ORIGINS);
  if (process.env.NODE_ENV === 'development') {
    for (const origin of DEVELOPMENT_PREVIEW_ORIGINS) origins.add(origin);
  }
  // These are existing approved application URL configuration fields. Additional
  // Cloud Preview origins must be explicitly configured; never infer trust from
  // Origin, Host, X-Original-Host, X-Forwarded-Host or a Manus domain suffix.
  const extra = process.env.UPLOAD_TRUSTED_ORIGINS ?? '';
  const additional = extra.length <= 10_000 ? extra.split(',').slice(0, 32).map((value) => value.trim()) : [];
  for (const value of [process.env.BASE_URL, process.env.VITE_OAUTH_REDIRECT_BASE_URL, ...additional]) {
    const origin = configuredOrigin(value);
    if (origin) origins.add(origin);
  }
  return origins;
}

/**
 * Browser POST/fetch sends its own origin, including inside the HTTPS Preview
 * iframe. Require one canonical serialized Origin, exactly in deployment config.
 * Upload authentication currently uses cookies only, so there is deliberately no
 * missing-Origin exception (including for an unverified Authorization header).
 */
export function hasTrustedUploadOrigin(req: Pick<Request, 'headers' | 'rawHeaders'>): boolean {
  const origin = req.headers.origin;
  if (typeof origin !== 'string' || origin.length > 300) return false;
  let count = 0;
  for (let index = 0; index < (req.rawHeaders?.length ?? 0); index += 2) {
    if (req.rawHeaders[index].toLowerCase() === 'origin') count += 1;
  }
  if (count > 1) return false;
  const parsed = configuredOrigin(origin);
  // In particular reject "null", empty/multi-origin values, a trailing slash,
  // userinfo and path-bearing values rather than treating them as an origin.
  return parsed === origin && trustedOrigins().has(origin);
}
