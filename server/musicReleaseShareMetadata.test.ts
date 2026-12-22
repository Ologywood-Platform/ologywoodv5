import express from 'express';
import request from 'supertest';
import sharp from 'sharp';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { publicFetchTransportFixture } from './testSupport/publicFetchFixture';

const mocks = vi.hoisted(() => {
  class Unavailable extends Error {
    constructor() {
      super('unavailable');
      this.name = 'PublicMusicReleaseUnavailableError';
    }
  }
  return {
    getPublicMusicSingle: vi.fn(),
    getPublicMusicReleaseOgImage: vi.fn(),
    resolve4: vi.fn(),
    resolve6: vi.fn(),
    Unavailable,
  };
});

vi.mock('node:dns/promises', () => ({ resolve4: mocks.resolve4, resolve6: mocks.resolve6 }));
vi.mock('./services/musicReleasePublicService', () => ({
  getPublicMusicSingle: mocks.getPublicMusicSingle,
  getPublicMusicReleaseOgImage: mocks.getPublicMusicReleaseOgImage,
  PublicMusicReleaseUnavailableError: mocks.Unavailable,
}));

import ogImageProxyRouter from './middleware/ogImageProxy';
import { seoRepository, seoRequest, htmlMeta } from './testSupport/seoPipeline';
import { musicReleasePrice } from '../shared/musicReleaseShare';
vi.mock('./db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));

const release = {
  id: 42,
  artistId: 8,
  artistName: 'A <Artist> & Co',
  artistUrl: '/artist/a-artist-co',
  title: 'Current <Title> & More',
  description: 'Description with <markup> & quotes "here".',
  genre: 'Soul',
  currency: 'usd',
  priceInCents: 299,
  allowPayWhatYouWant: true,
  coverArtUrl: 'https://signed.example.test/cover?token=private',
  hasPreview: true,
  durationSeconds: 211,
  fileFormat: 'MP3',
  publishedAt: new Date('2026-01-02T03:04:05.000Z'),
  totalSales: 9,
};

describe('public music single crawler metadata', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('BASE_URL', 'https://attacker.invalid'); });
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

  it('uses the numeric ID to canonicalize an old slug and escapes all public metadata', async () => {
    // Public DTO: covers are represented by the public proxy, not a signed storage URL.
    const publicRelease = { ...release, coverArtUrl: '/api/og-image/music/42' };
    const repo = seoRepository({ music: vi.fn().mockResolvedValue(publicRelease) });
    const res = await seoRequest('/music/old-stale-title-42', repo);
    expect(repo.music).toHaveBeenCalledWith(42);
    expect(res.status).toBe(200);
    expect(res.text).toContain('https://www.ologywood.com/music/current-title-more-42');
    expect(res.text).toContain('https://www.ologywood.com/api/og-image/music/42');
    expect(res.text).not.toContain('attacker.invalid');
    expect(res.text).toContain('Current &lt;Title&gt; &amp; More');
    expect(res.text).toContain('A &lt;Artist&gt; &amp; Co');
    const description = htmlMeta(res.text, 'og:description')!;
    expect(description).toContain('Description with &amp; quotes &quot;here&quot;.');
    const plainDescription = description.replace(/&quot;/g, '"').replace(/&amp;/g, '&');
    expect(plainDescription.length).toBeGreaterThanOrEqual(50);
    expect(plainDescription.length).toBeLessThanOrEqual(160);
    expect(description).not.toContain('&lt;markup&gt;');
    expect(res.text).not.toContain('<markup>');
    const recording = [...res.text.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map(match => JSON.parse(match[1])).find(data => data['@type'] === 'MusicRecording');
    expect(recording?.offers).toEqual(expect.objectContaining({ price: '2.99', priceCurrency: 'USD' }));
    expect(musicReleasePrice(release)).toBe('$2.99 or more');
    expect(res.text).toContain('$2.99 or more');
    expect(res.text).not.toContain('signed.example.test');
    expect(res.text).not.toMatch(/<audio\b/i);
    expect(res.text).not.toContain('audioFileKey');
    expect(res.text).not.toContain('previewFileKey');
  });

  it('serves generic 404 responses for malformed, missing, and private release identifiers', async () => {
    const repo = seoRepository();
    const malformed = await seoRequest('/music/0', repo);
    expect(malformed.status).toBe(404);
    expect(malformed.headers['x-robots-tag']).toContain('noindex');
    expect(repo.music).not.toHaveBeenCalled();
    const missing = await seoRequest('/music/no-longer-public-42', repo);
    expect(missing.status).toBe(404);
    expect(missing.text).toContain('Page not found');
    expect(missing.text).not.toContain('draft');
    expect(missing.text).not.toContain('rel="canonical"');
  });

  it('fails closed with 503 for a source outage but does not intercept non-GET/HEAD methods', async () => {
    const repo = seoRepository({ music: vi.fn().mockRejectedValue(new mocks.Unavailable()) });
    const outage = await seoRequest('/music/title-42', repo);
    expect(outage.status).toBe(503);
    expect(outage.headers['retry-after']).toBe('60');
    expect(outage.text).not.toContain('noindex');
    expect(outage.text).not.toContain('audioFileKey');
    vi.mocked(repo.music).mockClear();
    const post = await seoRequest('/music/title-42', repo, 'facebookexternalhit', 'POST');
    expect(post.text).toBe('normal app route');
    expect(repo.music).not.toHaveBeenCalled();
  });
});

