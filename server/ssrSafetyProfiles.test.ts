import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const fixture = vi.hoisted(() => ({ venue: {
  id: 7, userId: 30, organizationName: 'SSR Public Venue', bio: 'Substantive public venue biography.',
  isListed: true, location: 'New York', venueType: 'Jazz lounge', capacity: 100,
  operatingHours: {} as unknown, amenities: {}, mediaGallery: {},
} }));
vi.mock('../client/src/lib/trpc', () => {
  const empty = { useQuery: () => ({ data: undefined, isLoading: false }), useMutation: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }) };
  const procedure = new Proxy(empty, { get: (target, key) => key in target ? target[key as keyof typeof target] : procedure });
  const root = new Proxy({}, { get: (_target, name) => name === 'venue' ? new Proxy({}, { get: (_object, key) => key === 'getBySlug' ? { useQuery: () => ({ data: fixture.venue, isLoading: false }) } : procedure }) : procedure });
  return { trpc: root };
});
vi.mock('../client/src/_core/hooks/useAuth', () => ({ useAuth: () => ({ user: null, isAuthenticated: false }) }));
vi.mock('wouter', () => ({ useParams: () => ({ id: 'ssr-public-venue' }), useLocation: () => ['/venue/ssr-public-venue', vi.fn()], Link: ({ children, href }: any) => createElement('a', { href }, children) }));
vi.mock('../client/src/components/SiteHeader', () => ({ default: () => null }));
vi.mock('../client/src/components/MerchDisplay', () => ({ MerchDisplay: () => null }));
vi.mock('../client/src/components/FollowVenueButton', () => ({ FollowVenueButton: () => null }));
vi.mock('../client/src/components/VenueJourneyActions', () => ({ VenueJourneyActions: () => null }));
vi.mock('../client/src/components/ReportContentModal', () => ({ ReportContentModal: () => null }));
import { QuickSignupModal } from '../client/src/components/QuickSignupModal';
import { ShareProfileModal } from '../client/src/components/ShareProfileModal';
import { ShareVenueModal } from '../client/src/components/ShareVenueModal';
import VenueProfile, { publicOperatingHours } from '../client/src/pages/VenueProfile';

beforeEach(() => {
  vi.stubGlobal('React', React);
  vi.stubGlobal('window', undefined); vi.stubGlobal('document', undefined);
  fixture.venue.operatingHours = {};
});
afterEach(() => vi.unstubAllGlobals());
describe('concrete profile SSR hazards', () => {
  it('renders closed signup/profile-share/venue-share modals identically without browser globals', () => {
    const modals = createElement(React.Fragment, null,
      createElement(QuickSignupModal, { isOpen: false, onClose: vi.fn() }),
      createElement(ShareProfileModal, { isOpen: false, onClose: vi.fn(), artistId: 11, artistName: 'Artist' }),
      createElement(ShareVenueModal, { isOpen: false, onClose: vi.fn(), venueId: 7, venueName: 'Venue' }));
    const server = renderToStaticMarkup(modals);
    vi.stubGlobal('window', { location: { origin: 'https://preview.invalid', search: '?redirect=%2Fteam' } });
    expect(renderToStaticMarkup(modals)).toBe(server);
  });
  it('renders the actual public venue component with an empty operating-hours JSON object', () => {
    const html = renderToStaticMarkup(createElement(VenueProfile));
    expect(html).toContain('Substantive public venue biography.');
    expect(html).toContain('SSR Public Venue');
    expect(html).not.toContain('[object Object]');
  });
  it('renders structured hours in stable weekday order and preserves legacy text', () => {
    fixture.venue.operatingHours = { tuesday: { closed: true }, monday: { open: '18:00', close: '02:00', closed: false } };
    expect(publicOperatingHours(fixture.venue.operatingHours)).toBe('Mon: 6:00 PM - 2:00 AM\nTue: Closed');
    expect(publicOperatingHours('Weekdays, 6 PM')).toBe('Weekdays, 6 PM');
    const html = renderToStaticMarkup(createElement(VenueProfile));
    expect(html).toContain('Mon: 6:00 PM - 2:00 AM\nTue: Closed');
  });
  it.each([null, [], {}, { monday: {} }, { monday: { open: {}, close: '<script>' } }, { monday: { open: '99:99', close: '00:00' } }])('omits malformed schedule values safely: %s', value => {
    expect(publicOperatingHours(value)).toBe('');
  });
});
