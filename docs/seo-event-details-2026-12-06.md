# Event-detail SEO follow-up — December 6, 2026

## Live homepage release and search submissions

The owner published homepage keyword checkpoint `76cfb958` at approximately 06:42 EST. Anonymous production visitor, Googlebot and Bingbot GETs confirmed the ten approved homepage phrases, unchanged title, 126-character description, www canonical, visible discovery copy and substantive H1. Production Chromium checks at 1280 and 390 pixels passed hydration, metadata, no overflow and no page errors. Google accepted the canonical homepage indexing request at 06:44 EST. Bing's fresh 06:48 EST Live URL test reported “URL can be indexed by Bing” and “No SEO/GEO issues found”; Bing then explicitly confirmed the homepage indexing request was accepted. These are accepted recrawl requests, not proof the new text has already been reindexed or a ranking guarantee. Both existing successful 105-URL sitemaps were retained without needless resubmission.

An initial generic Python sitemap request returned 403. Distinct visitor/Googlebot/Bingbot user-agent requests subsequently returned 200 XML with 105 unique www URLs. The first result is preserved; its cause is unestablished and no hosting, WAF, DNS or proxy change was made.

## Historical Google examples and confirmed event defect

Google's soft-404 report was last updated November 29, 2026, before the latest SSR and keyword releases. Its nine examples were individually captured, then checked by the same bounded read-only visitor/Googlebot HTTP script. Five currently return substantive public 200 HTML: ATL Dream Vision, the numeric Adonis profile alias, blog, contact and FAQ. Two obsolete URLs now correctly return genuine 404 with noindex: testing merchandise and a platform-service-looking path. Google's report has not yet reclassified those URLs.

The remaining two event aliases, `/events/music-party` and `/events/culture-x-canvas-art-show`, returned metadata-rich 200 responses with empty mount nodes and no hydration state. Their numeric canonical pages `/events/4` and `/events/6` had the same defect. Dev reproduced all four paths. The resolver and exact query seeds were correct; actual App rendering produced substantive event content but no H1. The main event title used the shared CardTitle, which renders a div, so the existing delivery H1 acceptance guard discarded the rendered body and state. This is an event-detail acceptance defect, not intentional CSR event-list behavior or a slug-only routing failure.

## Narrow repair

The only runtime change replaces the main EventDetail title with an event-local H1 while preserving the original title, `data-slot`, leading-none/font-semibold base styling and text-3xl/mb-2 classes. The secondary CardTitle is unchanged. No global component, SSR guard, route, canonical, public/private visibility, date/cancellation policy, schema, dependency, environment, billing, notification, DNS or proxy change was made. Past public events remain eligible under the existing policy; cancelled public details remain 200 with EventCancelled schema. Private and missing events remain genuine 404, and source failures remain retryable 503.

The new `server/eventDetailSeoIntegration.test.ts` builds current SSR source into a disposable temporary directory with dotenv loading disabled. It exercises the actual built App renderer through the actual repository/resolver and `sendPublicSeoPage`, with a SELECT-only in-memory database adapter and fixture HTTP. Fourteen cases cover numeric and slug past-public event bodies/H1/exact parsed tRPC state, cancelled-event schema, private/missing 404 without state or private data, source-outage 503, and actual loading/not-found fallback rejection. It does not depend on stale dist output or a mocked renderer.

## Validation

- Controlled focused suite: 4 files and 69 tests passed, including 14 new actual-renderer integration cases.
- Full credential-free, external-network-blocked controlled suite: 403 files passed, 9 skipped; 5,133 tests passed, 80 skipped; zero failures.
- Runtime-source TypeScript check passed. The existing tsconfig excludes test files; this is not a separate test-file typecheck.
- Full production client, SSR and server build passed. Existing large-chunk advisories remain. All bundle ceilings are unchanged and passed: shell 599,302/600,000 bytes, homepage 49,361/60,000, artist dashboard 229,075/240,000, venue dashboard 142,116/160,000.
- Actual Dev visitor/Googlebot/Bingbot GETs passed for all four event paths: 12 checks with substantive root body, exactly one event H1, correct numeric canonical, index/follow and retained public state.
- Actual anonymous Chromium at 1280 and 390 pixels passed all four event paths: 8 checks with stable heading/canonical/description, zero page errors and no horizontal overflow. Service workers were blocked and non-read HTTP methods aborted; this is not authenticated, service-worker-enabled or production event-page certification.
- Approved homepage metadata/keywords and desktop/mobile behavior were rechecked on Dev and remained unchanged.
- Git diff whitespace check passed; executable source hashes were frozen before final validation and rechecked before checkpoint.

Earlier evidence is retained outside the project. The first integration loader attempt failed before cases ran; after correcting the loader, the unchanged runtime reproduced six public-case failures. The first post-fix run passed substantive rendering checks but had two mistaken cancelled-schema-count assertions; those tests were corrected to the existing single server-owned JSON-LD block, without changing product schema. Final results above are separate from those preserved failures.

## Publication boundary and next step

This document describes a NEW candidate based on the already-published `76cfb958`; the event H1 repair is not live until the owner publishes its checkpoint. No publication, production financial/account mutation or Google “Validate Fix” action was performed here. After publication, repeat bounded production checks on the event aliases and numeric canonicals, then request Google's soft-404 validation if those responses pass. Do not force obsolete, private, redirected or unavailable URLs into the index. No additional homepage recrawl request is needed now.

Evidence folders: `/home/ubuntu/ologywood-keywords-live-20261206/` for production/homepage/search-console/historical examples, and `/home/ubuntu/ologywood-event-seo-20261206/` for implementation, preserved failures and current candidate validation.
