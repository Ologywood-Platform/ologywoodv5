import { EDU_SHARE_DESCRIPTION, EDU_SHARE_IMAGE, EDU_SHARE_TITLE } from './eduShare';
import { PROFESSIONAL_GUIDE_METADATA } from './professionalGuideMeta';

/** Public SEO URLs must never be derived from a request Host or preview origin. */
export const SEO_ORIGIN = 'https://www.ologywood.com';
export const SEO_DEFAULT_IMAGE = 'https://www.ologywood.com/manus-storage/ologywood-platform-og-2026-10-10_b5a657bf.png';
export const SEO_HOME_TITLE = 'Book Independent Artists & Live Talent | OlogyWood';
export const SEO_HOME_DESCRIPTION = 'Discover independent artists, book live talent, manage riders and contracts, and sell music, tickets and merch with OlogyWood.';
/** Concise homepage topics for audit compatibility, not a search-ranking factor. */
export const SEO_HOME_KEYWORD_PHRASES = [
  'book independent artists', 'live talent discovery', 'venue booking management',
  'artist booking contracts', 'technical riders', 'sell music directly to fans',
  'event ticketing', 'creator merchandise sales', 'fan club memberships', 'paid virtual sessions',
] as const;
export const SEO_HOME_KEYWORDS = SEO_HOME_KEYWORD_PHRASES.join(', ');

