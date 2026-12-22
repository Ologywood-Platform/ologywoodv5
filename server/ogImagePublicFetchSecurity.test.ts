import express from 'express';
import request from 'supertest';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
const f = vi.hoisted(() => ({ resolve4: vi.fn(), resolve6: vi.fn(), getDb: vi.fn(), music: vi.fn(), row: {} as any }));
vi.mock('node:dns/promises', () => ({ resolve4: f.resolve4, resolve6: f.resolve6 }));
vi.mock('./db', () => ({ getDb: f.getDb }));
vi.mock('./services/sandboxPostSchemaService', () => ({ ensureSandboxPostSchema: vi.fn() }));
vi.mock('./services/musicReleasePublicService', () => ({
  getPublicMusicReleaseOgImage: f.music,
  PublicMusicReleaseUnavailableError: class extends Error {},
}));
import ogImageProxy from './middleware/ogImageProxy';
import { publicFetchTransportFixture } from './testSupport/publicFetchFixture';

const fallback = 'https://www.ologywood.com/manus-storage/ologywood-platform-og-2026-10-10_b5a657bf.png';
const imageUrl = 'https://images.example.test/photo.png';
let wire: ReturnType<typeof publicFetchTransportFixture>;
let id = 800_000;
let png: Buffer;
const app = express();
app.use('/api/og-image', ogImageProxy);
function useSource(url: string) {
  f.row = { profilePhotoUrl: url, imageUrls: [url], isActive: true, thumbnailUrl: url, mediaType: 'image', mediaUrl: url, artistName: 'Fixture Artist' };
}
function get(kind: string) { return request(app).get(`/api/og-image/${kind}/${++id}`); }
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('BASE_URL', 'https://www.ologywood.com');
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  f.resolve4.mockResolvedValue(['93.184.216.34']);
  f.resolve6.mockResolvedValue([]);
  const query: any = {};
  for (const method of ['select', 'from', 'where', 'innerJoin']) query[method] = () => query;
  query.limit = async () => [f.row];
  // The second sandbox-post lookup is a non-owner-membership check.
  let selects = 0;
  const db = { select: () => { selects++; query.limit = async () => selects > 1 ? [] : [f.row]; return query; } };
  f.getDb.mockResolvedValue(db);
  wire = publicFetchTransportFixture();
  // A failed default source yields the existing pixel, never a private fetch.
  wire.fixtures.set(fallback, { status: 404 });
  png = await sharp({ create: { width: 30, height: 30, channels: 3, background: '#456789' } }).png().toBuffer();
  wire.fixtures.set(imageUrl, { headers: { 'content-type': 'image/png' }, chunks: [png] });
  useSource(imageUrl);
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

const kinds = ['artist', 'venue', 'merch', 'portfolio-video', 'sandbox-post'];
describe('mounted OG routes enforce public destination and streamed limits', () => {
  it.each(kinds)('preserves public %s image conversion through the actual safe reader', async kind => {
    const response = await get(kind);
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/^image\/jpeg/);
    const metadata = await sharp(response.body).metadata();
    expect(metadata).toMatchObject({ width: 1200, height: 630, format: 'jpeg' });
    expect(wire.calls.map(call => call.url.href)).toEqual([imageUrl]);
    expect(wire.calls[0].options).toMatchObject({ rejectUnauthorized: true, agent: false });
  });

  it.each(kinds)('blocks private literal %s source before outbound connection', async kind => {
    useSource('http://[::1]/private.png');
    const response = await get(kind);
    expect(response.status).toBe(200);
    expect(wire.calls.map(call => call.url.href)).toEqual([fallback]);
  });

  it.each(kinds)('blocks private DNS %s source before outbound connection', async kind => {
    f.resolve6.mockImplementation(async (name: string) => name === 'images.example.test' ? ['fe80::1234'] : []);
    const response = await get(kind);
    expect(response.status).toBe(200);
    expect(wire.calls.map(call => call.url.href)).toEqual([fallback]);
  });

  it.each(kinds)('rejects %s redirects without contacting the redirect target', async kind => {
    wire.fixtures.set(imageUrl, { status: 302, headers: { location: 'http://169.254.169.254/private.png' } });
    const response = await get(kind);
    expect(response.status).toBe(200);
    expect(wire.calls.map(call => call.url.href)).toEqual([imageUrl, fallback]);
    expect(wire.calls[0].response.destroy).toHaveBeenCalled();
  });

  it.each(['https://user:secret@images.example.test/a.png', 'file:///tmp/a.png', '//private.example/a.png'])('does not request an invalid stored source: %s', async url => {
    useSource(url);
    await get('artist');
    expect(wire.calls.map(call => call.url.href)).toEqual([fallback]);
  });

  it('rejects an oversized chunked OG source without buffering the complete stream', async () => {
    wire.fixtures.set(imageUrl, { headers: { 'content-type': 'image/png' }, chunks: [Buffer.alloc(8 * 1024 * 1024), Buffer.alloc(8 * 1024 * 1024), Buffer.alloc(8 * 1024 * 1024)] });
    await get('artist');
    expect(wire.calls[0].response.destroy).toHaveBeenCalled();
    expect(wire.calls[0].request.destroy).toHaveBeenCalled();
    expect(wire.calls.map(call => call.url.href)).toEqual([imageUrl, fallback]);
  });

  it('rejects non-image content before conversion while retaining fallback behavior', async () => {
    wire.fixtures.set(imageUrl, { headers: { 'content-type': 'text/html' }, chunks: [Buffer.from('<html>not an image</html>')] });
    const response = await get('artist');
    expect(response.status).toBe(200);
    expect(wire.calls[0].response.destroy).toHaveBeenCalled();
  });

  it('accepts existing public generic-binary image URLs and resolves root-relative storage paths safely', async () => {
    const relative = '/manus-storage/fixture.webp';
    const resolved = `https://www.ologywood.com${relative}`;
    useSource(relative);
    wire.fixtures.set(resolved, { headers: { 'content-type': 'application/octet-stream' }, chunks: [png] });
    const response = await get('venue');
    expect(wire.calls.map(call => call.url.href), JSON.stringify(vi.mocked(console.error).mock.calls)).toEqual([resolved]);
    expect(await sharp(response.body).metadata()).toMatchObject({ width: 1200, height: 630 });
  });

  it('preserves music eligibility lookup before serving any cached cover', async () => {
    const musicSource = 'https://d111111.cloudfront.net/project/releases/covers/12/current-cover.webp';
    const musicId = ++id;
    f.music.mockResolvedValue({ cacheIdentity: `music-${musicId}-fixture`, sourceUrl: musicSource });
    wire.fixtures.set(musicSource, { headers: { 'content-type': 'image/png' }, chunks: [png] });
    const first = await request(app).get(`/api/og-image/music/${musicId}`);
    expect(first.status).toBe(200);
    expect(await sharp(first.body).metadata()).toMatchObject({ width: 1200, height: 630 });
    expect(wire.calls.map(call => call.url.href)).toEqual([musicSource]);
    f.music.mockResolvedValue(null);
    const second = await request(app).get(`/api/og-image/music/${musicId}`);
    expect(second.status).toBe(404);
    expect(f.music).toHaveBeenCalledTimes(2);
    expect(wire.calls).toHaveLength(1);
  });

  it('retains the music-specific source allowlist before the public-fetch helper', async () => {
    f.music.mockResolvedValue({ cacheIdentity: `music-${++id}-fixture`, sourceUrl: imageUrl });
    const response = await get('music');
    expect(response.status).toBe(503);
    expect(wire.calls).toHaveLength(0);
  });
});
