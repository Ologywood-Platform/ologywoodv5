import {
  SEO_DEFAULT_IMAGE, SEO_ORIGIN, canonicalSeoPath, getStaticSeo,
  isPrivateSeoPath, isPublicSeoPath, profileSeoPath, seoDescription,
} from '@shared/seo';
import { isSeoIndexExcluded } from '@shared/seoVisibility';

const DEFAULT_OG_IMAGE = SEO_DEFAULT_IMAGE;
const BASE_URL = SEO_ORIGIN;
const SITE_NAME = 'OlogyWood';

export interface MetaTagsConfig {
  title: string;
  description: string;
  keywords?: string;
  ogTitle?: string;
  ogDescription?: string;
  ogImage?: string;
  ogImageAlt?: string;
  ogUrl?: string;
  ogType?: string;
  twitterCard?: 'summary' | 'summary_large_image' | 'app' | 'player';
  twitterTitle?: string;
  twitterDescription?: string;
  twitterImage?: string;
  canonical?: string;
  noindex?: boolean;
}

/** Resolve canonical paths against the trusted origin, including explicit relative URLs. */
export function absoluteSeoUrl(value: string, search?: string): string {
  return SEO_ORIGIN + canonicalSeoPath(value, search);
}

function currentSeoPath(): string {
  return typeof window === 'undefined' ? '/' : window.location.pathname + window.location.search;
}

/** Canonical, OG URL and Twitter URL have one authority; image CDN URLs stay untouched. */
export function updateCanonicalTag(url: string) {
  const canonical = absoluteSeoUrl(url);
  const links = Array.from(document.querySelectorAll('link[rel="canonical"]'));
  const link = links.shift() || document.createElement('link');
  links.forEach(duplicate => duplicate.remove());
  link.setAttribute('rel', 'canonical');
  link.setAttribute('href', canonical);
  if (!link.parentNode) document.head.appendChild(link);
  updateMetaTag('og:url', canonical);
  updateMetaTag('twitter:url', canonical);
}

export function updateRobotsTag(noindex: boolean) {
  updateMetaTag('robots', noindex ? 'noindex, nofollow' : 'index, follow');
}

/** Update existing tags and remove duplicates left by the initial HTML or old effects. */
function updateMetaTag(name: string, content: string) {
  const tags = Array.from(document.querySelectorAll(`meta[name="${name}"], meta[property="${name}"]`));
  const tag = tags.shift() || document.createElement('meta');
  tags.forEach(duplicate => duplicate.remove());
  tag.setAttribute(name.startsWith('og:') ? 'property' : 'name', name);
  tag.removeAttribute(name.startsWith('og:') ? 'name' : 'property');
  tag.setAttribute('content', content);
  if (!tag.parentNode) document.head.appendChild(tag);
}

/** Shared static metadata wins over stale page-local copies; public detail metadata stays dynamic. */
export function setMetaTags(config: MetaTagsConfig) {
  if (typeof document === 'undefined') return;
  const current = currentSeoPath();
  const entry = config.noindex ? null : getStaticSeo(current);
  const title = entry?.title || config.title;
  const description = seoDescription(entry?.description || config.description);
  const canonical = entry?.path || config.canonical || config.ogUrl || current;
  document.title = title;
  updateMetaTag('description', description);
  updateMetaTag('og:title', entry?.title || config.ogTitle || title);
  updateMetaTag('og:description', seoDescription(entry?.description || config.ogDescription || description));
  updateMetaTag('twitter:title', entry?.title || config.twitterTitle || title);
  updateMetaTag('twitter:description', seoDescription(entry?.description || config.twitterDescription || description));
  const keywords = entry ? entry.keywords : config.keywords;
  if (!config.noindex && !isPrivateSeoPath(current) && isPublicSeoPath(current) && keywords?.trim()) updateMetaTag('keywords', keywords.trim());
  else document.querySelectorAll('meta[name="keywords"]').forEach(tag => tag.remove());
  const image = config.ogImage || entry?.image || DEFAULT_OG_IMAGE;
  updateMetaTag('og:type', config.ogType || 'website');
  updateMetaTag('og:site_name', SITE_NAME);
  updateMetaTag('og:image', image);
  updateMetaTag('og:image:secure_url', image);
  updateMetaTag('og:image:alt', config.ogImageAlt || config.ogTitle || title);
  updateMetaTag('og:image:width', '1200');
  updateMetaTag('og:image:height', '630');
  updateMetaTag('twitter:card', config.twitterCard || 'summary_large_image');
  updateMetaTag('twitter:image', config.twitterImage || image);
  updateMetaTag('twitter:image:alt', config.ogImageAlt || config.twitterTitle || title);
  updateCanonicalTag(canonical);
  updateRobotsTag(Boolean(config.noindex) || isPrivateSeoPath(current) || !isPublicSeoPath(current) || isSeoIndexExcluded(current) || isSeoIndexExcluded(canonical));
}

