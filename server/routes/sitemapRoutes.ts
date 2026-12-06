import { Router } from 'express';
import type { Response } from 'express';
import { and, desc, eq, ne, or } from 'drizzle-orm';
import {
  artistProfiles, artistReleases, artistTeamMembers, blogPosts, events,
  merchItems, ologyLiveExperiences, users, venueProfiles, videoPortfolio,
} from '../../drizzle/schema';
import { getDb } from '../db';
import { SEO_ORIGIN, profileSeoPath } from '../../shared/seo';
import { isSeoIndexExcluded } from '../../shared/seoVisibility';
import { musicReleasePath } from '../../shared/musicReleaseShare';
import { portfolioVideoPath } from '../../shared/portfolioVideoShare';
import { PROFESSIONAL_GUIDES } from '../../shared/professionalGuides';
import { merchItemPath } from '../../shared/merchShare';

type SitemapPage = {
  url: string;
  changefreq: 'daily' | 'weekly' | 'monthly' | 'yearly';
  priority: number;
  lastmod?: string;
};

export const PUBLIC_STATIC_PAGES: SitemapPage[] = [
  { url: '/', changefreq: 'weekly', priority: 1.0 },
  ...['/discover', '/experiences', '/shop', '/browse'].map(url => ({ url, changefreq: 'daily' as const, priority: 0.9 })),
  ...['/community', '/venues', '/events', '/ology-live', '/fan-club-discovery', '/blog'].map(url => ({ url, changefreq: 'daily' as const, priority: 0.8 })),
  ...['/pricing', '/how-it-works'].map(url => ({ url, changefreq: 'monthly' as const, priority: 0.7 })),
  ...['/sell-music', '/edu'].map(url => ({ url, changefreq: 'monthly' as const, priority: 0.8 })),
  { url: '/sponsor-opportunities', changefreq: 'daily', priority: 0.7 },
  ...['/about', '/contact', '/faq', '/help'].map(url => ({ url, changefreq: 'monthly' as const, priority: 0.6 })),
  ...['/terms-of-service', '/privacy-policy', '/creator-rights'].map(url => ({ url, changefreq: 'yearly' as const, priority: 0.5 })),
  ...['/cookies', '/accessibility', '/dmca', '/disclaimer', '/community-guidelines'].map(url => ({ url, changefreq: 'yearly' as const, priority: 0.4 })),
];

export function toSitemapSlug(value: string, maxLength = 60): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').substring(0, maxLength);
}
export function artistSitemapPath(name: string): string { return profileSeoPath('artist', name); }
export function venueSitemapPath(name: string): string { return profileSeoPath('venue', name); }
export function eventSitemapPath(id: number): string {
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error('Invalid event ID');
  return `/events/${id}`;
}
export function merchSitemapPath(title: string, id: number): string { return merchItemPath(title, id); }
function toLastModified(value: Date | string | null | undefined): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
function deduplicatePages(pages: SitemapPage[]): SitemapPage[] {
  const unique = new Map<string, SitemapPage>();
  for (const page of pages) {
    if (!page.url || (page.url !== '/' && page.url.endsWith('/')) || isSeoIndexExcluded(page.url)) continue;
    const existing = unique.get(page.url);
    if (!existing || (page.lastmod && (!existing.lastmod || page.lastmod > existing.lastmod))) unique.set(page.url, page);
  }
  return [...unique.values()];
}

// Exceeding this bounded query means the inventory needs paging/segmentation;
// fail rather than silently publishing a truncated sitemap as complete.
const SOURCE_LIMIT = 10000;
const LAST_GOOD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
function requireComplete<T>(rows: T[]): T[] {
  if (rows.length >= SOURCE_LIMIT) throw new Error('SitemapSourceLimitReached');
  return rows;
}

