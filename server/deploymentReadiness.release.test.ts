import express from 'express';
import request from 'supertest';
import Stripe from 'stripe';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installHttpsRedirect } from './middleware/httpsRedirect';
import { configureServer } from './middleware/serverConfig';
import { createRateLimiter } from './middleware/rateLimiter';
import { getRequestClientIp } from './utils/clientIp';
import { signupLimiter, loginLimiter } from './utils/rateLimiter';
import { fingerprint, risk } from './messaging/policy';
import { mockSql } from './messaging/testSupport';
import { secret } from './messaging/store';
import { getStripeApiKeyForWebhookMode, verifyStripeWebhookEvent } from './services/stripeWebhookMode';

// These tests run only in-process/loopback. No public debug route or live secret
// is needed to characterize the production middleware contract.
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('TRUST_PROXY', undefined);
  vi.stubEnv('REDIS_URL', undefined);
  vi.stubEnv('REDIS_HOST', undefined);
  vi.stubEnv('MESSAGING_MATCHING_KEYS', undefined);
  vi.stubEnv('MESSAGING_MATCHING_SECRET', 'fixture-matching-secret-at-least-32-characters');
  vi.stubEnv('JWT_SECRET', 'fixture-jwt-secret-not-production');
});
afterEach(() => vi.unstubAllEnvs());

let namespace = 61_000;
function limitedApp(trust?: string, userId?: number) {
  vi.stubEnv('TRUST_PROXY', trust);
  const app = express();
  installHttpsRedirect(app);
  if (userId) app.use((req, _res, next) => {
    (req as typeof req & { user: { id: number } }).user = { id: userId };
    next();
  });
  // A distinct window gives each case a distinct local limiter namespace.
  app.use(createRateLimiter({ windowMs: ++namespace, maxRequests: 1 }));
  app.get('/limited', (_req, res) => res.json({ ok: true }));
  return app;
}

describe('deployment ingress and client-IP boundary', () => {
  it('installs HTTPS handling before webhook, health and rate-limited routes', () => {
    const source = readFileSync(new URL('./_core/index.ts', import.meta.url), 'utf8');
    const installation = source.indexOf('installHttpsRedirect(app);');
    expect(installation).toBeGreaterThan(-1);
    for (const route of ["app.post('/api/stripe/webhook'", "app.get('/api/health'", "app.use('/api/trpc'"])
      expect(installation).toBeLessThan(source.indexOf(route));
    expect(source.indexOf("app.post('/api/stripe/webhook'")).toBeLessThan(source.indexOf('app.use(express.json('));
  });

  it.each([undefined, 'false', '1', 'TRUE'])('does not enable trust for %s', value => {
    expect(limitedApp(value).get('trust proxy')).toBe(false);
    const app = express();
    configureServer(app);
    expect(app.get('trust proxy')).toBe(false);
  });

  it('preserves the non-production opt-in as numeric one, not trust-all', () => {
    expect(limitedApp('true').get('trust proxy')).toBe(1);
    const app = express();
    configureServer(app);
    expect(app.get('trust proxy')).toBe(1);
  });

  it.each([undefined, 'false', 'true', '1', '2', 'TRUE'])('uses fixed production two-hop trust regardless of TRUST_PROXY=%s', value => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.stubEnv('TRUST_PROXY', value);
    for (const install of [installHttpsRedirect, configureServer]) {
      const app = express();
      install(app);
      expect(app.get('trust proxy')).toBe(2);
    }
  });

  it('does not let an untrusted caller reset its bucket by changing a forwarded prefix', async () => {
    const app = limitedApp();
    const first = await request(app).get('/limited').set('X-Forwarded-For', '198.51.100.10');
    const second = await request(app).get('/limited').set('X-Forwarded-For', '198.51.100.11');
    expect(first.status).toBe(200);
    expect(second.status).toBe(429);
  });

  it('uses the nearest untrusted address, not an injected leftmost prefix, with one-hop trust', async () => {
    const app = limitedApp('true');
    const first = await request(app).get('/limited').set('X-Forwarded-For', '198.51.100.10, 203.0.113.20');
    const sameClient = await request(app).get('/limited').set('X-Forwarded-For', '198.51.100.11, 203.0.113.20');
    const otherClient = await request(app).get('/limited').set('X-Forwarded-For', '198.51.100.11, 203.0.113.21');
    expect([first.status, sameClient.status, otherClient.status]).toEqual([200, 429, 200]);
  });

  it('preserves authenticated-user bucket precedence across changed IPs', async () => {
    const app = limitedApp('true', 907);
    const first = await request(app).get('/limited').set('X-Forwarded-For', '203.0.113.30');
    const second = await request(app).get('/limited').set('X-Forwarded-For', '203.0.113.31');
    expect([first.status, second.status]).toEqual([200, 429]);
  });

  it('wires auth IP limits to the same trusted resolver without changing email buckets', () => {
    const source = readFileSync(new URL('./routers/auth.ts', import.meta.url), 'utf8');
    expect(source).toContain('return getRequestClientIp(ctx.req);');
    expect(source).not.toContain("['x-forwarded-for']");
    expect(source).toContain('signupLimiter.checkAsync(`ip:${getClientIp(ctx)}`)');
    expect(source).toContain('loginLimiter.checkAsync(`ip:${getClientIp(ctx)}`)');
    expect(source).toContain('loginEmailLimiter.checkAsync(`email:${input.email.toLowerCase().trim()}`)');
  });

  it.each([
    ['signup', signupLimiter, 5],
    ['login', loginLimiter, 10],
  ] as const)('does not reset the actual %s limiter with spoofed prefixes', async (_name, limiter, maximum) => {
    const app = express();
    installHttpsRedirect(app);
    let key = '';
    app.get('/limited-auth', async (req, res) => {
      key = `ip:${getRequestClientIp(req)}`;
      const result = await limiter.checkAsync(key);
      res.status(result.allowed ? 200 : 429).json({ ok: result.allowed });
    });
    try {
      for (let attempt = 0; attempt <= maximum; attempt++) {
        const response = await request(app).get('/limited-auth')
          .set('X-Forwarded-For', `198.51.100.${attempt + 1}`);
        expect(response.status).toBe(attempt < maximum ? 200 : 429);
      }
    } finally {
      limiter.reset(key);
    }
  });

  it('uses production two-hop trust for HTTPS and the visitor IP without accepting an injected prefix', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const app = express();
    installHttpsRedirect(app);
    let observed: { secure: boolean; protocol: string; ip?: string; peer?: string } | undefined;
    app.get('/health', (req, res) => {
      observed = { secure: req.secure, protocol: req.protocol, ip: req.ip, peer: req.socket.remoteAddress };
      res.json({ ok: true });
    });
    const response = await request(app).get('/health').set('X-Forwarded-Proto', 'https').set('X-Forwarded-For', '192.0.2.99, 198.51.100.40, 203.0.113.70');
    expect(response.status).toBe(200);
    expect(app.get('trust proxy')).toBe(2);
    expect(observed?.secure).toBe(true);
    expect(observed?.protocol).toBe('https');
    expect(observed?.ip).not.toBe(observed?.peer);
    expect(observed?.ip).toBe('198.51.100.40');
    expect(observed?.ip).not.toBe('192.0.2.99');
    // Observations stay inside the test; no request metadata is returned.
    expect(response.body).toEqual({ ok: true });
  });
});

