/**
 * Operator-controlled indexing exclusions, NOT an access-control or deletion list.
 * Add only exact canonical paths after confirming with the owner that the entity
 * is a demo/test record. Never derive exclusions from words like “test” in names.
 * To restore indexing, remove the reviewed path and refresh the sitemap cache.
 * Keep records and all protected API permissions unchanged.
 */
export const SEO_INDEX_EXCLUDED_PATHS: ReadonlySet<string> = new Set([
  // Owner-confirmed demo venue; no other names have been inferred to be demos.
  '/venue/the-velvet-room-jazz-lounge',
]);

export function isSeoIndexExcluded(pathname: string): boolean {
  try {
    const path = new URL(pathname, 'https://www.ologywood.com').pathname.replace(/\/+$/, '') || '/';
    return SEO_INDEX_EXCLUDED_PATHS.has(path);
  } catch {
    return false;
  }
}
