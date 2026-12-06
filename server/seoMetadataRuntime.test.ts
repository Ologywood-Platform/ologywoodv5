import { createElement, Fragment, useEffect } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  SEO_HOME_DESCRIPTION, SEO_HOME_KEYWORDS, SEO_HOME_KEYWORD_PHRASES, SEO_HOME_TITLE, SEO_ORIGIN, canonicalSeoPath,
  getStaticSeo, isPrivateSeoPath, isPublicSeoPath, profileSeoPath, seoDescription,
} from '../shared/seo';
import { PROFESSIONAL_GUIDES } from '../shared/professionalGuides';
import { toSlug } from '../client/src/lib/slugify';
import { absoluteSeoUrl, pageMetaTags, setMetaTags, type MetaTagsConfig } from '../client/src/utils/seoMeta';
import { resolvePublicSeo } from './services/publicSeo';
import type { PublicSeoRepository } from './services/publicSeoData';

const route = vi.hoisted(() => ({ path: '/', search: '' }));
vi.mock('./db', () => ({ getDb: vi.fn().mockResolvedValue(null) }));
vi.mock('wouter', () => ({ useLocation: () => [route.path, vi.fn()], useSearch: () => route.search }));
import { CanonicalUpdater } from '../client/src/components/CanonicalUpdater';
import { RobotsMetaTag } from '../client/src/components/RobotsMetaTag';

/** Small deterministic head DOM: real utility and mounted React effects, no browser/network dependency. */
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
    const alternatives = selector.split(',').map(value => value.trim());
    return this.elements.filter(element => alternatives.some(value => {
      const match = value.match(/^(meta|link)\[(\w+)="([^"]+)"\]$/);
      return match && element.tagName === match[1] && element.getAttribute(match[2]) === match[3];
    }));
  }
  querySelector(selector: string) { return this.querySelectorAll(selector)[0] ?? null; }
}
let head: HeadDocument;
let root: ReactTestRenderer | undefined;
const content = (name: string) => head.querySelector(`meta[name="${name}"]`)?.getAttribute('content') ?? head.querySelector(`meta[property="${name}"]`)?.getAttribute('content');
const canonical = () => head.querySelector('link[rel="canonical"]')?.getAttribute('href');
function navigate(path: string, search = '') {
  route.path = path; route.search = search;
  vi.stubGlobal('window', { location: { pathname: path, search: search ? `?${search.replace(/^\?/, '')}` : '', origin: 'https://preview.invalid' } });
}
function PageMetadata({ config }: { config?: MetaTagsConfig }) {
  useEffect(() => { if (config) setMetaTags(config); }, [config]);
  return null;
}
async function render(config?: MetaTagsConfig) {
  const element = createElement(Fragment, null, createElement(PageMetadata, { config }), createElement(CanonicalUpdater), createElement(RobotsMetaTag));
  await act(async () => { if (root) root.update(element); else root = create(element); });
}
beforeEach(() => {
  head = new HeadDocument();
  vi.stubGlobal('document', head);
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  navigate('/');
});
afterEach(async () => { if (root) await act(async () => root!.unmount()); root = undefined; vi.unstubAllGlobals(); });

const privateRoutes = [
  '/get-started', '/onboarding/artist', '/onboarding/venue', '/profile/edit', '/dashboard', '/nil-compliance',
  '/venue-dashboard', '/verify-email', '/revert-email', '/reset-password', '/earnings', '/earnings/breakdown',
  '/merch', '/merch-orders', '/merch-orders/success', '/projects', '/venue-invoices', '/admin', '/admin/edu',
  '/admin/blog', '/admin/payouts', '/blogger-dashboard', '/workspace', '/my-ology', '/artist-tax-reporting',
  '/booking/create', '/booking/8', '/booking-confirmation/8', '/bookings', '/contracts', '/events/create',
  '/venue/events/create', '/events/8/edit', '/events/8/tickets', '/events/8/check-in', '/tickets/confirmation/8',
  '/my-tickets', '/tickets/accept/code', '/releases', '/content-releases', '/book/8', '/my-bookings',
  '/my-purchases', '/my-music', '/fan-club', '/fan-club/success', '/fan-club/cancelled', '/ology-live/dashboard',
  '/ology-live/my-sessions', '/ology-live/earnings', '/purchase-success', '/rider-builder', '/rider-templates',
  '/saved-riders', '/favorites', '/riders', '/messages', '/messages/team/invite', '/messages/thread/4',
  '/notifications', '/following', '/availability', '/edu/verify', '/sponsor-dashboard', '/sponsor-analytics',
  '/media-kit', '/unsubscribe', '/settings', '/team', '/team/accept', '/disputes', '/promote', '/artists/1/history',
];

