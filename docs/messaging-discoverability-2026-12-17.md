# Creator messaging discoverability — December 17, 2026

## Approved scope

The owner approved making creator-to-creator messaging easier to find: move Message beside Follow in the top creator-profile action row, remove the buried duplicate, and replace New request/New message request entry-point labels with New message. This is a frontend navigation and help-copy improvement, not a new messaging protocol or entitlement.

## Delivered behavior

`ArtistProfile` serves musicians, filmmakers, athletes and other existing creator categories. It now has one visible, 44-pixel-minimum Message action beside Follow. The existing own-profile exclusion is preserved. The action opens `/messages/new?profileType=artist&profileId=<resolved profile id>` without sending a message or creating a booking. Slug profiles use their resolved numeric profile ID. Signed-out visitors still reach the existing composer sign-in gate.

`MessagingShell` makes New message a prominent touch-sized navigation action using the existing Button with `asChild`, producing one semantic Wouter anchor rather than a nested button/link. The navigation wraps on small screens. The inbox compose link and composer page heading use the same label. Incoming/sent folders, consent copy, Create message request submission and Request created outcome keep request terminology.

Existing Help explains the New message entry point, creator/filmmaker contact, the Message button beside Follow, the own-profile exception, and free verified-account basic introductions. Verified email, recipient protection, acceptance, anti-spam, personal/workspace privacy and all messaging service/billing guards are unchanged. Public venue contact actions remain unchanged.

## Validation

All six affected test files passed together: 121 tests, zero failures. This includes four new rendered navigation/help regressions exercising the real shared Button and Wouter link, plus existing mobile, profile routing, venue contact, mounted inbox-notification navigation and request-list tests. Tests used the existing credential-free, external-network-blocked controlled runner. The complete repository-wide test suite was not rerun for this narrow UI change.

TypeScript passed. The complete production client, public SSR and server build passed. Existing bundle budgets passed unchanged: application shell 599453/600000 bytes; homepage 49361/60000; artist dashboard 229075/240000; venue dashboard 140931/160000. Diff whitespace checks and frozen executable-source hashes passed. An independent read-only reviewer found no confirmed scope, privacy or navigation regressions.

Actual Dev Chromium fixture-only verification passed 74 checks across desktop 1280px, mobile 390px and narrow mobile 320px. Each viewport covered artist, filmmaker and athlete profile placement, one Message action before About, touch sizing and no horizontal overflow, slug-to-numeric recipient routing, starter-account introduction preparation, recipient protection and unverified-sender denial, prominent and consistent inbox navigation, keyboard navigation, creator search/selection, owner self-message exclusion and signed-out gating. All 471 API calls were intercepted; zero JavaScript page errors occurred, and no message, booking or preference write was attempted. Nine screenshots were captured; the mobile profile and inbox screenshots were visually inspected. No actual message submission/delivery, production UI, native Safari or real-device certification is claimed.

## Preserved fixture failures

Initial harness runs used invalid generic empty API fixtures. A truthy array for `sandboxPost.getPublic` caused the unrelated share component to treat it as a post with missing text; an `items` field instead of the actual `photos` field for `events.getPortfolioPhotos` caused the existing photo-page adapter to fail. These unrelated fixture contract errors made the profile disappear after its initial render. Earlier immediate Follow assertion, added readiness wait, and explicit-parent-selector attempts did not fix that underlying fixture mismatch. The original logs, failed result JSON and error-boundary text are preserved. Correcting only the fixture to a null public post and `{ photos: [], nextCursor: null }` resolved the issue; no production post/photo code was altered or error boundary suppressed. Final validation then completed successfully.

## Release and evidence

Evidence lives in `/home/ubuntu/ologywood-message-discovery-20261217/`, including final test/typecheck/build/bundle logs, browser-result.json, nine screenshots, the browser harness, source hashes, preserved failed runs and independent-review.md.

The canonical branch was fetched and had no remote divergence before saving. Automatic publishing was confirmed disabled. This change is saved for owner review/publication, not automatically published. No schema, provider, email, Stripe, configuration, preference or real account mutation was performed by the verification. Existing Ology Live functionality and the earlier ended/replay deployment are untouched.

After publication, refresh Messages and another creator’s profile. New message should be prominent in Messages, and Message should appear beside Follow on someone else’s profile. It remains hidden on the owner’s own profile. Opening either action does not send anything; the existing verified introduction and recipient-acceptance flow still applies.
