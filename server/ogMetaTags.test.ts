import { afterEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { BASE_URL, DEFAULT_OG_IMAGE, SITE_NAME, pageMetaTags, setMetaTags } from '../client/src/utils/seoMeta';
import { SEO_DEFAULT_IMAGE, SEO_ORIGIN, getStaticSeo } from '../shared/seo';
import { composePublicSeoHtml } from './services/publicSeoHtml';
import { installSeoHead } from './testSupport/seoHeadDom';
const CLIENT_PAGES_DIR = path.join(__dirname, '..', 'client', 'src', 'pages');
afterEach(() => vi.unstubAllGlobals());

describe('Open Graph Meta Tags - seoMeta Utility runtime', () => {
  it('exports callable metadata utilities and shared trusted defaults', () => {
    expect(setMetaTags).toBeTypeOf('function');
    expect(pageMetaTags).toBeTypeOf('object');
    expect(DEFAULT_OG_IMAGE).toBe(SEO_DEFAULT_IMAGE);
    expect(BASE_URL).toBe(SEO_ORIGIN);
    expect(SITE_NAME).toBe('OlogyWood');
  });
  it.each([
    ['home', '/'], ['browse', '/browse'], ['events', '/events'], ['pricing', '/pricing'],
    ['howItWorks', '/how-it-works'], ['faq', '/faq'], ['help', '/help'], ['contact', '/contact'], ['venues', '/venues'],
  ] as const)('provides the %s shared preset with the correct canonical %s', (key, route) => {
    const entry = getStaticSeo(route)!;
    expect(pageMetaTags[key].ogUrl).toBe(SEO_ORIGIN + route);
    expect(pageMetaTags[key].title).toBe(entry.title);
    expect(pageMetaTags[key].description).toBe(entry.description);
    expect(entry.description.length).toBeGreaterThanOrEqual(50);
    expect(entry.description.length).toBeLessThanOrEqual(160);
  });
  it('preserves dynamic artist, venue and event arguments and image overrides', () => {
    const photo = 'https://cdn.example.com/entity.jpg';
    for (const preset of [pageMetaTags.artistProfile('Artist Name', 11, photo), pageMetaTags.venueProfile('Venue Name', 7, photo), pageMetaTags.eventDetail('Event Name', 3, photo, 'Independent music event with artists, venues and live performances.')]) {
      expect(preset.ogImage).toBe(photo);
      expect(preset.title).toMatch(/(?:Artist|Venue|Event) Name/);
      expect(preset.ogUrl).toMatch(/^https:\/\/www.ologywood.com\//);
    }
  });
  it('updates document title, every social tag, dimensions and canonical from the shared static entry', () => {
    const head = installSeoHead('/pricing');
    setMetaTags({ title: 'Stale pricing', description: 'Stale copy' });
    const entry = getStaticSeo('/pricing')!;
    expect(head.title).toBe(entry.title);
    for (const name of ['description', 'og:description', 'twitter:description']) expect(head.meta(name)).toBe(entry.description);
    for (const name of ['og:title', 'twitter:title']) expect(head.meta(name)).toBe(entry.title);
    for (const name of ['og:image', 'og:image:secure_url', 'twitter:image']) expect(head.meta(name)).toBe(SEO_DEFAULT_IMAGE);
    expect(head.meta('og:type')).toBe('website');
    expect(head.meta('og:site_name')).toBe(SITE_NAME);
    expect(head.meta('og:image:width')).toBe('1200');
    expect(head.meta('og:image:height')).toBe('630');
    expect(head.meta('twitter:card')).toBe('summary_large_image');
    const canonical = head.querySelector('link[rel="canonical"]')?.getAttribute('href');
    expect(canonical).toBe(SEO_ORIGIN + '/pricing');
    expect(head.meta('og:url')).toBe(canonical);
    expect(head.meta('twitter:url')).toBe(canonical);
  });
});

describe('Open Graph Meta Tags - Page Integration', () => {
  const pagesWithOG: Array<{ name: string; file: string; preset: string }> = [
    { name: 'Home', file: 'Home.tsx', preset: 'pageMetaTags.home' },
    { name: 'Browse', file: 'Browse.tsx', preset: 'pageMetaTags.browse' },
    { name: 'EventDiscovery', file: 'EventDiscovery.tsx', preset: 'pageMetaTags.events' },
    { name: 'EventDetail', file: 'EventDetail.tsx', preset: 'pageMetaTags.eventDetail' },
    { name: 'ArtistProfile', file: 'ArtistProfile.tsx', preset: 'pageMetaTags.artistProfile' },
    { name: 'VenueProfile', file: 'VenueProfile.tsx', preset: 'pageMetaTags.venueProfile' },
    { name: 'VenueBrowse', file: 'VenueBrowse.tsx', preset: 'pageMetaTags.venues' },
    { name: 'Pricing', file: 'Pricing.tsx', preset: 'pageMetaTags.pricing' },
    { name: 'HowItWorks', file: 'HowItWorks.tsx', preset: 'pageMetaTags.howItWorks' },
    { name: 'FAQ', file: 'FAQ.tsx', preset: 'pageMetaTags.faq' },
    { name: 'Help', file: 'Help.tsx', preset: 'pageMetaTags.help' },
    { name: 'Contact', file: 'Contact.tsx', preset: 'pageMetaTags.contact' },
  ];

  pagesWithOG.forEach(({ name, file, preset }) => {
    describe(`${name} page`, () => {
      const filePath = path.join(CLIENT_PAGES_DIR, file);
      const exists = fs.existsSync(filePath);

      it(`should exist at ${file}`, () => {
        expect(exists).toBe(true);
      });

      if (exists) {
        const src = fs.readFileSync(filePath, 'utf-8');

        it('should import setMetaTags from seoMeta', () => {
          expect(src).toContain('setMetaTags');
          expect(src).toContain('seoMeta');
        });

        it('should import pageMetaTags from seoMeta', () => {
          expect(src).toContain('pageMetaTags');
        });

        it(`should call setMetaTags with ${preset}`, () => {
          expect(src).toContain('setMetaTags(');
          expect(src).toContain(preset);
        });

        it('should call setMetaTags inside useEffect', () => {
          expect(src).toContain('useEffect');
          // Check that setMetaTags appears after a useEffect
          const useEffectIdx = src.indexOf('useEffect');
          const setMetaIdx = src.indexOf('setMetaTags(', useEffectIdx);
          expect(setMetaIdx).toBeGreaterThan(useEffectIdx);
        });
      }
    });
  });
});

describe('Open Graph Meta Tags - composed SSR template fallback', () => {
  const template = fs.readFileSync(path.join(__dirname, '..', 'client', 'index.html'), 'utf8');
  const entry = getStaticSeo('/')!;
  const indexSrc = composePublicSeoHtml(template, entry);
  it('injects metadata at the SSR marker instead of keeping conflicting static literals', () => {
    expect(template).toContain('<!--app-head-->');
    expect(indexSrc).not.toContain('<!--app-head-->');
    expect(indexSrc.match(/<title>/g)).toHaveLength(1);
    expect(indexSrc.match(/rel="canonical"/g)).toHaveLength(1);
  });
  it.each(['og:type', 'og:title', 'og:description', 'og:image', 'og:url', 'og:site_name', 'twitter:card', 'twitter:title', 'twitter:description', 'twitter:image'])('includes %s in initial HTML', name => {
    expect(indexSrc).toMatch(new RegExp(`(?:property|name)="${name}" content="[^\"]+"`));
  });
  it('uses the permanent trusted artwork and canonical origin', () => {
    expect(indexSrc).toContain(SEO_DEFAULT_IMAGE);
    expect(indexSrc).toContain(`property="og:url" content="${SEO_ORIGIN}/"`);
  });
});