describe('public music cover OG image privacy', () => {
  beforeEach(() => {
    mocks.resolve4.mockResolvedValue(['93.184.216.34']);
    mocks.resolve6.mockResolvedValue([]);
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('checks current publication eligibility before reading an existing image cache entry', async () => {
    const app = express();
    app.use('/api/og-image', ogImageProxyRouter);
    const id = 90991; // Test-local unique ID avoids the module-level cache of other cases.
    const sourceUrl = 'https://d111111.cloudfront.net/project/releases/covers/12/current-cover.webp';
    const png = await sharp({ create: { width: 20, height: 20, channels: 3, background: '#456' } }).png().toBuffer();
    const wire = publicFetchTransportFixture();
    wire.fixtures.set(sourceUrl, { chunks: [png],
      headers: { 'content-type': 'image/png', 'content-length': String(png.length) } });
    mocks.getPublicMusicReleaseOgImage.mockResolvedValueOnce({
      cacheIdentity: `music-${id}-releases/covers/12/current-cover.webp`,
      sourceUrl,
    });

    const first = await request(app).get(`/api/og-image/music/${id}`);
    expect(first.status).toBe(200);
    expect(first.headers['content-type']).toMatch(/^image\/jpeg/);
    expect(wire.calls.map(call => call.url.href)).toEqual([sourceUrl]);
    expect(wire.calls[0].options).toMatchObject({ rejectUnauthorized: true, agent: false });

    // Publication changes after the cache fill. A cache-first implementation
    // would leak the former cover here; the route must query the service first.
    mocks.getPublicMusicReleaseOgImage.mockResolvedValueOnce(null);
    const second = await request(app).get(`/api/og-image/music/${id}`);
    expect(second.status).toBe(404);
    expect(second.text).toBe('Not found');
    expect(mocks.getPublicMusicReleaseOgImage).toHaveBeenCalledTimes(2);
    expect(wire.calls).toHaveLength(1);
  });

  it('refuses a non-storage source even when a mocked source reaches the proxy', async () => {
    const app = express();
    app.use('/api/og-image', ogImageProxyRouter);
    mocks.getPublicMusicReleaseOgImage.mockResolvedValue({
      cacheIdentity: 'music-90992-untrusted',
      sourceUrl: 'https://attacker.invalid/cover.png',
    });

    const result = await request(app).get('/api/og-image/music/90992');
    expect(result.status).toBe(503);
    expect(result.text).toBe('Service unavailable');
  });
});
