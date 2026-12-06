import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { SEO_HOME_DESCRIPTION, SEO_HOME_TITLE, SEO_ORIGIN, getStaticSeo } from '../shared/seo';
import { pageMetaTags } from '../client/src/utils/seoMeta';

const homeSource = readFileSync(resolve(process.cwd(), 'client/src/pages/Home.tsx'), 'utf8');
const homeCssSource = readFileSync(resolve(process.cwd(), 'client/src/pages/Home.css'), 'utf8');
const auditedPageSources = [
  'client/src/pages/ArtistDashboardV3.tsx',
  'client/src/pages/BlogAdmin.tsx',
  'client/src/pages/Browse.tsx',
  'client/src/pages/FanClubDiscovery.tsx',
  'client/src/pages/SponsorDashboard.tsx',
  'client/src/pages/TeamManagement.tsx',
  'client/src/pages/VenueDashboard.tsx',
].map(file => ({ file, source: readFileSync(resolve(process.cwd(), file), 'utf8') }));

describe('homepage SEO accessibility', () => {
  it('uses the approved shared homepage metadata with bounded title and description', () => {
    const shared = getStaticSeo('/');
    expect(shared).not.toBeNull();
    expect(SEO_HOME_TITLE).toBe('Book Independent Artists & Live Talent | OlogyWood');
    expect(SEO_HOME_DESCRIPTION).toBe('Discover independent artists, book live talent, manage riders and contracts, and sell music, tickets and merch with OlogyWood.');
    expect(pageMetaTags.home.title).toBe(shared!.title);
    expect(pageMetaTags.home.title).toBe(SEO_HOME_TITLE);
    expect(pageMetaTags.home.title.length).toBeGreaterThanOrEqual(30);
    expect(pageMetaTags.home.title.length).toBeLessThanOrEqual(60);
    expect(pageMetaTags.home.description).toBe(shared!.description);
    const description = pageMetaTags.home.description;
    expect(description).toBe(SEO_HOME_DESCRIPTION);
    expect(description.length).toBeGreaterThanOrEqual(50);
    expect(description.length).toBeLessThanOrEqual(160);
    expect(pageMetaTags.home.ogUrl).toBe(`${SEO_ORIGIN}/`);
  });

  it('uses natural booking and creator-commerce wording in the existing hero paragraph', () => {
    expect(homeSource).toContain('Book independent artists and live talent, or grow your audience');
    expect(homeSource).toContain('through bookings and direct-to-fan sales.');
    expect(homeSource).toContain('Your Next Opportunity.');
    expect(homeSource).toContain('Explore Talent');
    expect(homeSource).not.toContain('keyword-density');
  });
  it('provides descriptive alt text for every homepage image', () => {
    expect(homeSource).toContain('alt="Singer performing on stage beside an athlete and filmmaker representing OlogyWood creators"');
    expect(homeSource).toContain('alt={`${category.title}: ${category.description}`}');
    expect(homeSource).not.toContain('alt=""');
  });
  it('keeps the hero prioritized and category images lazy with the fade-in treatment', () => {
    expect(homeSource).toContain('className="home-hero-image home-image-fade-in"');
    expect(homeSource).toContain('fetchPriority="high"');
    expect(homeSource).toContain('className="home-category-image home-image-fade-in"');
    expect(homeSource).toContain('loading="lazy"');
    expect(homeSource).toContain('decoding="async"');
    expect(homeCssSource).toContain('@keyframes home-image-fade-in');
    expect(homeCssSource).toContain('@media (prefers-reduced-motion: reduce)');
  });
  it('has no empty alt attributes in the remaining audited page sources', () => {
    for (const { file, source } of auditedPageSources) {
      expect(source, file).not.toContain('alt=""');
    }
  });
});
