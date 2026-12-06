// Run after `NODE_ENV=production pnpm exec vite build --config vite.config.ssr.ts`.
// No server startup, database, HTTP, auth, schema ensure, or mutation calls.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const { render } = await import(pathToFileURL(path.resolve('dist/server-ssr/entry-server.js')).href);
const output = process.env.SSR_VERIFY_OUTPUT;
if (output) fs.mkdirSync(output, { recursive: true });
const calls = [];
globalThis.fetch = async (...args) => { calls.push(args[0]); throw new Error('External fetch forbidden in SSR verification'); };
const artist = { id: 11, userId: 21, artistName: 'Adonis', talentType: 'artist', bio: 'Body-only artist biography: independent soul performances and creator stories.', genre: ['Soul'], location: 'New York', socialLinks: {}, mediaGallery: { photos: [], videos: [] }, athleteStats: [], athleteAchievements: [], nilDeals: [] };
const artists = Array.from({ length: 15 }, (_, i) => ({ ...artist, id: i + 1, userId: i + 21, artistName: `Creator ${i + 1}` }));
const venue = { id: 7, userId: 30, organizationName: 'Public Jazz Venue', bio: 'Body-only venue information about performances, capacity and music programming.', isListed: true, location: 'New York', venueType: 'Jazz lounge', capacity: 100, amenities: {}, operatingHours: {}, mediaGallery: {} };
const post = { id: 1, title: 'Creator guide', slug: 'creator-guide', excerpt: 'A practical guide to independent creator development.', content: '## Body-only article heading\n\nA substantive article with [creator links](/browse) and useful professional guidance.', authorName: 'OlogyWood', publishedAt: new Date('2026-12-01T00:00:00Z'), updatedAt: new Date('2026-12-05T00:00:00Z'), category: 'guide', tags: [] };
const product = { id: 18, userId: 21, userType: 'artist', title: 'Raven Tee', sellerName: 'Adonis', sellerProfileUrl: '/artist/adonis', description: 'Body-only product details: original artwork on a creator-designed tee.', priceDisplay: '$25', priceInCents: 2500, sellingMethod: 'external', externalUrl: 'https://example.com/store', imageUrls: [], productCategory: 'merch', variants: [] };
const music = { id: 4, artistId: 11, artistName: 'Adonis', artistUrl: '/artist/adonis', title: 'Independent song', description: 'Body-only song story about an independent creator.', priceInCents: 100, currency: 'USD', durationSeconds: 180, fileFormat: 'mp3', hasPreview: false, totalSales: 0, publishedAt: new Date('2026-12-01T00:00:00Z') };
const event = { id: 7, artistId: 11, eventTitle: 'Jazz night', description: 'Body-only event details about the upcoming local performance.', isPublic: true, eventDate: new Date('2027-01-02T00:00:00Z'), location: 'New York', eventType: 'concert', status: 'available' };
const seed = (procedure, input, data) => ({ procedure: procedure.split('.'), input, data });
const matrix = [
  ['/', [seed('artist.search', {}, artists), seed('venue.getFeatured', undefined, [venue])], 'Your Talent.'],
  ['/edu', [], 'The next generation of entertainment starts here.'],
  ['/discover', [], 'Discover the people, places'],
  ['/pricing', [], 'Starter'],
  ['/help', [], 'Help'],
  ['/guides/sync-licensing-readiness', [], 'clearance'],
  ['/browse?page=2', [seed('artist.search', {}, artists)], 'Creator 13'],
  ['/venues', [seed('venue.search', { searchQuery: undefined, location: undefined, limit: 50, offset: 0 }, [venue])], 'Public Jazz Venue'],
  ['/artist/adonis', [seed('artist.getProfileBySlug', { slug: 'adonis' }, artist)], 'Body-only artist biography'],
  ['/venue/public-jazz-venue', [seed('venue.getBySlug', { slug: 'public-jazz-venue' }, venue)], 'Body-only venue information'],
  ['/blog?page=2', [seed('blog.list', { limit: 9, offset: 9, category: undefined }, { posts: [post], total: 20 })], 'Creator guide'],
  ['/blog/creator-guide', [seed('blog.getBySlug', { slug: 'creator-guide' }, post)], 'Body-only article heading'],
  ['/merch/raven-tee-18', [seed('merch.getPublicItem', { itemId: 18 }, product)], 'Body-only product details'],
  ['/music/independent-song-4', [seed('release.getPublicSingle', { id: 4 }, music)], 'Body-only song story'],
  ['/events/7', [seed('events.getById', { id: 7 }, event)], 'Body-only event details'],
];
const results = [];
for (const [url, seeds, needle] of matrix) {
  try {
    const result = await render(url, seeds);
    const found = result.html.includes(needle) && !result.html.includes('<!--$!-->') && !result.html.includes('<!--$?-->') && !result.html.includes('<div hidden id="S:');
    const links = (result.html.match(/<a\b/g) || []).length;
    results.push({ url, ok: found && links > 0, length: result.html.length, links, needle, stateQueries: result.state.queries.length });
    if (output) fs.writeFileSync(path.join(output, 'render-' + (url.replace(/[^a-z0-9]+/gi, '-') || 'home') + '.html'), result.html);
  } catch (error) { results.push({ url, ok: false, error: error.stack }); }
}
if (output) fs.writeFileSync(path.join(output, 'ssr-render-results.json'), JSON.stringify({ results, attemptedNetworkCalls: calls }, null, 2) + '\n');
console.log(JSON.stringify({ results: results.map(({ error, ...row }) => ({ ...row, ...(error ? { error: error.split('\n')[0] } : {}) })), attemptedNetworkCalls: calls }, null, 2));
if (results.some(row => !row.ok) || calls.length) process.exitCode = 1;