describe('shared SEO runtime contract', () => {
  it('keeps the exact approved 50/126-character homepage strings', () => {
    expect(SEO_HOME_TITLE).toBe('Book Independent Artists & Live Talent | OlogyWood');
    expect(SEO_HOME_DESCRIPTION).toBe('Discover independent artists, book live talent, manage riders and contracts, and sell music, tickets and merch with OlogyWood.');
    expect(SEO_HOME_TITLE).toHaveLength(50); expect(SEO_HOME_DESCRIPTION).toHaveLength(126);
  });
  it('cleans HTML, entities, markdown and whitespace without splitting words', () => {
    expect(seoDescription('<p>Independent <b>artists</b> &amp; venues share live music, events, and creative work.</p><script>secret()</script>')).toBe('Independent artists & venues share live music, events, and creative work.');
    const long = 'Discover independent artists, creative work and live events. '.repeat(8);
    const result = seoDescription(long);
    expect(result.length).toBeGreaterThanOrEqual(50); expect(result.length).toBeLessThanOrEqual(160);
    expect(long.startsWith(result)).toBe(true); expect(long[result.length]).toMatch(/\s/);
    expect(seoDescription('Read [creator guides](https://example.invalid) for independent artists, venues, and live events.')).not.toContain('https');
  });
  it.each([null, undefined, '', 'Short bio', 'x'.repeat(500), '&#x110000;'])('handles sparse/malformed input with bounded useful fallback: %s', value => {
    const result = seoDescription(value);
    expect(result.length).toBeGreaterThanOrEqual(50); expect(result.length).toBeLessThanOrEqual(160);
    expect(result).toMatch(/OlogyWood/);
  });
  it('preserves established name-only 60-character slugs and numeric fallback', () => {
    for (const name of ['Adonis', 'The Velvet Room Jazz Lounge', 'A long artist and venue name that passes sixty characters before it is finished']) {
      expect(profileSeoPath('artist', name, 11)).toBe(`/artist/${toSlug(name)}`);
      expect(profileSeoPath('venue', name, 8)).toBe(`/venue/${toSlug(name)}`);
    }
    expect(profileSeoPath('artist', '🎤', 11)).toBe('/artist/11');
  });
  it.each(privateRoutes)('recognizes nested/private route %s', path => {
    expect(isPrivateSeoPath(path)).toBe(true); expect(isPublicSeoPath(path)).toBe(false);
  });
  it.each(['/fan-club-discovery', '/merch/raven-tee-18', '/artist/adonis', '/venue/real-test-theatre', '/events/7', '/edu/apply', '/music/single-3', '/portfolio-video/live-8', '/artist/adonis/portfolio'])('does not confuse public prefixes with protected routes: %s', path => {
    expect(isPrivateSeoPath(path)).toBe(false); expect(isPublicSeoPath(path)).toBe(true);
  });
  it('normalizes aliases and allows only valid public pagination, never UI filters', () => {
    expect(canonicalSeoPath('/home?utm_source=x')).toBe('/');
    expect(canonicalSeoPath('/privacy/')).toBe('/privacy-policy');
    expect(canonicalSeoPath('/terms')).toBe('/terms-of-service');
    expect(canonicalSeoPath('/venues/8')).toBe('/venue/8');
    expect(canonicalSeoPath('/browse', '?page=2&q=soul&genre=jazz')).toBe('/browse?page=2');
    expect(canonicalSeoPath('/blog?page=3&category=guide')).toBe('/blog?page=3');
    for (const page of ['1', '0', '-1', '2.5', 'abc', '02', '9007199254740992', '2&page=3']) expect(canonicalSeoPath('/browse', `page=${page}`)).toBe('/browse');
    expect(canonicalSeoPath('/settings', 'page=2')).toBe('/settings');
    expect(canonicalSeoPath('/help', 'article=toolbelt-test&page=2')).toBe('/help');
  });
  it('has bounded shared marketing/legal descriptions and recognizes only real guide pages', () => {
    for (const path of ['/', '/discover', '/experiences', '/shop', '/community', '/browse', '/venues', '/events', '/ology-live', '/pricing', '/how-it-works', '/faq', '/help', '/contact', '/about', '/sell-music', '/sponsor-opportunities', '/blog', '/edu', '/edu/apply', '/privacy-policy', '/terms-of-service', '/cookies', '/accessibility', '/dmca', '/disclaimer', '/creator-rights', '/community-guidelines']) {
      const seo = getStaticSeo(path)!;
      expect(seo?.description.length, path).toBeGreaterThanOrEqual(50);
      expect(seo.description.length, path).toBeLessThanOrEqual(160);
    }
    expect(getStaticSeo('/browse?page=2')?.title).toMatch(/ — Page 2$/);
    for (const guide of PROFESSIONAL_GUIDES) expect(isPublicSeoPath(`/guides/${guide.slug}`)).toBe(true);
    expect(isPublicSeoPath('/guides/not-a-guide')).toBe(false);
    expect(isPublicSeoPath('/seo-audit-missing-page')).toBe(false);
  });
});

