# Homepage discovery correction — December 6, 2026

Candidate based on published SEO foundation `bd2eb1e3`. This record concerns the new development candidate, not an assertion that it is deployed.

## Corrected keyword transport and natural wording

The homepage had no `meta[name="keywords"]` because the shared static catalog, public SSR head contract and serializer, and browser static metadata transport did not retain it. Added one shared set of ten homepage phrases, forwarded to escaped server HTML and browser metadata. Static entries are authoritative over stale page-local values. The homepage set is not copied onto other static pages; private/unknown and explicit noindex metadata omit it. Route transitions clear stale homepage keywords before a public detail page supplies its own metadata. Blank keyword fields are omitted. Retryable homepage source failures retain the static keyword field without weakening the existing 503 contract.

The ten phrases are: book independent artists; live talent discovery; venue booking management; artist booking contracts; technical riders; sell music directly to fans; event ticketing; creator merchandise sales; fan club memberships; paid virtual sessions.

These are editorial topics supported by actual platform offerings, not a search-volume study, an ideal Google keyword count, or a ranking guarantee. Google's current official documentation says the meta-keyword tag has no indexing or ranking effect: https://developers.google.com/search/docs/crawling-indexing/special-tags . Natural visible copy, useful public content and crawlability are the discovery improvements, consistent with https://developers.google.com/search/docs/fundamentals/seo-starter-guide .

The existing hero paragraph now reads: “Book independent artists and live talent, or grow your audience through bookings and direct-to-fan sales.” The headline, layout, Explore Talent/Join as Talent calls to action, hero priority, image alt text and lazy/fade-in category images are unchanged. Approved homepage title and 126-character description remain unchanged. Canonical stays https://www.ologywood.com/ . No DNS, root-domain forwarding, favicon, billing, schema, dependency, proxy or rate-limit changes.

## Development validation

Focused SEO regression: 7 files, 213 tests passed. Full controlled credential-free/network-blocked regression: 402 files and 5,119 tests passed; 9 files and 80 tests intentionally skipped; zero failures. TypeScript, complete production client/SSR/server build, unchanged bundle ceilings and `git diff --check` passed. Application shell 599,302/600,000 bytes; homepage 49,361/60,000; artist dashboard 229,075/240,000; venue dashboard 142,116/160,000.

Actual anonymous development HTTP requests as visitor, Googlebot and Bingbot each returned 200 with one exact keyword tag, unchanged title, description and www canonical, and substantive new hero wording. Actual Chromium at 1280 and 390 pixels preserved one keyword tag after hydration, the 126-character description and canonical, without page errors or horizontal overflow. Visual desktop/mobile inspection passed. This harness blocked service workers and non-read HTTP methods; it does not certify authenticated workflows or service-worker behavior.

Initial newly added raw-title assertions failed three cases because the expected value was not HTML-escaped. The serializer already escaped the ampersand correctly; only the assertions were repaired. Initial failure evidence retained separately rather than overwritten.

## Search-console baseline

Google domain property `sc-domain:ologywood.com`, observed December 6: 21 clicks, 159 impressions, 13.2% CTR and 8.2 aggregate average position for September 5–December 4, 2026. Sparse reported query rows are not a full query census or market-volume estimate.

The indexing report is last updated November 29, before the December 5 SSR release: 67 indexed, 70 not indexed. Categories are 24 alternate pages with proper canonical; 16 robots exclusions; 9 soft 404s; 4 redirects; 6 crawled/currently not indexed; 11 discovered/currently not indexed; zero listed noindex and genuine-404 examples. Do not force all exclusions indexable or remove private-page protections. Individual soft-404 examples have not been revalidated in this candidate review; their current state is not established by the old report.

Bing selected OlogyWood property https://ologywood.com/ . Sitemap https://www.ologywood.com/sitemap.xml has Success, 105 discovered URLs, zero sitemap errors/warnings, last submit/crawl displayed December 6, 2026. Overview/Explorer aggregate data is still processing/no data. Canonical homepage inspection reports “Indexed successfully; URL can appear on Bing.” Its indexed snapshot lists description-length, missing H1 and missing meta-language warnings. Independent current live Bingbot HTTP inspection found a 126-character description, one substantive H1, and `html lang="en"`.

The fresh Bing Live URL test completed at 06:28 EST on December 6: **“URL can be indexed by Bing” and “No SEO/GEO issues found,” with two markup types found.** Thus the old indexed-snapshot warnings are not current live homepage defects. No redundant language tag, duplicate H1 or description rewrite was introduced to chase stale diagnostics. The tested live site is the previously published base, not this keyword candidate. Evidence: `/home/ubuntu/upload/www.bing.com_webmasters_urlinspection_siteUrl_https_3A_2F_2Fologywood.com_2F_urlToInspect_https_253A_1796556551016.html`.

Google sitemap cleanup was completed in the authenticated domain property at 06:33 EST: removed four obsolete failed **submission records only**—`https://www.ologywood.com/sitemap.%20xml`, `https://www.ologywood.com/sitemap.xlm`, `https://www.ologywood.com/xml`, and the superseded failed `https://ologywood.com/sitemap.xml`. Final inventory has exactly one submission: `https://www.ologywood.com/sitemap.xml`, Success, 105 discovered pages, submitted/read December 5. No indexed page removal, website file deletion, new sitemap submission or DNS/root-forwarding change. The non-www path-forwarding limitation was not repaired or claimed repaired. Final evidence: `/home/ubuntu/upload/search.google.com_search-console_sitemaps_resource_id_sc-domain_3Aologywood.com_1796556817751.html`.

## Publication state

Release gates passed; this candidate is ready for owner publication after checkpoint save. No publication or new indexing/sitemap submission performed for this candidate. After publication, verify actual production keyword transport and current public HTML, then request a selective homepage recrawl and recheck reports. Sitemap success and indexing-request acceptance are not indexing/ranking guarantees. The existing restored www/domain setup remains untouched.
