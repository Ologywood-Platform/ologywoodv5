
## HOMEPAGE SEO ACCESSIBILITY — 2026-11-20
- [x] Rewrote the homepage description to exactly 148 characters, within the strict 50–160 character limit.
- [x] Added descriptive alt text to the hero and three talent-category images; the homepage now has no empty image alt attributes.
- [x] Added `server/homepageSeoAccessibility.test.ts` and support documentation in `docs/homepage-seo-accessibility-2026-11-20.md`.
- [x] Validation passed: focused SEO tests, TypeScript, production build, exact character-count audit, empty-alt audit, and `git diff --check`.

## SEO AUDIT AND HOMEPAGE IMAGE PERFORMANCE — 2026-11-20
- [x] Shortened the `sellMusic` metadata description and verified static descriptions remain within the strict 50–160 character range.
- [x] Replaced remaining empty image alt attributes across audited artist, blog, browse, fan-club, sponsor, team, and venue pages.
- [x] Preserved hero `fetchPriority="high"`; kept category images lazy and async-decoded.
- [x] Added a subtle 220ms homepage image fade-in with `prefers-reduced-motion` support.
- [x] Extended regression coverage and support documentation; validation passed before publication.

## FAVICON / GOOGLE SEARCH CONSOLE BRANDING — 2026-11-21
- [x] Replaced competing temporary Manus CDN favicon links with one stable first-party `/favicon-192.png` favicon.
- [x] Standardized the Apple touch icon on `/apple-touch-icon.png`.
- [x] Added regression coverage and support guidance for requesting a homepage recrawl after publication.

## MUSIC RELEASE MIX REPLACEMENT — 2026-11-21
- [x] Fixed archived releases so artists can choose **Edit / Replace Audio** before republishing an improved mix.
- [x] Preserved the release ID, purchase history, sales totals, and revenue records during replacement.
- [x] Added regression coverage and documented the verify-before-republish flow.

## Booking lifecycle — approved Dev implementation, December 2026

- [x] Enroll newly created bookings atomically with immutable version-bound agreements/riders. Save the exact unsigned HTML and hashes, preserve prior versions, and require fresh consent after changes. Keep markerless historical bookings visibly legacy/unmanaged.
- [x] Use the actual artist and booker user identities. Require two distinct actual owners, exact revision/version/hash commands, explicit terms and signing-authority consent, and append-only consent evidence. Profile IDs, managers, and admin roles cannot manufacture consent.
- [x] Compute readiness from frozen model-dependent financial terms, exact approvals/signatures, required documents, and verified net payment evidence. Only an explicit positive agreed deposit is required; null and zero never create a managed 50% fallback. Valid percentage compensation may have no fixed total.
- [x] Bind managed Checkout and provider receipts to the saved booking version/hash and actual payer. Keep wrong-mode/account, stale, conflicting, and unknown-type evidence review-only. Refunds do not count as paid requirements; payment never automatically confirms or completes a booking.
- [x] Confirm only through the artist's explicit ready command with fresh schedule conflict checks. Complete only through an explicit artist command after the event interval ends. Keep executed managed packages immutable.
- [x] Refresh managed rider document packages atomically on the same locked connection. Preserve exact document versions and replay idempotency; reject attachment changes after execution or cancellation.
- [x] Guard retained parallel rider and venue-contract mutations for managed bookings while preserving markerless legacy features.
- [x] Provide a shared next-action checklist, frozen package review/signing, history and exact saved downloads, payment return guidance, and Help/assistant instructions.
- [x] Finish legacy payment/refund behavioral review and obsolete security-source assertion repairs without weakening their intended protections.
- [x] Complete final read-only safety review and desktop/mobile fixture-only Dev checks, including the observed legacy mobile overflow.
- [x] Pass final controlled full regression, disposable local SQL, TypeScript, production build, unchanged bundle ceilings, and source/diff checks after all source changes settle.
- [x] Verify the intended runtime database and separately review the four additive lifecycle CREATE statements before deciding on installation. No migration, backfill, real booking, signature, or payment is authorized by fixture testing. Final decision: preserve the shared AWS RDS runtime unchanged in this validation pass; installation remains a separate rollout step.
- [x] Install only the reviewed four lifecycle tables on the verified application runtime, verify their structure and coordinate all booking writers before enabling a genuine account/provider lifecycle pilot. Actual AWS RDS installation and native structural verification passed. The genuine pilot used only two corrected, isolated writers; public writer retirement remains part of the separate owner publication handoff.
- [x] Complete the genuine runtime/provider lifecycle pilot and obtain a separate deployment decision before publication. Genuine account/HTTP, TEST hosted payment/refund/replay and responsive controls passed; final candidate is ready for owner-controlled publication using the booking pause and old-writer drain described in `docs/booking-lifecycle-rollout-2026-12-09.md`.
- [x] Save an unpublished Dev checkpoint only after the applicable validation gates pass. Production remains the prior published booking-time checkpoint 903a307f; publication requires a separate owner decision.

## Migrated Webdev runtime — December 9, 2026

