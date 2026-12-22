import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('./_core/env', () => ({ ENV: { forgeApiUrl: 'https://fixture-provider.invalid/', forgeApiKey: 'fixture-not-real' } }));
import { registerStorageProxy } from './_core/storageProxy';
import { BoundedStorageAssetCache, readBoundedStorageBody, StorageBodyLimitError } from './services/boundedStorageProxy';
const transport = vi.fn();
function app() { const app = express(); registerStorageProxy(app); return app; }
beforeEach(() => { vi.clearAllMocks(); vi.stubGlobal('fetch', transport); });
afterEach(() => vi.unstubAllGlobals());
function response(chunks: Uint8Array[], headers: Record<string, string> = {}) { return new Response(new ReadableStream({ start(controller) { for (const chunk of chunks) controller.enqueue(chunk); controller.close(); } }), { headers }); }

describe('actual storage proxy and bounded streaming cache', () => {
  it('rejects private sources before any presign or storage transport', async () => {
    expect((await request(app()).get('/manus-storage/media-uploads/private/7/a')).status).toBe(404); expect(transport).not.toHaveBeenCalled();
  });
  it('preserves supported public asset responses and caches a small entry', async () => {
    transport.mockResolvedValueOnce(Response.json({ url: 'https://fixture-storage.invalid/a' })).mockResolvedValueOnce(response([Buffer.from('asset')], { 'content-type': 'image/png' }));
    const first = await request(app()).get('/manus-storage/issue11-small.png');
    expect(first.status).toBe(200); expect(first.body).toEqual(Buffer.from('asset'));
    const next = await request(app()).get('/manus-storage/issue11-small.png'); expect(next.status).toBe(200); expect(transport).toHaveBeenCalledTimes(2);
    expect(transport.mock.calls[0][1]).toMatchObject({ signal: expect.any(AbortSignal), redirect: 'error' });
    expect(transport.mock.calls[1][1]).toMatchObject({ signal: expect.any(AbortSignal), redirect: 'error' });
  });
  it('rejects oversized declared files without reading their body', async () => {
    transport.mockResolvedValueOnce(Response.json({ url: 'https://fixture-storage.invalid/b' })).mockResolvedValueOnce(response([], { 'content-length': String(65 * 1024 * 1024) }));
    expect((await request(app()).get('/manus-storage/issue11-large')).status).toBe(413);
  });
  it('does not cache mutable fixed-key profile replacements', async () => {
    for (const value of ['first', 'second']) transport.mockResolvedValueOnce(Response.json({ url: 'https://fixture-storage.invalid/profile' })).mockResolvedValueOnce(response([Buffer.from(value)], { 'content-type': 'image/png' }));
    const first = await request(app()).get('/manus-storage/venue-profile-photos/41/current.webp?v=1');
    const second = await request(app()).get('/manus-storage/venue-profile-photos/41/current.webp?v=2');
    expect(first.headers['cache-control']).toBe('no-store'); expect(second.body).toEqual(Buffer.from('second')); expect(transport).toHaveBeenCalledTimes(4);
  });
  it('bounds actual streamed file bytes with a lying content length', async () => {
    transport.mockResolvedValueOnce(Response.json({ url: 'https://fixture-storage.invalid/c' })).mockResolvedValueOnce(response(Array.from({ length: 65 }, () => new Uint8Array(1024 * 1024)), { 'content-length': '1' }));
    expect((await request(app()).get('/manus-storage/issue11-lying')).status).toBe(413);
  });
  it('bounds presign JSON body too', async () => {
    transport.mockResolvedValueOnce(response([new Uint8Array(32769)]));
    expect((await request(app()).get('/manus-storage/issue11-presign-large')).status).toBe(413); expect(transport).toHaveBeenCalledTimes(1);
  });
  it('rejects a fifth in-flight proxy fetch without allocating or queueing another body', async () => {
    const waiting: Array<(response: Response) => void> = [];
    transport.mockImplementation(() => new Promise<Response>(resolve => { waiting.push(resolve); }));
    const mounted = app();
    const active = Array.from({ length: 4 }, (_, i) => request(mounted).get(`/manus-storage/issue11-concurrent-${i}`).then(value => value));
    await vi.waitFor(() => expect(waiting).toHaveLength(4));
    expect((await request(mounted).get('/manus-storage/issue11-concurrent-excess')).status).toBe(429);
    expect(transport).toHaveBeenCalledTimes(4);
    for (const resolve of waiting) resolve(new Response(null, { status: 503 }));
    expect((await Promise.all(active)).map(result => result.status)).toEqual([502,502,502,502]);
  });
  it('cancels a missing-length streamed response on actual overflow', async () => {
    const cancelled = vi.fn(); let index = 0;
    const stream = new ReadableStream({ pull(c) { c.enqueue(new Uint8Array(3)); if (++index === 10) c.close(); }, cancel: cancelled });
    await expect(readBoundedStorageBody(new Response(stream), 5, new AbortController().signal)).rejects.toBeInstanceOf(StorageBodyLimitError);
    expect(cancelled).toHaveBeenCalledTimes(1);
  });
  it('cancels stalled reads on the operation deadline', async () => {
    const cancelled = vi.fn(); const controller = new AbortController();
    const result = readBoundedStorageBody(new Response(new ReadableStream({ cancel: cancelled })), 5, controller.signal);
    controller.abort(); await expect(result).rejects.toThrow(); expect(cancelled).toHaveBeenCalledTimes(1);
  });
  it('enforces total bytes, LRU entry count and TTL eviction without timers', () => {
    let now = 0; const cache = new BoundedStorageAssetCache(2, 6, 10, () => now);
    cache.set('a', Buffer.alloc(2), 'x'); cache.set('b', Buffer.alloc(2), 'x'); cache.get('a'); cache.set('c', Buffer.alloc(2), 'x');
    expect(cache.get('b')).toBeUndefined(); expect(cache.stats).toEqual({ entries: 2, bytes: 4 });
    cache.set('d', Buffer.alloc(5), 'x'); expect(cache.stats).toEqual({ entries: 1, bytes: 5 });
    now = 11; expect(cache.get('d')).toBeUndefined(); expect(cache.stats).toEqual({ entries: 0, bytes: 0 });
  });
  it('rejects oversized cache objects and accounts replacement bytes', () => {
    const cache = new BoundedStorageAssetCache(2, 600000); cache.set('x', Buffer.alloc(2), 'x'); cache.set('x', Buffer.alloc(3), 'x');
    cache.set('large', Buffer.alloc(512000), 'x'); expect(cache.stats).toEqual({ entries: 1, bytes: 3 });
  });
});
