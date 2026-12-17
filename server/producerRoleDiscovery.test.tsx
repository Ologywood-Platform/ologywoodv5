import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIST_FILTER_KEYS,
  discoveryPath,
  matchesArtistDiscoverySearch,
  readArtistFilters,
  readPage,
} from '../shared/discoveryParams';
import { PRODUCER_ROLE_OPTIONS, normalizeProducerRoles } from '../shared/producerRoles';
import { ProducerRoleBadges } from '../client/src/components/ProducerRoleBadges';

const f = vi.hoisted(() => ({
  search: '',
  artists: [] as any[],
  queries: [] as any[],
  navigate: vi.fn(),
}));
vi.mock('../client/src/lib/trpc', () => {
  const endpoint = (name: string): any => new Proxy({}, {
    get: (_, prop) => {
      if (prop === 'useQuery') return (input: any) => {
        f.queries.push({ name, input });
        const data = name === 'artist.search'
          ? f.artists.filter(artist => !input.producerRole || (artist.producerRoles || []).includes(input.producerRole))
          : name === 'touring.getTouringStatus' ? {} : [];
        return { data, isLoading: false, isError: false, refetch: vi.fn() };
      };
      if (prop === 'useMutation') return () => ({ mutate: vi.fn(), isPending: false });
      if (prop === 'invalidate') return vi.fn();
      return endpoint(`${name}.${String(prop)}`);
    },
  });
  return { trpc: new Proxy({}, {
    get: (_, prop) => prop === 'useUtils' ? () => endpoint('utils') : endpoint(String(prop)),
  }) };
});
vi.mock('wouter', async () => {
  const { createElement } = await import('react');
  return {
    useSearch: () => f.search,
    useLocation: () => ['/browse', f.navigate],
    Link: ({ href, children, ...props }: any) => createElement('a', { href, ...props }, children),
  };
});
vi.mock('../client/src/_core/hooks/useAuth', () => ({ useAuth: () => ({ user: null, isAuthenticated: false }) }));
vi.mock('../client/src/utils/seoMeta', () => ({ setMetaTags: vi.fn(), pageMetaTags: { browse: {} } }));
vi.mock('../client/src/components/SiteHeader', () => ({ default: () => null }));
vi.mock('../client/src/components/JsonLd', () => ({ JsonLd: () => null, buildBreadcrumbJsonLd: () => ({}) }));
vi.mock('../client/src/components/FavoriteButton', () => ({ FavoriteButton: () => null }));
vi.mock('../client/src/components/QuickSignupModal', () => ({ QuickSignupModal: () => null }));
vi.mock('../client/src/components/LazyImage', () => ({ LazyImage: () => null }));
vi.mock('../client/src/components/TouringDisplay', () => ({ TouringBadge: () => null }));
vi.mock('../client/src/components/CrmBadge', () => ({ CrmBadge: () => null }));
vi.mock('../client/src/hooks/usePullToRefresh', () => ({ usePullToRefresh: () => ({ PullIndicator: () => null }) }));
vi.mock('../client/src/components/SearchFilters', () => ({
  SearchFilters: ({ onFilterChange }: any) => createElement('button', {
    onClick: () => onFilterChange({ state: 'CA', genre: ['Jazz'] }),
  }, 'Apply fixture filters'),
}));
vi.mock('../client/src/components/ui/tabs', async () => {
  const { createContext, createElement, useContext } = await import('react');
  const Tab = createContext('artists');
  const Wrap = ({ children }: any) => createElement('div', {}, children);
  return {
    Tabs: ({ value, children }: any) => createElement(Tab.Provider, { value }, children),
    TabsList: Wrap,
    TabsTrigger: ({ children }: any) => createElement('button', {}, children),
    TabsContent: ({ value, children }: any) => useContext(Tab) === value ? createElement('div', {}, children) : null,
  };
});
vi.mock('../client/src/components/ui/select', async () => {
  const { createElement, Fragment } = await import('react');
  return {
    Select: ({ value, onValueChange, children }: any) => createElement('select', {
      'aria-label': 'Producer specialty', value, onChange: (event: any) => onValueChange(event.target.value),
    }, children),
    SelectTrigger: () => null,
    SelectValue: () => null,
    SelectContent: ({ children }: any) => createElement(Fragment, {}, children),
    SelectItem: ({ value, children }: any) => createElement('option', { value }, children),
  };
});
vi.mock('../client/src/components/ui/dialog', () => {
  const Wrap = ({ children }: any) => createElement('div', {}, children);
  return {
    Dialog: () => null,
    DialogContent: Wrap, DialogHeader: Wrap, DialogTitle: Wrap,
    DialogDescription: Wrap, DialogFooter: Wrap,
    useDialogComposition: () => ({
      justEndedComposing: () => false,
      setComposing: () => {},
      markCompositionEnd: () => {},
    }),
  };
});

