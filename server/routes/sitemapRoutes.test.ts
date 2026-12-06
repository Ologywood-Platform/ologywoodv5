import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { getTableName as tableName } from 'drizzle-orm';
const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('../db', () => ({ getDb: mocks.getDb }));
import { PUBLIC_STATIC_PAGES, createSitemapRouter, artistSitemapPath, venueSitemapPath, eventSitemapPath, merchSitemapPath } from './sitemapRoutes';
import { SEO_ORIGIN } from '../../shared/seo';
import { PROFESSIONAL_GUIDES } from '../../shared/professionalGuides';

const storedDate = new Date('2026-11-01T12:00:00Z');
const fixtureRows: Record<string, any[]> = {
  artist_team_members: [{ userId: 99 }],
  artist_profiles: [
    { userId: 42, artistName: 'Fixture Creator', updatedAt: storedDate },
    { userId: 43, artistName: 'Test Kitchen Artist', updatedAt: null },
    { userId: 99, artistName: 'Private Collaborator', updatedAt: storedDate },
    { userId: 98, artistName: 'Fixture Team Member', updatedAt: storedDate },
    { userId: 42, artistName: 'Fixture Creator', updatedAt: new Date('2026-10-01') },
  ],
  venue_profiles: [
    { organizationName: 'Fixture Venue', updatedAt: storedDate },
    { organizationName: 'The Velvet Room Jazz Lounge', updatedAt: storedDate },
    { organizationName: 'Test Kitchen Venue', updatedAt: storedDate },
  ],
  events: [{ id: 7, updatedAt: storedDate }],
  blog_posts: [{ slug: 'fixture-post', updatedAt: null, publishedAt: storedDate }],
  merch_items: [{ id: 18, title: 'Fixture Book', updatedAt: storedDate }],
  ology_live_experiences: [{ id: 5, updatedAt: storedDate }],
  artist_releases: [
    { id: 4, title: 'Fixture Song', artistName: 'Fixture Creator', artistUserId: 42, updatedAt: storedDate },
    { id: 6, title: 'Private Collaborator Song', artistName: 'Private Collaborator', artistUserId: 99, updatedAt: storedDate },
  ],
  video_portfolio: [{ id: 3, title: 'Fixture Video', updatedAt: storedDate }],
};

type Query = { table: string; where?: { sql: string; params: unknown[] }; joins: string[] };
function fixtureDb({ failTable, rows = fixtureRows }: { failTable?: string; rows?: Record<string, any[]> } = {}) {
  const queries: Query[] = [];
  const database = { select: vi.fn(() => {
    let query: Query;
    const chain: any = {
      from: (table: any) => { query = { table: tableName(table), joins: [] }; queries.push(query); return chain; },
      innerJoin: (table: any) => { query.joins.push(tableName(table)); return chain; },
      where: (condition: any) => { query.where = new MySqlDialect().sqlToQuery(condition); return chain; },
      orderBy: () => chain,
      limit: () => chain,
      then: (ok: any, fail: any) => (query.table === failTable ? Promise.reject(new Error('fixture source unavailable')) : Promise.resolve(rows[query.table] || [])).then(ok, fail),
    };
    return chain;
  }) };
  return { database, queries };
}
function newApp() { const app = express(); app.use('/', createSitemapRouter()); return app; }
function locs(xml: string) { return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]); }
function robotsAllowed(text: string, path: string): boolean {
  // Evaluate longest matching rule (Allow wins a tie), including * and end anchors.
  const rules = text.split('\n').flatMap(line => {
    const match = line.match(/^(Allow|Disallow):\s*(.+)$/);
    if (!match) return [];
    const pattern = match[2];
    const regex = '^' + pattern.split('*').map(part => part.replace(/[.+?^{}()|[\]\\]/g, '\\$&')).join('.*');
    return new RegExp(regex).test(path) ? [{ allowed: match[1] === 'Allow', length: pattern.replace(/[$*]/g, '').length }] : [];
  });
  rules.sort((a, b) => b.length - a.length || Number(b.allowed) - Number(a.allowed));
  return rules[0]?.allowed ?? true;
}

let app: express.Application;
beforeEach(() => { app = newApp(); mocks.getDb.mockResolvedValue(fixtureDb().database); vi.spyOn(console, 'error').mockImplementation(() => undefined); });
afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