const signer = new Stripe('sk_test_fixture_deployment_signer');
const signing = {
  STRIPE_SECRET_KEY: 'sk_test_fixture_primary',
  STRIPE_TEST_SECRET_KEY: 'sk_test_fixture_test',
  STRIPE_LIVE_SECRET_KEY: 'sk_live_fixture_live',
  STRIPE_TEST_WEBHOOK_SECRET: 'whsec_fixture_test_new',
  STRIPE_LIVE_WEBHOOK_SECRET: 'whsec_fixture_live_new',
  STRIPE_WEBHOOK_SECRET: 'whsec_fixture_test_retired',
};
function body(live: boolean) {
  return JSON.stringify({ id: 'evt_fixture_deployment', object: 'event', livemode: live,
    type: 'fixture.deployment', data: { object: {} } });
}
function signature(payload: string, key: string, timestamp = Math.floor(Date.now() / 1000)) {
  return signer.webhooks.generateTestHeaderString({ payload, secret: key, timestamp });
}
function overlap(payload: string, oldKey: string, newKey: string) {
  const timestamp = Math.floor(Date.now() / 1000);
  return signature(payload, oldKey, timestamp) + ',' + signature(payload, newKey, timestamp).split(',').slice(1).join(',');
}

describe('mode-specific Stripe signing overlap, without provider calls', () => {
  it.each(['test', 'live'] as const)('accepts a valid old/new multi-signature delivery in %s mode with either active key', mode => {
    const payload = body(mode === 'live');
    const variable = mode === 'live' ? 'STRIPE_LIVE_WEBHOOK_SECRET' : 'STRIPE_TEST_WEBHOOK_SECRET';
    const newKey = signing[variable];
    const oldKey = `whsec_fixture_${mode}_old`;
    const header = overlap(payload, oldKey, newKey);
    expect(verifyStripeWebhookEvent(payload, header, signing).mode).toBe(mode);
    expect(verifyStripeWebhookEvent(payload, header, { ...signing, [variable]: oldKey }).mode).toBe(mode);
  });

  it('does not use legacy generic signing as undocumented same-mode overlap', () => {
    const payload = body(false);
    expect(() => verifyStripeWebhookEvent(payload, signature(payload, signing.STRIPE_WEBHOOK_SECRET), signing)).toThrow();
  });

  it('rejects mode-confused and same-secret cross-mode configurations', () => {
    const payload = body(true);
    expect(() => verifyStripeWebhookEvent(payload, signature(payload, signing.STRIPE_TEST_WEBHOOK_SECRET), signing)).toThrow();
    expect(() => verifyStripeWebhookEvent(payload, signature(payload, signing.STRIPE_LIVE_WEBHOOK_SECRET), {
      ...signing, STRIPE_TEST_WEBHOOK_SECRET: signing.STRIPE_LIVE_WEBHOOK_SECRET,
    })).toThrow('distinct across modes');
  });

  it('does not infer an API credential from a valid signing secret or cross modes for API retrieval', () => {
    const payload = body(true);
    const signingOnly = { STRIPE_LIVE_WEBHOOK_SECRET: signing.STRIPE_LIVE_WEBHOOK_SECRET };
    expect(verifyStripeWebhookEvent(payload, signature(payload, signing.STRIPE_LIVE_WEBHOOK_SECRET), signingOnly).mode).toBe('live');
    expect(() => getStripeApiKeyForWebhookMode('live', signingOnly)).toThrow('live-mode API key');
    expect(() => getStripeApiKeyForWebhookMode('test', { STRIPE_SECRET_KEY: signing.STRIPE_LIVE_SECRET_KEY })).toThrow('test-mode API key');
  });

  it('requires raw bytes and enforces the SDK replay tolerance during overlap', () => {
    const payload = body(false);
    const header = overlap(payload, 'whsec_fixture_old', signing.STRIPE_TEST_WEBHOOK_SECRET);
    expect(() => verifyStripeWebhookEvent(payload + ' ', header, signing)).toThrow();
    const stale = signature(payload, signing.STRIPE_TEST_WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 600);
    expect(() => verifyStripeWebhookEvent(payload, stale, signing)).toThrow();
  });
});

