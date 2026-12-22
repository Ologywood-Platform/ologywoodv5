import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Request as ExpressRequest } from 'express';
import { TRPCError } from '@trpc/server';
import { fetchRequestHandler } from '@trpc/server/adapters/fetch';
import superjson from 'superjson';

const boundary = vi.hoisted(() => ({ reserve: vi.fn(), acquire: vi.fn() }));
vi.mock('./services/securityOperationBudget', () => ({
  reserveSecurityBudget: boundary.reserve,
  acquireSecurityLease: boundary.acquire,
}));
vi.mock('./_core/env', () => ({
  ENV: { forgeApiKey: 'fixture-not-a-credential', forgeApiUrl: 'https://llm.fixture.invalid' },
}));
vi.mock('./_core/logger', () => ({ logger: { trpcCall: vi.fn(), trpcError: vi.fn() } }));

import { router } from './_core/trpc';
import type { TrpcContext } from './_core/context';
import { aiChatRouter, MY_OLOGY_GUIDANCE } from './routers/aiChat';
import { aiChatLimiter } from './utils/rateLimiter';

const root = router({ aiChat: aiChatRouter });
const paidQuestion = { message: 'Please explain the meaning of the Ologywood name' };
const counts = new Map<string, number>();
const ips = new Set<string>();
let active: number;
let released: number;
let transport: ReturnType<typeof vi.fn>;

// Real Express ip getter: no listening server and no HTTP/socket side effects.
function requestFixture(ip = '198.51.100.20', forwarded?: string, trust: false | number = false): ExpressRequest {
  ips.add(ip);
  const app = express();
  app.set('trust proxy', trust);
  const req = Object.create(app.request) as ExpressRequest;
  req.app = app;
  req.headers = forwarded ? { 'x-forwarded-for': forwarded } : {};
  Object.defineProperty(req, 'socket', { value: { remoteAddress: ip } });
  Object.defineProperty(req, 'connection', { value: { remoteAddress: ip } });
  ips.add(req.ip || ip);
  return req;
}
function context(req = requestFixture()): TrpcContext {
  return { req, res: {} as TrpcContext['res'], user: null };
}
function caller(req = requestFixture()) {
  return aiChatRouter.createCaller(context(req));
}
function completion(text = 'Fixture support answer') {
  return new Response(JSON.stringify({ choices: [{ message: { content: text } }] }), { status: 200 });
}
function quota() {
  return new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'Usage limit reached. Please retry in 60 seconds.' });
}

