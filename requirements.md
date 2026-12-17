# Ologywood product requirements

This scoped record captures the December 17, 2026 Ology Live detail, broadcast viewing, ended-state follow-up, and creator messaging discoverability improvements. Existing requirements in `todo.md`, feature documentation, and source remain authoritative for unrelated systems.

The owner accepted the watch-first correction on mobile and desktop. That missing-viewer repair is complete. The current enhancement adds an explicit host-controlled ended state; it does not infer provider status or reopen the completed repair.

## Routing and viewing

Profile and listing links must open the matching `/ology-live/:id` page using Wouter, with working back navigation. Invalid or unsafe numeric IDs must show not found without enabling experience or slot queries.

An active, free public YouTube broadcast with a valid HTTPS video link and no after-booking delivery requirement shows a responsive click-to-load player and canonical Open on YouTube fallback. Watching creates no booking or reserved capacity and requires no available slot. Never infer that an active offering is currently live; YouTube controls its actual live/scheduled/replay availability.

Paid, private, small-group, booking-only, unsupported-provider, malformed-link, and paused experiences retain their access restrictions. Public APIs expose only display fields and an eligible canonical public playback URL, never raw platform access links or recurring schedules. Preserve talent filtering, owner management responses, protected booked-attendee access, My Sessions confirmation navigation, and all financial/scheduling/host-self-booking rules.

## Ended broadcasts and replay

Hosts can explicitly mark an owned free public YouTube broadcast ended in their Ology Live dashboard. This updates OlogyWood only; it does not stop YouTube or automatically detect provider status. The first ended timestamp is durable and is not reset by retries, replay changes, editing, or Pause/Activate. A future broadcast should be a new experience.

Replay is opt-in and off by default. Hosts must check that the provider recording is playable before enabling it; the platform must not certify replay availability based on a stored link alone. An ended event remains accessible at its existing public URL while active, with a clear Ended badge. With eligible replay enabled, its action becomes Watch replay and the viewer retains click-to-load behavior and a provider fallback. Without replay, show This broadcast has ended and no player, playback URL, booking form, or slot query. Public profile and browse cards must distinguish both states and keep the existing event link.

Ending is separate from Pause: Pause still hides an offering; ending must not toggle isActive. Marking ended and changing replay are owner-authorized operations under the existing schedule lock. Ended events cannot accept new reservations or Checkout requests, including direct API calls. Existing bookings, payment evidence, booked-participant links, confirmations, refunds, capacity records, and provider settings must not be changed by this operation. Ended offerings cannot be edited into paid/private/unsupported offerings to bypass this state.

## Scope and release

Ology Live remains platform-wide for the existing creator/user types; no athlete-only visibility or new role restrictions. Use only the two reviewed additive lifecycle fields with null/off defaults; no backfill or unrelated schema/provider/middleware/SEO/Stripe changes. Test writes only in isolated environments. Do not automatically mark the owner's real test event ended or choose its replay preference during verification. Save a validated checkpoint for owner publication; do not publish automatically.

## Implementation status

The ended/replay enhancement was implemented and validated: 397 controlled affected tests, 37 separately executed disposable SQL tests, and 36 desktop/mobile fixture browser checks passed. TypeScript, complete production build, existing bundle budgets, and the reviewed additive runtime field installation passed. The owner's actual test event was unchanged during verification; marking it ended and choosing replay remain explicit host actions. The original candidate awaited owner publication, and a subsequent deployment receipt records that version published. Do not infer the host's current event state from the deployment receipt or reopen the accepted watch-first repair.

## Creator messaging discoverability

Place a visible Message button beside Follow in the top action row of every creator profile, regardless of talent category, including filmmakers. Keep it hidden on the owner’s own profile. The button must open the existing `/messages/new` composer with the correct profile recipient selected, without sending an introduction or creating a booking. Remove the buried duplicate below profile posts. Preserve signed-out sign-in handling, verified-email eligibility, recipient preferences, request acceptance, personal/workspace privacy, and all existing backend guards.

Use New message consistently for the shared messaging navigation, inbox compose link, and composer heading. Make the top navigation action prominent and at least 44 pixels high, preserve wrapping on small screens, and keep request terminology for consent, incoming/sent folders, submission and outcomes. Update existing help to explain cross-creator contact, the free basic introduction, and the own-profile exception. No schema, billing, notification, preference, or provider changes are required. Validate affected tests, TypeScript, production build and existing bundle budgets, plus fixture-only desktop/mobile interactions. Save the changes for owner publication; do not publish automatically.

The messaging discoverability improvement passed 121 affected tests across six files, TypeScript, the complete production build and unchanged bundle budgets, plus 74 fixture-only desktop/mobile/narrow-mobile browser checks with zero page errors and no message, booking or preference writes. Independent read-only review passed. The saved improvement is ready for owner publication; see `docs/messaging-discoverability-2026-12-17.md` for exact release and evidence boundaries.