describe('Complete sitemap from controlled fixtures', () => {
  it('returns valid XML, unique public URLs, and the fixed approved origin', async () => {
    const response = await request(app).get('/sitemap.xml').set('Host', 'attacker.example').set('Origin', 'https://attacker.example');
    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toContain('application/xml');
    expect(response.text).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(response.text).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    const urls = locs(response.text);
    expect(new Set(urls).size).toBe(urls.length);
    expect(urls.every(url => url.startsWith(SEO_ORIGIN + '/'))).toBe(true);
    expect(response.text).not.toContain('attacker.example');
    expect(response.headers['x-sitemap-cache']).toBe('fresh');
  });
  it('retains public static inventory, profiles, event IDs and commerce paths', async () => {
    const { text } = await request(app).get('/sitemap.xml');
    const urls = locs(text);
    for (const page of PUBLIC_STATIC_PAGES) expect(urls).toContain(SEO_ORIGIN + page.url);
    for (const path of ['/artist/fixture-creator', '/venue/fixture-venue', '/events/7', '/blog/fixture-post', '/merch/fixture-book-18', '/ology-live/5', '/music/fixture-song-4', '/portfolio-video/fixture-video-3']) expect(urls).toContain(SEO_ORIGIN + path);
    expect(artistSitemapPath('Fixture Creator')).toBe('/artist/fixture-creator');
    expect(venueSitemapPath('Fixture Venue')).toBe('/venue/fixture-venue');
    expect(eventSitemapPath(7)).toBe('/events/7');
    expect(merchSitemapPath('Fixture Book', 18)).toBe('/merch/fixture-book-18');
  });
  it('preserves true stored lastmod and never fabricates static modification times', async () => {
    const { text } = await request(app).get('/sitemap.xml');
    expect(text).toContain(`<loc>${SEO_ORIGIN}/artist/fixture-creator</loc>\n    <lastmod>2026-11-01T12:00:00.000Z</lastmod>`);
    expect(text).toContain(`<loc>${SEO_ORIGIN}/blog/fixture-post</loc>\n    <lastmod>2026-11-01T12:00:00.000Z</lastmod>`);
    expect(text).toContain(`<loc>${SEO_ORIGIN}/</loc>\n    <changefreq>`);
    expect(text).toContain(`<loc>${SEO_ORIGIN}/artist/test-kitchen-artist</loc>\n    <changefreq>`);
  });
  it('excludes confirmed demo and team accounts but never guesses test names', async () => {
    const urls = locs((await request(app).get('/sitemap.xml')).text);
    expect(urls).not.toContain(SEO_ORIGIN + '/venue/the-velvet-room-jazz-lounge');
    expect(urls).not.toContain(SEO_ORIGIN + '/artist/private-collaborator');
    expect(urls).not.toContain(SEO_ORIGIN + '/artist/fixture-team-member');
    expect(urls).not.toContain(SEO_ORIGIN + '/music/private-collaborator-song-6');
    expect(urls).toContain(SEO_ORIGIN + '/artist/test-kitchen-artist');
    expect(urls).toContain(SEO_ORIGIN + '/venue/test-kitchen-venue');
  });
  it('includes standalone editorial guides at their stable path and reviewed date', async () => {
    const { text } = await request(app).get('/sitemap.xml');
    expect(PROFESSIONAL_GUIDES.length).toBeGreaterThan(0);
    for (const guide of PROFESSIONAL_GUIDES) {
      expect(text).toContain(`<loc>${SEO_ORIGIN}/guides/${guide.slug}</loc>`);
      expect(text).toContain(`<lastmod>${new Date(guide.reviewedAt).toISOString()}</lastmod>`);
    }
  });
  it('keeps source publication and visibility conditions aligned with public reads', async () => {
    const fixture = fixtureDb(); mocks.getDb.mockResolvedValue(fixture.database);
    await request(app).get('/sitemap.xml');
    const byTable = (name: string) => fixture.queries.find(query => query.table === name)!;
    expect(byTable('venue_profiles').where?.params).toContain(true);
    expect(byTable('events').where?.params).toEqual([true, 'cancelled']);
    expect(byTable('blog_posts').where?.params).toEqual(['published']);
    expect(byTable('merch_items').where?.params).toEqual([true]);
    expect(byTable('ology_live_experiences').where?.params).toEqual([true]);
    expect(byTable('artist_releases').where?.params).toEqual(['published', 'artist', 'admin']);
    expect(byTable('artist_releases').joins).toEqual(['artist_profiles', 'users']);
    expect(byTable('video_portfolio').where?.params).toEqual(['active']);
    expect(byTable('video_portfolio').joins).toEqual(['artist_profiles']);
    expect(byTable('artist_team_members').where?.params).toEqual(['owner']);
  });
  it('does not expose private account tools in sitemap inventory', async () => {
    const urls = locs((await request(app).get('/sitemap.xml')).text);
    for (const path of ['/admin', '/dashboard', '/settings', '/workspace', '/my-purchases', '/fan-club', '/edu/verify', '/events/7/edit']) expect(urls).not.toContain(SEO_ORIGIN + path);
  });
  it('escapes XML in public slug content', async () => {
    mocks.getDb.mockResolvedValue(fixtureDb({ rows: { ...fixtureRows, blog_posts: [{ slug: 'fixture&post', publishedAt: storedDate }] } }).database);
    const { text } = await request(app).get('/sitemap.xml');
    expect(text).toContain('/blog/fixture&amp;post</loc>');
  });
});

