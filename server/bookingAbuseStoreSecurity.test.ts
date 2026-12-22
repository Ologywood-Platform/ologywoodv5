import { afterEach, describe, expect, it, vi } from 'vitest';

const redisFixture = vi.hoisted(() => ({
  entries: new Map<string, number[]>(), unavailable: false, clients: [] as any[], eval: vi.fn(),
}));
// Only the Redis transport is a fixture; the abuse module and RateLimiter run unchanged.
vi.mock('redis', () => ({
  createClient: () => {
    const client = {
      isReady: false, isOpen: false,
      on: vi.fn(), destroy: vi.fn(),
      async connect() {
        if (redisFixture.unavailable) throw new Error('fixture store unavailable');
        this.isReady = true; this.isOpen = true;
      },
      eval: redisFixture.eval,
    };
    redisFixture.clients.push(client);
    return client;
  },
}));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  redisFixture.entries.clear();
  redisFixture.clients.length = 0;
  redisFixture.unavailable = false;
});

async function instance() {
  vi.resetModules();
  return import('./utils/bookingRequestAbuse');
}
function stop(module: Awaited<ReturnType<typeof instance>>) {
  Object.values(module.bookingRequestLimiters).forEach(limiter => limiter.destroy());
}
const request = { userId: 101, artistId: 41, confirmationEmail: 'fixture@example.invalid', req: { ip: '192.0.2.1', socket: {} as any } };

describe('booking abuse shared-store contract and honest fallback', () => {
  it('uses stable namespaces so two module instances share the account cap with a fixture Redis transport', async () => {
    vi.stubEnv('REDIS_URL', 'redis://fixture.invalid:6379');
    redisFixture.eval.mockImplementation(async (_script, options) => {
      const [nowText, windowText, maxText] = options.arguments;
      const now = Number(nowText), window = Number(windowText), max = Number(maxText);
      const key = options.keys[0];
      const values = (redisFixture.entries.get(key) || []).filter(time => time > now - window);
      redisFixture.entries.set(key, values);
      if (values.length >= max) return [0, 0, values[0] + window - now];
      values.push(now);
      return [1, max - values.length, 0];
    });
    const a = await instance();
    const b = await instance();
    try {
      for (let i = 0; i < 5; i++) await (i % 2 ? a : b).enforceBookingRequestLimits(request);
      await expect(b.enforceBookingRequestLimits(request)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      expect(redisFixture.entries.get('ologywood:rate-limit:booking-client-account:account:101')).toHaveLength(5);
      expect(redisFixture.eval).toHaveBeenCalled();
      // Raw mailbox and IP are not persisted in new shared-store keys.
      expect([...redisFixture.entries.keys()].join(' ')).not.toMatch(/fixture@example|192\.0\.2\.1/);
    } finally { stop(a); stop(b); }
  });

  it('keeps local protection on failed Redis connection but does NOT claim cross-instance enforcement', async () => {
    vi.stubEnv('REDIS_URL', 'redis://fixture.invalid:6379');
    redisFixture.unavailable = true;
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const a = await instance();
    const b = await instance();
    try {
      for (let i = 0; i < 5; i++) await a.enforceBookingRequestLimits(request);
      await expect(a.enforceBookingRequestLimits(request)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
      // This existing RateLimiter behavior is a known infra limit, not a guarantee.
      await expect(b.enforceBookingRequestLimits(request)).resolves.toBeUndefined();
      expect(redisFixture.eval).not.toHaveBeenCalled();
      expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toMatch(/fixture@example|192\.0\.2\.1/);
    } finally { stop(a); stop(b); }
  });
});
