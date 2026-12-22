import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('./_core/env', () => ({ ENV: { forgeApiUrl: 'https://avatar-proxy-fixture.invalid/', forgeApiKey: 'fixture-not-a-live-key' } }));
import { registerStorageProxy } from './_core/storageProxy';

const transport = vi.fn();
beforeEach(() => { vi.resetAllMocks(); vi.stubGlobal('fetch', transport); });
afterEach(() => vi.unstubAllGlobals());

describe('avatar fixed-key replacement proxy integration', () => {
  it('returns new bytes with no-store for each replacement without altering the storage key', async () => {
    const app = express(); registerStorageProxy(app);
    for (const body of ['original-avatar', 'replacement-avatar']) {
      transport.mockResolvedValueOnce(Response.json({ url: 'https://avatar-storage-fixture.invalid/current' }));
      transport.mockResolvedValueOnce(new Response(Buffer.from(body), { headers: { 'content-type': 'image/webp' } }));
    }
    const first = await request(app).get('/manus-storage/avatar-profile-photos/41/current.webp?v=one');
    const next = await request(app).get('/manus-storage/avatar-profile-photos/41/current.webp?v=two');
    expect(first.status).toBe(200); expect(next.status).toBe(200);
    expect(first.headers['cache-control']).toBe('no-store'); expect(next.headers['cache-control']).toBe('no-store');
    expect(first.body).toEqual(Buffer.from('original-avatar')); expect(next.body).toEqual(Buffer.from('replacement-avatar'));
    expect(transport).toHaveBeenCalledTimes(4);
    expect(transport.mock.calls.filter((_, index) => index % 2 === 0).map(([url]) => new URL(url).searchParams.get('path')))
      .toEqual(['avatar-profile-photos/41/current.webp', 'avatar-profile-photos/41/current.webp']);
    for (const [, options] of transport.mock.calls) expect(options).toMatchObject({ signal: expect.any(AbortSignal), redirect: 'error' });
  });
});
