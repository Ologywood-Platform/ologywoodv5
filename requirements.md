# Ologywood product requirements

This scoped record captures the Ology Live event-detail repair requested December 17, 2026. Existing product requirements in `todo.md`, feature documentation, and source remain in effect; this is not a replacement specification for the platform.

## Ology Live event detail

An experience link on a talent profile or Ology Live listing must open the matching `/ology-live/:id` page within the application's existing router. The experience title, details, available time slots, notes, and booking controls must render without a page-level router exception. Back navigation must use that same router. Invalid or unsafe numeric IDs must show the existing not-found state without enabling experience or slot queries.

Keep Ology Live available platform-wide to the existing user types. Preserve existing booking permissions, host self-booking restrictions, scheduling, capacity, payment, and confirmation behavior. This repair must not modify saved events, accounts, Stripe settings, subscriptions, schema, unrelated middleware, or SEO. Save a tested checkpoint for owner publication; do not publish automatically.