function staticMeta(path: string): MetaTagsConfig {
  const entry = getStaticSeo(path)!;
  return { title: entry.title, description: entry.description, keywords: entry.keywords, ogUrl: SEO_ORIGIN + entry.path, ogImage: entry.image };
}

export const pageMetaTags = {
  home: staticMeta('/'),
  browse: staticMeta('/browse'),
  events: staticMeta('/events'),
  pricing: staticMeta('/pricing'),
  howItWorks: staticMeta('/how-it-works'),
  faq: staticMeta('/faq'),
  help: staticMeta('/help'),
  contact: staticMeta('/contact'),
  about: { ...staticMeta('/about'), ogImageAlt: 'Gary Chisolm, founder of OlogyWood' },
  venues: staticMeta('/venues'),
  blog: staticMeta('/blog'),
  sellMusic: staticMeta('/sell-music'),
  artistProfile: (artistName: string, artistId?: number, artistImage?: string, bio?: string | null, location?: string | null): MetaTagsConfig => ({
    title: `${artistName} - Book on Ologywood`,
    description: seoDescription(bio, `${artistName}${location ? ` based in ${location}` : ''}. Explore this creator and booking opportunities on OlogyWood.`),
    keywords: `${artistName}, book artist, performer profile, event booking`,
    ogImage: artistImage || DEFAULT_OG_IMAGE,
    ogUrl: SEO_ORIGIN + profileSeoPath('artist', artistName, artistId),
    ogType: 'profile',
  }),
  venueProfile: (venueName: string, venueId?: number, venueImage?: string, description?: string | null, location?: string | null): MetaTagsConfig => ({
    title: `${venueName} | Ologywood`,
    description: seoDescription(description, `${venueName}${location ? ` in ${location}` : ''}. Explore this venue and artist booking opportunities on OlogyWood.`),
    keywords: `${venueName}, venue profile, event venue, booking venue`,
    ogImage: venueImage || DEFAULT_OG_IMAGE,
    ogUrl: SEO_ORIGIN + profileSeoPath('venue', venueName, venueId),
    ogType: 'business.business',
  }),
  eventDetail: (eventTitle: string, eventId?: number, eventImage?: string, eventDescription?: string, location?: string | null): MetaTagsConfig => ({
    title: `${eventTitle} | Ologywood Events`,
    description: seoDescription(eventDescription, `Discover ${eventTitle}${location ? ` at ${location}` : ''} on OlogyWood.`),
    keywords: `${eventTitle}, live event, concert, performance, tickets`,
    ogImage: eventImage || DEFAULT_OG_IMAGE,
    ogUrl: SEO_ORIGIN + (eventId ? `/events/${eventId}` : '/events'),
    ogType: 'event',
  }),
  login: { title: 'Login - OlogyWood', description: 'Sign in to your OlogyWood account to manage bookings, profiles, and messages.', ogUrl: SEO_ORIGIN + '/get-started', noindex: true },
  signup: { title: 'Sign Up - OlogyWood', description: 'Create an OlogyWood account as an artist or venue to manage your profile and bookings.', ogUrl: SEO_ORIGIN + '/get-started', noindex: true },
};

export { DEFAULT_OG_IMAGE, BASE_URL, SITE_NAME };
