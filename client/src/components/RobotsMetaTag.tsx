import { useLayoutEffect } from 'react';
import { useLocation } from 'wouter';
import { isPrivateSeoPath, isPublicSeoPath } from '@shared/seo';
import { isSeoIndexExcluded } from '@shared/seoVisibility';
import { updateRobotsTag } from '@/utils/seoMeta';

/** Run before page effects so an unavailable public detail can keep its own noindex. */
export function RobotsMetaTag() {
  const [location] = useLocation();

  useLayoutEffect(() => {
    updateRobotsTag(isPrivateSeoPath(location) || !isPublicSeoPath(location) || isSeoIndexExcluded(location));
  }, [location]);

  return null;
}
