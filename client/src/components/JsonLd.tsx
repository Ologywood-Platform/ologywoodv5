import { useEffect } from 'react';
import {
  generateOrganizationJsonLd,
  generateWebSiteJsonLd,
  serializeJsonLd,
} from '@shared/jsonLd';

interface JsonLdProps { data: object | object[]; id?: string }

/** Inject viewer-independent public schema and clean up on navigation. */
export function JsonLd({ data, id }: JsonLdProps) {
  useEffect(() => {
    const items = Array.isArray(data) ? data : [data];
    const scripts = items.map((item, index) => {
      const script = document.createElement('script');
      script.type = 'application/ld+json';
      script.textContent = serializeJsonLd(item);
      if (id) script.id = `jsonld-${id}-${index}`;
      document.head.appendChild(script);
      return script;
    });
    return () => scripts.forEach(script => script.remove());
  }, [data, id]);
  return null;
}

// Preserve existing client contracts; no server/database dependencies enter the bundle.
export {
  generateArtistJsonLd as buildArtistJsonLd,
  generateVenueJsonLd as buildVenueJsonLd,
  generateEventJsonLd as buildEventJsonLd,
  generateMusicRecordingJsonLd as buildMusicRecordingJsonLd,
  generateArticleJsonLd as buildArticleJsonLd,
  generateProductJsonLd as buildProductJsonLd,
  generateBreadcrumbJsonLd as buildBreadcrumbJsonLd,
  generateFaqPageJsonLd as buildFaqPageJsonLd,
} from '@shared/jsonLd';
export type { BreadcrumbItem, FaqItem } from '@shared/jsonLd';

export function buildHomepageJsonLd(): object[] {
  return [generateOrganizationJsonLd(), generateWebSiteJsonLd()];
}