/** Purely read-only queries: deliberately does not invoke public services' schema ensure helpers. */
async function loadPublicPages(): Promise<SitemapPage[]> {
  const database = await getDb();
  if (!database) throw new Error('SitemapSourceUnavailable');
  // A failed privacy filter is a failed refresh, never permission to expose team profiles.
  const teamMembers = await database.select({ userId: artistTeamMembers.userId }).from(artistTeamMembers).where(ne(artistTeamMembers.role, 'owner'));
  const teamUserIds = new Set(teamMembers.map(member => member.userId));
  const publicCreator = (name: string, userId: number) => Boolean(toSitemapSlug(name)) && !teamUserIds.has(userId) && !name.toLowerCase().includes('team member');
  const artists = requireComplete(await database.select({ userId: artistProfiles.userId, artistName: artistProfiles.artistName, updatedAt: artistProfiles.updatedAt })
    .from(artistProfiles).orderBy(desc(artistProfiles.updatedAt)).limit(SOURCE_LIMIT));
  const venues = requireComplete(await database.select({ organizationName: venueProfiles.organizationName, updatedAt: venueProfiles.updatedAt })
    .from(venueProfiles).where(eq(venueProfiles.isListed, true)).orderBy(desc(venueProfiles.updatedAt)).limit(SOURCE_LIMIT));
  const publicEvents = requireComplete(await database.select({ id: events.id, updatedAt: events.updatedAt })
    .from(events).where(and(eq(events.isPublic, true), ne(events.status, 'cancelled'))).orderBy(desc(events.updatedAt)).limit(SOURCE_LIMIT));
  const posts = requireComplete(await database.select({ slug: blogPosts.slug, updatedAt: blogPosts.updatedAt, publishedAt: blogPosts.publishedAt })
    .from(blogPosts).where(eq(blogPosts.status, 'published')).orderBy(desc(blogPosts.publishedAt)).limit(SOURCE_LIMIT));
  const merchandise = requireComplete(await database.select({ id: merchItems.id, title: merchItems.title, updatedAt: merchItems.updatedAt })
    .from(merchItems).where(eq(merchItems.isActive, true)).orderBy(desc(merchItems.updatedAt)).limit(SOURCE_LIMIT));
  const experiences = requireComplete(await database.select({ id: ologyLiveExperiences.id, updatedAt: ologyLiveExperiences.updatedAt })
    .from(ologyLiveExperiences).where(eq(ologyLiveExperiences.isActive, true)).orderBy(desc(ologyLiveExperiences.updatedAt)).limit(SOURCE_LIMIT));
  // Same publication, creator-account and non-owner-team criteria as findPublicMusicRelease.
  const releases = requireComplete(await database.select({ id: artistReleases.id, title: artistReleases.title, artistName: artistProfiles.artistName,
    artistUserId: artistProfiles.userId, updatedAt: artistReleases.updatedAt, publishedAt: artistReleases.publishedAt })
    .from(artistReleases).innerJoin(artistProfiles, eq(artistProfiles.id, artistReleases.artistId)).innerJoin(users, eq(users.id, artistProfiles.userId))
    .where(and(eq(artistReleases.status, 'published'), or(eq(users.role, 'artist'), eq(users.role, 'admin'))))
    .orderBy(desc(artistReleases.updatedAt)).limit(SOURCE_LIMIT));
  // getPortfolioVideo exposes active clips with a real joined artist profile; no private draft/processing/removed clips.
  const videos = requireComplete(await database.select({ id: videoPortfolio.id, title: videoPortfolio.title, updatedAt: videoPortfolio.updatedAt })
    .from(videoPortfolio).innerJoin(artistProfiles, eq(artistProfiles.id, videoPortfolio.artistProfileId))
    .where(eq(videoPortfolio.status, 'active')).orderBy(desc(videoPortfolio.updatedAt)).limit(SOURCE_LIMIT));

  const page = (url: string, updatedAt?: Date | string | null, priority = 0.7, changefreq: SitemapPage['changefreq'] = 'weekly'): SitemapPage => ({ url, changefreq, priority, lastmod: toLastModified(updatedAt) });
  return [
    ...artists.filter(a => publicCreator(a.artistName, a.userId)).map(a => page(artistSitemapPath(a.artistName), a.updatedAt, 0.8)),
    ...venues.filter(v => Boolean(toSitemapSlug(v.organizationName))).map(v => page(venueSitemapPath(v.organizationName), v.updatedAt, 0.8)),
    ...publicEvents.filter(e => Number.isSafeInteger(e.id) && e.id > 0).map(e => page(eventSitemapPath(e.id), e.updatedAt)),
    ...posts.filter(p => Boolean(p.slug.trim())).map(p => page(`/blog/${p.slug}`, p.updatedAt || p.publishedAt, 0.7, 'monthly')),
    ...merchandise.filter(m => Boolean(toSitemapSlug(m.title, 80))).map(m => page(merchSitemapPath(m.title, m.id), m.updatedAt)),
    ...experiences.map(e => page(`/ology-live/${e.id}`, e.updatedAt)),
    ...releases.filter(r => publicCreator(r.artistName, r.artistUserId)).map(r => page(musicReleasePath(r.title, r.id), r.updatedAt || r.publishedAt)),
    ...videos.map(v => page(portfolioVideoPath(v.title, v.id), v.updatedAt)),
  ];
}