- [x] Preserve the existing OlogyWood repository, uncommitted lifecycle work, framework, dependencies, and production settings. Declare the existing `pnpm dev` command on port 3000 through the current managed runtime; verify local health and Preview HTTP 200.
- [x] Supply a source-derived Preview route manifest and existing durable logo metadata without changing public page SEO, routing policy, or site identity.

## Booking lifecycle runtime rollout — December 9, 2026

- [x] Complete the owner-approved recommendation: install and structurally verify only the four reviewed additive lifecycle tables on the actual application runtime, preserving existing contracts, signatures, payments and other schema.
- [x] Validate genuine QA account booking creation, both-owner consent, frozen-version history and exact downloads across isolated actual-RDS application instances without impersonating the real artist or venue. Three genuine fictional accounts, two HTTP processes and 42 account/lifecycle checks passed; actual browser downloads matched current and historical saved RDS HTML bytes.
- [x] Validate genuine Stripe TEST Checkout, signed webhook/return evidence, refund and replay outcomes against isolated actual-RDS bookings; never change LIVE catalog, payment mode or customer finances. Both original $1 hosted returns were captured; ten parent checks passed, including genuine signed receipts, explicit artist confirmation, 50/50/100-cent refunds and manual delayed-success replay. Full $2 TEST refund and exact original TEST/LIVE endpoint configuration equality verified; immutable Stripe-generated inline audit prices retained after explicit archive rejection.
- [x] Verify phone/tablet/desktop booking actions and release writer compatibility, repair concrete defects, and save the final unpublished checkpoint. Provide the owner a clear publish recommendation only after the applicable gates pass. Genuine responsive 44 checks and phone/tablet two-owner proposal/approval/sign/confirm/complete 13 checks passed without API interception or page errors/overflow. Repaired legacy managed confirmation bypasses and artist-request compensation forwarding; added 25 permanent regressions. Final controlled 419 files/5,559 tests passed, ten files/125 tests skipped, zero failures; separate SQL45/45, TypeScript, full production build, unchanged bundle ceilings and frozen-source checks passed. Public handoff and rollback boundaries documented.
- [ ] Owner publishes the final corrected checkpoint during a brief booking pause, verifies publication completion and retirement/drain of old booking mutation, webhook and auto-completion workers, then resumes public bookings.
- [ ] Verify the published checkpoint ID and genuine artist/booker booking flow on the live platform after owner publication. No LIVE funds or Connect payout certification is claimed from this TEST pilot.

## Support-directed Express proxy setting — December 9, 2026

- [x] Set only every Express `trust proxy` assignment to the fixed numeric value `2` in production, preserving existing non-production behavior. Do not change the rate limiter, other middleware behavior, dependencies or secrets. Run existing tests and save an unpublished checkpoint for owner review and publication. Both setting lines updated; focused existing tests 38/38 passed. Full controlled suite: 419 files and 5,565 tests passed; ten files and 125 tests skipped; zero failures. TypeScript, complete production build, unchanged bundle ceilings and independent scope review passed. Unpublished; owner review and publication remain separate.

## Booking-only pricing and flexible event arrangements — December 9, 2026

- [x] Remove the public booking-price range and numerical touring-party indicator from artist profiles, sticky booking controls and public search cards. Keep the artist's existing fee and touring-party defaults in their private settings. Use “Request booking details and pricing” on the public profile without changing its music, reviews, location, SEO description or booking access rules.
- [x] Show the indicative artist fee range only in a signed-in booking flow. Label it “Booking estimate—not a final quote.” Explain that event date, location, performance length, lineup, travel and rider requirements can affect the agreed price. Keep “Your offer” separate from the estimate, and keep missing estimates usable with clear request-a-quote guidance.
- [x] Omit booking-only fee and touring-party values from public profile responses, discovery results, public SSR hydration, metadata and structured data, rather than hiding them only visually. Require authentication and private non-cacheable delivery for booking estimates. Remove public price-filter inference while preserving other discovery filters.
- [x] Provide optional, clearly labeled “Performers and crew for this event” and separate “Expected audience size” details in the existing booking entry points. Keep unknown counts genuinely unknown, never silently use the profile default as the agreed lineup, retain the entered details in the saved request, and let the artist confirm arrangements through the existing booking conversation and approval process. Preserve immutable agreed versions and all existing signing, confirmation, payment and compensation rules.
- [x] Add accessible Help Center and in-flow guidance for estimates, offers and flexible lineups. Validate public privacy, authenticated estimates, event-detail retention, booking regressions, TypeScript, production build and existing bundle ceilings; save an unpublished checkpoint for owner review. Do not change dependencies, secrets, payment provider settings, database schema, proxy settings or rate-limit implementation. Final controlled suite: 422 files and 5,683 tests passed, ten files and 125 tests skipped, zero failures. TypeScript, full production build, unchanged bundle ceilings, source stability and independent functional review passed. Actual anonymous Dev privacy/estimate-denial checks passed. Original obsolete-filter test failure retained and corrected; final suite rerun. Unpublished owner-review candidate; details in `docs/booking-only-pricing-2026-12-09.md`.
