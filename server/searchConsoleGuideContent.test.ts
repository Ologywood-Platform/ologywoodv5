import { describe, expect, it } from 'vitest';
import { PROFESSIONAL_GUIDE_METADATA } from '../shared/professionalGuideMeta';
import { PROFESSIONAL_GUIDES, PROFESSIONAL_GUIDE_DISCLAIMER } from '../shared/professionalGuides';
import { getStaticSeo } from '../shared/seo';

const slug = 'ascap-soundexchange-registration';
const guide = PROFESSIONAL_GUIDES.find(item => item.slug === slug)!;
const metadata = PROFESSIONAL_GUIDE_METADATA.find(item => item.slug === slug)!;
const text = () => guide.sections.flatMap(section => section.paragraphs).join(' ');

describe('Search Console registration guide content', () => {
  it('serves the concise title and description from the actual route metadata', () => {
    const seo = getStaticSeo(`/guides/${slug}`)!;
    expect(guide.title).toBe(metadata.title);
    expect(guide.description).toBe(metadata.description);
    expect(seo.title).toBe(`${guide.title} | OlogyWood`);
    expect(seo.title).toBe('ASCAP & SoundExchange Registration Guide | OlogyWood');
    expect(seo.title.length).toBeLessThanOrEqual(60);
    expect(guide.title.length).toBeLessThanOrEqual(80);
    expect(seo.description).toBe(guide.description);
    expect(seo.description.length).toBeGreaterThanOrEqual(50);
    expect(seo.description.length).toBeLessThanOrEqual(160);
  });

  it('answers the ASCAP versus SoundExchange question in the opening paragraph', () => {
    const opening = guide.sections[0].paragraphs[0];
    expect(opening).toMatch(/ASCAP handles public-performance rights in musical works \(compositions and lyrics\) for songwriters and publishers/);
    expect(opening).toMatch(/SoundExchange administers qualifying U\.S\. digital-performance royalties for sound recordings played on non-interactive services/);
    expect(opening).toContain('featured artists and sound-recording copyright owners');
    expect(opening).toContain('does not collect songwriter or publisher royalties');
    expect(opening).toContain('neither registration replaces the other');
  });

  it('organizes preparation and registration into readable questions and steps', () => {
    const headings = guide.sections.map(section => section.heading);
    expect(headings[0]).toBe('Do you need ASCAP, SoundExchange, or both?');
    expect(headings.filter(heading => /^Step [1-3]:/.test(heading))).toHaveLength(3);
    expect(headings.at(-1)).toBe('What do these registrations not cover?');
    for (const heading of headings) expect(heading.length).toBeLessThanOrEqual(80);
  });

  it('separates membership from work registration and avoids duplicate submissions', () => {
    const copy = text();
    expect(copy).toContain('Membership and work registration are separate steps');
    expect(copy).toContain('confirm the details rather than creating a duplicate');
    expect(copy).toContain('whoever handles registration under your agreements');
    expect(copy).toContain('ASCAP’s writer and publisher share instructions');
    expect(copy).toContain('Do not claim a recording or share you do not control');
  });

  it('retains rights limits, private-record guidance and the educational disclaimer', () => {
    const copy = text();
    expect(copy).toContain('does not cover traditional over-the-air radio broadcasts or interactive, on-demand streams');
    expect(copy).toContain('Mechanical royalties, distributor receipts');
    expect(copy).toContain('not a substitute for a signed agreement');
    expect(copy).toContain('one private release file');
    expect(PROFESSIONAL_GUIDE_DISCLAIMER).toContain('not legal, tax or royalty-administration advice');
    expect(PROFESSIONAL_GUIDE_DISCLAIMER).toContain('not a certification, a clearance decision or a promise of royalties or placements');
    expect(copy).not.toMatch(/OlogyWood (?:submits|registers|claims)|guaranteed (?:royalties|payouts|rankings)/i);
  });

  it('keeps the official registration and rights sources available to readers', () => {
    const urls = guide.sources.map(source => source.url);
    expect(urls).toEqual(expect.arrayContaining([
      'https://www.ascap.com/ome',
      'https://www.ascap.com/help/registering-your-music',
      'https://www.soundexchange.com/register/',
      'https://www.soundexchange.com/frequently-asked-questions/',
      'https://www.copyright.gov/engage/musicians/',
      'https://www.themlc.com/',
    ]));
    expect(guide.reviewedAt).toBe('2026-12-19');
  });

  it('leaves the other guides’ titles, descriptions and review dates unchanged', () => {
    expect(PROFESSIONAL_GUIDE_METADATA.filter(item => item.slug !== slug)).toEqual([
      {
        slug: 'sync-licensing-readiness',
        title: 'Sync licensing readiness: rights, versions and placement records',
        description: 'Build a sync-ready rights summary, prepare recording versions, review license scope and follow up on cue sheets without promising clearance or placement.',
        reviewedAt: '2026-12-05',
      },
      {
        slug: 'music-royalty-checklist',
        title: 'Music royalty checklist: build a release-by-release rights file',
        description: 'Organize ownership, split sheets, identifiers, registrations, distribution records and royalty follow-up before and after a music release.',
        reviewedAt: '2026-12-05',
      },
    ]);
  });
});