import Browse from '../client/src/pages/Browse';

const urlParams = (href: string) => new URL(href, 'https://fixture.test').searchParams;
const artistFixture = (overrides: Record<string, unknown> = {}) => ({
  id: 1, userId: 101, artistName: 'Arden Studio', talentType: 'visual_artist',
  genre: ['Jazz'], location: 'Brooklyn', city: 'Brooklyn', state: 'NY',
  producerRoles: ['music_producer'], ...overrides,
});
let root: ReactTestRenderer | undefined;
async function mount() {
  await act(async () => { root = create(createElement(Browse)); });
}
const artistNames = () => root!.root.findAllByType('h3').map(node => node.children.join(''));
const queryInput = () => f.queries.find(query => query.name === 'artist.search').input;
const button = (label: string) => root!.root.findAllByType('button').find(node =>
  node.children.some(child => typeof child === 'string' && child === label));

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  f.search = '';
  f.artists = [artistFixture(), artistFixture({ id: 2, artistName: 'Beacon Films', talentType: 'author_writer', producerRoles: ['film_tv_producer', 'video_content_producer'] }), artistFixture({ id: 3, artistName: 'Legacy Creator', producerRoles: null })];
  f.queries = [];
  f.navigate.mockReset();
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = undefined;
  vi.unstubAllGlobals();
});

describe('safe producer-specialty discovery URL state', () => {
  it.each(['admin', 'producer', 'Music Producer', 'MUSIC_PRODUCER', 'music_producer ', 'javascript:alert(1)', '<script>alert(1)</script>', '{"role":"music_producer"}', '__proto__', 'music_producer&state=CA'])('ignores untrusted or non-canonical role %s', value => {
    const params = new URLSearchParams({ producerRole: value, state: 'NY', genre: 'Jazz', page: '3', utm_source: 'shared' });
    expect(readArtistFilters(params)).toEqual({ state: 'NY', genre: ['Jazz'] });
    expect(readPage(params.get('page'))).toBe(3);
  });

  it.each(PRODUCER_ROLE_OPTIONS)('reads canonical role $value independently from category', ({ value }) => {
    const filters = readArtistFilters(new URLSearchParams({ producerRole: value, talentType: 'author_writer' }));
    expect(filters).toEqual({ producerRole: value });
    expect(ARTIST_FILTER_KEYS).toContain('producerRole');
  });

  it('preserves specialties, categories, all unrelated filters and tracking across linked pages', () => {
    const original = 'producerRole=film_tv_producer&talentType=visual_artist&q=producer&genre=Jazz&state=NY&touringOnly=1&crmOnly=1&tab=artists&utm_source=shared&page=2';
    const params = urlParams(discoveryPath('/browse', original, { page: 3 }));
    expect(readArtistFilters(params)).toEqual(readArtistFilters(new URLSearchParams(original)));
    expect(params.get('talentType')).toBe('visual_artist');
    expect(params.get('q')).toBe('producer');
    expect(params.get('utm_source')).toBe('shared');
    expect(readPage(params.get('page'))).toBe(3);
  });

  it('changes or clears just the specialty and resets pagination without discarding other state', () => {
    const original = 'producerRole=film_tv_producer&state=NY&genre=Jazz&talentType=author_writer&tab=artists&utm_source=shared&page=4';
    for (const producerRole of ['music_producer', undefined]) {
      const params = urlParams(discoveryPath('/browse', original, { producerRole, page: 1 }));
      expect(params.get('producerRole')).toBe(producerRole ?? null);
      expect(readPage(params.get('page'))).toBe(1);
      expect(params.get('state')).toBe('NY');
      expect(params.get('genre')).toBe('Jazz');
      expect(params.get('talentType')).toBe('author_writer');
      expect(params.get('tab')).toBe('artists');
      expect(params.get('utm_source')).toBe('shared');
    }
  });
});