describe('mounted route and page metadata effects', () => {
  it('retains one authoritative ten-phrase homepage tag across hydration and stale page config', async () => {
    expect(SEO_HOME_KEYWORD_PHRASES).toHaveLength(10);
    expect(new Set(SEO_HOME_KEYWORD_PHRASES).size).toBe(10);
    expect(pageMetaTags.home.keywords).toBe(SEO_HOME_KEYWORDS);
    for (let i = 0; i < 3; i++) {
      const tag = head.createElement('meta'); tag.setAttribute('name', 'keywords');
      tag.setAttribute('content', i === 0 ? SEO_HOME_KEYWORDS : 'stale keyword'); head.head.appendChild(tag);
    }
    await render(pageMetaTags.home);
    expect(head.querySelectorAll('meta[name="keywords"]')).toHaveLength(1);
    expect(content('keywords')).toBe(SEO_HOME_KEYWORDS);
    setMetaTags({ title: 'Stale title', description: 'Stale copy', keywords: 'unrelated keywords' });
    expect(content('keywords')).toBe(SEO_HOME_KEYWORDS);
    expect(head.title).toBe(SEO_HOME_TITLE);
    expect(content('description')).toBe(SEO_HOME_DESCRIPTION);
    expect(canonical()).toBe(SEO_ORIGIN + '/');
  });
  it('does not carry homepage keywords into unrelated static or protected routes', async () => {
    await render(pageMetaTags.home);
    navigate('/pricing'); await render(pageMetaTags.home);
    expect(content('keywords')).toBeUndefined();
    navigate('/'); await render(pageMetaTags.home);
    expect(content('keywords')).toBe(SEO_HOME_KEYWORDS);
    navigate('/messages'); await render();
    expect(content('keywords')).toBeUndefined();
    expect(content('robots')).toBe('noindex, nofollow');
    navigate('/'); await render(pageMetaTags.home);
    navigate('/seo-audit-missing-page'); await render();
    expect(content('keywords')).toBeUndefined();
  });
  it('keeps explicitly loaded public profile keywords but omits noindex keyword metadata', async () => {
    navigate('/artist/adonis'); await render(pageMetaTags.artistProfile('Adonis', 11));
    expect(content('keywords')).toContain('Adonis');
    expect(content('keywords')).not.toBe(SEO_HOME_KEYWORDS);
    setMetaTags({ ...pageMetaTags.artistProfile('Adonis', 11), noindex: true });
    expect(content('keywords')).toBeUndefined();
  });
  it('deduplicates existing canonical/description tags, pins canonical origin and preserves CDN images', () => {
    navigate('/artist/11');
    for (let i = 0; i < 3; i++) {
      const link = head.createElement('link'); link.setAttribute('rel', 'canonical'); head.head.appendChild(link);
      const meta = head.createElement('meta'); meta.setAttribute('name', 'description'); head.head.appendChild(meta);
    }
    setMetaTags({ ...pageMetaTags.artistProfile('Adonis', 11), ogImage: 'https://cdn.example.invalid/photo.webp' });
    expect(head.querySelectorAll('link[rel="canonical"]')).toHaveLength(1);
    expect(head.querySelectorAll('meta[name="description"]')).toHaveLength(1);
    expect(canonical()).toBe(SEO_ORIGIN + '/artist/adonis');
    expect(content('og:url')).toBe(canonical()); expect(content('twitter:url')).toBe(canonical());
    expect(content('og:image')).toBe('https://cdn.example.invalid/photo.webp');
    expect(absoluteSeoUrl('https://evil.invalid/privacy?tracking=1')).toBe(SEO_ORIGIN + '/privacy-policy');
  });
  it('page canonical wins even when route components mount after the page component', async () => {
    navigate('/artist/11'); await render(pageMetaTags.artistProfile('Adonis', 11));
    expect(canonical()).toBe(SEO_ORIGIN + '/artist/adonis');
    expect(content('robots')).toBe('index, follow');
  });
  it('does not turn protected or unknown pages indexable after navigation and stale page metadata', async () => {
    await render(pageMetaTags.home);
    for (const path of [...privateRoutes, '/seo-audit-missing-page']) {
      navigate(path); await render({ title: 'Stale page', description: SEO_HOME_DESCRIPTION });
      expect(content('robots'), path).toBe('noindex, nofollow');
    }
    navigate('/browse'); await render(pageMetaTags.browse);
    expect(content('robots')).toBe('index, follow');
  });
  it('missing-state noindex survives route layout effects and recovers only with a loaded entity', async () => {
    navigate('/artist/missing'); await render({ title: 'Artist not found', description: SEO_HOME_DESCRIPTION, noindex: true });
    expect(content('robots')).toBe('noindex, nofollow');
    navigate('/artist/adonis'); await render(pageMetaTags.artistProfile('Adonis', 11));
    expect(content('robots')).toBe('index, follow');
  });
  it('keeps only the explicit confirmed demo venue noindex, including numeric lookup canonical resolution', async () => {
    navigate('/venue/8'); await render(pageMetaTags.venueProfile('The Velvet Room Jazz Lounge', 8));
    expect(content('robots')).toBe('noindex, nofollow');
    navigate('/venue/real-test-theatre'); await render(pageMetaTags.venueProfile('Real Test Theatre', 9));
    expect(content('robots')).toBe('index, follow');
    navigate('/venue/the-velvet-room-jazz-lounge'); await render();
    expect(content('robots')).toBe('noindex, nofollow');
  });
  it('uses shared static metadata after client navigation and retains canonical page two', async () => {
    navigate('/artist/11'); await render(pageMetaTags.artistProfile('Adonis', 11));
    navigate('/pricing'); await render({ title: 'Stale pricing', description: 'Professional $9.99/month' });
    expect(head.title).toBe(getStaticSeo('/pricing')!.title);
    expect(content('description')).toBe(getStaticSeo('/pricing')!.description);
    expect(content('description')).not.toMatch(/9\.99/);
    navigate('/browse', 'page=2&q=soul'); await render(pageMetaTags.browse);
    expect(canonical()).toBe(SEO_ORIGIN + '/browse?page=2');
    expect(head.title).toBe(getStaticSeo('/browse?page=2')!.title);
    navigate('/help', 'article=toolbelt-rights'); await render(pageMetaTags.help);
    expect(canonical()).toBe(SEO_ORIGIN + '/help');
  });
});

