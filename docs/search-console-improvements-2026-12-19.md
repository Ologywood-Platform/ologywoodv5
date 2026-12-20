# Search Console guide improvements — December 19, 2026

## Release boundary

Prepared for an owner-reviewed checkpoint on canonical `main`, based on published revision `2902ede81e497e17449a22590d9f990c3fa9aeda`. This record does not claim publication. Automatic publication is disabled; Gary publishes the saved candidate separately.

Gary authorized useful practical follow-through on the Search Console findings. This release concentrates on the two newly visible music-rights guides rather than changing the already-performing homepage or expanding unrelated SEO scope.

## Changes

- Updated the registration guide's H1 to **ASCAP & SoundExchange Registration Guide**. Its final SEO title is **ASCAP & SoundExchange Registration Guide | OlogyWood** (52 characters).
- Updated its description to **Register with ASCAP and SoundExchange: learn which rights each covers, what details to prepare, and how to register works and recordings.** (137 characters).
- Reworked the introduction and section headings to answer which organization covers which rights, what information to prepare, how ASCAP membership differs from registering works, and how SoundExchange recording claims fit. Retained the educational disclaimer, source links, and limitations; no promise of registration completeness or royalties.
- Added early, crawlable reciprocal links between the registration guide and the music royalty checklist. Existing sidebar links remain.
- Aligned browser guide titles with the shared server metadata suffix, `| OlogyWood`.
- Marked the registration guide reviewed on December 19; other guide review dates remain December 5. Changed the visible label to “Guide reviewed.”
- Added seven content/metadata regressions and updated affected mounted UI and date-contract tests. Recorded the product scope in `requirements.md`.

Official references checked during the content review:

- ASCAP: https://www.ascap.com/help/registering-your-music
- SoundExchange FAQ: https://www.soundexchange.com/frequently-asked-questions/
- SoundExchange registration: https://www.soundexchange.com/register/

## Validation completed

- **262 tests passed in seven affected files**, in a credential-free, external-network-blocked test environment. This was a focused regression run, not a fresh full-platform suite.
- TypeScript check passed.
- Complete production client, SSR, and server build passed.
- Existing bundle budgets passed without increasing their limits: shell 599,623 / 600,000 bytes; Home 49,361 / 60,000; Artist Dashboard 229,075 / 240,000; Venue Dashboard 140,931 / 160,000.
- **42 anonymous raw HTTP checks**: seven paths with visitor, Googlebot, and Bingbot user agents, once against production and once against the Dev candidate. The production run is a baseline, not proof the candidate is live.
- **Four actual Dev Chromium cases passed**: both guides at 1280px and 390px, checking singleton metadata, canonical URLs, H1, description bounds, no horizontal overflow, early related links, forward navigation, and browser Back. Zero page errors. All four screenshots were visually reviewed. Service workers were blocked, WebSockets closed, and non-read HTTP methods aborted; this is not authenticated or production browser validation.
- Independent read-only implementation review found no confirmed defect or scope creep.
- Diff whitespace checks passed.

Earlier evidence is retained outside the repository in `/home/ubuntu/ologywood-search-console-20261219/`: the first test run had one stale review-date expectation, corrected only for the revised guide; the first browser run observed a transient empty article during hydration. The browser harness was corrected to wait for post-load readiness without changing application behavior or dropping assertions. Final test and browser logs are separate from those original runs.

## Verified existing behavior left unchanged

The homepage's approved title, 126-character description, canonical, and unrelated SEO remain untouched. `/home?utm_source=seo-review` already redirects permanently to the root while preserving the query. The confirmed test venue already has both HTML and response-header `noindex,nofollow`; no additional repair was needed. Private `/my-music` remains noindex without seeded private state, and an unknown guide returns a genuine 404 with noindex. Both public guides contain substantive initial HTML and one H1.

No routing, sitemap, visibility-policy, dependency, schema, billing, provider, proxy, account, royalty-registration, or deployment changes were made.

## Indexing follow-up remains open

The Search Console indexing report reviewed December 19 was last updated December 13: 75 indexed pages and 113 not indexed across eight categories. It lists **18 Soft 404s** with failed validation and **one indexed URL blocked by robots.txt**. The underlying example URLs and current Google-selected canonicals were not reviewed in this follow-through because the report detail rows could not be reached reliably in the available browser interaction.

Those counts are investigation targets, not 18 confirmed current defects and not fixes delivered by this release. No indexing validation or recrawl was submitted. Review specific examples before making URL-policy changes or starting validation; preserve intentional private/test exclusions and legitimate redirects/canonicals. After owner publication, verify the live guide metadata/content before any selective recrawl request. Ranking, click-through improvement, and Google's eventual classifications remain unproven.
