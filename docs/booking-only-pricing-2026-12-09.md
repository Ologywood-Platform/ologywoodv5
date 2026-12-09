# Booking-only pricing and flexible event arrangements

December 9, 2026. Based on published checkpoint `59f3bff425f7556d7b03f43e0d46c029286e2883`.

## Public profiles show the artist, not a fixed booking price

Artist profiles, the mobile booking bar and discovery cards no longer display the artist’s fee range or an unlabeled numerical touring-party size. The profile directs visitors to request booking details and pricing. The artist’s music, location, reviews, biography, booking permissions and existing SEO descriptions are retained.

Booking fee and touring-party defaults stay in the artist’s private profile settings. They are omitted from public profile and discovery responses and from public HTML, hydration and structured-data inputs. Public fee filters are retired so that discovery cannot reveal a private range through repeated price-filter queries. Other discovery filters remain available.

## Estimates and offers are different

A signed-in booker opening a booking entry point can request the artist’s indicative fee range. The response is authenticated and non-cacheable. The estimate is labeled “Booking estimate—not a final quote.” An absent estimate or a temporary estimate-loading error does not prevent a booking request.

“Your offer” records what the booker proposes. An estimate never becomes an automatically accepted offer, agreed deposit or confirmed booking price. The event date, location, performance length, lineup, travel and rider requirements can affect the final terms. Existing compensation models, monetary validation and payment rules remain unchanged.

## Counts belong to an event

“Performers and crew for this event” records a proposed count for the artist’s party. “Expected audience size” separately records the booker’s estimated attendees. Both are optional; blank means unknown, not zero or the artist’s default lineup. The details travel with the existing event-details field, avoiding a new database schema or migration.

The artist reviews the request and discusses the actual arrangement in Communication. Existing saved agreement packages capture event details. Later profile edits never rewrite a previously agreed lineup or price. Pending terms changes continue to require the existing new-version approval process. Confirmed and completed packages remain read-only; this update does not add formal amendments.

## Help is available in the booking flow

The Help Center’s Booking & Contracts category includes “How do booking estimates, offers and performers or crew work?” at `/help?article=booking-pricing-and-lineup#booking-pricing-and-lineup`. In-flow guidance links to it, and the assistant routes corresponding pricing and lineup questions to the same explanation.

## Release status

Validation is complete. The final controlled suite passed 422 files and 5,683 tests, with ten files and 125 tests skipped and zero failures. TypeScript, the full production client/SSR/server build and unchanged bundle ceilings passed. The independent review found only one obsolete test requiring public price filters; that assertion was updated to verify their absence, then the complete suite passed. The original failure log is retained outside the repository.

Focused coverage includes authenticated estimate privacy and freshness, mounted booking screens and optional count validation, public SSR and Help guidance, frozen event details, and actual-router quick-booking persistence. The latter preserves the event name plus message in the booking and saved package, including notes and proposed counts. A combined 10,000-character limit rejects oversize text before persistence; no truncation occurs. These are controlled fixture tests, not new real-user bookings or charges.

Actual anonymous Dev requests returned public profile/search responses without fee or touring-party fields, denied estimate access with HTTP 401, and returned substantive artist and Browse HTML without private defaults. The underlying schema, dependency files, proxy settings, limiters, payment services, signing and lifecycle implementations are unchanged. The candidate is ready for an unpublished owner-review checkpoint. Publication and live retesting remain separate owner actions.