describe('messaging matching-key deployment contract', () => {
  const old = { generation: 'v1', secret: 'fixture-old-matching-key-at-least-32-characters' };
  const current = { generation: 'release_2026_12', secret: 'fixture-new-matching-key-at-least-32-characters' };

  it('writes with the first key and preserves old-generation comparison material explicitly', () => {
    vi.stubEnv('MESSAGING_MATCHING_KEYS', JSON.stringify([old]));
    const before = fingerprint('A fixture introduction retained for comparison');
    vi.stubEnv('MESSAGING_MATCHING_KEYS', JSON.stringify([current, old]));
    expect(fingerprint('A fixture introduction retained for comparison').keyGeneration).toBe(current.generation);
    expect(fingerprint('A fixture introduction retained for comparison', old)).toEqual(before);
    expect(fingerprint('A fixture introduction retained for comparison').fingerprint).not.toBe(before.fingerprint);
  });

  it('compares prior-generation requests during overlap; removing that generation loses repeat evidence', async () => {
    const introduction = 'We are organizing a fictional booking showcase and would like to discuss availability for an upcoming performance.';
    const previous = fingerprint(introduction, old);
    const { s } = mockSql(query => {
      if (query.includes('FROM users')) return [{ id: 1, email: 'fixture@example.test', emailVerified: 1, createdAt: new Date(0) }];
      if (query.includes('FROM messaging_actor_state')) return [{ verifiedObservedAt: 1, restrictedUntil: null, confirmedEnforcementAt: null }];
      if (query.includes('FROM messaging_mailboxes')) return [{ ownerUserId: 1 }];
      if (query.includes('SELECT recipientMailboxId,fingerprint')) return [2, 3].map(recipientMailboxId => ({
        recipientMailboxId, ...previous,
      }));
      return [];
    });
    vi.stubEnv('MESSAGING_MATCHING_KEYS', JSON.stringify([current, old]));
    const retained = await risk(s, 1, 1, 4, introduction);
    expect(retained.signals.exactRepeat).toBe(true);
    expect(retained.score).toBe(25);
    vi.stubEnv('MESSAGING_MATCHING_KEYS', JSON.stringify([current]));
    expect((await risk(s, 1, 1, 4, introduction)).signals.exactRepeat).toBe(false);
  });

  it.each([
    'not-json', '[]',
    JSON.stringify([{ generation: 'short', secret: 'too-short' }]),
    JSON.stringify([old, old]),
    JSON.stringify([{ ...old, generation: 'invalid generation' }]),
    JSON.stringify([old, current, { ...old, generation: 'third' }, { ...old, generation: 'fourth' }]),
  ])('fails closed for invalid matching keyring configuration case %#', value => {
    vi.stubEnv('MESSAGING_MATCHING_KEYS', value);
    expect(() => fingerprint('fixture')).toThrow('Messaging temporarily unavailable');
  });

  it('characterizes fallback and separation: a fingerprint keyring does not rotate cursor/seal secret', () => {
    vi.stubEnv('MESSAGING_MATCHING_SECRET', undefined);
    expect(secret()).toBe('fixture-jwt-secret-not-production');
    expect(fingerprint('fixture').keyGeneration).toBe('v1');
    vi.stubEnv('MESSAGING_MATCHING_KEYS', JSON.stringify([current, old]));
    expect(secret()).toBe('fixture-jwt-secret-not-production');
    vi.stubEnv('JWT_SECRET', undefined);
    expect(() => secret()).toThrow('Messaging temporarily unavailable');
  });
});