function repository(overrides: Partial<PublicSeoRepository> = {}): PublicSeoRepository {
  return {
    artists: vi.fn().mockResolvedValue([]), venues: vi.fn().mockResolvedValue([]),
    artist: vi.fn().mockResolvedValue(null), venue: vi.fn().mockResolvedValue(null), blog: vi.fn().mockResolvedValue(null),
    blogs: vi.fn().mockResolvedValue({ posts: [], total: 0 }), merch: vi.fn().mockResolvedValue(null),
    music: vi.fn().mockResolvedValue(null), event: vi.fn().mockResolvedValue(null), video: vi.fn().mockResolvedValue(null), live: vi.fn().mockResolvedValue(null), ...overrides,
  };
}

describe('real server resolver and mounted client metadata agreement', () => {
  it.each(['/', '/pricing', '/edu', '/discover', '/experiences', '/shop', '/community', '/privacy', '/help?article=toolbelt-rights', '/browse?page=2&q=soul', '/blog?page=3', ...PROFESSIONAL_GUIDES.map(guide => `/guides/${guide.slug}`)])('agrees for static/marketing route %s', async url => {
    const parsed = new URL(url, SEO_ORIGIN);
    const result = await resolvePublicSeo(url, repository());
    navigate(parsed.pathname, parsed.search);
    await render({ title: 'Stale component title', description: 'Stale component copy' });
    expect(head.title).toBe(result.head.title);
    expect(content('description')).toBe(result.head.description);
    expect(canonical()).toBe(SEO_ORIGIN + result.head.path);
  });
  it.each(['', 'Short bio', 'An independent artist performing live music and sharing creative work with fans.'])('agrees for loaded artist with %s', async bio => {
    const artist = { id: 11, artistName: 'Adonis', bio, location: 'New York' };
    const result = await resolvePublicSeo('/artist/11', repository({ artist: vi.fn().mockResolvedValue(artist) }));
    navigate('/artist/11'); await render(pageMetaTags.artistProfile(artist.artistName, artist.id, undefined, bio, artist.location));
    expect(head.title).toBe(result.head.title); expect(content('description')).toBe(result.head.description);
    expect(canonical()).toBe(SEO_ORIGIN + result.head.path);
  });
  it.each(['', 'Short venue bio', 'A community venue for live independent music, creative work, and cultural events.'])('agrees for a loaded public venue with %s', async bio => {
    const venue = { id: 7, organizationName: 'Real Test Theatre', bio, location: 'New York', isListed: true };
    const result = await resolvePublicSeo('/venue/7', repository({ venue: vi.fn().mockResolvedValue(venue) }));
    navigate('/venue/7'); await render(pageMetaTags.venueProfile(venue.organizationName, venue.id, undefined, bio, venue.location));
    expect(head.title).toBe(result.head.title); expect(content('description')).toBe(result.head.description);
    expect(canonical()).toBe(SEO_ORIGIN + result.head.path); expect(content('robots')).toBe('index, follow');
  });
  it.each(['', 'Short event', 'An evening of live independent performances with artists and a community audience.'])('agrees for a loaded event with %s', async description => {
    const event = { id: 7, eventTitle: 'Jazz Night', description, location: 'New York', eventDate: '2027-01-02' };
    const result = await resolvePublicSeo('/events/jazz-night', repository({ event: vi.fn().mockResolvedValue(event) }));
    navigate('/events/jazz-night'); await render(pageMetaTags.eventDetail(event.eventTitle, event.id, undefined, description, event.location));
    expect(head.title).toBe(result.head.title); expect(content('description')).toBe(result.head.description);
    expect(canonical()).toBe(SEO_ORIGIN + result.head.path);
  });
});
