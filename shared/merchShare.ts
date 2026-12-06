/** Public product links keep the established 80-character title + immutable ID contract. */
export function merchItemPath(title: string, id: number): string {
  const slug = title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return `/merch/${slug}-${id}`;
}
