# Ologywood product requirements

This scoped record captures the December 17, 2026 Ology Live event-detail repair and broadcast-viewing follow-up. Existing product requirements in `todo.md`, feature documentation, and source remain in effect; this is not a replacement specification for the platform.

**Completion status:** On December 17, 2026, the owner confirmed the corrected broadcast experience is working on both mobile and desktop. The missing watch-first view is resolved; it is no longer an outstanding repair task. This is owner-reported acceptance, not an independent deployment-metadata or provider-playback certification.

## Ology Live event detail

An experience link on a talent profile or Ology Live listing must open the matching `/ology-live/:id` page within the application's existing router. The experience title and details must render without a page-level router exception. Back navigation must use that same router. Invalid or unsafe numeric IDs must show the existing not-found state without enabling experience or slot queries.

An active, free YouTube broadcast with a valid HTTPS video link that the host has not marked for delivery after booking must show a watch-first view. Visitors and hosts can watch without booking or an available slot. Provide a responsive, click-to-load YouTube player and an Open on YouTube fallback. Do not describe a broadcast as live merely because its experience is active; the provider determines live, scheduled, or replay status. Watching must not create a booking, reserve capacity, or call the booking mutation. Do not load the external player until the user requests it.

Paid, one-on-one, small-group, inactive, booking-only, missing-link, unsupported-provider, and malformed-link experiences must not receive the public viewer. Keep their existing time-slot, notes, booking, payment, scheduling, and confirmation rules. Only expose an eligible canonical public broadcast URL from public experience APIs; do not expose raw platform access links or internal recurring schedules. Preserve talent IDs for existing profile filtering, the protected owner management response, and booked-participant My Sessions access. Confirmation navigation must direct attendees to My Sessions for their access details.

Keep Ology Live available platform-wide to the existing user types. Preserve host self-booking restrictions and all booking permissions. Do not modify saved events, accounts, Stripe settings, subscriptions, schema, unrelated middleware, or SEO. The tested broadcast-viewing checkpoint has been saved and accepted by the owner; do not publish further changes automatically.
