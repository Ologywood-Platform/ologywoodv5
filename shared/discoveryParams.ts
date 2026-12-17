import { TALENT_TYPE_VALUES } from './talentTypes';
import { isProducerRole, producerRolesMatchQuery, type ProducerRole } from './producerRoles';

export interface ArtistDiscoveryFilters {
  genre?: string[];
  producerRole?: ProducerRole;
  location?: string;
  city?: string;
  state?: string;
  region?: string;
  availableFrom?: string;
  availableTo?: string;
  availableDate?: string;
  verifiedOnly?: boolean;
  touringOnly?: boolean;
  crmOnly?: boolean;
}

export const ARTIST_FILTER_KEYS = ['genre', 'producerRole', 'location', 'city', 'state', 'region', 'availableFrom', 'availableTo', 'availableDate', 'verifiedOnly', 'touringOnly', 'crmOnly'] as const;

/** URLs are untrusted input; do not forward arbitrary parameters to strict RPC inputs. */
export function readPage(value: string | null): number {
  if (!value || !/^[1-9]\d{0,5}$/.test(value)) return 1;
  return Number(value);
}

export function readText(params: URLSearchParams, key: string, max = 200): string {
  return (params.get(key) || '').trim().slice(0, max);
}

function readDate(value: string | null): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
}

export function readArtistFilters(params: URLSearchParams): ArtistDiscoveryFilters {
  const filters: ArtistDiscoveryFilters = {};
  const producerRole = params.get('producerRole');
  if (isProducerRole(producerRole)) filters.producerRole = producerRole;
  for (const key of ['location', 'city', 'state', 'region'] as const) {
    const value = readText(params, key, key === 'state' ? 100 : 200);
    if (value) filters[key] = value;
  }
  const genre = params.getAll('genre').map(value => value.trim().slice(0, 100)).filter(Boolean).slice(0, 20);
  if (genre.length) filters.genre = genre;
  for (const key of ['availableFrom', 'availableTo', 'availableDate'] as const) {
    const value = readDate(params.get(key));
    if (value) filters[key] = value;
  }
  if (filters.availableFrom && filters.availableTo && filters.availableFrom > filters.availableTo) {
    delete filters.availableFrom;
    delete filters.availableTo;
  }
  for (const key of ['verifiedOnly', 'touringOnly', 'crmOnly'] as const) {
    if (params.get(key) === '1' || params.get(key) === 'true') filters[key] = true;
  }
  return filters;
}

/** Specialty metadata supplements, rather than replaces, existing name/genre/location search. */
export function matchesArtistDiscoverySearch(artist: {
  artistName: string;
  genre?: unknown;
  location?: string | null;
  city?: string | null;
  state?: string | null;
  producerRoles?: unknown;
}, searchQuery: string): boolean {
  const q = searchQuery.toLowerCase().trim();
  if (!q) return true;
  const name = artist.artistName.toLowerCase();
  // Keep short queries strict so a single letter cannot match every specialty.
  if (q.length <= 2) return name.startsWith(q);
  const genres = Array.isArray(artist.genre) ? artist.genre.filter((genre): genre is string => typeof genre === 'string') : [];
  const locations = [artist.location, artist.city, artist.state].filter((value): value is string => typeof value === 'string');
  return [name, ...genres, ...locations].some(value => value.toLowerCase().includes(q))
    || producerRolesMatchQuery(artist.producerRoles, q);
}

export function readTalentType(params: URLSearchParams): string {
  const value = params.get('talentType');
  return TALENT_TYPE_VALUES.some(type => type === value) ? value! : 'all';
}

type ParamValue = string | number | boolean | string[] | null | undefined;
/** Preserve unrelated parameters, encode values, and only ever produce a local fixed-path URL. */
export function discoveryPath(path: '/browse' | '/blog', search: string, updates: Record<string, ParamValue>): string {
  const params = new URLSearchParams(search);
  // Legacy public price links no longer infer private artist booking estimates.
  if (path === "/browse") { params.delete("minFee"); params.delete("maxFee"); }
  for (const [key, value] of Object.entries(updates)) {
    params.delete(key);
    if (value === undefined || value === null || value === '' || value === false || (key === 'page' && value === 1)) continue;
    if (path === '/browse' && (key === 'minFee' || key === 'maxFee')) continue;
    for (const entry of Array.isArray(value) ? value : [value === true ? '1' : String(value)]) params.append(key, entry);
  }
  const query = params.toString();
  return `${path}${query ? `?${query}` : ''}`;
}

export const BLOG_CATEGORIES = ['announcement', 'guide', 'news', 'update', 'tutorial'] as const;
export function readBlogCategory(params: URLSearchParams): typeof BLOG_CATEGORIES[number] | undefined {
  const value = params.get('category');
  return BLOG_CATEGORIES.find(category => category === value);
}

export function paginationWindow(page: number, total: number): number[] {
  const pages = new Set([1, total]);
  for (let value = Math.max(1, page - 2); value <= Math.min(total, page + 2); value++) pages.add(value);
  return [...pages].filter(value => value > 0).sort((a, b) => a - b);
}
