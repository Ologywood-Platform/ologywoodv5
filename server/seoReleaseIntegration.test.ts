import { describe, expect, it, vi } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import { merchItemPath } from '../shared/merchShare';
import { merchUrl } from '../client/src/lib/slugify';
import { merchSitemapPath } from './routes/sitemapRoutes';
import { resolvePublicSeo } from './services/publicSeo';
import { publicSeoHeadTags } from './services/publicSeoHtml';
import { createPublicSeoRepository, type PublicSeoRepository } from './services/publicSeoData';
import { getDb } from './db';
vi.mock('./db', () => ({ getDb: vi.fn() }));

function repo(): PublicSeoRepository {
  return {
    artists: vi.fn(async () => []), venues: vi.fn(async () => []), artist: vi.fn(async () => ({ id: 11, artistName: 'Adonis', profilePhotoUrl: 'https://example.com/photo.webp' })),
    venue: vi.fn(async () => ({ id: 7, organizationName: 'Public Venue', isListed: true, profilePhotoUrl: 'https://example.com/venue.webp' })),
    blog: vi.fn(async () => null), blogs: vi.fn(async () => ({ posts: [], total: 0 })),
    merch: vi.fn(async () => ({ id: 18, title: 'Creator Tee', sellerName: 'Adonis', sellingMethod: 'ologywood', priceInCents: 2500, description: 'An original creator-designed shirt, sold directly on OlogyWood.', imageUrls: ['https://example.com/tee.webp'] })),
    music: vi.fn(async () => null), event: vi.fn(async () => ({ id: 7, eventTitle: 'Jazz Night', isPublic: true, status: 'cancelled' })),
    video: vi.fn(async () => ({ id: 3, title: 'Live Music', artistName: 'Adonis', thumbnailUrl: 'https://example.com/video.webp' })),
    live: vi.fn(async () => null), sandbox: vi.fn(async () => ({ id: 9, content: 'A substantive current creator update for fans and collaborators.', mediaType: 'image', mediaUrl: 'https://example.com/post.webp' })),
  };
}

describe('integrated SEO release preservation', () => {
  it('uses the same80-character product canonical in cards, resolver and sitemap', async () => {
    const title = 'Independent Creator Merchandise Collection ' + 'artwork '.repeat(12);
    const r = repo(); vi.mocked(r.merch).mockResolvedValueOnce({ id: 18, title, sellerName: 'Adonis' });
    const result = await resolvePublicSeo('/merch/old-short-alias-18', r);
    expect(merchItemPath(title, 18)).toBe(merchUrl(title, 18));
    expect(merchSitemapPath(title, 18)).toBe(result.head.path);
    expect(result.head.path!.split('/').pop()!.slice(0, -3)).toHaveLength(80);
  });
  it.each([
    ['/artist/adonis', '/api/og-image/artist/11', 'Adonis artist profile'],
    ['/venue/public-venue', '/api/og-image/venue/7', 'Public Venue venue profile'],
    ['/merch/creator-tee-18', '/api/og-image/merch/18', 'Creator Tee from Adonis'],
    ['/portfolio-video/live-music-3', '/api/og-image/portfolio-video/3', 'Thumbnail for Live Music'],
    ['/artist/adonis/sandbox', '/api/og-image/sandbox-post/9', 'Current Sandbox Post from Adonis'],
  ])('preserves public JPEG preview and accessible image facts for %s', async (path, image, alt) => {
    const result = await resolvePublicSeo(path, repo());
    const head = publicSeoHeadTags(result.head);
    expect(result.status).toBe(200); expect(result.head.image).toContain(image);
    expect(head).toContain('property="og:image:type" content="image/jpeg"');
    expect(head).toContain(`content="${result.head.image}"`);
    expect(head).toContain('property="og:image:alt"'); expect(head).toContain('name="twitter:image:alt"'); expect(head).toContain(alt);
  });
  it('retains native USD pricing but never invents a price for an external store', async () => {
    const r = repo(); const native = publicSeoHeadTags((await resolvePublicSeo('/merch/creator-tee-18', r)).head);
    expect(native).toContain('property="product:price:amount" content="25.00"');
    expect(native).toContain('property="product:price:currency" content="USD"');
    vi.mocked(r.merch).mockResolvedValueOnce({ id: 18, title: 'Creator Tee', sellerName: 'Adonis', sellingMethod: 'external', priceInCents: 2500 });
    expect(publicSeoHeadTags((await resolvePublicSeo('/merch/creator-tee-18', r)).head)).not.toContain('product:price:amount');
  });
  it('does not turn an existing public cancelled event into a false404', async () => {
    const result = await resolvePublicSeo('/events/7', repo());
    expect(result.status).toBe(200); expect(JSON.stringify(result.head.jsonLd)).toContain('EventCancelled');
  });
  it('returns real404for an absent current Sandbox Post rather than indexing the parent biography', async () => {
    const r = repo(); vi.mocked(r.sandbox!).mockResolvedValueOnce(null);
    const result = await resolvePublicSeo('/artist/adonis/sandbox', r);
    expect(result.status).toBe(404); expect(result.head.noindex).toBe(true);
    expect(result.head.title).not.toContain('Adonis');
  });
  it('public Sandbox Post query is active-only, read-only and excludes private storage keys', async () => {
    let selected: any, condition: any;
    const chain: any = {};
    for (const method of ['from', 'innerJoin', 'limit']) chain[method] = () => chain;
    chain.where = (value: any) => { condition = value; return chain; };
    chain.then = (resolve: any) => Promise.resolve([]).then(resolve);
    const db = { select: (columns: any) => { selected = columns; return chain; } };
    vi.mocked(getDb).mockResolvedValueOnce(db as any);
    expect(await createPublicSeoRepository().sandbox!(11)).toBeNull();
    const sql = new MySqlDialect().sqlToQuery(condition);
    expect(sql.params).toContain('active'); expect(sql.sql).toContain('artist_team_members');
    expect(selected).toHaveProperty('content'); expect(selected).not.toHaveProperty('mediaKey'); expect(selected).not.toHaveProperty('artistUserId');
    expect(Object.keys(db)).toEqual(['select']);
  });
  it('escapes malicious accessible-image text and rejects malformed product-price facts', () => {
    const html = publicSeoHeadTags({ title: 'Safe title', description: 'A valid description with sufficient context for public search results.', imageAlt: '\"><script>alert(1)</script>', productPriceAmount: '\" onload=alert(1)', productPriceCurrency: 'USD' });
    expect(html).toContain('&lt;script&gt;'); expect(html).not.toContain('<script>alert(1)'); expect(html).not.toContain('product:price:amount');
  });
});