describe('normalized public specialty badges and search', () => {
  it('renders deduplicated canonical full labels in canonical order for multiple roles', () => {
    const roles = ['video_content_producer', 'music_producer', 'film_tv_producer', 'music_producer', 'admin', '<script>'];
    const html = renderToStaticMarkup(createElement(ProducerRoleBadges, { producerRoles: roles }));
    expect(normalizeProducerRoles(roles)).toEqual(['music_producer', 'film_tv_producer', 'video_content_producer']);
    expect((html.match(/Music Producer/g) || [])).toHaveLength(1);
    expect(html.indexOf('Music Producer')).toBeLessThan(html.indexOf('Film/TV Producer'));
    expect(html.indexOf('Film/TV Producer')).toBeLessThan(html.indexOf('Video/Content Producer'));
    expect(html).toContain('flex-wrap');
    expect(html).toContain('whitespace-normal');
    expect(html).not.toContain('admin');
    expect(html).not.toContain('<script>');
  });

  it.each([null, undefined, [], 'music_producer', ['admin'], '{malformed}', { music_producer: true }])('does not infer badges from legacy or malformed %j', producerRoles => {
    expect(renderToStaticMarkup(createElement(ProducerRoleBadges, { producerRoles }))).toBe('');
  });

  it('handles legacy JSON arrays through the same canonical normalization', () => {
    const html = renderToStaticMarkup(createElement(ProducerRoleBadges, { producerRoles: '["film_tv_producer","film_tv_producer","unknown"]' }));
    expect((html.match(/Film\/TV Producer/g) || [])).toHaveLength(1);
    expect(html).not.toContain('unknown');
  });

  it.each([
    ['music_producer', 'Music Producer'], ['music_producer', 'producer'], ['music_producer', 'music production'],
    ['film_tv_producer', 'Film/TV Producer'], ['film_tv_producer', 'film producer'], ['film_tv_producer', 'television production'],
    ['video_content_producer', 'Video/Content Producer'], ['video_content_producer', 'video producer'], ['video_content_producer', 'content producer'],
  ])('matches canonical role %s via readable query %s', (role, query) => {
    expect(matchesArtistDiscoverySearch(artistFixture({ producerRoles: [role] }), query)).toBe(true);
  });

  it('preserves name, genre, location and strict one/two-letter name matching', () => {
    const artist = artistFixture();
    for (const query of ['Arden', 'Jazz', 'Brooklyn', 'Ar', 'A', '   ']) expect(matchesArtistDiscoverySearch(artist, query)).toBe(true);
    for (const query of ['mu', 'm', 'film producer', 'no such match']) expect(matchesArtistDiscoverySearch(artist, query)).toBe(false);
    expect(matchesArtistDiscoverySearch(artistFixture({ producerRoles: null }), 'producer')).toBe(false);
    expect(matchesArtistDiscoverySearch(artistFixture({ producerRoles: ['unknown_producer'] }), 'producer')).toBe(false);
  });
});