/** Each application/router owns an isolated last-known-good complete snapshot. */
export function createSitemapRouter() {
  const router = Router();
  let lastGood: { xml: string; at: number } | undefined;
  router.get('/sitemap.xml', async (_req, res: Response) => {
    try {
      const dynamic = await loadPublicPages();
      const guides: SitemapPage[] = PROFESSIONAL_GUIDES.map(guide => ({ url: `/guides/${guide.slug}`, changefreq: 'monthly', priority: 0.7, lastmod: toLastModified(guide.reviewedAt) }));
      const pages = deduplicatePages([...PUBLIC_STATIC_PAGES, ...guides, ...dynamic]);
      if (pages.length > 50000) throw new Error('SitemapUrlLimitReached');
      const xml = generateSitemapXml(SEO_ORIGIN, pages);
      if (Buffer.byteLength(xml, 'utf8') > 50 * 1024 * 1024) throw new Error('SitemapByteLimitReached');
      lastGood = { xml, at: Date.now() };
      res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=3600', 'X-Sitemap-Cache': 'fresh' }).send(xml);
    } catch (error) {
      console.error('Error refreshing complete sitemap', { kind: error instanceof Error ? error.name : 'UnknownError' });
      if (lastGood && Date.now() - lastGood.at <= LAST_GOOD_MAX_AGE_MS) {
        // Never extend CDN freshness or overwrite the complete snapshot with a partial inventory.
        return res.set({ 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'no-store', 'X-Sitemap-Cache': 'stale', 'Warning': '110 - "Response is stale"' }).send(lastGood.xml);
      }
      res.status(503).set({ 'Cache-Control': 'no-store', 'Retry-After': '300' }).type('text/plain').send('Sitemap temporarily unavailable');
    }
  });
  router.get('/robots.txt', (_req, res) => {
    res.set({ 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'public, max-age=3600' }).send(ROBOTS_TXT);
  });
  return router;
}

const ROBOTS_TXT = `# Robots.txt for OlogyWood
# Rules below apply to search and social crawlers alike; robots rules are not authorization.
User-agent: *
Allow: /
Allow: /discover
Allow: /experiences
Allow: /shop
Allow: /community
Allow: /browse
Allow: /artist/
Allow: /venue/
Allow: /venues
Allow: /events
Allow: /events/
Allow: /ology-live
Allow: /merch/
Allow: /music/
Allow: /portfolio-video/
Allow: /fan-club-discovery
Allow: /guides/
Allow: /pricing
Allow: /how-it-works
Allow: /sell-music
Allow: /sponsor-opportunities
Allow: /edu
Allow: /blog
Allow: /blog/
Allow: /about
Allow: /contact
Allow: /faq
Allow: /help
Allow: /terms-of-service
Allow: /privacy-policy
Allow: /cookies
Allow: /accessibility
Allow: /dmca
Allow: /disclaimer
Allow: /creator-rights
Allow: /community-guidelines
Allow: /api/og-page/
Allow: /api/og-image/

# Private tools and account routes
Disallow: /admin
Disallow: /admin/payouts
Disallow: /blogger-dashboard
Disallow: /dashboard
Disallow: /nil-compliance
Disallow: /venue-dashboard
Disallow: /workspace
Disallow: /my-ology
Disallow: /settings
Disallow: /account
Disallow: /team
Disallow: /messages
Disallow: /messages/
Disallow: /notifications
Disallow: /bookings
Disallow: /my-bookings
Disallow: /booking/
Disallow: /booking-confirmation
Disallow: /contracts
Disallow: /disputes
Disallow: /earnings
Disallow: /earnings-dashboard
Disallow: /venue-invoices
Disallow: /rider-builder
Disallow: /releases
Disallow: /content-releases
Disallow: /rider-templates
Disallow: /saved-riders
Disallow: /riders
Disallow: /favorites
Disallow: /following
Disallow: /availability
Disallow: /profile/edit
Disallow: /artists/*/history
Disallow: /events/create
Disallow: /events/*/edit
Disallow: /events/*/tickets
Disallow: /events/*/check-in
Disallow: /venue/events/create
Disallow: /ology-live/dashboard
Disallow: /ology-live/my-sessions
Disallow: /ology-live/earnings
Disallow: /merch$
Disallow: /merch-orders
Disallow: /projects
Disallow: /promote
Disallow: /sponsor-dashboard
Disallow: /sponsor-analytics
Disallow: /media-kit
Disallow: /my-tickets
Disallow: /my-purchases
Disallow: /my-music
Disallow: /fan-club$
Disallow: /fan-club/
Disallow: /purchase-success
Disallow: /tickets/confirmation/
Disallow: /tickets/accept/
Disallow: /verify-email
Disallow: /revert-email
Disallow: /reset-password
Disallow: /unsubscribe
Disallow: /onboarding
Disallow: /get-started
Disallow: /artist-tax-reporting
Disallow: /edu/verify

# Do not broadly open authenticated RPC/API routes for crawling.
Disallow: /api/
Disallow: /trpc/
Disallow: /auth/
Disallow: /_deprecated/
Crawl-delay: 1
Sitemap: ${SEO_ORIGIN}/sitemap.xml`;

function generateSitemapXml(baseUrl: string, pages: SitemapPage[]): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${pages.map(page => `  <url>
    <loc>${escapeXml(`${baseUrl}${page.url}`)}</loc>${page.lastmod ? `\n    <lastmod>${escapeXml(page.lastmod)}</lastmod>` : ''}
    <changefreq>${page.changefreq}</changefreq>
    <priority>${page.priority}</priority>
  </url>`).join('\n')}
</urlset>`;
}
function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}
export default createSitemapRouter();