beforeEach(() => {
  counts.clear();
  active = 0;
  released = 0;
  boundary.reserve.mockReset().mockImplementation(async input => {
    const key = `${input.operation}:${input.subjectId}`;
    const next = (counts.get(key) || 0) + (input.units || 1);
    if (next > input.limit) throw quota();
    counts.set(key, next);
  });
  boundary.acquire.mockReset().mockImplementation(async input => {
    if (active >= input.limit) throw quota();
    active++;
    return async () => { active--; released++; };
  });
  transport = vi.fn().mockImplementation(async () => completion());
  vi.stubGlobal('fetch', transport);
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  for (const ip of ips) aiChatLimiter.reset(`ip:${ip}`);
  ips.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Issue 12 actual chatbot route admission', () => {
  it('uses real Express socket IP without trusting a spoofed forwarded prefix', async () => {
    for (let index = 0; index < 30; index++) {
      const req = requestFixture('198.51.100.20', `203.0.113.${index + 1}`);
      expect(req.ip).toBe('198.51.100.20');
      await caller(req).sendMessage(paidQuestion);
    }
    await expect(caller(requestFixture('198.51.100.20', '203.0.113.250')).sendMessage(paidQuestion))
      .rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', message: expect.stringContaining('seconds') });
    expect(transport).toHaveBeenCalledTimes(30);
    expect(boundary.reserve.mock.calls.filter(([input]) => input.operation === 'ai-chat-ip-minute')
      .every(([input]) => input.subjectId === 'ip:198.51.100.20')).toBe(true);
  });

  it('uses right-to-left Express proxy boundary rather than the arbitrary leftmost prefix', async () => {
    const req = requestFixture('192.0.2.10', '203.0.113.99, 198.51.100.30', 1);
    expect(req.ip).toBe('198.51.100.30');
    await caller(req).sendMessage(paidQuestion);
    expect(boundary.reserve).toHaveBeenCalledWith(expect.objectContaining({
      operation: 'ai-chat-ip-minute', subjectId: 'ip:198.51.100.30',
    }));
  });

  it('keeps canonical deterministic Help independent of all paid budgets and leases', async () => {
    boundary.acquire.mockRejectedValue(new TRPCError({ code: 'SERVICE_UNAVAILABLE' }));
    boundary.reserve.mockRejectedValue(new TRPCError({ code: 'SERVICE_UNAVAILABLE' }));
    expect(await caller().sendMessage({ message: 'Where is My Ology?' })).toEqual({ response: MY_OLOGY_GUIDANCE });
    expect(boundary.acquire).not.toHaveBeenCalled();
    expect(boundary.reserve).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('reserves all durable scopes before a bounded real helper invocation and releases the lease', async () => {
    expect(await caller().sendMessage(paidQuestion)).toEqual({ response: 'Fixture support answer' });
    expect(boundary.acquire).toHaveBeenCalledWith({ operation: 'ai-chat-global-concurrency', subjectId: 'global', limit: 4, ttlSeconds: 120 });
    expect(boundary.reserve.mock.calls.map(([input]) => input)).toEqual([
      { operation: 'ai-chat-global-day', subjectId: 'global', limit: 1000, windowSeconds: 86400 },
      { operation: 'ai-chat-global-minute', subjectId: 'global', limit: 100, windowSeconds: 60 },
      { operation: 'ai-chat-ip-minute', subjectId: 'ip:198.51.100.20', limit: 30, windowSeconds: 60 },
    ]);
    const init = transport.mock.calls[0][1];
    expect(JSON.parse(init.body).max_tokens).toBe(500);
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(boundary.reserve.mock.invocationCallOrder.at(-1)).toBeLessThan(transport.mock.invocationCallOrder[0]);
    expect(active).toBe(0);
    expect(released).toBe(1);
  });

  it('enforces the durable per-IP budget even if local limiter state is absent on every RPC', async () => {
    for (let index = 0; index < 30; index++) {
      aiChatLimiter.reset('ip:198.51.100.20');
      await caller().sendMessage(paidQuestion);
    }
    aiChatLimiter.reset('ip:198.51.100.20');
    await expect(caller().sendMessage(paidQuestion)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(transport).toHaveBeenCalledTimes(30);
    expect(boundary.acquire).toHaveBeenCalledTimes(31);
    expect(released).toBe(31);
  });

  it.each(['ai-chat-global-day', 'ai-chat-global-minute', 'ai-chat-ip-minute'])('does not invoke a provider after exhausted %s', async operation => {
    boundary.reserve.mockImplementation(async input => { if (input.operation === operation) throw quota(); });
    await expect(caller().sendMessage(paidQuestion)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS', message: expect.stringContaining('60 seconds') });
    expect(transport).not.toHaveBeenCalled();
    expect(active).toBe(0);
    expect(released).toBe(1);
  });

  it('fails closed on unprepared durable budget tables rather than returning a successful paid response', async () => {
    boundary.reserve.mockRejectedValue(new TRPCError({ code: 'SERVICE_UNAVAILABLE', message: 'Usage protection is temporarily unavailable.' }));
    await expect(caller().sendMessage(paidQuestion)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(transport).not.toHaveBeenCalled();
    expect(released).toBe(1);
  });

  it('fails closed when durable concurrency admission is unavailable', async () => {
    boundary.acquire.mockRejectedValue(new TRPCError({ code: 'SERVICE_UNAVAILABLE' }));
    await expect(caller().sendMessage(paidQuestion)).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
    expect(boundary.reserve).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('bounds overlapping provider work globally even for different visitor IPs', async () => {
    const finish: Array<() => void> = [];
    transport.mockImplementation(() => new Promise<Response>(resolve => finish.push(() => resolve(completion()))));
    const running = Array.from({ length: 4 }, (_, index) => caller(requestFixture(`198.51.100.${index + 1}`)).sendMessage(paidQuestion));
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(4));
    await expect(caller(requestFixture('198.51.100.99')).sendMessage(paidQuestion)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    expect(transport).toHaveBeenCalledTimes(4);
    finish.forEach(resolve => resolve());
    await Promise.all(running);
    expect(active).toBe(0);
    expect(released).toBe(4);
  });

  it('keeps global budgets shared when visitor IPs change', async () => {
    counts.set('ai-chat-global-day:global', 1000);
    for (const ip of ['198.51.100.1', '198.51.100.2']) {
      await expect(caller(requestFixture(ip)).sendMessage(paidQuestion)).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    }
    expect(transport).not.toHaveBeenCalled();
    expect(boundary.reserve).toHaveBeenCalledTimes(2);
    expect(released).toBe(2);
  });

  it('releases concurrency on provider failure and preserves the existing safe fallback', async () => {
    transport.mockRejectedValue(new Error('fixture-provider-secret-must-not-be-logged'));
    expect((await caller().sendMessage(paidQuestion)).response).toContain('Help Center');
    expect(released).toBe(1);
    expect(console.error).toHaveBeenCalledWith('[AIChat] LLM request failed');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('fixture-provider-secret');
  });

  it('passes a hard cancellable deadline shorter than lease TTL and releases on timeout', async () => {
    const controller = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
    transport.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('fixture timeout')), { once: true });
    }));
    const pending = caller().sendMessage(paidQuestion);
    await vi.waitFor(() => expect(transport).toHaveBeenCalledTimes(1));
    expect(timeout).toHaveBeenCalledWith(45_000);
    controller.abort();
    expect((await pending).response).toContain('Help Center');
    expect(released).toBe(1);
    expect(active).toBe(0);
  });

  it('bounds input before lease, budget or transport allocation', async () => {
    await expect(caller().sendMessage({ message: 'x'.repeat(2001) })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    expect(boundary.acquire).not.toHaveBeenCalled();
    expect(boundary.reserve).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
  });

  it('retains the returned text bound independently of the provider token allocation', async () => {
    transport.mockImplementation(async () => completion('x'.repeat(5000)));
    expect((await caller().sendMessage(paidQuestion)).response).toHaveLength(4000);
    expect(JSON.parse(transport.mock.calls[0][1].body).max_tokens).toBe(500);
  });

  it('retains the slot until expiry if release storage fails without exposing its details', async () => {
    boundary.acquire.mockResolvedValue(async () => { throw new Error('fixture-sql-details'); });
    expect((await caller().sendMessage(paidQuestion)).response).toBe('Fixture support answer');
    expect(console.error).toHaveBeenCalledWith('[AIChat] Usage lease release failed');
    expect(JSON.stringify(vi.mocked(console.error).mock.calls)).not.toContain('fixture-sql-details');
  });
});

async function batch(messages: Array<{ message: string }>) {
  const input = Object.fromEntries(messages.map((value, index) => [index, superjson.serialize(value)]));
  return fetchRequestHandler({
    endpoint: '/api/trpc',
    req: new Request(`http://localhost/api/trpc/${messages.map(() => 'aiChat.sendMessage').join(',')}?batch=1`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
    }),
    router: root,
    createContext: () => context(),
  });
}

describe('Issue 12 actual tRPC batch dispatch', () => {
  it('charges every noncanonical RPC in one HTTP batch, not just the envelope', async () => {
    const response = await batch([paidQuestion, paidQuestion, paidQuestion]);
    expect(response.status).toBe(200);
    const results = await response.json();
    expect(results).toHaveLength(3);
    expect(transport).toHaveBeenCalledTimes(3);
    expect(boundary.acquire).toHaveBeenCalledTimes(3);
    expect(boundary.reserve).toHaveBeenCalledTimes(9);
    expect(counts.get('ai-chat-global-day:global')).toBe(3);
    expect(released).toBe(3);
  });

  it('rejects the excess RPC inside a batch when the shared daily budget has one remaining', async () => {
    counts.set('ai-chat-global-day:global', 999);
    const response = await batch([paidQuestion, paidQuestion]);
    const results = await response.json();
    expect(results.filter((result: any) => result.error)).toHaveLength(1);
    expect(results.find((result: any) => result.error).error.json.data).toMatchObject({ code: 'TOO_MANY_REQUESTS', httpStatus: 429 });
    expect(transport).toHaveBeenCalledTimes(1);
    expect(released).toBe(2);
  });

  it('leaves canonical Help free in a mixed batch', async () => {
    const response = await batch([{ message: 'Where is My Ology?' }, paidQuestion]);
    expect(response.status).toBe(200);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(boundary.acquire).toHaveBeenCalledTimes(1);
    expect(boundary.reserve).toHaveBeenCalledTimes(3);
  });

  it('keeps the legacy 30-per-minute IP limit per RPC even for canonical-only batches', async () => {
    const response = await batch(Array.from({ length: 31 }, () => ({ message: 'Where is My Ology?' })));
    const results = await response.json();
    expect(results.filter((result: any) => result.error)).toHaveLength(1);
    expect(results.filter((result: any) => result.result)).toHaveLength(30);
    expect(transport).not.toHaveBeenCalled();
    expect(boundary.acquire).not.toHaveBeenCalled();
  });
});
