import { useLayoutEffect } from 'react';
import { useLocation, useSearch } from 'wouter';
import { canonicalSeoPath, getStaticSeo } from '@shared/seo';
import { setMetaTags, updateCanonicalTag } from '@/utils/seoMeta';

/** Route defaults run before passive page effects; loaded entities own their final URL. */
export function CanonicalUpdater() {
  const [location] = useLocation();
  const search = useSearch();
  const path = canonicalSeoPath(location, search);

  useLayoutEffect(() => {
    const entry = getStaticSeo(path);
    if (entry) {
      setMetaTags({ title: entry.title, description: entry.description, canonical: entry.path, ogImage: entry.image });
    } else {
      updateCanonicalTag(path);
      document.querySelectorAll('meta[name="keywords"]').forEach(tag => tag.remove());
    }
  }, [path]);

  return null;
}
