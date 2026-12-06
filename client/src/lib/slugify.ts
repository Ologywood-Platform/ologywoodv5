import { merchItemPath } from '@shared/merchShare';

/** Convert a name to the established 60-character profile slug. */
export function toSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .substring(0, 60);
}

/** Clean share URLs use the same public HTML pipeline as normal visitors. */
export function toOgShareUrl(
  origin: string,
  entityType: 'artist' | 'venue' | 'event' | 'blog',
  name: string,
  id: number
): string {
  const slug = toSlug(name);
  if (entityType === 'event') return `${origin}/events/${id}`;
  return `${origin}/${entityType}/${slug}`;
}

export function artistUrl(name: string, _id?: number): string {
  return `/artist/${toSlug(name)}`;
}

export function venueUrl(name: string, _id?: number): string {
  return `/venue/${toSlug(name)}`;
}

/** Readable title plus authoritative product ID, shared with sitemap/metadata. */
export function merchUrl(title: string, id: number): string {
  return merchItemPath(title, id);
}

export { portfolioVideoPath } from '@shared/portfolioVideoShare';