describe('rendered Browse producer-specialty behavior (fixture RPC only)', () => {
  it('renders four readable options and submits a specialty without changing category or filters', async () => {
    f.search = 'state=NY&genre=Jazz&talentType=visual_artist&utm_source=shared';
    await mount();
    const select = root!.root.findByType('select');
    expect(select.findAllByType('option').map(node => node.children.join(''))).toEqual(['All producer specialties', ...PRODUCER_ROLE_OPTIONS.map(option => option.label)]);
    await act(async () => select.props.onChange({ target: { value: 'music_producer' } }));
    const params = urlParams(f.navigate.mock.calls.at(-1)![0]);
    expect(params.get('producerRole')).toBe('music_producer');
    expect(params.get('state')).toBe('NY');
    expect(params.get('genre')).toBe('Jazz');
    expect(params.get('talentType')).toBe('visual_artist');
    expect(params.get('utm_source')).toBe('shared');
    expect(readPage(params.get('page'))).toBe(1);
  });

  it('ignores malicious URL roles in both rendered select and RPC input', async () => {
    f.search = new URLSearchParams({ producerRole: '<script>alert(1)</script>', state: 'NY' }).toString();
    await mount();
    expect(root!.root.findByType('select').props.value).toBe('all');
    expect(queryInput()).toEqual({ state: 'NY' });
    expect(artistNames()).toContain('Legacy Creator');
  });

  it('matches specialties across categories by default and renders multi-role card badges', async () => {
    f.search = 'q=producer';
    await mount();
    expect(artistNames()).toEqual(['Arden Studio', 'Beacon Films']);
    expect(queryInput()).toEqual({});
    const badges = root!.root.findAllByType(ProducerRoleBadges);
    expect(badges.map(node => node.props.producerRoles)).toEqual([['music_producer'], ['film_tv_producer', 'video_content_producer']]);
    expect(JSON.stringify(root!.toJSON())).toContain('Film/TV Producer');
    expect(JSON.stringify(root!.toJSON())).toContain('Video/Content Producer');
  });

  it('keeps the category independently active when a producer specialty is selected', async () => {
    f.search = 'producerRole=music_producer&talentType=author_writer';
    await mount();
    expect(queryInput()).toEqual({ producerRole: 'music_producer' });
    expect(artistNames()).not.toContain('Arden Studio');
    expect(artistNames()).toContain('No Artists Found');
  });

  it('clears just the role from its active badge and preserves other parameters', async () => {
    f.search = 'producerRole=music_producer&state=NY&genre=Jazz&talentType=visual_artist&utm_source=shared';
    await mount();
    const clear = root!.root.findAllByType('button').find(node => node.props['aria-label'] === 'Clear producer specialty filter')!;
    await act(async () => clear.props.onClick());
    const params = urlParams(f.navigate.mock.calls.at(-1)![0]);
    expect(params.has('producerRole')).toBe(false);
    expect(params.get('genre')).toBe('Jazz');
    expect(params.get('state')).toBe('NY');
    expect(params.get('talentType')).toBe('visual_artist');
    expect(params.get('utm_source')).toBe('shared');
    expect(readPage(params.get('page'))).toBe(1);
  });

  it('preserves producer and CRM filters when the existing shared filter panel applies changes', async () => {
    f.search = 'producerRole=music_producer&crmOnly=1&utm_source=shared';
    await mount();
    const filters = root!.root.findAllByType('button').find(node => node.children.some(child => typeof child !== 'string' && child.props?.children === 'Filters'))!;
    await act(async () => filters.props.onClick());
    await act(async () => button('Apply fixture filters')!.props.onClick());
    const params = urlParams(f.navigate.mock.calls.at(-1)![0]);
    expect(readArtistFilters(params)).toEqual({ producerRole: 'music_producer', crmOnly: true, genre: ['Jazz'], state: 'CA' });
    expect(params.get('utm_source')).toBe('shared');
  });

  it('retains specialty and other params in actual next-page links, and resetting removes all artist filters', async () => {
    f.search = 'producerRole=music_producer&state=NY&genre=Jazz&utm_source=shared';
    f.artists = Array.from({ length: 13 }, (_, index) => artistFixture({ id: index + 1, artistName: `Studio ${index + 1}` }));
    await mount();
    expect(artistNames()).toHaveLength(12);
    const next = root!.root.findAllByType('a').find(node => node.props.rel === 'next')!;
    expect(readArtistFilters(urlParams(next.props.href))).toEqual({ producerRole: 'music_producer', state: 'NY', genre: ['Jazz'] });
    expect(urlParams(next.props.href).get('page')).toBe('2');
    const clearAll = root!.root.findAllByType('button').find(node => node.children.includes('Clear All'))!;
    await act(async () => clearAll.props.onClick());
    const params = urlParams(f.navigate.mock.calls.at(-1)![0]);
    expect(readArtistFilters(params)).toEqual({});
    expect(params.get('utm_source')).toBe('shared');
    expect(readPage(params.get('page'))).toBe(1);
  });
});