describe('Outage-safe sitemap responses', () => {
  it('returns 503 and Retry-After on an initial database outage, not a cacheable static-only success', async () => {
    mocks.getDb.mockResolvedValue(null);
    const response = await request(app).get('/sitemap.xml');
    expect(response.status).toBe(503);
    expect(response.headers['retry-after']).toBe('300');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.text).not.toContain('<urlset');
  });
  it.each(['artist_team_members', 'artist_profiles', 'venue_profiles', 'events', 'blog_posts', 'merch_items', 'ology_live_experiences', 'artist_releases', 'video_portfolio'])('does not silently publish a partial sitemap when %s fails', async failTable => {
    mocks.getDb.mockResolvedValue(fixtureDb({ failTable }).database);
    expect((await request(app).get('/sitemap.xml')).status).toBe(503);
  });
  it('serves a last-known-good complete snapshot during a later source failure', async () => {
    const good = await request(app).get('/sitemap.xml');
    mocks.getDb.mockResolvedValue(fixtureDb({ failTable: 'artist_releases' }).database);
    const stale = await request(app).get('/sitemap.xml');
    expect(stale.status).toBe(200);
    expect(stale.text).toBe(good.text);
    expect(stale.headers['x-sitemap-cache']).toBe('stale');
    expect(stale.headers['cache-control']).toBe('no-store');
    expect(stale.headers.warning).toContain('110');
    mocks.getDb.mockResolvedValue(fixtureDb().database);
    expect((await request(app).get('/sitemap.xml')).headers['x-sitemap-cache']).toBe('fresh');
  });
  it('expires an outage snapshot after 24 hours rather than serving indefinitely stale inventory', async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(new Date('2026-12-01').getTime());
    expect((await request(app).get('/sitemap.xml')).status).toBe(200);
    now.mockReturnValue(new Date('2026-12-03').getTime());
    mocks.getDb.mockResolvedValue(null);
    expect((await request(app).get('/sitemap.xml')).status).toBe(503);
  });
  it('fails safely at a bounded query cap instead of advertising a truncated complete inventory', async () => {
    const events = Array.from({ length: 10000 }, (_, i) => ({ id: i + 1, updatedAt: storedDate }));
    mocks.getDb.mockResolvedValue(fixtureDb({ rows: { ...fixtureRows, events } }).database);
    expect((await request(app).get('/sitemap.xml')).status).toBe(503);
  });
});

describe('Robots longest-prefix semantics', () => {
  it('allows public fan-club discovery without opening private fan-club management', async () => {
    const { text } = await request(app).get('/robots.txt');
    expect(robotsAllowed(text, '/fan-club-discovery')).toBe(true);
    expect(robotsAllowed(text, '/fan-club')).toBe(false);
    expect(robotsAllowed(text, '/fan-club/settings')).toBe(false);
    expect(text).not.toContain('Disallow: /fan-club\n');
  });
  it('preserves private tool, nested event and API blocking without a broad API allowance', async () => {
    const { text } = await request(app).get('/robots.txt');
    for (const path of ['/admin', '/admin/blog', '/dashboard', '/settings', '/workspace', '/edu/verify', '/events/7/edit', '/events/7/tickets', '/events/7/check-in', '/ology-live/dashboard', '/api/trpc/artist.search', '/api/private', '/trpc/example', '/auth/session']) expect(robotsAllowed(text, path), path).toBe(false);
    expect(text).toContain('Disallow: /api/');
    expect(text).not.toMatch(/^Allow: \/api\/$/m);
    expect(robotsAllowed(text, '/api/og-image/artist/1')).toBe(true);
  });
  it('allows public details, guides and merchandise while retaining private /merch management', async () => {
    const { text, headers } = await request(app).get('/robots.txt').set('Host', 'attacker.example');
    for (const path of ['/browse', '/artist/fixture', '/venue/fixture', '/events/7', '/music/fixture-song-4', '/portfolio-video/fixture-3', '/merch/fixture-book-18', '/guides/music-rights']) expect(robotsAllowed(text, path), path).toBe(true);
    expect(robotsAllowed(text, '/merch')).toBe(false);
    expect(text).toContain(`Sitemap: ${SEO_ORIGIN}/sitemap.xml`);
    expect(text).not.toContain('attacker.example');
    expect(headers['content-type']).toContain('text/plain');
  });
});
