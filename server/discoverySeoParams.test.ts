import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { discoveryPath, readArtistFilters, readPage, readTalentType, readBlogCategory, paginationWindow } from '../shared/discoveryParams';
import { PROFESSIONAL_GUIDES, PROFESSIONAL_GUIDE_DISCLAIMER, TOOLBELT_GUIDE_SLUGS } from '../shared/professionalGuides';

const params = (value: string) => new URLSearchParams(value);

describe('safe public discovery URL state', () => {
  it('round-trips all applied artist filters and unrelated parameters across linked pages', () => {
    const input = 'q=Rock+%26+Roll&genre=R%26B&genre=Jazz&location=New+York&city=New+York&state=NY&region=northeast&minFee=0&maxFee=500&availableFrom=2026-12-01&availableTo=2026-12-31&availableDate=2026-12-15&verifiedOnly=1&touringOnly=true&crmOnly=1&talentType=artist&tab=artists&utm_source=shared';
    const href = discoveryPath('/browse', input, { page: 2 });
    expect(href.startsWith('/browse?')).toBe(true);
    const output = params(href.split('?')[1]);
    expect(output.get('page')).toBe('2');
    expect(output.get('q')).toBe('Rock & Roll');
    expect(output.get('utm_source')).toBe('shared');
    expect(readArtistFilters(output)).toEqual(readArtistFilters(params(input)));
    expect(readArtistFilters(output)).toMatchObject({ touringOnly: true, crmOnly: true, genre: ['R&B', 'Jazz'] });
    expect(output.get('minFee')).toBeNull();
    expect(output.get('maxFee')).toBeNull();
    expect(discoveryPath('/browse', 'genre=Jazz', { minFee: 100, maxFee: 300 })).toBe('/browse?genre=Jazz');
    expect(readArtistFilters(output)).not.toHaveProperty('minFee');
    expect(readArtistFilters(output)).not.toHaveProperty('maxFee');
    expect(readTalentType(output)).toBe('artist');
  });

  it('resets page without discarding filters when requested, and removes empty or false fields', () => {
    const href = discoveryPath('/browse', 'q=jazz&page=4&state=NY&utm_source=a', { q: 'soul', page: 1, verifiedOnly: false });
    expect(href).toBe('/browse?state=NY&utm_source=a&q=soul');
    expect(discoveryPath('/blog', 'page=3&category=news&ref=toolbelt', { category: 'guide', page: 2 })).toBe('/blog?ref=toolbelt&category=guide&page=2');
  });

  it.each(['-1', '0', 'NaN', 'Infinity', '1.5', '2e3', '9999999999999999999999999', '01', 'javascript:alert(1)', null])('defaults malformed page %s to one', value => {
    expect(readPage(value)).toBe(1);
  });

  it('accepts positive bounded page numbers and exact category/type values', () => {
    expect(readPage('25')).toBe(25);
    expect(readBlogCategory(params('category=guide'))).toBe('guide');
    expect(readBlogCategory(params('category=draft'))).toBeUndefined();
    expect(readTalentType(params('talentType=admin'))).toBe('all');
  });

  it('does not forward arbitrary keys, invalid ranges, impossible dates or non-finite fees', () => {
    expect(readArtistFilters(params('admin=true&limit=10000&minFee=Infinity&maxFee=-1&availableDate=2026-02-30&availableFrom=2026-12-31&availableTo=2026-12-01'))).toEqual({});
    expect(readArtistFilters(params('minFee=600&maxFee=500'))).toEqual({});
    expect(readArtistFilters(params('availableDate=2028-02-29&verifiedOnly=false&crmOnly=evil'))).toEqual({ availableDate: '2028-02-29' });
    expect(readArtistFilters(params('genre=' + 'a'.repeat(500))).genre?.[0]).toHaveLength(100);
  });

  it('encodes query payloads rather than producing external URLs or injected attributes', () => {
    const value = '\"><script>alert(1)</script>&page=6';
    const href = discoveryPath('/browse', 'redirect=https%3A%2F%2Fevil.test', { q: value, page: 2 });
    expect(href).not.toContain('<script>');
    expect(params(href.split('?')[1]).get('q')).toBe(value);
    expect(params(href.split('?')[1]).get('page')).toBe('2');
    expect(paginationWindow(50, 100)).toEqual([1, 48, 49, 50, 51, 52, 100]);
  });
});

describe('public Professional Toolbelt guide source contract', () => {
  const help = readFileSync(new URL('../client/src/pages/Help.tsx', import.meta.url), 'utf8');
  it('exports three distinct substantial guides, with adaptation dates and only existing official sources', () => {
    expect(PROFESSIONAL_GUIDES).toHaveLength(3);
    expect(new Set(PROFESSIONAL_GUIDES.map(guide => guide.title)).size).toBe(3);
    expect(new Set(PROFESSIONAL_GUIDES.map(guide => guide.description)).size).toBe(3);
    for (const guide of PROFESSIONAL_GUIDES) {
      expect(guide.slug).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
      expect(guide.reviewedAt).toBe(guide.slug === 'ascap-soundexchange-registration' ? '2026-12-19' : '2026-12-05');
      expect(guide.sections.length).toBeGreaterThanOrEqual(5);
      expect(guide.sections.flatMap(section => section.paragraphs).join(' ').split(/\s+/).length).toBeGreaterThan(450);
      expect(guide.sources.length).toBeGreaterThanOrEqual(3);
      for (const source of guide.sources) {
        expect(source.url).toMatch(/^https:\/\//);
        expect(help).toContain(source.url);
      }
    }
  });
  it('preserves the important composition/master and registration distinctions', () => {
    const registration = PROFESSIONAL_GUIDES.find(guide => guide.slug === 'ascap-soundexchange-registration')!;
    const text = registration.sections.flatMap(section => section.paragraphs).join(' ');
    expect(text).toContain('SoundExchange does not collect songwriter or publisher royalties');
    expect(text).toContain('Register a Work');
    expect(text).toContain('SoundExchange Direct');
    expect(text).toContain('only one U.S. PRO');
    expect(text).toContain('Do not claim a recording or share you do not control');
    expect(PROFESSIONAL_GUIDE_DISCLAIMER).toContain('not legal, tax or royalty-administration advice');
  });
  it('maps every existing six-module/checklist and walkthrough Help ID to a valid standalone guide', () => {
    expect(Object.keys(TOOLBELT_GUIDE_SLUGS)).toHaveLength(8);
    for (const [id, slug] of Object.entries(TOOLBELT_GUIDE_SLUGS)) {
      expect(help).toContain(`id: '${id}'`);
      expect(PROFESSIONAL_GUIDES.some(guide => guide.slug === slug)).toBe(true);
    }
  });
});
