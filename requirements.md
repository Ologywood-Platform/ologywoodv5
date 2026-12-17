# Ologywood product requirements

This scoped record captures the December 17, 2026 Ology Live detail, broadcast viewing, and ended-state follow-up. Existing requirements in `todo.md`, feature documentation, and source remain authoritative for unrelated systems.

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

The ended/replay enhancement is implemented and validated: 397 controlled affected tests, 37 separately executed disposable SQL tests, and 36 desktop/mobile fixture browser checks passed. TypeScript, complete production build, existing bundle budgets, and the reviewed additive runtime field installation passed. The owner's actual test event remains unchanged; marking it ended and choosing replay are explicit host actions after publication. This candidate awaits owner publication, not additional implementation of the accepted watch-first repair.
