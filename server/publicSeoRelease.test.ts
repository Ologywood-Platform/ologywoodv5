import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import fs from 'node:fs';
import { resolvePublicSeo } from './services/publicSeo';
import type { PublicSeoRepository } from './services/publicSeoData';
import { composePublicSeoHtml, escapeSeoHtml } from './services/publicSeoHtml';
import { ogTagMiddleware } from './middleware/ogTags';
import { publicSeoAlias, sendPublicSeoPage } from './_core/vite';
import { SEO_HOME_KEYWORDS, SEO_HOME_DESCRIPTION, SEO_HOME_TITLE } from '../shared/seo';

vi.mock('./db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
const fixture = (): PublicSeoRepository => ({
  artists: vi.fn().mockResolvedValue([{ id: 11, userId: 21, artistName: 'Adonis', bio: 'Independent creator with a substantive biography and live performances.', genre: ['Soul'], location: 'New York' }]),
  venues: vi.fn().mockResolvedValue([]),
  artist: vi.fn().mockResolvedValue({ id: 11, userId: 21, artistName: 'Adonis', bio: 'Independent creator with a substantive biography and live performances.', genre: ['Soul'] }),
  venue: vi.fn().mockResolvedValue({ id: 7, organizationName: 'The Velvet Room Jazz Lounge', bio: 'A public venue profile with music, capacity and booking information.', isListed: true }),
  blog: vi.fn().mockResolvedValue({ id: 1, title: 'Creator guide', slug: 'creator-guide', excerpt: 'A practical guide to independent creative work and professional development.', content: 'Body-only detail with a substantive article.' }),
  blogs: vi.fn().mockResolvedValue({ posts: [], total: 20 }),
  merch: vi.fn().mockResolvedValue({ id: 18, title: 'Raven Tee', sellerName: 'Adonis', description: 'A creator-designed shirt, offered directly by the independent artist.', priceDisplay: '$25', imageUrls: [] }),
  music: vi.fn().mockResolvedValue({ id: 4, title: 'Independent song', artistName: 'Adonis', description: 'The story behind a new independent song and a direct-to-fan release.' }),
  event: vi.fn().mockResolvedValue({ id: 7, eventTitle: 'Jazz night', description: 'An evening of independent live music in a local entertainment venue.', eventDate: new Date('2027-01-02T00:00:00Z'), location: 'New York', isPublic: true }),
  video: vi.fn().mockResolvedValue({ id: 3, title: 'Live performance', artistName: 'Adonis', category: 'live_performance' }),
  live: vi.fn().mockResolvedValue({ id: 2, title: 'Songwriting workshop', description: 'Learn the creator’s songwriting process during an interactive workshop.' }),
});
const template = '<!doctype html><html lang="en"><head><!--app-head--><meta name="msvalidate.01" content="3712ED96E8FF4D71A07A4B977FAE05DB" /></head><body><div id="root"><!--app-html--></div><script type="module" src="/src/main.tsx"></script></body></html>';
const render = vi.fn().mockResolvedValue({ html: '<main><h1>Public content</h1><p>Body-only information not duplicated in the metadata.</p><a href="/artist/adonis">Adonis</a></main>', state: { queries: [] } });
function app(repo = fixture()) {
  const app = express();
  app.use(ogTagMiddleware());
  app.use(publicSeoAlias);
  app.use('*', (req, res) => sendPublicSeoPage(req, res, template, async () => render, url => resolvePublicSeo(url, repo)));
  return app;
}

describe('SEO release raw HTTP contract (offline fixtures)', () => {
  it.each(['Mozilla/5.0', 'Googlebot', 'bingbot'])('includes one homepage keyword tag in initial HTML for %s', async ua => {
    const res = await request(app()).get('/').set('User-Agent', ua);
    expect(res.status).toBe(200);
    expect(res.text.match(/<meta name="keywords"/g)).toHaveLength(1);
    expect(res.text).toContain(`<meta name="keywords" content="${SEO_HOME_KEYWORDS}"`);
    expect(res.text).toContain(`<title>${escapeSeoHtml(SEO_HOME_TITLE)}</title>`);
    expect(res.text).toContain(`name="description" content="${SEO_HOME_DESCRIPTION}"`);
    expect(res.text).toContain('href="https://www.ologywood.com/"');
  });
  it('preserves keywords in retryable source-error HTML without indexing private pages', async () => {
    const repo = fixture(); vi.mocked(repo.artists).mockRejectedValueOnce(new Error('Source unavailable'));
    const res = await request(app(repo)).get('/');
    expect(res.status).toBe(503); expect(res.headers['retry-after']).toBe('60');
    expect(res.text).toContain(`name="keywords" content="${SEO_HOME_KEYWORDS}"`);
    const privatePage = await request(app()).get('/messages');
    expect(privatePage.text).toContain('noindex, nofollow');
    expect(privatePage.text).not.toContain('name="keywords"');
  });
  it('escapes authored keyword text and omits blank/noindex keyword tags', () => {
    const head = { title: 'Creator page', description: SEO_HOME_DESCRIPTION, keywords: '\"><script>bad()</script>' };
    const html = composePublicSeoHtml(template, head);
    expect(html).toContain('name="keywords" content="&quot;&gt;&lt;script&gt;');
    expect(html).not.toContain('<script>bad()');
    expect(composePublicSeoHtml(template, { ...head, keywords: '   ' })).not.toContain('name="keywords"');
    expect(composePublicSeoHtml(template, { ...head, noindex: true })).not.toContain('name="keywords"');
  });
  it('serves the same substantive body, links and canonical to ordinary/search/social UAs', async () => {
    const server = app();
    const responses = await Promise.all(['Mozilla/5.0', 'Googlebot', 'bingbot', 'facebookexternalhit', 'Twitterbot'].map(ua => request(server).get('/artist/adonis').set('User-Agent', ua)));
    for (const res of responses) {
      expect(res.status).toBe(200);
      expect(res.text).toContain('Body-only information');
      expect(res.text).toContain('<a href="/artist/adonis">');
      expect(res.text).toContain('href="https://www.ologywood.com/artist/adonis"');
      expect(res.text.match(/<title>/g)).toHaveLength(1);
      expect(res.text.match(/rel="canonical"/g)).toHaveLength(1);
      expect(res.headers['cache-control']).toContain('private');
      expect(res.text).toContain('msvalidate.01');
    }
    expect(new Set(responses.map(res => res.text)).size).toBe(1);
  });
  it('renders root through the route pipeline and preserves organization/site data', async () => {
    const res = await request(app()).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Book Independent Artists');
    expect(res.text).toContain('schema.org');
    expect(res.text).toContain('Body-only information');
    expect(res.text).not.toContain('<!--app-');
  });
  it.each(['/this-route-does-not-exist', '/music/invalid', '/merch/invalid', '/guides/not-a-guide'])('returns a genuine 404 + noindex for %s', async path => {
    const res = await request(app()).get(path);
    expect(res.status).toBe(404);
    expect(res.headers['x-robots-tag']).toContain('noindex');
    expect(res.text).not.toContain('href="https://www.ologywood.com/"');
    expect(res.text).toContain('Page not found');
  });
  it('distinguishes actual misses from transient data failure', async () => {
    const repo = fixture();
    vi.mocked(repo.blog).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Database offline'));
    const server = app(repo);
    const missing = await request(server).get('/blog/missing');
    const outage = await request(server).get('/blog/working');
    expect(missing.status).toBe(404);
    expect(missing.text).toContain('noindex');
    expect(outage.status).toBe(503);
    expect(outage.headers['retry-after']).toBe('60');
    expect(outage.text).not.toContain('noindex');
    expect(outage.text).toContain('/src/main.tsx');
  });
  it.each(['/settings', '/admin/edu', '/events/42/edit', '/events/42/tickets', '/edu/verify', '/messages/thread/3', '/content-releases', '/ology-live/dashboard'])('does not read or prefetch private route %s', async path => {
    const repo = fixture();
    const res = await request(app(repo)).get(path);
    expect(res.status).toBe(200);
    expect(res.text).toContain('noindex, nofollow');
    expect(res.text).not.toContain('public-rq-state');
    for (const method of Object.values(repo)) expect(method).not.toHaveBeenCalled();
  });
  it('marks only the exact confirmed demo venue noindex, not random name heuristics', async () => {
    const repo = fixture();
    const result = await resolvePublicSeo('/venue/the-velvet-room-jazz-lounge', repo);
    expect(result.head.noindex).toBe(true);
    vi.mocked(repo.venue).mockResolvedValueOnce({ id: 12, organizationName: 'Testing New Sounds', bio: 'Real venue', isListed: true });
    expect((await resolvePublicSeo('/venue/testing-new-sounds', repo)).head.noindex).toBe(false);
  });
  it.each([
    ['/merch/raven-tee-18', '/merch/raven-tee-18', 'Raven Tee'],
    ['/music/independent-song-4', '/music/independent-song-4', 'Independent song'],
    ['/blog/creator-guide', '/blog/creator-guide', 'Creator guide'],
    ['/events/jazz-night', '/events/7', 'Jazz night'],
  ])('resolves detail metadata for %s without falling back to home', async (url, canonical, title) => {
    const result = await resolvePublicSeo(url, fixture());
    expect(result.status).toBe(200);
    expect(result.head.path).toBe(canonical);
    expect(result.head.title).toContain(title);
    expect(result.head.description.length).toBeLessThanOrEqual(160);
  });
  it('seeds the actual page and blog category under its exact query input', async () => {
    const repo = fixture();
    const result = await resolvePublicSeo('/blog?page=2&category=guide&utm_source=test', repo);
    expect(repo.blogs).toHaveBeenCalledWith(9, 9, 'guide');
    expect(result.head.path).toBe('/blog?page=2');
    expect(result.seeds[0].input).toEqual({ limit: 9, offset: 9, category: 'guide' });
  });
  it('serves a working metadata-rich client fallback if React render fails', async () => {
    const server = express();
    server.use('*', (req, res) => sendPublicSeoPage(req, res, template, async () => async () => { throw new Error('SSR component failure'); }, url => resolvePublicSeo(url, fixture())));
    const res = await request(server).get('/artist/adonis');
    expect(res.status).toBe(200);
    expect(res.text).toContain('Book on Ologywood');
    expect(res.text).toContain('/src/main.tsx');
    expect(res.text).not.toContain('public-rq-state');
  });
  it.each([['/home?utm=x', '/?utm=x'], ['/index.html', '/'], ['/privacy', '/privacy-policy'], ['/terms', '/terms-of-service'], ['/venues/7?utm=x', '/venue/7?utm=x']])('permanently consolidates alias %s', async (from, to) => {
    const res = await request(app()).get(from);
    expect(res.status).toBe(301);
    expect(res.headers.location).toBe(to);
  });
});

describe('safe public HTML composition and GET source guardrails', () => {
  it('escapes head/state and preserves replacement-pattern text', () => {
    const composed = composePublicSeoHtml(template, { title: '</title><script>alert(1)</script> $$', description: 'A detailed independent creator description containing $& and other special text.', path: '/blog/example', jsonLd: { text: '</script><script>bad</script>' } }, '<main>$$50 $&amp;</main>', { queries: [{ text: '</script><script>bad</script> $`' }] });
    expect(composed).toContain('&lt;/title&gt;');
    expect(composed).toContain('<main>$$50 $&amp;</main>');
    expect(composed).not.toContain('</script><script>bad');
    expect(composed).toContain('\\u003c/script>');
  });
  it('has no schema-ensure/mutation/auth caller in the public data layer', () => {
    const source = fs.readFileSync(new URL('./services/publicSeoData.ts', import.meta.url), 'utf8');
    expect(source).not.toMatch(/await\s+ensure\w+\(/);
    expect(source).not.toMatch(/\.insert\(|\.update\(|\.delete\(|\.mutation\(|createCaller\(/);
    expect(source).not.toContain('emailVerificationToken');
    expect(source).not.toContain('platformLink:');
  });
});

describe('substantive SSR acceptance does not depend on page wrapper tags', () => {
  it.each([
    '<div><h1>Public creator</h1><p>Substantive creator biography.</p><a href="/browse">Browse</a></div>',
    '<main><h1>Public homepage</h1><div data-testid="home-page-skeleton" hidden></div><p>Completed homepage content.</p></main>',
  ])('retains valid H1 content and public state', async html => {
    const server = express();
    server.use('*', (req, res) => sendPublicSeoPage(req, res, template, async () => async () => ({ html, state: { queries: [] } }), url => resolvePublicSeo(url, fixture())));
    const result = await request(server).get('/artist/adonis');
    expect(result.status).toBe(200); expect(result.text).toContain(html); expect(result.text).toContain('public-rq-state');
  });
  it('does not mark a header-and-spinner-only render as substantive SSR', async () => {
    const server = express();
    server.use('*', (req, res) => sendPublicSeoPage(req, res, template, async () => async () => ({ html: '<header>OlogyWood</header><div>Loading…</div>', state: { queries: [] } }), url => resolvePublicSeo(url, fixture())));
    const result = await request(server).get('/artist/adonis');
    expect(result.status).toBe(200); expect(result.text).not.toContain('public-rq-state'); expect(result.text).toContain('/src/main.tsx');
  });
});
