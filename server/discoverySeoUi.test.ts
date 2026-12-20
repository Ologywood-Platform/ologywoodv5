import React, { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { PROFESSIONAL_GUIDES } from '../shared/professionalGuides';

const f = vi.hoisted(() => ({
  search: '', slug: 'ascap-soundexchange-registration', navigate: vi.fn(), meta: vi.fn(),
  artists: [] as any[], venues: [] as any[], posts: [] as any[], items: [] as any[],
  artistInputs: [] as any[], venueInputs: [] as any[], blogInputs: [] as any[],
  touringStatus: {} as Record<number, boolean>,
  artistError: false, venueError: false, blogError: false,
}));
vi.mock('wouter', async () => {
  const { createElement } = await import('react');
  return {
    Link: ({ href, children, ...props }: any) => createElement('a', { href, ...props }, children),
    useLocation: () => ['/browse', f.navigate], useSearch: () => f.search,
    useParams: () => ({ slug: f.slug }),
  };
});
vi.mock('../client/src/lib/trpc', () => ({ trpc: {
  artist: { search: { useQuery: (input: any, options?: any) => { f.artistInputs.push({ input, options }); return { data: f.artists, isLoading: false, isError: f.artistError, refetch: vi.fn() }; } } },
  venue: {
    search: { useQuery: (input: any, options?: any) => { f.venueInputs.push({ input, options }); return { data: options?.enabled === false ? undefined : f.venues, isLoading: false, isError: f.venueError, refetch: vi.fn() }; } },
    getAvailabilitySummary: { useQuery: () => ({ data: {} }) }, getVenueTypes: { useQuery: () => ({ data: [] }) },
  },
  follows: { follow: { useMutation: () => ({ mutate: vi.fn() }) }, unfollow: { useMutation: () => ({ mutate: vi.fn() }) }, isFollowing: { useQuery: () => ({ data: {} }) } },
  booking: { requestToPerform: { useMutation: () => ({ mutate: vi.fn() }) } },
  touring: { getTouringStatus: { useQuery: () => ({ data: f.touringStatus }) } },
  blog: { list: { useQuery: (input: any) => { f.blogInputs.push(input); return { data: { posts: f.posts, total: 27 }, isLoading: false, isError: f.blogError, refetch: vi.fn() }; } } },
  merch: { getPublicItems: { useQuery: () => ({ data: f.items, isLoading: false }) } },
  useUtils: () => ({ follows: { isFollowing: { invalidate: vi.fn() } } }),
} }));
vi.mock('../client/src/_core/hooks/useAuth', () => ({ useAuth: () => ({ user: null, isAuthenticated: false }) }));
vi.mock('../client/src/utils/seoMeta', () => ({ setMetaTags: f.meta, pageMetaTags: { browse: {}, venues: {}, blog: {} } }));
vi.mock('../client/src/components/SiteHeader', () => ({ default: () => null }));
vi.mock('../client/src/components/CityAutocomplete', async () => {
  const { createElement } = await import('react');
  return { CityAutocomplete: ({ onChange, ...props }: any) => createElement('input', { ...props, onChange: (event: any) => onChange(event.target.value) }) };
});
vi.mock('../client/src/components/ui/slider', async () => {
  const { createElement } = await import('react');
  return { Slider: ({ value, onValueChange, ...props }: any) => createElement('div', { ...props, 'data-slider-value': value, onValueChange }) };
});
vi.mock('../client/src/components/FavoriteButton', () => ({ FavoriteButton: () => null }));
vi.mock('../client/src/components/QuickSignupModal', () => ({ QuickSignupModal: () => null }));
vi.mock('../client/src/components/QuickBookingModal', () => ({ QuickBookingModal: () => null }));
vi.mock('../client/src/components/LazyImage', () => ({ LazyImage: () => null }));
vi.mock('../client/src/components/JsonLd', () => ({ JsonLd: () => null, buildBreadcrumbJsonLd: () => ({}) }));
vi.mock('../client/src/hooks/usePullToRefresh', () => ({ usePullToRefresh: () => ({ PullIndicator: () => null }) }));
vi.mock('../client/src/components/TouringDisplay', () => ({ TouringBadge: () => null }));
vi.mock('../client/src/components/CrmBadge', () => ({ CrmBadge: () => null }));
vi.mock('../client/src/components/EventBookingFlow', () => ({ EventBookingFlow: () => null }));
vi.mock('../client/src/components/PageBreadcrumb', () => ({ default: () => null }));
vi.mock('../client/src/components/ui/dialog', () => ({ Dialog: () => null, DialogContent: () => null, DialogHeader: () => null, DialogTitle: () => null, DialogDescription: () => null, DialogFooter: () => null, DialogTrigger: () => null, useDialogComposition: () => ({ justEndedComposing: () => false, setComposing: () => {}, markCompositionEnd: () => {} }) }));
vi.mock('../client/src/components/ui/select', async () => {
  const { createElement } = await import('react');
  const Wrap = ({ children }: any) => createElement('div', {}, children);
  return { Select: ({ value, children }: any) => createElement('div', { 'data-select-value': value }, children), SelectTrigger: Wrap, SelectValue: () => null, SelectContent: () => null, SelectItem: Wrap };
});
vi.mock('../client/src/components/ui/tabs', async () => {
  const { createContext, createElement, useContext } = await import('react');
  const Tab = createContext('artists');
  return {
    Tabs: ({ value, children }: any) => createElement(Tab.Provider, { value }, children),
    TabsList: ({ children }: any) => createElement('div', {}, children),
    TabsTrigger: ({ children }: any) => createElement('button', {}, children),
    TabsContent: ({ value, children }: any) => useContext(Tab) === value ? createElement('section', {}, children) : null,
  };
});

import Browse from '../client/src/pages/Browse';
import VenueBrowse from '../client/src/pages/VenueBrowse';
import Blog from '../client/src/pages/Blog';
import ProfessionalGuide from '../client/src/pages/ProfessionalGuide';
import { EventCard } from '../client/src/components/EventCard';
import { MerchDisplay } from '../client/src/components/MerchDisplay';
import { SearchFilters } from '../client/src/components/SearchFilters';

let root: ReactTestRenderer;
const links = () => root.root.findAllByType('a');
const text = () => JSON.stringify(root.toJSON());
const mount = async (component: any, props: any = {}) => { await act(async () => { root = create(createElement(component, props)); }); };
const button = (label: string) => root.root.findAllByType('button').find(node => node.children.includes(label) || node.findAllByType('span').some(span => span.children.includes(label)))!;
const filterInput = (id: string) => root.root.findByType(SearchFilters).findAllByType('input').find(node => node.props.id === id)!;
const genreCheckbox = (genre: string) => root.root.findByType(SearchFilters).findAllByType('label').find(node => node.findAllByType('span').some(span => span.children.includes(genre)))!.findByType('input');
const filterSliders = () => root.root.findByType(SearchFilters).findAllByType('div').filter(node => node.props['data-slider-value']);
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('React', React);
  f.search = ''; f.slug = 'ascap-soundexchange-registration';
  f.navigate.mockReset(); f.meta.mockReset();
  f.artistInputs = []; f.venueInputs = []; f.blogInputs = [];
  f.artistError = f.venueError = f.blogError = false;
  f.touringStatus = {};
  f.artists = Array.from({ length: 25 }, (_, index) => ({ id: index + 1, artistName: `Fixture Talent ${index + 1}`, genre: ['Jazz'], talentType: 'artist', crmSupporter: true }));
  f.venues = [{ id: 3, organizationName: 'Fixture Hall', isListed: 1, userId: 23 }, { id: 4, organizationName: 'Unlisted Fixture', isListed: 0, userId: 24 }];
  f.posts = [{ id: 1, slug: 'fixture-news', title: 'Fixture news', excerpt: 'Fixture text', category: 'news', tags: [] }];
  f.items = [{ id: 18, title: 'Fixture Book', productCategory: 'book', bookFormat: 'ebook', sellingMethod: 'ologywood', priceDisplay: '$5' }];
});
afterEach(async () => { await act(async () => root?.unmount()); vi.unstubAllGlobals(); });

