import { describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ getDb: vi.fn() }));
vi.mock('./db', () => ({ getDb: mocks.getDb }));
import { seoHtml, seoRepository, seoRequest, htmlMeta } from './testSupport/seoPipeline';
import { SEO_DEFAULT_IMAGE, SEO_HOME_TITLE, SEO_HOME_DESCRIPTION, getStaticSeo } from '../shared/seo';
import { pageMetaTags } from '../client/src/utils/seoMeta';

describe('Homepage-aligned platform sharing', () => {
  it.each(['facebookexternalhit', 'Twitterbot', 'LinkedInBot', 'WhatsApp', 'Discordbot', 'iMessageLinkPreview'])('serves shared large-image metadata to %s using only repository fixtures', async bot => {
    const repo = seoRepository();
    const response = await seoRequest('/', repo, bot);
    expect(response.status).toBe(200);
    expect(htmlMeta(response.text, 'og:title')).toBe(SEO_HOME_TITLE.replace('&', '&amp;'));
    expect(htmlMeta(response.text, 'og:description')).toBe(SEO_HOME_DESCRIPTION);
    for (const tag of ['og:image', 'og:image:secure_url', 'twitter:image']) expect(htmlMeta(response.text, tag)).toBe(SEO_DEFAULT_IMAGE);
    expect(htmlMeta(response.text, 'twitter:card')).toBe('summary_large_image');
    expect(htmlMeta(response.text, 'og:image:width')).toBe('1200');
    expect(htmlMeta(response.text, 'og:image:height')).toBe('630');
    expect(repo.artists).toHaveBeenCalledOnce();
    expect(repo.venues).toHaveBeenCalledOnce();
    expect(mocks.getDb).not.toHaveBeenCalled();
  });
  it('gives ordinary browsers the same substantive HTML and metadata as social crawlers', async () => {
    const human = await seoRequest('/', seoRepository(), 'Mozilla/5.0');
    const bot = await seoRequest('/', seoRepository(), 'Twitterbot');
    expect(human.status).toBe(200);
    expect(human.text).toBe(bot.text);
    expect(human.text).toContain('<main>');
  });
  it('aligns the shared static resolver, client preset and composed browser shell with versioned artwork', async () => {
    expect(SEO_DEFAULT_IMAGE).toBe('https://www.ologywood.com/manus-storage/ologywood-platform-og-2026-10-10_b5a657bf.png');
    expect(pageMetaTags.home.ogImage).toBe(SEO_DEFAULT_IMAGE);
    expect(getStaticSeo('/')!.image).toBe(SEO_DEFAULT_IMAGE);
    const { html } = await seoHtml('/');
    expect(htmlMeta(html, 'og:image')).toBe(SEO_DEFAULT_IMAGE);
    expect(htmlMeta(html, 'twitter:image')).toBe(SEO_DEFAULT_IMAGE);
    expect(html).not.toContain('ologywood-social-preview-2026_af1c0d6d.png');
  });
  it('preserves artist-specific photo and title instead of replacing them with the platform card', async () => {
    const response = await seoRequest('/artist/11', seoRepository({ artist: vi.fn().mockResolvedValue({ id: 11, artistName: 'Example Artist', bio: 'Artist biography', profilePhotoUrl: 'https://example.com/artist.png' }) }));
    expect(htmlMeta(response.text, 'og:title')).toContain('Example Artist');
    expect(htmlMeta(response.text, 'og:image')).toBe('https://www.ologywood.com/api/og-image/artist/11');
    expect(htmlMeta(response.text, 'og:image')).not.toBe(SEO_DEFAULT_IMAGE);
    expect(htmlMeta(response.text, 'og:title')).not.toBe(SEO_HOME_TITLE);
  });
  it('preserves venue-specific photo and title instead of replacing them with the platform card', async () => {
    const response = await seoRequest('/venue/4', seoRepository({ venue: vi.fn().mockResolvedValue({ id: 4, organizationName: 'Example Venue', bio: 'Venue description', isListed: true, profilePhotoUrl: 'https://example.com/venue.png' }) }));
    expect(htmlMeta(response.text, 'og:title')).toContain('Example Venue');
    expect(htmlMeta(response.text, 'og:image')).toBe('https://www.ologywood.com/api/og-image/venue/4');
    expect(htmlMeta(response.text, 'og:image')).not.toBe(SEO_DEFAULT_IMAGE);
    expect(htmlMeta(response.text, 'og:title')).not.toBe(SEO_HOME_TITLE);
  });
});
