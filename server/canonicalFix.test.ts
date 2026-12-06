import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import {
  SEO_ORIGIN, SEO_HOME_TITLE, canonicalSeoPath, getStaticSeo,
  isPrivateSeoPath, isPublicSeoPath,
} from '../shared/seo';
import { absoluteSeoUrl, pageMetaTags, setMetaTags, updateCanonicalTag } from '../client/src/utils/seoMeta';
import { resolvePublicSeo } from './services/publicSeo';
import { composePublicSeoHtml, escapeSeoHtml } from './services/publicSeoHtml';
import type { PublicSeoRepository } from './services/publicSeoData';

const route = vi.hoisted(() => ({ path: '/', search: '' }));
vi.mock('wouter', () => ({ useLocation: () => [route.path, vi.fn()], useSearch: () => route.search }));
vi.mock('./db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
import { getDb } from './db';
import { CanonicalUpdater } from '../client/src/components/CanonicalUpdater';
import { createSitemapRouter, PUBLIC_STATIC_PAGES } from './routes/sitemapRoutes';

// Deterministic head DOM exercises the real utilities and React effects offline.
class HeadElement {
  attributes = new Map<string, string>();
  parentNode: HeadDocument['head'] | null = null;
  constructor(public tagName: string, private owner: HeadDocument) {}
  setAttribute(key: string, value: string) { this.attributes.set(key, value); }
  getAttribute(key: string) { return this.attributes.get(key) ?? null; }
  removeAttribute(key: string) { this.attributes.delete(key); }
  remove() { this.owner.elements = this.owner.elements.filter(element => element !== this); this.parentNode = null; }
}
class HeadDocument {
  title = '';
  elements: HeadElement[] = [];
  head = { appendChild: (element: HeadElement) => { element.parentNode = this.head; this.elements.push(element); return element; } };
  createElement(tagName: string) { return new HeadElement(tagName, this); }
  querySelectorAll(selector: string) {
    return this.elements.filter(element => selector.split(',').some(value => {
      const match = value.trim().match(/^(meta|link)\[(\w+)="([^"]+)"\]$/);
      return match && element.tagName === match[1] && element.getAttribute(match[2]) === match[3];
    }));
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}
let head: HeadDocument;
let root: ReactTestRenderer | undefined;
const canonical = () => head.querySelector('link[rel="canonical"]')?.getAttribute('href');
const meta = (name: string) => head.querySelector(`meta[name="${name}"], meta[property="${name}"]`)?.getAttribute('content');
function navigate(pathname: string, search = '') {
  route.path = pathname;
  route.search = search;
  vi.stubGlobal('window', { location: { pathname, search: search ? `?${search.replace(/^\?/, '')}` : '', origin: 'https://preview.manus.computer' } });
}
async function renderUpdater() {
  await act(async () => {
    if (root) root.update(createElement(CanonicalUpdater));
    else root = create(createElement(CanonicalUpdater));
  });
}
function repository(): PublicSeoRepository {
  return {
    artists: vi.fn().mockResolvedValue([]), venues: vi.fn().mockResolvedValue([]),
    artist: vi.fn().mockResolvedValue(null), venue: vi.fn().mockResolvedValue(null),
    blog: vi.fn().mockResolvedValue(null), blogs: vi.fn().mockResolvedValue({ posts: [], total: 0 }),
    merch: vi.fn().mockResolvedValue(null), music: vi.fn().mockResolvedValue(null),
    event: vi.fn().mockResolvedValue(null), video: vi.fn().mockResolvedValue(null), live: vi.fn().mockResolvedValue(null),
  };
}
const template = fs.readFileSync(path.join(__dirname, '../client/index.html'), 'utf8');
async function resolvedHtml(url: string) {
  const result = await resolvePublicSeo(url, repository());
  return { result, html: composePublicSeoHtml(template, result.head) };
}

beforeEach(() => {
  head = new HeadDocument();
  vi.stubGlobal('document', head);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  navigate('/');
  vi.mocked(getDb).mockResolvedValue(null);
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('Canonical Tag Fix - Google Search Console Duplicate Issue', () => {
  describe('SSR template canonical delivery', () => {
    it('injects exactly one trusted homepage canonical into the actual HTML template', async () => {
      expect(template).toContain('<!--app-head-->');
      const { result, html } = await resolvedHtml('/');
      expect(result.status).toBe(200);
      expect(result.head.title).toBe(SEO_HOME_TITLE);
      expect(html).toContain(`href="${SEO_ORIGIN}/"`);
      expect(html.match(/rel="canonical"/g)).toHaveLength(1);
      expect(html.match(/<title>/g)).toHaveLength(1);
      expect(html).not.toContain('<!--app-head-->');
      expect(html).not.toContain('ologywood-mp6flm6c.manus.space');
    });

    it.each(['/', '/browse/', '/privacy?utm_source=preview', '/browse?page=2&q=soul'])('keeps raw canonical, OG and Twitter URLs identical for %s', async url => {
      const { result, html } = await resolvedHtml(url);
      const expected = escapeSeoHtml(SEO_ORIGIN + canonicalSeoPath(url));
      expect(result.status).toBe(200);
      expect(html.match(/rel="canonical" href="([^"]+)"/)?.[1]).toBe(expected);
      expect(html.match(/property="og:url" content="([^"]+)"/)?.[1]).toBe(expected);
      expect(html.match(/name="twitter:url" content="([^"]+)"/)?.[1]).toBe(expected);
      expect(html).not.toMatch(/(?:manus\.space|manus\.computer)/);
    });

    it('does not emit a misleading homepage canonical or preload account data for private pages', async () => {
      const repo = repository();
      const result = await resolvePublicSeo('/messages/thread/3', repo);
      const html = composePublicSeoHtml(template, result.head);
      expect(result.head.noindex).toBe(true);
      expect(result.render).toBe(false);
      expect(result.seeds).toEqual([]);
      expect(html).toContain('content="noindex, nofollow"');
      expect(html).not.toContain('rel="canonical"');
      expect(html).not.toContain('public-rq-state');
      for (const method of Object.values(repo)) expect(method).not.toHaveBeenCalled();
    });
  });

  describe('mounted CanonicalUpdater component', () => {
    it('normalizes route URLs against the shared origin, updates social URLs and renders no visible DOM', async () => {
      navigate('/browse/', 'utm_source=preview');
      await renderUpdater();
      expect(root!.toJSON()).toBeNull();
      expect(canonical()).toBe(`${SEO_ORIGIN}/browse`);
      expect(meta('og:url')).toBe(canonical());
      expect(meta('twitter:url')).toBe(canonical());
      expect(head.title).toBe(getStaticSeo('/browse')!.title);
    });

    it('updates canonical on navigation, consolidates aliases and retains valid public pagination only', async () => {
      for (const [pathname, search, expected] of [
        ['/home/', 'utm_source=preview', '/'],
        ['/privacy/', 'utm_source=preview', '/privacy-policy'],
        ['/venues/7/', '', '/venue/7'],
        ['/browse/', 'page=2&q=soul', '/browse?page=2'],
        ['/help', 'article=toolbelt-rights&page=2', '/help'],
      ]) {
        navigate(pathname, search);
        await renderUpdater();
        expect(canonical()).toBe(SEO_ORIGIN + expected);
        expect(meta('og:url')).toBe(canonical());
        expect(meta('twitter:url')).toBe(canonical());
        expect(head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
      }
    });
  });

  describe('CanonicalUpdater is registered in App.tsx', () => {
    const appTsx = fs.readFileSync(path.join(__dirname, '../client/src/App.tsx'), 'utf8');
    it('imports and renders CanonicalUpdater before Router', () => {
      expect(appTsx).toContain('import { CanonicalUpdater }');
      const canonicalPos = appTsx.indexOf('<CanonicalUpdater');
      const routerPos = appTsx.indexOf('<Router');
      expect(canonicalPos).toBeGreaterThan(-1);
      expect(routerPos).toBeGreaterThan(-1);
      expect(canonicalPos).toBeLessThan(routerPos);
    });
  });

  describe('shared and client canonical URL contract', () => {
    it.each([
      ['/', '/'], ['/browse///', '/browse'], ['/home?utm=x', '/'],
      ['/privacy/', '/privacy-policy'], ['/terms', '/terms-of-service'],
      ['/venues/7/', '/venue/7'],
      ['https://attacker.invalid/browse/?q=soul&page=2', '/browse?page=2'],
      ['https://ologywood-mp6flm6c.manus.space/about/', '/about'],
      ['//preview.manus.computer/help?article=private-search', '/help'],
    ])('resolves %s to trusted canonical path %s', (input, expected) => {
      expect(canonicalSeoPath(input)).toBe(expected);
      expect(absoluteSeoUrl(input)).toBe(SEO_ORIGIN + expected);
    });

    it.each(['1', '0', '-1', '2.5', '02', 'abc', '2&page=3', '9007199254740992'])('rejects invalid/noncanonical public page parameter %s', page => {
      expect(absoluteSeoUrl('/browse', `page=${page}&q=soul`)).toBe(`${SEO_ORIGIN}/browse`);
    });

    it('removes duplicate canonical/social tags and never adopts the input host', () => {
      for (const value of ['https://old.invalid/', 'https://preview.manus.space/']) {
        const link = head.createElement('link');
        link.setAttribute('rel', 'canonical'); link.setAttribute('href', value); head.head.appendChild(link);
        for (const name of ['og:url', 'twitter:url']) {
          const tag = head.createElement('meta');
          tag.setAttribute(name.startsWith('og:') ? 'property' : 'name', name);
          tag.setAttribute('content', value); head.head.appendChild(tag);
        }
      }
      updateCanonicalTag('https://attacker.invalid/artist/adonis/?utm_source=preview');
      expect(head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
      expect(canonical()).toBe(`${SEO_ORIGIN}/artist/adonis`);
      for (const name of ['og:url', 'twitter:url']) {
        expect(head.querySelectorAll(`meta[name="${name}"], meta[property="${name}"]`)).toHaveLength(1);
        expect(meta(name)).toBe(canonical());
      }
    });

    it('derives the fallback from the current path/search, not the preview origin', () => {
      navigate('/artist/adonis/', 'utm_source=preview');
      setMetaTags({ title: 'Adonis', description: 'An independent creator sharing live performances, new music, and creative work.' });
      expect(canonical()).toBe(`${SEO_ORIGIN}/artist/adonis`);
      expect(meta('og:url')).toBe(canonical());
      expect(meta('twitter:url')).toBe(canonical());
    });

    it('uses an explicit dynamic canonical as the single authority without rewriting CDN images', () => {
      navigate('/artist/11');
      setMetaTags({
        ...pageMetaTags.artistProfile('Adonis', 11),
        canonical: 'https://attacker.invalid/artist/adonis/?utm_source=preview',
        ogUrl: 'https://old.invalid/artist/11',
        ogImage: 'https://cdn.example.invalid/artist.webp',
      });
      expect(canonical()).toBe(`${SEO_ORIGIN}/artist/adonis`);
      expect(meta('og:url')).toBe(canonical());
      expect(meta('twitter:url')).toBe(canonical());
      expect(meta('og:image')).toBe('https://cdn.example.invalid/artist.webp');
      expect(meta('twitter:image')).toBe('https://cdn.example.invalid/artist.webp');
    });

    it.each([
      ['home', '/'], ['browse', '/browse'], ['events', '/events'], ['pricing', '/pricing'],
      ['howItWorks', '/how-it-works'], ['faq', '/faq'], ['help', '/help'],
      ['contact', '/contact'], ['about', '/about'], ['venues', '/venues'],
      ['blog', '/blog'], ['sellMusic', '/sell-music'],
    ] as const)('keeps the %s preset and rendered metadata aligned with shared %s', (key, pathname) => {
      const preset = pageMetaTags[key];
      const shared = getStaticSeo(pathname)!;
      expect(preset.ogUrl).toBe(SEO_ORIGIN + shared.path);
      expect(preset.title).toBe(shared.title);
      expect(preset.description).toBe(shared.description);
      navigate(pathname);
      setMetaTags(preset);
      expect(canonical()).toBe(SEO_ORIGIN + shared.path);
      expect(meta('og:url')).toBe(canonical());
      expect(meta('twitter:url')).toBe(canonical());
      expect(head.title).toBe(shared.title);
      expect(meta('description')).toBe(shared.description);
      expect(meta('robots')).toBe('index, follow');
      if (key === 'about') {
        expect(meta('og:image:alt')).toBe('Gary Chisolm, founder of OlogyWood');
        expect(meta('twitter:image:alt')).toBe(meta('og:image:alt'));
      }
    });

    it.each(['/admin/edu', '/events/42/edit', '/messages/thread/3', '/edu/verify', '/team/accept', '/my-purchases'])('does not make private route %s indexable with stale public metadata', pathname => {
      navigate(pathname);
      setMetaTags(pageMetaTags.home);
      expect(isPrivateSeoPath(pathname)).toBe(true);
      expect(isPublicSeoPath(pathname)).toBe(false);
      expect(meta('robots')).toBe('noindex, nofollow');
    });
  });

  // Server startup has external/provider side effects; retain its existing wiring guards.
  describe('Server-side trailing slash normalization', () => {
    const serverIndex = fs.readFileSync(path.join(__dirname, './_core/index.ts'), 'utf8');
    it('has trailing slash normalization middleware', () => {
      expect(serverIndex).toContain('Trailing slash normalization');
    });
    it('skips root, API/RPC routes and static files', () => {
      expect(serverIndex).toContain("req.path === '/'");
      expect(serverIndex).toContain("req.path.startsWith('/api/')");
      expect(serverIndex).toContain("req.path.startsWith('/trpc/')");
      expect(serverIndex).toContain("req.path.includes('.')");
    });
    it('301 redirects trailing slashes while preserving the query string', () => {
      expect(serverIndex).toContain('res.redirect(301, cleanPath + query)');
      expect(serverIndex).toContain('const query = req.url.slice(req.path.length)');
    });
  });

  describe('www redirect middleware', () => {
    const serverIndex = fs.readFileSync(path.join(__dirname, './_core/index.ts'), 'utf8');
    it('redirects the production apex domain to the trusted www origin', () => {
      expect(serverIndex).toContain("req.hostname === 'ologywood.com'");
      expect(serverIndex).toContain('res.redirect(301, `https://www.ologywood.com${req.originalUrl}`)');
      expect(serverIndex).toContain("process.env.NODE_ENV === 'production'");
    });
  });

  describe('Sitemap and robots trusted-origin consistency', () => {
    it('serves only canonical public static URLs including root and legal privacy page', () => {
      expect(PUBLIC_STATIC_PAGES.map(page => page.url)).toContain('/');
      expect(PUBLIC_STATIC_PAGES.map(page => page.url)).toContain('/privacy-policy');
      expect(PUBLIC_STATIC_PAGES.map(page => page.url)).not.toContain('/privacy');
      for (const { url } of PUBLIC_STATIC_PAGES) {
        expect(canonicalSeoPath(url), url).toBe(url);
        expect(url === '/' || !url.endsWith('/'), url).toBe(true);
        expect(isPrivateSeoPath(url), url).toBe(false);
        expect(isPublicSeoPath(url), url).toBe(true);
      }
    });

    it('pins sitemap and robots URLs to the shared origin despite hostile Host, forwarded Host and BASE_URL', async () => {
      // All database reads return empty fixture inventories; no real DB/config is read.
      const query: Record<string, any> = {};
      for (const method of ['from', 'where', 'orderBy', 'limit', 'innerJoin']) query[method] = vi.fn(() => query);
      query.then = (resolve: (rows: never[]) => unknown) => Promise.resolve([]).then(resolve);
      const database = { select: vi.fn(() => query) };
      vi.mocked(getDb).mockResolvedValue(database as unknown as NonNullable<Awaited<ReturnType<typeof getDb>>>);
      vi.stubEnv('BASE_URL', 'https://attacker.invalid');
      const app = express();
      app.use(createSitemapRouter());
      const sitemap = await request(app).get('/sitemap.xml').set('Host', 'preview.manus.space').set('X-Forwarded-Host', 'attacker.invalid');
      const robots = await request(app).get('/robots.txt').set('Host', 'preview.manus.computer');
      expect(sitemap.status).toBe(200);
      expect(database.select).toHaveBeenCalled();
      const locations = [...sitemap.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
      expect(locations.length).toBeGreaterThanOrEqual(PUBLIC_STATIC_PAGES.length);
      expect(locations).toContain(`${SEO_ORIGIN}/`);
      for (const url of locations) {
        expect(new URL(url).origin).toBe(SEO_ORIGIN);
        expect(url).toBe(absoluteSeoUrl(url));
        expect(isPrivateSeoPath(url)).toBe(false);
      }
      expect(robots.status).toBe(200);
      expect(robots.text).toContain(`Sitemap: ${SEO_ORIGIN}/sitemap.xml`);
      expect(robots.text).toContain('Disallow: /admin');
      expect(robots.text).toContain('Disallow: /messages/');
      expect(robots.text).toContain('Disallow: /api/');
      expect(sitemap.text + robots.text).not.toMatch(/attacker\.invalid|manus\.space|manus\.computer/);
    });
  });

  describe('Pages with setMetaTags coverage', () => {
    const pagesDir = path.join(__dirname, '../client/src/pages');
    const publicPages = [
      'Home.tsx', 'Browse.tsx', 'ArtistProfile.tsx', 'VenueProfile.tsx',
      'VenueProfileDetail.tsx', 'VenueBrowse.tsx', 'EventDetail.tsx',
      'EventDiscovery.tsx', 'Pricing.tsx', 'HowItWorks.tsx', 'FAQ.tsx',
      'Help.tsx', 'Contact.tsx',
    ];
    it.each(publicPages)('%s wires page metadata for proper canonical delivery', page => {
      expect(fs.readFileSync(path.join(pagesDir, page), 'utf8')).toContain('setMetaTags');
    });
  });
});
