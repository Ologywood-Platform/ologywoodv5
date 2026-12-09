import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolvePublicSeo } from './services/publicSeo';
import type { PublicSeoRepository } from './services/publicSeoData';
import { composePublicSeoHtml } from './services/publicSeoHtml';
import { BOOKING_PRICING_GUIDANCE, BOOKING_PRICING_HELP_PATH, bookingPricingHelpArticles } from '../shared/bookingPricingHelp';
import { getCanonicalNavigationAnswer, BOOKING_WORKFLOW_GUIDANCE, BOOKING_TIMING_GUIDANCE } from './routers/aiChat';

const privateFields = ['feeRangeMin', 'feeRangeMax', 'touringPartySize'];
const artist = { id: 11, userId: 21, artistName: 'Fictional Artist', bio: 'An independent artist with music, experience and event booking opportunities.', location: 'Atlanta', genre: ['Jazz'], feeRangeMin: 697531, feeRangeMax: 897531, touringPartySize: 43 };
function repository(): PublicSeoRepository {
  return {
    artists: vi.fn(async () => [artist]), venues: vi.fn(async () => []), artist: vi.fn(async () => artist),
    venue: vi.fn(async () => null), blog: vi.fn(async () => null), blogs: vi.fn(async () => ({ posts: [], total: 0 })),
    merch: vi.fn(async () => null), music: vi.fn(async () => null), event: vi.fn(async () => null),
    video: vi.fn(async () => null), live: vi.fn(async () => null),
  };
}

describe('booking-only pricing in public SSR', () => {
  it.each(['/', '/browse', '/artist/11', '/artist/fictional-artist'])('omits private defaults from public head and hydration at %s', async path => {
    const result = await resolvePublicSeo(path, repository());
    expect(result.status).toBe(200);
    expect(result.render).toBe(true);
    expect(result.seeds.length).toBeGreaterThan(0);
    const encoded = JSON.stringify({ head: result.head, seeds: result.seeds });
    for (const key of privateFields) expect(encoded).not.toContain(key);
    for (const fee of [697531, 897531]) expect(encoded).not.toContain(String(fee));
    expect(encoded).toContain('Fictional Artist');
    expect(encoded).toContain('Atlanta');
    expect(artist.feeRangeMin).toBe(697531);
    expect(artist.touringPartySize).toBe(43);
  });

  it('does not serialize private defaults into raw public HTML or structured data', async () => {
    const result = await resolvePublicSeo('/artist/fictional-artist', repository());
    const template = '<!doctype html><html><head><!--app-head--></head><body><div id="root"><!--app-html--></div><!--app-state--></body></html>';
    const html = composePublicSeoHtml(template, result.head, '<main><h1>Fictional Artist</h1><p>Request booking details and pricing</p></main>', { queries: result.seeds });
    expect(html).toContain('Fictional Artist');
    expect(html).toContain('schema.org');
    for (const key of privateFields) expect(html).not.toContain(key);
    for (const fee of [697531, 897531]) expect(html).not.toContain(String(fee));
  });

  it('never prefetches an estimate on the private booking route', async () => {
    const repo = repository();
    const result = await resolvePublicSeo('/book/11', repo);
    expect(result.head.noindex).toBe(true);
    expect(result.seeds).toEqual([]);
    for (const read of Object.values(repo)) expect(read).not.toHaveBeenCalled();
  });

  it('keeps missing artists and source failures distinct', async () => {
    const repo = repository();
    vi.mocked(repo.artist).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('Source unavailable'));
    expect((await resolvePublicSeo('/artist/missing', repo)).status).toBe(404);
    const outage = await resolvePublicSeo('/artist/fictional-artist', repo);
    expect(outage.status).toBe(503);
    expect(outage.seeds).toEqual([]);
  });
});

describe('booking estimate and flexible lineup support', () => {
  it.each([
    'Why is the booking price range missing from the artist profile?',
    'Is my booking estimate a final quote?',
    'What does the touring people count mean?',
    'How do performers and crew differ from audience size?',
  ])('answers the pricing and people question: %s', question => {
    expect(getCanonicalNavigationAnswer(question)).toBe(BOOKING_PRICING_GUIDANCE);
  });

  it('keeps payment, consent and time questions on their existing answers', () => {
    expect(getCanonicalNavigationAnswer('Does a booking deposit complete the event?')).toBe(BOOKING_WORKFLOW_GUIDANCE);
    expect(getCanonicalNavigationAnswer('How do I approve the booking terms?')).toBe(BOOKING_WORKFLOW_GUIDANCE);
    expect(getCanonicalNavigationAnswer('My booking end time is invalid')).toBe(BOOKING_TIMING_GUIDANCE);
  });

  it('makes the guide accessible and explains estimates, unknown counts and immutable agreements', () => {
    const help = readFileSync(new URL('../client/src/pages/Help.tsx', import.meta.url), 'utf8');
    expect(help).toContain('...bookingPricingHelpArticles');
    expect(bookingPricingHelpArticles[0].id).toBe('booking-pricing-and-lineup');
    expect(BOOKING_PRICING_HELP_PATH).toContain('/help?article=booking-pricing-and-lineup');
    for (const text of ['Sign in', 'not a final quote', 'Your offer', 'Leave an optional count blank', 'Expected audience size', 'saved with the booking request', 'Confirmed packages remain read-only', 'Changing a profile default never changes']) expect(BOOKING_PRICING_GUIDANCE).toContain(text);
  });
});
