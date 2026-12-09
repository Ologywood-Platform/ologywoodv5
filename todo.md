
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
- [ ] Install only the reviewed four lifecycle tables on the verified application runtime, verify their structure and coordinate all booking writers before enabling a genuine account/provider lifecycle pilot.
- [ ] Complete the genuine runtime/provider lifecycle pilot and obtain a separate deployment decision before publication.
- [x] Save an unpublished Dev checkpoint only after the applicable validation gates pass. Production remains the prior published booking-time checkpoint 903a307f; publication requires a separate owner decision.

## Migrated Webdev runtime — December 9, 2026

- [x] Preserve the existing OlogyWood repository, uncommitted lifecycle work, framework, dependencies, and production settings. Declare the existing `pnpm dev` command on port 3000 through the current managed runtime; verify local health and Preview HTTP 200.
- [x] Supply a source-derived Preview route manifest and existing durable logo metadata without changing public page SEO, routing policy, or site identity.
