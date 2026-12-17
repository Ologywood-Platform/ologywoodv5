# Ology Live broadcast viewing — December 17, 2026

## User problem

After publishing the routing repair, Adonis's profile link correctly opened `/ology-live/1`, but the page only offered a booking form. The owner expected to see the broadcast. The existing experience snapshot is “Test SouthernSoul Party,” talent ID 7, active, free, broadcast capacity, platform `youtube_live`, `linkSentAfterBooking=false`, with YouTube video ID `AKT2wQMpC7c`. The direct provider URL is https://www.youtube.com/watch?v=AKT2wQMpC7c. Public viewing must not require a slot or self-booking.

## Product behavior

An active free YouTube broadcast whose host has not marked its link for delivery after booking now shows **Watch this broadcast**, **Watch broadcast**, and **Open on YouTube** instead of the booking form. It does not query availability or create a booking/reserve capacity. Watch broadcast loads a responsive 16:9 privacy-enhanced YouTube iframe on demand, with inline mobile playback, autoplay disabled, accessible title, and origin referrer policy. The external link remains available before and after player loading. No new provider API, iframe permission expansion, dependency, or automatic stream-status inference is introduced. The provider controls live, scheduled, replay, embedding, and sign-in behavior; successful actual media playback is not certified by fixture verification.

Paid, one-on-one, small-group, inactive, after-booking-link, unsupported-platform, missing-link, malformed-link, and non-HTTPS experiences do not receive a public player and retain existing booking controls. Existing financial and scheduling rules, including host self-booking restrictions, are unchanged. Successful booking confirmation now navigates to the existing protected My Sessions page for attendee access details.

## Access boundary

The three public experience reads previously returned raw platform access links. `publicLiveExperience` now constructs a display-only response, omitting `platformLink` and internal `recurringSchedule`. It derives `publicBroadcastUrl` only when the complete active/free/broadcast/not-after-booking/YouTube policy and strict HTTPS video-host/11-character-ID validation pass. Credentials, unexpected ports, misleading host suffixes, non-video links, and ambiguous video IDs are rejected. Talent ID remains for existing profile filtering. Frontend validation uses only the explicitly public field, not a stale raw platform URL.

Protected owner `getMyExperiences`, protected fan My Sessions responses, booking inserts, confirmation writes, Stripe operations, and public SEO repository projections remain unchanged. This is a public-response/viewing correction, not an account, event-data, payment, schema, or permission rewrite.

## Validation and preserved failures

- Affected regression set: 15 files and 314 tests passed, including public-router projections, strict policy/URL cases, real-Wouter mounted page tests, scheduling, booking Checkout/webhook, participant locking, feature/Phase 2, public SEO data and CSP regressions.
- Desktop 1280×900 and mobile 390×844 actual Dev Chromium: 22 checks passed, zero JavaScript page exceptions, no booking mutation requested. Verified listing link to watch-first page, no slot request, canonical fallback, on-demand iframe, 16:9 fit/no overflow, persistent fallback, and paid/booking-only exclusion. Existing public event snapshot was processed by the actual server projection; all APIs and the provider frame were intercepted. No real database, booking, payment, or provider change; no actual media playback or native Safari claim.
- TypeScript, complete production client/SSR/server build, existing bundle budgets, and source whitespace checks passed after correcting the browse page's obsolete public-data interface. The initial TS2352 failure and its log are preserved outside the repository.
- The first browser run passed its 20 flow/layout checks but failed the zero-error check because the test harness injected an unguarded localStorage initializer into external/opaque provider documents. The initializer is now limited to the local application hostname; the complete flow was rerun. Original logs and JSON are preserved. No application error was suppressed.
- Independent read-only review found the stale browse interface and no other confirmed access/SSR/UI regression. The interface was aligned without changing browse rendering behavior.
- Existing production CSP already permits the YouTube iframe origin; middleware/settings were not changed.

Evidence directory: `/home/ubuntu/ologywood-broadcast-viewer-20261217/`, including projection fixture, test/build/bundle logs, browser script/results/screenshots, and preserved initial failures. Previous routing and actual live publication evidence remain under their separate directories and are not replaced.

## Completion and release record

The broadcast-viewing correction was saved as checkpoint `9b5a54d80f70e7700b3eb4e79ab7b6d443519fc3` on top of the published routing repair and handed off without automatic publication. On December 17, 2026, at approximately 4:00 p.m. EST, the owner reported “Outstanding its working!” and confirmed “Mobile and desktop.” The missing watch-first experience is accepted and resolved; it is no longer an outstanding repair task. This is owner-reported acceptance, not independent deployment-metadata or provider-playback certification. Keep Open on YouTube as the provider-controlled playback/sign-in fallback. No saved event, booking, payment, account, schema, secret, SEO, or YouTube setting was changed. This follow-up updates documentation only; it does not require another application correction.
