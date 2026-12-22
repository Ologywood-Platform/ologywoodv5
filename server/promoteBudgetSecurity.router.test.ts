import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TRPCError } from '@trpc/server';

const fixture = vi.hoisted(() => ({
  reserve: vi.fn(), acquire: vi.fn(), accountRelease: vi.fn(), globalRelease: vi.fn(),
  getEvent: vi.fn(), getArtist: vi.fn(), sequence: [] as string[],
}));
// Actual router, tRPC middleware, input schema and LLM wrapper. Only SQL admission
// transport and provider fetch are fixtures; no environment/credentials/providers.
vi.mock('./services/securityOperationBudget', () => ({
  reserveSecurityBudget: fixture.reserve, acquireSecurityLease: fixture.acquire,
}));
vi.mock('./db', () => ({ getEventById: fixture.getEvent, getArtistProfileById: fixture.getArtist }));
vi.mock('./_core/env', () => ({ ENV: { forgeApiUrl: 'https://provider.example.test', forgeApiKey: 'fixture-not-real', isProduction: false } }));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

import { promoteRouter } from './routers/promote';
const input = { type: 'profile' as const, name: 'Fixture artist', platform: 'instagram' as const };
const copy = { headline: 'Fixture', primaryCopy: 'See the show', hashtags: ['music'], callToAction: 'Learn more', targetingTips: { age: '18+', interests: ['music'], locations: 'Local' }, creativeDirection: 'Square', alternateVersions: ['Short', 'Alt'] };
const limited = () => new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Usage limit reached. Please retry in 30 seconds.' });
function caller(user: any = { id: 17, role: 'artist', emailVerified: true }) {
  return promoteRouter.createCaller({ user, req: { headers: {} }, res: {} } as any);
}
let fetchFixture: ReturnType<typeof vi.fn>;
beforeEach(() => {
  vi.resetAllMocks(); fixture.sequence = [];
  vi.stubEnv('BASE_URL', 'https://www.ologywood.com');
  fixture.reserve.mockImplementation(async value => { fixture.sequence.push(value.operation); });
  fixture.accountRelease.mockResolvedValue(undefined); fixture.globalRelease.mockResolvedValue(undefined);
  fixture.acquire.mockImplementation(async value => {
    fixture.sequence.push(`lease:${value.subjectId}`);
    return value.subjectId === 'global' ? fixture.globalRelease : fixture.accountRelease;
  });
  fetchFixture = vi.fn(async () => { fixture.sequence.push('provider'); return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(copy) } }] }), { status: 200 }); });
  vi.stubGlobal('fetch', fetchFixture);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('Promote ad-copy admission — actual route and wrapper, fixture transport only', () => {
  for (const [label, user, code] of [
    ['anonymous', null, 'UNAUTHORIZED'],
    ['wrong role', { id: 17, role: 'fan', emailVerified: true }, 'FORBIDDEN'],
    ['unverified artist', { id: 17, role: 'artist', emailVerified: false }, 'FORBIDDEN'],
    ['unverified admin', { id: 17, role: 'admin', emailVerified: false }, 'FORBIDDEN'],
    ['missing verification', { id: 17, role: 'artist' }, 'FORBIDDEN'],
  ] as const) {
    it(`denies ${label} before admission or provider`, async () => {
      await expect(caller(user).generateAdCopy(input)).rejects.toMatchObject({ code });
      expect(fixture.reserve).not.toHaveBeenCalled(); expect(fixture.acquire).not.toHaveBeenCalled(); expect(fetchFixture).not.toHaveBeenCalled();
    });
  }
  it('retains strict input validation and rejects attacker-supplied allowance or token cap', async () => {
    await expect(caller().generateAdCopy({ ...input, limit: 999, max_tokens: 9999 } as any)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(fixture.reserve).not.toHaveBeenCalled(); expect(fetchFixture).not.toHaveBeenCalled();
  });
  it('reserves cooldown, account/global worst-case token budgets and leases before bounded provider transport', async () => {
    expect(await caller().generateAdCopy(input)).toEqual(copy);
    expect(fixture.sequence).toEqual(['promote.ad.cooldown', 'promote.ad.account.tokens', 'promote.ad.global.tokens', 'lease:account:17', 'lease:global', 'provider']);
    expect(fixture.reserve).toHaveBeenNthCalledWith(1, { operation: 'promote.ad.cooldown', subjectId: 'account:17', limit: 1, windowSeconds: 30 });
    expect(fixture.reserve).toHaveBeenNthCalledWith(2, { operation: 'promote.ad.account.tokens', subjectId: 'account:17', units: 24_000, limit: 240_000, windowSeconds: 86400 });
    expect(fixture.reserve).toHaveBeenNthCalledWith(3, { operation: 'promote.ad.global.tokens', subjectId: 'global', units: 24_000, limit: 6_000_000, windowSeconds: 86400 });
    expect(fixture.acquire).toHaveBeenNthCalledWith(1, { operation: 'promote.ad.concurrent', subjectId: 'account:17', limit: 1, ttlSeconds: 120 });
    expect(fixture.acquire).toHaveBeenNthCalledWith(2, { operation: 'promote.ad.concurrent', subjectId: 'global', limit: 4, ttlSeconds: 120 });
    const init = fetchFixture.mock.calls[0][1] as RequestInit;
    const body = JSON.parse(init.body as string);
    expect(body.max_tokens).toBe(768); expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(body.messages).toHaveLength(2); expect(body.response_format.json_schema.strict).toBe(true);
    expect(fixture.accountRelease).toHaveBeenCalledOnce(); expect(fixture.globalRelease).toHaveBeenCalledOnce();
  });
  for (const failedCall of [1, 2, 3]) {
    it(`fails closed when budget ${failedCall} rejects, preserving the quota message`, async () => {
      let count = 0; fixture.reserve.mockImplementation(async () => { if (++count === failedCall) throw limited(); });
      await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', message: expect.stringContaining('30 seconds') });
      expect(fixture.acquire).not.toHaveBeenCalled(); expect(fetchFixture).not.toHaveBeenCalled();
    });
  }
  it('fails closed on schema/outage and does not invoke a provider', async () => {
    fixture.reserve.mockRejectedValue(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Usage protection is temporarily unavailable. Please try again later.' }));
    await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(fetchFixture).not.toHaveBeenCalled();
  });
  it('keeps the worst-case bounded Unicode prompt and capped output inside the reserved envelope', async () => {
    const details = { ...input, name: '漢'.repeat(255), description: '漢'.repeat(5000), genre: '漢'.repeat(100), location: '漢'.repeat(255), date: '漢'.repeat(100) };
    await caller().generateAdCopy(details);
    const request = JSON.parse(fetchFixture.mock.calls[0][1].body as string);
    // A conservative byte envelope, not an assertion of provider-specific pricing
    // or exact tokenizer behavior; there are no external tools or image inputs.
    expect(Buffer.byteLength(JSON.stringify(request.messages), 'utf8') + request.max_tokens + 128).toBeLessThan(24_000);
  });
  it('account concurrency denial prevents global acquisition and provider transport', async () => {
    fixture.acquire.mockRejectedValueOnce(limited());
    await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(fixture.acquire).toHaveBeenCalledOnce(); expect(fetchFixture).not.toHaveBeenCalled();
  });
  it('global concurrency denial releases the already acquired account lease', async () => {
    fixture.acquire.mockResolvedValueOnce(fixture.accountRelease).mockRejectedValueOnce(limited());
    await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(fixture.accountRelease).toHaveBeenCalledOnce(); expect(fixture.globalRelease).not.toHaveBeenCalled(); expect(fetchFixture).not.toHaveBeenCalled();
  });
  for (const [label, result] of [
    ['provider failure', () => new Response('private provider diagnostic', { status: 500 })],
    ['invalid JSON copy', () => new Response(JSON.stringify({ choices: [{ message: { content: 'bad' } }] }))],
    ['empty response', () => new Response(JSON.stringify({ choices: [] }))],
  ] as const) {
    it(`releases both leases after ${label} without leaking provider contents`, async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {});
      fetchFixture.mockResolvedValueOnce(result());
      await expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to generate ad copy. Please try again.' });
      expect(fixture.accountRelease).toHaveBeenCalledOnce(); expect(fixture.globalRelease).toHaveBeenCalledOnce(); expect(fetchFixture).toHaveBeenCalledOnce();
    });
  }
  it('cancels provider transport at the hard 45-second deadline before the 120-second leases expire', async () => {
    vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => {});
    // Node AbortSignal.timeout uses native timer internals; spy its construction and
    // drive a controller to assert propagation through the real wrapper fetch.
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockImplementation(milliseconds => { expect(milliseconds).toBe(45_000); setTimeout(() => controller.abort(), milliseconds); return controller.signal; });
    fetchFixture.mockImplementationOnce((_url: any, init: RequestInit) => new Promise((_resolve, reject) => { init.signal?.addEventListener('abort', () => reject(new Error('fixture abort'))); }));
    const operation = caller().generateAdCopy(input);
    const check = expect(operation).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    await vi.advanceTimersByTimeAsync(45_000); await check;
    expect(timeout).toHaveBeenCalledWith(45_000); expect(controller.signal.aborted).toBe(true);
    expect(fixture.accountRelease).toHaveBeenCalledOnce(); expect(fixture.globalRelease).toHaveBeenCalledOnce();
    vi.useRealTimers();
  });
  it('a failed lease cleanup does not trigger a second paid attempt or erase the successful output', async () => {
    fixture.accountRelease.mockRejectedValue(new Error('fixture release outage'));
    fixture.globalRelease.mockRejectedValue(new Error('fixture release outage'));
    expect(await caller().generateAdCopy(input)).toEqual(copy); expect(fetchFixture).toHaveBeenCalledOnce();
  });
  it('never starts a provider after delayed SQL lease acquisition has aged past the operation deadline', async () => {
    vi.useFakeTimers(); vi.spyOn(console, 'error').mockImplementation(() => {});
    const controller = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockImplementation(milliseconds => { setTimeout(() => controller.abort(), milliseconds); return controller.signal; });
    fixture.acquire.mockImplementationOnce(async () => { await new Promise(resolve => setTimeout(resolve, 130_000)); return fixture.accountRelease; });
    const check = expect(caller().generateAdCopy(input)).rejects.toMatchObject({ code: 'INTERNAL_SERVER_ERROR' });
    await vi.advanceTimersByTimeAsync(130_000); await check;
    expect(fixture.acquire).toHaveBeenCalledOnce(); expect(fetchFixture).not.toHaveBeenCalled(); expect(fixture.accountRelease).toHaveBeenCalledOnce();
  });
  it('keeps supplied event links private unless the caller owns the public uncancelled event', async () => {
    fixture.getEvent.mockResolvedValue({ id: 9, artistId: 11, isPublic: true });
    fixture.getArtist.mockResolvedValue({ id: 11, userId: 99 });
    await expect(caller().generateAdCopy({ ...input, type: 'event', eventId: 9 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(fixture.reserve).not.toHaveBeenCalled();
    fixture.getArtist.mockResolvedValue({ id: 11, userId: 17 });
    fixture.getEvent.mockResolvedValue({ id: 9, artistId: 11, isPublic: false });
    await expect(caller().generateAdCopy({ ...input, type: 'event', eventId: 9 })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(fetchFixture).not.toHaveBeenCalled();
    fixture.getEvent.mockResolvedValue({ id: 9, artistId: 11, isPublic: true, status: 'scheduled' });
    expect(await caller().generateAdCopy({ ...input, type: 'event', eventId: 9 })).toMatchObject({ callToAction: 'Get Tickets', callToActionUrl: 'https://www.ologywood.com/events/9' });
  });
});
