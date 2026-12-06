import { describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
vi.mock('../db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
import { seoHtml, seoRepository, seoRequest, htmlMeta } from '../testSupport/seoPipeline';
import { SEO_DEFAULT_IMAGE, SEO_HOME_TITLE, SEO_HOME_DESCRIPTION, SEO_ORIGIN } from '../../shared/seo';
import { publicSeoHeadTags, escapeSeoHtml } from '../services/publicSeoHtml';
import { merchUrl } from '../../client/src/lib/slugify';
import { merchItemPath } from '../../shared/merchShare';

describe('OG metadata through the common public SEO pipeline', () => {
  it('serves the approved shared homepage title, description, secure 1200x630 artwork and canonical', async () => {
    const { html } = await seoHtml('/');
    expect(htmlMeta(html, 'og:title')).toBe(escapeSeoHtml(SEO_HOME_TITLE));
    expect(htmlMeta(html, 'og:description')).toBe(SEO_HOME_DESCRIPTION);
    for (const name of ['og:image', 'og:image:secure_url', 'twitter:image']) expect(htmlMeta(html, name)).toBe(SEO_DEFAULT_IMAGE);
    expect(htmlMeta(html, 'og:image:width')).toBe('1200');
    expect(htmlMeta(html, 'og:image:height')).toBe('630');
    expect(htmlMeta(html, 'og:image:alt')).toBeTruthy();
    expect(htmlMeta(html, 'twitter:image:alt')).toBe(htmlMeta(html, 'og:image:alt'));
    expect(htmlMeta(html, 'twitter:url')).toBe(SEO_ORIGIN + '/');
    expect(html).toContain(`rel="canonical" href="${SEO_ORIGIN}/"`);
  });

  it.each(['facebookexternalhit', 'Facebot', 'Twitterbot', 'WhatsApp', 'LinkedInBot', 'Applebot', 'iMessageLinkPreview', 'Discordbot', 'Slackbot', 'TelegramBot', 'redditbot', 'Googlebot', 'bingbot', 'Mozilla/5.0'])('delivers the same content/metadata to %s without bot-only cloaking', async ua => {
    const res = await seoRequest('/', seoRepository(), ua);
    const human = await seoRequest('/', seoRepository(), 'Mozilla/5.0');
    expect(res.status).toBe(200);
    expect(res.text).toBe(human.text);
    expect(res.text).toContain('<main>');
  });

  it.each(['/artist/11', '/artist/adonis'])('resolves numeric and clean artist URL %s with profile photo proxy, alt and social cards', async url => {
    const repo = seoRepository({ artist: vi.fn().mockResolvedValue({ id: 11, artistName: 'Adonis', bio: 'An independent Soul artist performing live music and sharing creative work in New York.', genre: ['Soul'], location: 'New York', profilePhotoUrl: 'https://cdn.example.com/photo.webp' }) });
    const { html, status } = await seoHtml(url, repo);
    expect(status).toBe(200);
    expect(repo.artist).toHaveBeenCalledWith(url.split('/').pop());
    expect(htmlMeta(html, 'og:title')).toContain('Adonis');
    expect(htmlMeta(html, 'og:description')).toContain('Soul');
    expect(htmlMeta(html, 'og:description')).toContain('New York');
    expect(htmlMeta(html, 'og:type')).toBe('profile');
    expect(htmlMeta(html, 'og:image')).toBe(SEO_ORIGIN + '/api/og-image/artist/11');
    expect(htmlMeta(html, 'og:image:type')).toBe('image/jpeg');
    expect(htmlMeta(html, 'og:image:alt')).toContain('Adonis');
    expect(htmlMeta(html, 'twitter:image:alt')).toBe(htmlMeta(html, 'og:image:alt'));
    for (const name of ['twitter:title', 'twitter:description', 'twitter:image']) expect(htmlMeta(html, name)).toBeTruthy();
    expect(htmlMeta(html, 'twitter:card')).toBe('summary_large_image');
    expect(html).toContain(`rel="canonical" href="${SEO_ORIGIN}/artist/adonis"`);
  });

  it('falls back to the approved artwork when an artist has no profile photo', async () => {
    const { html } = await seoHtml('/artist/11', seoRepository({ artist: vi.fn().mockResolvedValue({ id: 11, artistName: 'Adonis' }) }));
    expect(htmlMeta(html, 'og:image')).toBe(SEO_DEFAULT_IMAGE);
  });

  it('escapes title, image alt, descriptions and URLs without introducing executable markup', () => {
    const html = publicSeoHeadTags({ title: '<script>"Bad" & Title</script>', description: 'A substantive public description with quotes "here" & independent creator information.', path: '/artist/a?x="', imageAlt: 'Portrait of <Artist> & "Co"' });
    expect(html).toContain('&lt;script&gt;&quot;Bad&quot; &amp; Title&lt;/script&gt;');
    expect(html).toContain('Portrait of &lt;Artist&gt; &amp; &quot;Co&quot;');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('x=""');
  });

  it.each(['/venue/7', '/venues/7', '/venue/real-music-hall'])('resolves venue URL %s with specific title, proxy and descriptive alt', async url => {
    const { status, html } = await seoHtml(url, seoRepository({ venue: vi.fn().mockResolvedValue({ id: 7, organizationName: 'Real Music Hall', venueType: 'Theatre', isListed: true, bio: 'A Theatre venue in New York hosting independent music and cultural performances.', profilePhotoUrl: 'https://cdn.example.com/venue.webp' }) }));
    expect(status).toBe(200);
    expect(htmlMeta(html, 'og:title')).toContain('Real Music Hall');
    expect(htmlMeta(html, 'og:description')).toContain('Theatre');
    expect(htmlMeta(html, 'og:image')).toBe(SEO_ORIGIN + '/api/og-image/venue/7');
    expect(htmlMeta(html, 'og:image:alt')).toContain('Real Music Hall');
    expect(html).toContain(`rel="canonical" href="${SEO_ORIGIN}/venue/real-music-hall"`);
  });

  it('keeps established 80-character merch title-plus-ID URLs in client and SSR', async () => {
    const title = 'A very long creator merchandise product title that extends beyond sixty and even eighty characters for parity';
    const expected = merchItemPath(title, 42);
    expect(merchUrl(title, 42)).toBe(expected);
    const { head } = await seoHtml('/merch/old-title-42', seoRepository({ merch: vi.fn().mockResolvedValue({ id: 42, title, sellerName: 'Adonis' }) }));
    expect(head.path).toBe(expected);
  });

  it('exposes the standalone merch route before private merch management', () => {
    const app = fs.readFileSync(path.join(__dirname, '../../client/src/App.tsx'), 'utf8');
    expect(app.indexOf('<Route path="/merch/:slug"')).toBeGreaterThan(-1);
    expect(app.indexOf('<Route path="/merch/:slug"')).toBeLessThan(app.indexOf('<Route path="/merch"'));
  });

  it('sets native product price, creator attribution, proxy image and alt while keeping inactive items private', async () => {
    const { html } = await seoHtml('/merch/tour-shirt-42', seoRepository({ merch: vi.fn().mockResolvedValue({ id: 42, title: 'Tour Shirt', sellerName: 'Adonis', sellingMethod: 'ologywood', priceInCents: 2500, priceDisplay: '$25', imageUrls: ['https://cdn.example.com/shirt.jpg'] }) }));
    expect(htmlMeta(html, 'og:type')).toBe('product');
    expect(htmlMeta(html, 'og:title')).toContain('Adonis');
    expect(htmlMeta(html, 'og:image:alt')).toContain('Tour Shirt');
    expect(htmlMeta(html, 'og:image:alt')).toContain('Adonis');
    expect(htmlMeta(html, 'og:image')).toBe(SEO_ORIGIN + '/api/og-image/merch/42');
    expect(htmlMeta(html, 'product:price:amount')).toBe('25.00');
    expect(htmlMeta(html, 'product:price:currency')).toBe('USD');
    const unavailable = await seoRequest('/merch/private-999', seoRepository());
    expect(unavailable.status).toBe(404);
    expect(unavailable.headers['x-robots-tag']).toContain('noindex');
  });

  it('does not invent native price tags for externally sold products', async () => {
    const { html } = await seoHtml('/merch/tour-shirt-42', seoRepository({ merch: vi.fn().mockResolvedValue({ id: 42, title: 'Tour Shirt', sellerName: 'Adonis', sellingMethod: 'external', priceInCents: 2500 }) }));
    expect(htmlMeta(html, 'product:price:amount')).toBeUndefined();
    expect(htmlMeta(html, 'product:price:currency')).toBeUndefined();
  });

  it.each(['/events/7', '/events/jazz-night'])('resolves event-specific title/type/canonical for %s, including public cancelled events', async url => {
    const { html, status } = await seoHtml(url, seoRepository({ event: vi.fn().mockResolvedValue({ id: 7, eventTitle: 'Jazz Night', eventDate: '2027-01-02', description: 'Independent musicians share an evening of live jazz and community performances.', isPublic: true, status: 'cancelled' }) }));
    expect(status).toBe(200);
    expect(htmlMeta(html, 'og:title')).toContain('Jazz Night');
    expect(htmlMeta(html, 'og:type')).toBe('event');
    expect(html).toContain(`rel="canonical" href="${SEO_ORIGIN}/events/7"`);
  });

  it('mounts image proxy and compatibility middleware before both Vite/static delivery', () => {
    const core = fs.readFileSync(path.join(__dirname, '../_core/index.ts'), 'utf8');
    for (const token of ["app.use('/api/og-image'", 'app.use(ogTagMiddleware']) {
      expect(core.indexOf(token)).toBeGreaterThan(-1);
      expect(core.indexOf(token)).toBeLessThan(core.indexOf('await setupVite'));
    }
  });
});

describe('OG Image Proxy (ogImageProxy.ts)', () => {
  const proxyPath = path.join(__dirname, '..', 'middleware', 'ogImageProxy.ts');
  const proxySrc = fs.readFileSync(proxyPath, 'utf-8');

  it('should have artist endpoint', () => {
    expect(proxySrc).toContain("'/artist/:id'");
  });

  it('should have venue endpoint', () => {
    expect(proxySrc).toContain("'/venue/:id'");
  });

  it('should have an active-only merch endpoint', () => {
    expect(proxySrc).toContain("'/merch/:id'");
    expect(proxySrc).toContain('item?.isActive');
    expect(proxySrc).toContain('item.imageUrls[0]');
  });

  it('should convert images to JPEG using sharp', () => {
    expect(proxySrc).toContain('sharp');
    expect(proxySrc).toContain('.jpeg(');
    expect(proxySrc).toContain('image/jpeg');
  });

  it('should resize images to 1200x630 for OG standard', () => {
    expect(proxySrc).toContain('1200');
    expect(proxySrc).toContain('630');
  });

  it('should have image caching', () => {
    expect(proxySrc).toContain('imageCache');
    expect(proxySrc).toContain('getCachedImage');
    expect(proxySrc).toContain('setCachedImage');
  });

  it('should have fallback image handling', () => {
    expect(proxySrc).toContain('serveFallbackImage');
    expect(proxySrc).toContain('DEFAULT_OG_IMAGE');
  });

  it('should have timeout protection for image fetching', () => {
    expect(proxySrc).toContain('AbortController');
    expect(proxySrc).toContain('timeout');
  });

  it('should validate content type is an image', () => {
    expect(proxySrc).toContain("content-type");
    expect(proxySrc).toContain("image/");
  });

  it('should accept supported CloudFront images served as generic binary content', () => {
    expect(proxySrc).toContain('application/octet-stream');
    expect(proxySrc).toContain('hasSupportedImageExtension');
  });

  it('should enforce a source image size limit before and after download', () => {
    expect(proxySrc).toContain('MAX_SOURCE_IMAGE_BYTES');
    expect(proxySrc).toContain('content-length');
    expect(proxySrc).toContain('buffer.length > MAX_SOURCE_IMAGE_BYTES');
  });

  it('should use database to look up profile photos', () => {
    expect(proxySrc).toContain('getDb');
    expect(proxySrc).toContain('artistProfiles');
    expect(proxySrc).toContain('venueProfiles');
  });
});