describe('mounted public discovery using fixture-only queries', () => {
  it('keeps public cards private even with legacy fee fields and ignores fee-only URLs', async () => {
    f.artists = [{ id: 7, artistName: 'Private Estimate Fixture', genre: ['Jazz'], feeRangeMin: 17329, feeRangeMax: 28461, touringPartySize: 13 }];
    f.search = 'minFee=17000&maxFee=29000';
    await mount(Browse);
    expect(f.artistInputs.at(-1).input).toEqual({});
    expect(text()).toContain('Private Estimate Fixture');
    expect(text()).toContain('Request booking details and pricing');
    expect(text()).not.toContain('17329');
    expect(text()).not.toContain('28461');
    expect(text()).not.toContain('Fee:');
    await act(async () => button('Filters').props.onClick());
    expect(filterSliders()).toHaveLength(0);
    expect(text()).not.toContain('Price Range');
  });

  it('shows real-query artist inventory immediately and follows linked page state without losing params', async () => {
    await mount(Browse);
    expect(f.artistInputs[0]).toEqual({ input: {}, options: undefined });
    expect(links().filter(link => link.props.href.startsWith('/artist/'))).toHaveLength(12);
    expect(root.root.findAllByType('h1')).toHaveLength(1);
    expect(links().find(link => link.props.rel === 'next')?.props.href).toBe('/browse?page=2');
    f.search = 'page=2&genre=Jazz&talentType=artist&crmOnly=1&utm_source=share';
    await act(async () => root.update(createElement(Browse)));
    expect(f.artistInputs.at(-1).input).toEqual({ genre: ['Jazz'] });
    expect(links().find(link => link.props.href.startsWith('/artist/'))?.props.href).toBe('/artist/fixture-talent-13');
    const next = links().find(link => link.props.rel === 'next')!.props.href;
    expect(new URL(next, 'https://fixture.test').searchParams.get('genre')).toBe('Jazz');
    expect(new URL(next, 'https://fixture.test').searchParams.get('utm_source')).toBe('share');
    expect(new URL(next, 'https://fixture.test').searchParams.get('page')).toBe('3');
  });
  it('supports the existing SearchAction search alias and safely resets pagination on text input', async () => {
    f.search = 'search=Fixture&page=2&state=NY';
    await mount(Browse);
    const input = root.root.findAllByType('input').find(input => input.props.value === 'Fixture')!;
    await act(async () => input.props.onChange({ target: { value: 'Fixture ' } }));
    const target = f.navigate.mock.calls.at(-1)![0];
    const query = new URL(target, 'https://fixture.test').searchParams;
    expect(query.get('q')).toBe('Fixture ');
    expect(query.get('search')).toBeNull();
    expect(query.get('page')).toBeNull();
    expect(query.get('state')).toBe('NY');
  });
  it('hydrates the opened filter controls from URL values after reload and replaces them on history changes', async () => {
    const initial = 'genre=Jazz&location=Atlanta&state=GA&minFee=200&maxFee=1800&availableDate=2027-02-10&verifiedOnly=1&touringOnly=1';
    f.search = initial;
    f.touringStatus = Object.fromEntries(f.artists.map(artist => [artist.id, true]));
    await mount(Browse);
    await act(async () => button('Filters').props.onClick());
    expect(genreCheckbox('Jazz').props.checked).toBe(true);
    expect(filterInput('location').props.value).toBe('Atlanta');
    expect(filterInput('avail-from').props.value).toBe('2027-02-10');
    expect(filterInput('avail-to').props.value).toBe('2027-02-10');
    expect(filterSliders()).toHaveLength(0);
    expect(text()).not.toContain('Fee:');
    expect(root.root.findAllByType('div').some(node => node.props['data-select-value'] === 'GA')).toBe(true);
    expect(root.root.findAllByType('button').filter(node => node.props.role === 'switch').map(node => node.props['aria-checked'])).toEqual([true, true]);
    expect(f.navigate).not.toHaveBeenCalled();
    expect(f.artistInputs.at(-1).input).toEqual({ genre: ['Jazz'], location: 'Atlanta', state: 'GA', availableDate: '2027-02-10', verifiedOnly: true });

    // Equivalent applied filters from a fresh URL parse must not discard a draft.
    await act(async () => filterInput('location').props.onChange({ target: { value: 'Unapplied draft' } }));
    await act(async () => genreCheckbox('Blues').props.onChange());
    f.search = `${initial}&page=2&utm_source=history`;
    await act(async () => root.update(createElement(Browse)));
    expect(filterInput('location').props.value).toBe('Unapplied draft');
    expect(genreCheckbox('Blues').props.checked).toBe(true);
    expect(f.navigate).not.toHaveBeenCalled();

    const forward = 'genre=Rock&location=Boston&region=northeast&availableFrom=2027-03-01&availableTo=2027-03-04';
    f.search = forward;
    await act(async () => root.update(createElement(Browse)));
    expect(filterInput('location').props.value).toBe('Boston');
    expect(genreCheckbox('Rock').props.checked).toBe(true);
    expect(genreCheckbox('Jazz').props.checked).toBe(false);
    expect(genreCheckbox('Blues').props.checked).toBe(false);
    expect(filterInput('avail-from').props.value).toBe('2027-03-01');
    expect(filterInput('avail-to').props.value).toBe('2027-03-04');
    expect(filterSliders()).toHaveLength(0);
    expect(root.root.findAllByType('div').some(node => node.props['data-select-value'] === 'northeast')).toBe(true);
    expect(root.root.findAllByType('button').filter(node => node.props.role === 'switch').map(node => node.props['aria-checked'])).toEqual([false, false]);

    f.search = initial; // Back
    await act(async () => root.update(createElement(Browse)));
    expect(filterInput('location').props.value).toBe('Atlanta');
    expect(genreCheckbox('Jazz').props.checked).toBe(true);
    f.search = forward; // Forward
    await act(async () => root.update(createElement(Browse)));
    expect(filterInput('location').props.value).toBe('Boston');
    expect(f.navigate).not.toHaveBeenCalled();
  });
  it('keeps Apply, single-date mapping, active-tag removal and Reset working with URL-backed controls', async () => {
    f.search = 'genre=Jazz&location=Atlanta&availableDate=2027-02-10&verifiedOnly=1&touringOnly=1&utm_source=share';
    await mount(Browse);
    await act(async () => button('Filters').props.onClick());
    await act(async () => filterInput('location').props.onChange({ target: { value: 'Savannah' } }));
    await act(async () => button('Apply Filters').props.onClick());
    const appliedUrl = new URL(f.navigate.mock.calls.at(-1)![0], 'https://fixture.test');
    expect(appliedUrl.searchParams.get('location')).toBe('Savannah');
    expect(appliedUrl.searchParams.get('availableDate')).toBe('2027-02-10');
    expect(appliedUrl.searchParams.get('availableFrom')).toBeNull();
    expect(appliedUrl.searchParams.get('availableTo')).toBeNull();
    expect(appliedUrl.searchParams.get('utm_source')).toBe('share');
    f.search = appliedUrl.search.slice(1);
    await act(async () => root.update(createElement(Browse)));
    expect(f.artistInputs.at(-1).input).toEqual({ genre: ['Jazz'], location: 'Savannah', availableDate: '2027-02-10', verifiedOnly: true });

    // The existing active City tag removes only its applied field and resyncs.
    const cityTag = root.root.findAllByType('button').find(node => node.parent?.children.includes('City: '))!;
    await act(async () => cityTag.props.onClick());
    f.search = new URL(f.navigate.mock.calls.at(-1)![0], 'https://fixture.test').search.slice(1);
    await act(async () => root.update(createElement(Browse)));
    expect(filterInput('location').props.value).toBe('');
    expect(genreCheckbox('Jazz').props.checked).toBe(true);

    const panelReset = root.root.findByType(SearchFilters).findAllByType('button').find(node => node.children.includes('Reset'))!;
    await act(async () => panelReset.props.onClick());
    f.search = new URL(f.navigate.mock.calls.at(-1)![0], 'https://fixture.test').search.slice(1);
    await act(async () => root.update(createElement(Browse)));
    expect(filterInput('avail-from').props.value).toBe('');
    expect(filterInput('avail-to').props.value).toBe('');
    expect(genreCheckbox('Jazz').props.checked).toBe(false);
    expect(f.artistInputs.at(-1).input).toEqual({});
    expect(new URLSearchParams(f.search).get('utm_source')).toBe('share');
  });
  it('queries and displays listed venues immediately when the venue tab is opened by URL', async () => {
    f.search = 'tab=venues'; await mount(Browse);
    expect(f.venueInputs[0].options.enabled).toBe(true);
    expect(links().some(link => link.props.href === '/venue/fixture-hall')).toBe(true);
    expect(text()).not.toContain('Unlisted Fixture');
  });
  it('shows the dedicated venue directory without Apply Filters and uses real profile anchors', async () => {
    await mount(VenueBrowse);
    expect(f.venueInputs[0].options).toBeUndefined();
    expect(links().filter(link => link.props.href === '/venue/fixture-hall')).toHaveLength(2);
    expect(text()).not.toContain('Unlisted Fixture');
  });
  it('keeps blog category, page offset and unrelated parameters in crawlable pagination anchors', async () => {
    f.search = 'page=2&category=news&ref=toolbelt'; await mount(Blog);
    expect(f.blogInputs[0]).toEqual({ limit: 9, offset: 9, category: 'news' });
    expect(links().find(link => link.props.rel === 'next')!.props.href).toBe('/blog?category=news&ref=toolbelt&page=3');
    expect(links().find(link => link.props.rel === 'prev')!.props.href).toBe('/blog?category=news&ref=toolbelt');
    expect(links().find(link => link.props['aria-current'] === 'page' && link.children.includes('2'))).toBeTruthy();
  });
  it('renders explicit failures instead of misleading no-results for failed public queries', async () => {
    f.venueError = true; await mount(VenueBrowse);
    expect(text()).toContain('Venues could not be loaded');
    expect(text()).not.toContain('No Venues Found');
  });
  it('renders public event titles as numeric detail anchors while keeping booking actions separate', async () => {
    await mount(EventCard, { id: 7, eventTitle: 'Fixture Event', eventType: 'concert', eventDate: '2026-12-20', location: 'Fixture location', artistName: 'Fixture Artist', artistId: 1, isPublic: true, status: 'available' });
    expect(links().find(link => link.props.href === '/events/7')).toBeTruthy();
    expect(links().some(link => link.findAllByType('button').length > 0)).toBe(false);
  });
  it('renders merchandise as a real detail anchor without nesting a button in the link', async () => {
    await mount(MerchDisplay, { userId: 1, userType: 'artist' });
    const item = links().find(link => link.props.href === '/merch/fixture-book-18')!;
    expect(item).toBeTruthy();
    expect(item.findAllByType('button')).toHaveLength(0);
  });
});

