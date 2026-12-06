import { TALENT_TYPE_VALUES } from './talentTypes';

export interface ArtistDiscoveryFilters {
  genre?: string[];
  location?: string;
  city?: string;
  state?: string;
  region?: string;
  minFee?: number;
  maxFee?: number;
  availableFrom?: string;
  availableTo?: string;
  availableDate?: string;
  verifiedOnly?: boolean;
  touringOnly?: boolean;
  crmOnly?: boolean;
}

export const ARTIST_FILTER_KEYS = ['genre', 'location', 'city', 'state', 'region', 'minFee', 'maxFee', 'availableFrom', 'availableTo', 'availableDate', 'verifiedOnly', 'touringOnly', 'crmOnly'] as const;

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
  for (const key of ['location', 'city', 'state', 'region'] as const) {
    const value = readText(params, key, key === 'state' ? 100 : 200);
    if (value) filters[key] = value;
  }
  const genre = params.getAll('genre').map(value => value.trim().slice(0, 100)).filter(Boolean).slice(0, 20);
  if (genre.length) filters.genre = genre;
  for (const key of ['minFee', 'maxFee'] as const) {
    const raw = params.get(key);
    const value = raw?.trim() ? Number(raw) : NaN;
    if (Number.isFinite(value) && value >= 0 && value <= 10_000_000) filters[key] = value;
  }
  if (filters.minFee !== undefined && filters.maxFee !== undefined && filters.minFee > filters.maxFee) {
    delete filters.minFee;
    delete filters.maxFee;
  }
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

export function readTalentType(params: URLSearchParams): string {
  const value = params.get('talentType');
  return TALENT_TYPE_VALUES.some(type => type === value) ? value! : 'all';
}

type ParamValue = string | number | boolean | string[] | null | undefined;
/** Preserve unrelated parameters, encode values, and only ever produce a local fixed-path URL. */
export function discoveryPath(path: '/browse' | '/blog', search: string, updates: Record<string, ParamValue>): string {
  const params = new URLSearchParams(search);
  for (const [key, value] of Object.entries(updates)) {
    params.delete(key);
    if (value === undefined || value === null || value === '' || value === false || (key === 'page' && value === 1)) continue;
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
