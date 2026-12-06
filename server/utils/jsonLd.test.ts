import { describe, it, expect } from 'vitest';
import {
  generateArtistJsonLd, generateVenueJsonLd, generateEventJsonLd,
  generateArticleJsonLd, generateProductJsonLd, generateMusicRecordingJsonLd,
  generateOrganizationJsonLd, generateWebSiteJsonLd, jsonLdToScriptTag, serializeJsonLd,
} from './jsonLd';
import { buildArtistJsonLd, buildVenueJsonLd, buildEventJsonLd, buildHomepageJsonLd, buildArticleJsonLd, buildProductJsonLd } from '../../client/src/components/JsonLd';
import { profileSeoPath, SEO_ORIGIN } from '../../shared/seo';
import { artistSitemapPath, venueSitemapPath } from '../routes/sitemapRoutes';
import { isSeoIndexExcluded, SEO_INDEX_EXCLUDED_PATHS } from '../../shared/seoVisibility';

describe('Truthful shared JSON-LD', () => {
  it('uses MusicGroup only for the explicit Music Artist category', () => {
    const artist = { id: 1, artistName: 'Fixture Band', talentType: 'artist', genre: ['Rock'], averageRating: '4.5', reviewCount: 12 };
    const data = generateArtistJsonLd(artist);
    expect(data['@type']).toBe('MusicGroup');
    expect(data.genre).toEqual(['Rock']);
    expect(data.aggregateRating.ratingValue).toBe('4.5');
    expect(data.memberOf).toBeUndefined();
    expect(data.url).toBe(SEO_ORIGIN + artistSitemapPath(artist.artistName));
  });
  it.each(['athlete', 'visual_artist', 'author_writer', 'creator', 'entertainer', 'filmmaker', 'influencer', undefined, null])('does not label %s as a band', talentType => {
    const data = generateArtistJsonLd({ id: 2, artistName: 'Fixture Creator', talentType, genre: ['Painting'], averageRating: '4.5', reviewCount: 12, performanceRate: '1000' });
    expect(data['@type']).toBe('Person');
    expect(data.genre).toBeUndefined();
    expect(data.aggregateRating).toBeUndefined();
    expect(data.makesOffer).toBeUndefined();
  });
  it('omits unknown facts and bounds real biography content', () => {
    const data = generateArtistJsonLd({ id: 2, artistName: 'Fixture', bio: 'A'.repeat(600) });
    expect(data.description).toHaveLength(500);
    expect(data.image).toBeUndefined();
    expect(data.homeLocation).toBeUndefined();
  });
  it('uses the established canonical profile slug even for long names', () => {
    const name = 'Long Name '.repeat(20);
    expect(generateArtistJsonLd({ id: 12, artistName: name }).url).toBe(SEO_ORIGIN + artistSitemapPath(name));
    expect(generateVenueJsonLd({ id: 13, organizationName: name }).url).toBe(SEO_ORIGIN + venueSitemapPath(name));
    expect(profileSeoPath('artist', name)).toHaveLength('/artist/'.length + 60);
  });
  it('includes genuine venue facts without inventing a postal locality or extra schema type', () => {
    const data = generateVenueJsonLd({ id: 4, organizationName: 'Fixture Venue', location: 'New York, NY', capacity: 100, venueType: 'Club', averageRating: '4.8', reviewCount: 4 });
    expect(data['@type']).toBe('EventVenue');
    expect(data.url).toBe(SEO_ORIGIN + '/venue/fixture-venue');
    expect(data.address).toBe('New York, NY');
    expect(data.maximumAttendeeCapacity).toBe(100);
    expect(data.aggregateRating.ratingValue).toBe('4.8');
    expect(data.additionalType).toBeUndefined();
  });
  it('does not emit invalid ratings', () => {
    for (const averageRating of ['0', '6', 'invalid', '-1']) expect(generateVenueJsonLd({ id: 4, organizationName: 'Fixture', averageRating, reviewCount: 4 }).aggregateRating).toBeUndefined();
  });
  it('uses an event booking rate for neither tickets, stock nor organizer claims', () => {
    const data = generateEventJsonLd({ id: 7, eventTitle: 'Fixture Event', eventDate: '2026-12-20', eventTime: '18:00', eventEndTime: '23:00', rate: '1000', artistName: 'Fixture Creator', capacity: 250 });
    expect(data.startDate).toBe('2026-12-20T18:00');
    expect(data.endDate).toBe('2026-12-20T23:00');
    expect(data.offers).toBeUndefined();
    expect(data.eventStatus).toBeUndefined();
    expect(data.eventAttendanceMode).toBeUndefined();
    expect(data.image).toBeUndefined();
    expect(data.organizer).toBeUndefined();
    expect(data.performer['@type']).toBe('Person');
    expect(data.maximumAttendeeCapacity).toBe(250);
  });
  it.each([['available', 'EventScheduled'], ['booked', 'EventScheduled'], ['cancelled', 'EventCancelled'], ['postponed', 'EventPostponed'], ['rescheduled', 'EventRescheduled']])('maps actual event state %s', (status, schema) => {
    expect(generateEventJsonLd({ id: 7, eventTitle: 'Fixture', status }).eventStatus).toBe(`https://schema.org/${schema}`);
  });
  it('does not invent a scheduled state for a completed event', () => {
    expect(generateEventJsonLd({ id: 7, eventTitle: 'Fixture', status: 'completed' }).eventStatus).toBeUndefined();
  });
  it('supports explicit online and mixed attendance and actual cover artwork', () => {
    const online = generateEventJsonLd({ id: 7, eventTitle: 'Fixture', status: 'scheduled', isOnline: true, location: 'Not a physical event', onlineUrl: 'https://example.com/live', coverImageUrl: '/cover.jpg' });
    expect(online.eventAttendanceMode).toBe('https://schema.org/OnlineEventAttendanceMode');
    expect(online.location).toEqual({ '@type': 'VirtualLocation', url: 'https://example.com/live' });
    expect(online.image).toBe(SEO_ORIGIN + '/cover.jpg');
    const mixed = generateEventJsonLd({ id: 7, eventTitle: 'Fixture', attendanceMode: 'mixed', onlineUrl: 'https://example.com/live', location: 'Fixture Hall' });
    expect(mixed.eventAttendanceMode).toBe('https://schema.org/MixedEventAttendanceMode');
    expect(mixed.location).toHaveLength(2);
  });
  it('emits offers only from explicit attendee ticket facts, without presumed availability', () => {
    const data = generateEventJsonLd({ id: 7, eventTitle: 'Fixture', ticketOffers: [{ name: 'General Admission', price: 20, priceCurrency: 'usd' }, { price: -1, priceCurrency: 'USD' }, { price: '', priceCurrency: 'USD' }] });
    expect(data.offers).toHaveLength(1);
    expect(data.offers[0]).toMatchObject({ price: '20.00', priceCurrency: 'USD', name: 'General Admission', url: SEO_ORIGIN + '/events/7' });
    expect(data.offers[0].availability).toBeUndefined();
  });
  it('uses public article headline, author, image and stored dates only', () => {
    const data = generateArticleJsonLd({ title: 'Fixture Article', slug: 'fixture-article', excerpt: 'Visible excerpt', authorName: 'Visible Author', coverImageUrl: '/article.jpg', publishedAt: '2026-11-01T00:00:00Z', updatedAt: '2026-11-04T00:00:00Z' });
    expect(data).toMatchObject({ '@type': 'BlogPosting', headline: 'Fixture Article', url: SEO_ORIGIN + '/blog/fixture-article', description: 'Visible excerpt', author: { '@type': 'Person', name: 'Visible Author' }, image: SEO_ORIGIN + '/article.jpg', datePublished: '2026-11-01T00:00:00.000Z', dateModified: '2026-11-04T00:00:00.000Z' });
    expect(data.publisher).toBeUndefined();
  });
  it('does not fabricate article author, dates or images', () => {
    const data = generateArticleJsonLd({ title: 'Fixture', publishedAt: 'invalid' });
    for (const key of ['author', 'datePublished', 'dateModified', 'image', 'publisher', 'url']) expect(data[key]).toBeUndefined();
  });
  it('creates a visible Book offer without invented seller or stock', () => {
    const data = generateProductJsonLd({ title: 'Fixture Book', url: '/merch/fixture-book-1', productType: 'Book', authorName: 'Visible Author', isbn: '9780000000000', priceInCents: 1200, currency: 'usd', imageUrl: '/book.jpg' });
    expect(data['@type']).toBe('Book');
    expect(data.author.name).toBe('Visible Author');
    expect(data.offers).toMatchObject({ price: '12.00', priceCurrency: 'USD' });
    expect(data.offers.availability).toBeUndefined();
    expect(data.offers.seller).toBeUndefined();
  });
  it('omits unavailable pricing and supports an explicit zero-price offer', () => {
    expect(generateProductJsonLd({ title: 'Fixture', url: '/merch/fixture-1', priceInCents: 100 }).offers).toBeUndefined();
    expect(generateProductJsonLd({ title: 'Fixture', url: '/merch/fixture-1', priceInCents: -1, currency: 'USD' }).offers).toBeUndefined();
    expect(generateProductJsonLd({ title: 'Fixture', url: '/merch/fixture-1', priceInCents: 0, currency: 'USD', availability: 'OutOfStock' }).offers).toMatchObject({ price: '0.00', availability: 'https://schema.org/OutOfStock' });
  });
  it('links music recordings to the public single and canonical creator slug', () => {
    const data = generateMusicRecordingJsonLd({ id: 10, title: 'Fixture Song', artistName: 'Fixture Creator', artistId: 4, durationSeconds: 180, priceInCents: 199, currency: 'usd' });
    expect(data.url).toBe(SEO_ORIGIN + '/music/fixture-song-10');
    expect(data.byArtist.url).toBe(SEO_ORIGIN + '/artist/fixture-creator');
    expect(data.duration).toBe('PT3M0S');
    expect(data.offers.price).toBe('1.99');
    expect(data.offers.availability).toBeUndefined();
    expect(data.offers.seller).toBeUndefined();
  });
  it('uses the actual q search contract with no obsolete price copy', () => {
    expect(generateWebSiteJsonLd().potentialAction.target.urlTemplate).toBe(SEO_ORIGIN + '/browse?q={search_term_string}');
    expect(generateOrganizationJsonLd().contactPoint.url).toBe(SEO_ORIGIN + '/contact');
  });
  it('keeps client/server generators identical and origin stable without window', () => {
    const artist = { id: 4, artistName: 'Fixture', talentType: 'athlete' };
    const venue = { id: 4, organizationName: 'Fixture' };
    const event = { id: 4, eventTitle: 'Fixture', status: 'cancelled' };
    const article = { title: 'Fixture', slug: 'fixture' };
    const product = { title: 'Fixture', url: '/merch/fixture-4' };
    expect(buildArtistJsonLd(artist)).toEqual(generateArtistJsonLd(artist));
    expect(buildVenueJsonLd(venue)).toEqual(generateVenueJsonLd(venue));
    expect(buildEventJsonLd(event)).toEqual(generateEventJsonLd(event));
    expect(buildArticleJsonLd(article)).toEqual(generateArticleJsonLd(article));
    expect(buildProductJsonLd(product)).toEqual(generateProductJsonLd(product));
    expect(buildHomepageJsonLd()).toEqual([generateOrganizationJsonLd(), generateWebSiteJsonLd()]);
  });
  it('escapes script raw-text boundaries without altering the parsed facts', () => {
    const data = { '@type': 'Person', name: '</script><script>alert(1)</script>', description: '<!--\u2028\u2029' };
    const serialized = serializeJsonLd(data);
    expect(serialized).not.toContain('<');
    expect(JSON.parse(serialized)).toEqual(data);
    const html = jsonLdToScriptTag([data, { '@type': 'Organization', name: 'Fixture' }]);
    expect(html.match(/<script/g)).toHaveLength(2);
    expect(html.match(/<\/script>/g)).toHaveLength(2);
    expect(html).not.toContain('<script>alert');
  });
});

describe('Operator-only indexing exclusions', () => {
  it('excludes only the exact confirmed demo venue without guessing test names', () => {
    expect(SEO_INDEX_EXCLUDED_PATHS.size).toBe(1);
    expect(isSeoIndexExcluded('/venue/the-velvet-room-jazz-lounge')).toBe(true);
    expect(isSeoIndexExcluded('/venue/the-velvet-room-jazz-lounge/?q=x')).toBe(true);
    expect(isSeoIndexExcluded('/venue/test-kitchen')).toBe(false);
    expect(isSeoIndexExcluded('/artist/test-artist')).toBe(false);
    expect(isSeoIndexExcluded('/venue/the-velvet-room-jazz-lounge-live')).toBe(false);
  });
});