describe('mounted filter draft synchronization', () => {
  it('preserves edits across equal applied objects and talent changes without emitting callbacks', async () => {
    const onFilterChange = vi.fn();
    const appliedValues = { genre: ['Other'], location: 'Atlanta', availableDate: '2027-02-10' };
    await mount(SearchFilters, { appliedValues, talentType: 'artist', onFilterChange });
    expect(genreCheckbox('Other').props.checked).toBe(true);
    await act(async () => filterInput('location').props.onChange({ target: { value: 'Draft city' } }));
    await act(async () => root.update(createElement(SearchFilters, {
      onFilterChange,
      talentType: 'visual_artist',
      // Different object/key order, same normalized values.
      appliedValues: { availableDate: '2027-02-10', location: 'Atlanta', genre: ['Other'] },
    })));
    expect(filterInput('location').props.value).toBe('Draft city');
    expect(genreCheckbox('Other').props.checked).toBe(true);
    expect(onFilterChange).not.toHaveBeenCalled();

    await act(async () => root.update(createElement(SearchFilters, { onFilterChange, talentType: 'author_writer', appliedValues: { genre: ['Fiction'], location: 'Boston' } })));
    expect(genreCheckbox('Fiction').props.checked).toBe(true);
    expect(filterInput('location').props.value).toBe('Boston');
    expect(filterInput('avail-from').props.value).toBe('');
    expect(onFilterChange).not.toHaveBeenCalled();
  });
  it('retains date validation and clears stale errors when different applied dates arrive', async () => {
    const onFilterChange = vi.fn();
    await mount(SearchFilters, { onFilterChange });
    await act(async () => filterInput('avail-from').props.onChange({ target: { value: '2027-02-10' } }));
    expect(filterInput('avail-to').props.value).toBe('2027-02-10');
    await act(async () => filterInput('avail-to').props.onChange({ target: { value: '2027-02-09' } }));
    expect(text()).toContain('Start Date cannot be later than End Date.');
    expect(button('Apply Filters').props.disabled).toBe(true);
    await act(async () => button('Apply Filters').props.onClick());
    expect(onFilterChange).not.toHaveBeenCalled();
    await act(async () => root.update(createElement(SearchFilters, { onFilterChange, appliedValues: { availableFrom: '2027-03-01', availableTo: '2027-03-04' } })));
    expect(button('Apply Filters').props.disabled).toBe(false);
    expect(text()).not.toContain('Start Date cannot be later than End Date.');
  });
  it('hydrates event controls too and preserves the legacy defaults when values are omitted', async () => {
    const onFilterChange = vi.fn();
    await mount(SearchFilters, { filterType: 'events', onFilterChange, appliedValues: { eventType: ['Concert'], location: 'Boston', minCapacity: 100, maxCapacity: 500, minRate: 200, maxRate: 1200, availableFrom: '2027-03-01', availableTo: '2027-03-04' } });
    const concert = root.root.findAllByType('label').find(node => node.findAllByType('span').some(span => span.children.includes('Concert')))!.findByType('input');
    expect(concert.props.checked).toBe(true);
    expect(filterSliders().map(node => node.props['data-slider-value'])).toEqual([[100, 500], [200, 1200]]);
    expect(filterInput('event-date-from').props.value).toBe('2027-03-01');
    expect(filterInput('event-date-to').props.value).toBe('2027-03-04');
    await act(async () => root.update(createElement(SearchFilters, { filterType: 'events', onFilterChange })));
    expect(filterInput('location').props.value).toBe('');
    expect(filterSliders().map(node => node.props['data-slider-value'])).toEqual([[1, 1000], [0, 5000]]);
    expect(onFilterChange).not.toHaveBeenCalled();
  });
});

