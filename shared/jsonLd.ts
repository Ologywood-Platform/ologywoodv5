import { SEO_ORIGIN, profileSeoPath } from './seo';
import { musicReleasePath } from './musicReleaseShare';

const SITE_NAME = 'Ologywood';
const SITE_LOGO = 'https://files.manuscdn.com/user_upload_by_module/session_file/310519663275372790/yZNBAlaBsVCCLvfC.jpg';
type JsonLd = Record<string, any>;
type DateValue = Date | string | null;

function absoluteUrl(path: string, baseUrl = SEO_ORIGIN): string {
  return new URL(path, `${baseUrl.replace(/\/+$/, '')}/`).href;
}
function isoDate(value?: DateValue): string | undefined {
  if (!value) return undefined;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}
function addRating(data: JsonLd, value?: string | number | null, count?: number | null) {
  const rating = Number(value);
  if (Number.isFinite(rating) && rating > 0 && rating <= 5 && count && count > 0) {
    data.aggregateRating = { '@type': 'AggregateRating', ratingValue: rating.toFixed(1), bestRating: '5', worstRating: '1', ratingCount: count };
  }
}
/** `artist` is the platform's explicit Music Artist category; absence is not proof of a band. */
export function creatorSchemaType(talentType?: string | null): 'MusicGroup' | 'Person' {
  return talentType === 'artist' ? 'MusicGroup' : 'Person';
}
export interface ArtistJsonLdData {
  id: number;
  artistName: string;
  talentType?: string | null;
  bio?: string | null;
  genre?: unknown;
  location?: string | null;
  profilePhotoUrl?: string | null;
  averageRating?: string | number | null;
  reviewCount?: number | null;
  /** A booking rate is not an attendee ticket price. Retained for caller compatibility. */
  performanceRate?: string | null;
}
export function generateArtistJsonLd(artist: ArtistJsonLdData, baseUrl = SEO_ORIGIN): JsonLd {
  const type = creatorSchemaType(artist.talentType);
  const data: JsonLd = { '@context': 'https://schema.org', '@type': type, name: artist.artistName, url: absoluteUrl(profileSeoPath('artist', artist.artistName, artist.id), baseUrl) };
  if (artist.bio) data.description = artist.bio.substring(0, 500);
  if (artist.profilePhotoUrl) data.image = artist.profilePhotoUrl;
  if (type === 'MusicGroup' && Array.isArray(artist.genre) && artist.genre.length) data.genre = artist.genre;
  if (artist.location) data[type === 'Person' ? 'homeLocation' : 'location'] = { '@type': 'Place', name: artist.location };
  // Person does not support aggregateRating; do not misrepresent a person as a business for stars.
  if (type === 'MusicGroup') addRating(data, artist.averageRating, artist.reviewCount);
  return data;
}
export interface VenueJsonLdData {
  id: number;
  organizationName: string;
  bio?: string | null;
  location?: string | null;
  profilePhotoUrl?: string | null;
  venueType?: string | null;
  capacity?: number | null;
  averageRating?: string | number | null;
  reviewCount?: number | null;
}
export function generateVenueJsonLd(venue: VenueJsonLdData, baseUrl = SEO_ORIGIN): JsonLd {
  const data: JsonLd = { '@context': 'https://schema.org', '@type': 'EventVenue', name: venue.organizationName, url: absoluteUrl(profileSeoPath('venue', venue.organizationName, venue.id), baseUrl) };
  if (venue.bio) data.description = venue.bio.substring(0, 500);
  if (venue.profilePhotoUrl) data.image = venue.profilePhotoUrl;
  // The public profile stores a location label, not a verified structured postal address.
  if (venue.location) data.address = venue.location;
  if (venue.capacity && venue.capacity > 0) data.maximumAttendeeCapacity = venue.capacity;
  addRating(data, venue.averageRating, venue.reviewCount);
  return data;
}
export type OfferAvailability = 'InStock' | 'OutOfStock' | 'PreOrder' | 'SoldOut';
export interface TicketOfferJsonLdData {
  price: string | number;
  priceCurrency: string;
  url?: string;
  name?: string;
  availability?: OfferAvailability;
  validFrom?: DateValue;
}
function offerJsonLd(offer: TicketOfferJsonLdData, fallbackUrl: string, baseUrl: string): JsonLd | undefined {
  if (String(offer.price).trim() === '' || !Number.isFinite(Number(offer.price)) || Number(offer.price) < 0 || !/^[A-Za-z]{3}$/.test(offer.priceCurrency)) return undefined;
  const data: JsonLd = { '@type': 'Offer', price: Number(offer.price).toFixed(2), priceCurrency: offer.priceCurrency.toUpperCase(), url: absoluteUrl(offer.url || fallbackUrl, baseUrl) };
  if (offer.name) data.name = offer.name;
  if (offer.availability && ['InStock', 'OutOfStock', 'PreOrder', 'SoldOut'].includes(offer.availability)) data.availability = `https://schema.org/${offer.availability}`;
  const validFrom = isoDate(offer.validFrom);
  if (validFrom) data.validFrom = validFrom;
  return data;
}
export interface EventJsonLdData {
  id: number;
  eventTitle: string;
  description?: string | null;
  eventDate?: DateValue;
  eventTime?: string | null;
  eventEndTime?: string | null;
  location?: string | null;
  eventType?: string | null;
  capacity?: number | null;
  rate?: string | null;
  artistName?: string | null;
  artistTalentType?: string | null;
  status?: string | null;
  coverImageUrl?: string | null;
  attendanceMode?: 'online' | 'offline' | 'mixed';
  isOnline?: boolean;
  onlineUrl?: string | null;
  ticketOffers?: TicketOfferJsonLdData[];
}
export function generateEventJsonLd(event: EventJsonLdData, baseUrl = SEO_ORIGIN): JsonLd {
  const url = absoluteUrl(`/events/${event.id}`, baseUrl);
  const data: JsonLd = { '@context': 'https://schema.org', '@type': 'Event', name: event.eventTitle, url };
  if (event.description) data.description = event.description.substring(0, 500);
  const status: Record<string, string> = { available: 'EventScheduled', booked: 'EventScheduled', scheduled: 'EventScheduled', cancelled: 'EventCancelled', canceled: 'EventCancelled', postponed: 'EventPostponed', rescheduled: 'EventRescheduled' };
  if (event.status && status[event.status]) data.eventStatus = `https://schema.org/${status[event.status]}`;
  const mode = event.attendanceMode || (event.isOnline === true ? 'online' : event.isOnline === false ? 'offline' : undefined);
  const attendance = { online: 'OnlineEventAttendanceMode', offline: 'OfflineEventAttendanceMode', mixed: 'MixedEventAttendanceMode' };
  if (mode) data.eventAttendanceMode = `https://schema.org/${attendance[mode]}`;
  const date = isoDate(event.eventDate)?.slice(0, 10);
  if (date) {
    data.startDate = event.eventTime ? `${date}T${event.eventTime}` : date;
    if (event.eventEndTime) data.endDate = `${date}T${event.eventEndTime}`;
  }
  const locations: JsonLd[] = [];
  if (event.location && mode !== 'online') locations.push({ '@type': 'Place', name: event.location, address: event.location });
  if (event.onlineUrl && (mode === 'online' || mode === 'mixed')) locations.push({ '@type': 'VirtualLocation', url: event.onlineUrl });
  if (locations.length) data.location = locations.length === 1 ? locations[0] : locations;
  if (event.artistName) data.performer = { '@type': creatorSchemaType(event.artistTalentType), name: event.artistName };
  const offers = (event.ticketOffers || []).map(offer => offerJsonLd(offer, url, baseUrl)).filter(Boolean);
  if (offers.length) data.offers = offers;
  if (event.capacity && event.capacity > 0) data.maximumAttendeeCapacity = event.capacity;
  if (event.coverImageUrl) data.image = absoluteUrl(event.coverImageUrl, baseUrl);
  // Neither the artist's booking rate, a platform logo, nor a presumed organizer is an event fact.
  return data;
}
export interface ArticleJsonLdData {
  title: string;
  url?: string;
  slug?: string;
  description?: string | null;
  excerpt?: string | null;
  coverImageUrl?: string | null;
  authorName?: string | null;
  publishedAt?: DateValue;
  updatedAt?: DateValue;
}
/** Call only after checking publication and only with facts visible on the article. */
export function generateArticleJsonLd(article: ArticleJsonLdData, baseUrl = SEO_ORIGIN): JsonLd {
  const data: JsonLd = { '@context': 'https://schema.org', '@type': 'BlogPosting', headline: article.title };
  const path = article.url || (article.slug ? `/blog/${article.slug}` : undefined);
  if (path) { data.url = absoluteUrl(path, baseUrl); data.mainEntityOfPage = data.url; }
  const description = article.description || article.excerpt;
  if (description) data.description = description;
  if (article.coverImageUrl) data.image = absoluteUrl(article.coverImageUrl, baseUrl);
  if (article.authorName) data.author = { '@type': 'Person', name: article.authorName };
  const published = isoDate(article.publishedAt);
  const modified = isoDate(article.updatedAt);
  if (published) data.datePublished = published;
  if (modified) data.dateModified = modified;
  return data;
}
export interface ProductJsonLdData {
  title: string;
  url: string;
  description?: string | null;
  imageUrl?: string | null;
  productType?: 'Product' | 'Book';
  authorName?: string | null;
  isbn?: string | null;
  priceInCents?: number | null;
  currency?: string | null;
  availability?: OfferAvailability;
}
/** Does not infer stock, seller, ratings, ISBN, or pricing from a booking rate. */
export function generateProductJsonLd(product: ProductJsonLdData, baseUrl = SEO_ORIGIN): JsonLd {
  const data: JsonLd = { '@context': 'https://schema.org', '@type': product.productType || 'Product', name: product.title, url: absoluteUrl(product.url, baseUrl) };
  if (product.description) data.description = product.description;
  if (product.imageUrl) data.image = absoluteUrl(product.imageUrl, baseUrl);
  if (product.productType === 'Book') {
    if (product.authorName) data.author = { '@type': 'Person', name: product.authorName };
    if (product.isbn) data.isbn = product.isbn;
  }
  if (typeof product.priceInCents === 'number' && Number.isSafeInteger(product.priceInCents) && product.priceInCents >= 0 && product.currency) {
    const offer = offerJsonLd({ price: product.priceInCents / 100, priceCurrency: product.currency, availability: product.availability }, data.url, baseUrl);
    if (offer) data.offers = offer;
  }
  return data;
}
export function generateMusicRecordingJsonLd(release: {
  id: number; title: string; artistName: string; artistId: number; artistTalentType?: string | null;
  genre?: string | null; description?: string | null; coverArtUrl?: string | null;
  priceInCents: number; currency?: string; durationSeconds: number; publishedAt?: DateValue;
}, baseUrl = SEO_ORIGIN): JsonLd {
  const data: JsonLd = {
    '@context': 'https://schema.org', '@type': 'MusicRecording', name: release.title,
    url: absoluteUrl(musicReleasePath(release.title, release.id), baseUrl),
    byArtist: { '@type': creatorSchemaType(release.artistTalentType), name: release.artistName, url: absoluteUrl(profileSeoPath('artist', release.artistName, release.artistId), baseUrl) },
  };
  if (Number.isSafeInteger(release.durationSeconds) && release.durationSeconds > 0) data.duration = `PT${Math.floor(release.durationSeconds / 60)}M${release.durationSeconds % 60}S`;
  if (release.description) data.description = release.description.substring(0, 500);
  if (release.coverArtUrl) data.image = release.coverArtUrl;
  if (release.genre) data.genre = release.genre;
  const published = isoDate(release.publishedAt);
  if (published) data.datePublished = published;
  if (Number.isSafeInteger(release.priceInCents) && release.priceInCents >= 0 && release.currency) {
    const offer = offerJsonLd({ price: release.priceInCents / 100, priceCurrency: release.currency }, data.url, baseUrl);
    if (offer) data.offers = offer;
  }
  return data;
}
export function generateOrganizationJsonLd(baseUrl = SEO_ORIGIN): JsonLd {
  return { '@context': 'https://schema.org', '@type': 'Organization', name: SITE_NAME, url: baseUrl, logo: SITE_LOGO,
    description: 'Discover independent talent, manage bookings, and shop creator releases on OlogyWood.',
    contactPoint: { '@type': 'ContactPoint', contactType: 'customer service', url: absoluteUrl('/contact', baseUrl) } };
}
export function generateWebSiteJsonLd(baseUrl = SEO_ORIGIN): JsonLd {
  return { '@context': 'https://schema.org', '@type': 'WebSite', name: SITE_NAME, url: baseUrl,
    potentialAction: { '@type': 'SearchAction', target: { '@type': 'EntryPoint', urlTemplate: `${baseUrl.replace(/\/+$/, '')}/browse?q={search_term_string}` }, 'query-input': 'required name=search_term_string' } };
}
export interface BreadcrumbItem { name: string; url: string }
export function generateBreadcrumbJsonLd(items: BreadcrumbItem[], baseUrl = SEO_ORIGIN): JsonLd {
  return { '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: items.map((item, index) => ({ '@type': 'ListItem', position: index + 1, name: item.name, item: absoluteUrl(item.url, baseUrl) })) };
}
export interface FaqItem { question: string; answer: string }
export function generateFaqPageJsonLd(faqs: FaqItem[]): JsonLd {
  return { '@context': 'https://schema.org', '@type': 'FAQPage', mainEntity: faqs.map(faq => ({ '@type': 'Question', name: faq.question, acceptedAnswer: { '@type': 'Answer', text: faq.answer } })) };
}
/** Safe inside an HTML script raw-text element, including attacker-authored closing tags. */
export function serializeJsonLd(data: object): string {
  return JSON.stringify(data).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}
export function jsonLdToScriptTag(jsonLd: object | object[]): string {
  return (Array.isArray(jsonLd) ? jsonLd : [jsonLd]).map(item => `<script type="application/ld+json">${serializeJsonLd(item)}</script>`).join('\n  ');
}