function plainText(value: string | null | undefined): string {
  const entities: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“' };
  return (value || '')
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
      if (entity[0] !== '#') return entities[entity.toLowerCase()] ?? match;
      const point = entity[1].toLowerCase() === 'x' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
      return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff) ? String.fromCodePoint(point) : ' ';
    })
    .replace(/(^|\s)[#>*_`~]+/g, '$1')
    .replace(/[*_`~]+(?=\s|[.,!?]|$)/g, '')
    .replace(/[\u0000-\u001f\u007f\u200b-\u200d\ufeff]/g, ' ')
    .replace(/\s+/g, ' ').trim();
}

/** Plain-text 50–160 character copy, cut at a human word boundary. */
export function seoDescription(text: string | null | undefined, fallback = SEO_HOME_DESCRIPTION): string {
  let description = plainText(text);
  const context = plainText(fallback) || SEO_HOME_DESCRIPTION;
  if (description.length < 50) description = description ? `${description} ${context}` : context;
  if (description.length < 50) description = `${description} ${SEO_HOME_DESCRIPTION}`;
  if (description.length <= 160) return description;
  const candidate = description.slice(0, 161);
  const boundary = candidate.lastIndexOf(' ');
  // Never split a long unbroken token or use it as the entire description.
  if (boundary < 50) return seoDescription(context === description ? SEO_HOME_DESCRIPTION : context, SEO_HOME_DESCRIPTION);
  const result = candidate.slice(0, boundary).replace(/[\s,;:\-–—]+$/, '');
  return result.length >= 50 ? result : SEO_HOME_DESCRIPTION;
}

/** Keep the established name-only, 60-character profile URL contract. */
export function profileSeoPath(kind: 'artist' | 'venue', name: string, id?: number): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').substring(0, 60);
  return `/${kind}/${slug || (Number.isSafeInteger(id) && id! > 0 ? id : kind)}`;
}

function splitPath(value: string): { path: string; search: string } {
  try {
    const url = new URL(value, SEO_ORIGIN);
    return { path: url.pathname.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/', search: url.search };
  } catch {
    return { path: '/', search: '' };
  }
}

const PRIVATE_ROOTS = [
  '/get-started', '/onboarding', '/profile', '/dashboard', '/nil-compliance', '/venue-dashboard',
  '/verify-email', '/revert-email', '/reset-password', '/earnings', '/earnings-dashboard',
  '/venue-invoices', '/admin', '/blogger-dashboard', '/workspace', '/my-ology', '/artist-tax-reporting',
  '/booking', '/booking-confirmation', '/bookings', '/book', '/contracts', '/releases', '/content-releases',
  '/my-bookings', '/my-purchases', '/my-music', '/my-tickets', '/tickets', '/purchase-success',
  '/merch-orders', '/merch', '/projects', '/fan-club', '/rider-builder', '/rider-templates', '/saved-riders',
  '/favorites', '/riders', '/messages', '/notifications', '/following', '/availability', '/unsubscribe',
  '/settings', '/team', '/disputes', '/promote', '/media-kit', '/sponsor-dashboard', '/sponsor-analytics',
  '/artists', '/edu/verify', '/ology-live/dashboard', '/ology-live/my-sessions', '/ology-live/earnings',
];

export function isPrivateSeoPath(path: string): boolean {
  let pathname = splitPath(path).path;
  try { pathname = decodeURIComponent(pathname); } catch { /* malformed paths remain unrecognized */ }
  pathname = pathname.toLowerCase().replace(/\/+$/, '');
  // /merch is a private management page; /merch/:slug is a public product.
  if (/^\/merch\/[^/]+$/.test(pathname)) return false;
  return PRIVATE_ROOTS.some(root => pathname === root || pathname.startsWith(root + '/'))
    || /^\/events\/(?:create(?:\/|$)|[^/]+\/(?:edit|tickets|check-in)(?:\/|$))/.test(pathname)
    || /^\/venue\/events(?:\/|$)/.test(pathname);
}

const ALIASES: Record<string, string> = { '/home': '/', '/privacy': '/privacy-policy', '/terms': '/terms-of-service' };
const PAGINATED_PATHS = new Set(['/browse', '/venues', '/events', '/blog', '/ology-live', '/fan-club-discovery']);

/** Return a canonical path, stripping UI/filter state but retaining public page 2+. */
export function canonicalSeoPath(path: string, search?: string): string {
  const parsed = splitPath(path);
  const pathname = ALIASES[parsed.path] || parsed.path.replace(/^\/venues\//, '/venue/');
  const params = new URLSearchParams(search ?? parsed.search);
  const pages = params.getAll('page');
  if (!isPrivateSeoPath(pathname) && PAGINATED_PATHS.has(pathname) && pages.length === 1 && /^[1-9]\d*$/.test(pages[0])) {
    const page = Number(pages[0]);
    if (Number.isSafeInteger(page) && page > 1) return `${pathname}?page=${page}`;
  }
  return pathname;
}

export type StaticSeo = { title: string; description: string; path: string; image?: string; keywords?: string };
const STATIC_SEO: Record<string, Omit<StaticSeo, 'path'>> = {
  '/': { title: SEO_HOME_TITLE, description: SEO_HOME_DESCRIPTION, keywords: SEO_HOME_KEYWORDS },
  '/discover': { title: 'Discover Talent and Opportunities | OlogyWood', description: 'Discover artists, venues, events, and creative opportunities on OlogyWood.' },
  '/experiences': { title: 'Creative Experiences | OlogyWood', description: 'Explore live and digital experiences from independent creators on OlogyWood.' },
  '/shop': { title: 'Creator Shop | OlogyWood', description: 'Shop music, merch, books, and digital releases directly from independent creators on OlogyWood.' },
  '/community': { title: 'Creator Community | OlogyWood', description: 'Connect with independent creators, fans, and opportunities across the OlogyWood community.' },
  '/browse': { title: 'Browse Artists — Find & Book Talent | OlogyWood', description: 'Discover and book talented performing artists for your events. Search by genre, location, and availability.' },
  '/venues': { title: 'Browse Venues | OlogyWood', description: 'Discover venues looking for talented performers and explore booking opportunities on OlogyWood.' },
  '/events': { title: 'Discover Events | OlogyWood', description: 'Explore upcoming live events, concerts, and performances. Find events near you and buy tickets directly from creators.' },
  '/ology-live': { title: 'Ology Live Experiences | OlogyWood', description: 'Discover live digital experiences, sessions, and performances from independent creators on OlogyWood.' },
  '/fan-club-discovery': { title: 'Discover Fan Clubs | OlogyWood', description: 'Explore creator Fan Clubs on OlogyWood and find communities, membership details, and updates from independent talent.' },
  '/pricing': { title: 'Pricing — Simple, Transparent Plans | OlogyWood', description: 'Compare OlogyWood plans for artist bookings, direct-to-fan sales, audience growth, riders, contracts, and creator tools.' },
  '/how-it-works': { title: 'How OlogyWood Works | Artist Booking and Creator Commerce', description: 'Learn how OlogyWood helps creators build profiles, manage bookings, sell directly to fans, and grow their audience.' },
  '/faq': { title: 'FAQ | OlogyWood', description: 'Answers about artist bookings, payments, riders, contracts, events, tickets, merch, and creator tools on OlogyWood.' },
  '/help': { title: 'Help Center | OlogyWood', description: 'Get help with your OlogyWood account, bookings, riders, contracts, payments, events, and creator tools.' },
  '/contact': { title: 'Contact OlogyWood | Creator and Venue Support', description: 'Contact the OlogyWood team about artist bookings, venue partnerships, creator commerce, and platform support.' },
  '/about': { title: 'Our Story - Gary Chisolm, Founder of OlogyWood', description: 'Meet Gary Chisolm, the artist, songwriter, producer, and audio engineer who founded OlogyWood to help independent talent build opportunities.' },
  '/sell-music': { title: 'Sell Your Music Directly to Fans | OlogyWood', description: 'Release and sell singles directly from your OlogyWood profile with direct-to-fan tools and a simple platform fee.' },
  '/sponsor-opportunities': { title: 'Sponsor Opportunities | OlogyWood', description: 'Connect brands and sponsors with independent creators, artists, events, and entertainment opportunities on OlogyWood.' },
  '/blog': { title: 'OlogyWood Blog | Creator Economy and Entertainment Insights', description: 'Read OlogyWood announcements, creator guides, industry insights, and direct-to-fan growth ideas.' },
  '/edu': { title: EDU_SHARE_TITLE, description: EDU_SHARE_DESCRIPTION, image: EDU_SHARE_IMAGE },
  '/edu/apply': { title: 'OlogyWood EDU — Get Started', description: 'Tell OlogyWood whether you are a student interested in EDU or a school exploring a pilot.' },
  '/privacy-policy': { title: 'Privacy Policy | OlogyWood', description: 'Read the OlogyWood privacy policy to learn about personal information, account data, and how the platform handles privacy.' },
  '/terms-of-service': { title: 'Terms of Service | OlogyWood', description: 'Read the OlogyWood terms of service for information about platform use, user responsibilities, bookings, and creator services.' },
  '/cookies': { title: 'Cookie Policy | OlogyWood', description: 'Read the OlogyWood cookie policy for information about cookies and related technologies used on the platform.' },
  '/accessibility': { title: 'Accessibility | OlogyWood', description: 'Learn about accessibility at OlogyWood and how to contact the team about barriers when using the platform.' },
  '/dmca': { title: 'DMCA Policy | OlogyWood', description: 'Read the OlogyWood DMCA policy for information about copyright concerns, notices, and content on the platform.' },
  '/disclaimer': { title: 'Disclaimer | OlogyWood', description: 'Read the OlogyWood platform disclaimer and legal notices before using creator, booking, and commerce services.' },
  '/creator-rights': { title: 'Creator Rights | OlogyWood', description: 'Learn about OlogyWood creator rights, ownership, authorship, attribution, consent, and respect for independent creative work.' },
  '/community-guidelines': { title: 'Community Guidelines | OlogyWood', description: 'Read the OlogyWood community guidelines and standards for a safe, respectful, and professional platform for all users.' },
};

export function getStaticSeo(path: string): StaticSeo | null {
  const canonical = canonicalSeoPath(path);
  const pathname = canonical.split('?')[0];
  const guide = PROFESSIONAL_GUIDE_METADATA.find(item => pathname === `/guides/${item.slug}`);
  const entry = STATIC_SEO[pathname] || (guide ? { title: `${guide.title} | OlogyWood`, description: guide.description } : null);
  if (!entry) return null;
  const page = new URLSearchParams(canonical.split('?')[1]).get('page');
  return { ...entry, title: page ? `${entry.title} — Page ${page}` : entry.title, description: seoDescription(entry.description), path: canonical, image: ('image' in entry && entry.image) || SEO_DEFAULT_IMAGE };
}

/** Recognized public shapes only; unknown pages must not be made indexable by navigation. */
export function isPublicSeoPath(path: string): boolean {
  const pathname = canonicalSeoPath(path).split('?')[0];
  if (isPrivateSeoPath(pathname)) return false;
  return Boolean(STATIC_SEO[pathname])
    || PROFESSIONAL_GUIDE_METADATA.some(item => pathname === `/guides/${item.slug}`)
    || /^\/(?:artist|venue)\/[^/]+$/.test(pathname)
    || /^\/artist\/[^/]+\/(?:portfolio|sandbox)$/.test(pathname)
    || /^\/(?:events|blog|merch|music|portfolio-video|ology-live)\/[^/]+$/.test(pathname);
}