describe('mounted standalone guide', () => {
  it('renders the complete shared body, visible review date, education disclaimer, sources and exits', async () => {
    await mount(ProfessionalGuide);
    const guide = PROFESSIONAL_GUIDES[0];
    expect(f.meta).toHaveBeenCalledWith(expect.objectContaining({ title: `${guide.title} | OlogyWood`, description: guide.description, ogUrl: `https://www.ologywood.com/guides/${guide.slug}` }));
    expect(root.root.findAllByType('h1')).toHaveLength(1);
    expect(root.root.findByType('time').props.dateTime).toBe(guide.reviewedAt);
    expect(text()).toContain('not legal, tax or royalty-administration advice');
    for (const source of guide.sources) expect(links().some(link => link.props.href === source.url)).toBe(true);
    for (const section of guide.sections) for (const paragraph of section.paragraphs) expect(text()).toContain(paragraph);
    expect(links().some(link => link.props.href === '/help')).toBe(true);
    expect(links().some(link => link.props.href === '/browse')).toBe(true);
  });
  it.each([
    ['ascap-soundexchange-registration', 'music-royalty-checklist'],
    ['music-royalty-checklist', 'ascap-soundexchange-registration'],
  ])('puts a crawlable related-guide link in the article header for %s', async (slug, relatedSlug) => {
    f.slug = slug;
    await mount(ProfessionalGuide);
    const article = root.root.findByType('article');
    const header = article.findByType('header');
    const related = PROFESSIONAL_GUIDES.find(guide => guide.slug === relatedSlug)!;
    const link = header.findAllByType('a').find(link => link.props.href === `/guides/${relatedSlug}`)!;
    expect(link).toBeTruthy();
    expect(link.children).toContain(related.title);
    expect(link.props.target).toBeUndefined();
    expect(root.root.findAllByType('h1')).toHaveLength(1);
  });
  it('retains the existing sync guide without an unrelated header recommendation', async () => {
    f.slug = 'sync-licensing-readiness';
    await mount(ProfessionalGuide);
    expect(root.root.findByType('article').findByType('header').findAllByType('a')).toHaveLength(0);
  });
  it('is wired to a stable public route with the existing global footer', () => {
    const app = readFileSync(new URL('../client/src/App.tsx', import.meta.url), 'utf8');
    expect(app).toContain('<Route path="/guides/:slug" component={ProfessionalGuide} />');
    expect(app).toContain('<Footer />');
  });
});
