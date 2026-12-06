import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { getStaticSeo, SEO_ORIGIN } from '../shared/seo';
import { pageMetaTags } from '../client/src/utils/seoMeta';

const aboutSource = readFileSync('client/src/pages/About.tsx', 'utf8');

describe('About page SEO', () => {
  it('uses the dedicated About metadata preset and founder structured data', () => {
    expect(aboutSource).toContain('setMetaTags(pageMetaTags.about)');
    expect(aboutSource).toContain('"@type": "Person"');
    expect(aboutSource).toContain('buildBreadcrumbJsonLd');
    expect(aboutSource).toContain('https://www.linkedin.com/in/gary-chisolm-ab835241/');
    expect(aboutSource).toContain('https://x.com/ChizoWorldwide');
  });

  it('keeps the founder metadata aligned with the shared contract and within title/description bounds', () => {
    const shared = getStaticSeo('/about');
    expect(shared).not.toBeNull();
    expect(pageMetaTags.about.title).toBe(shared!.title);
    expect(pageMetaTags.about.title).toContain('Gary Chisolm');
    expect(pageMetaTags.about.title.length).toBeGreaterThanOrEqual(30);
    expect(pageMetaTags.about.title.length).toBeLessThanOrEqual(60);
    expect(pageMetaTags.about.description).toBe(shared!.description);
    expect(pageMetaTags.about.description.length).toBeGreaterThanOrEqual(50);
    expect(pageMetaTags.about.description.length).toBeLessThanOrEqual(160);
    expect(pageMetaTags.about.ogUrl).toBe(`${SEO_ORIGIN}/about`);
    expect(pageMetaTags.about.ogImageAlt).toBe('Gary Chisolm, founder of OlogyWood');
    expect(aboutSource).toContain(`alt="${pageMetaTags.about.ogImageAlt}"`);
  });
});
