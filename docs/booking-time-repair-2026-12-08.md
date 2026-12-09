# Booking time repair — December 8, 2026

The booking error is repaired in Dev and ready for owner publication. The change replaces raw validation data with actionable time prompts, preserves the entered booking details, and fixes blank optional times in date-level requests. The published starting version is `eb2356d3`; this repair is a new candidate, not a live deployment.

## What caused the error

The shared booking controls used empty strings to display unset clock fields. Any control update copied those display values into the parent request. The strict timing contract accepts an omitted optional clock but rejects an empty string. The client booking wizard displayed the resulting Zod error message verbatim, which exposed the JSON and regular expression shown in the screenshot.

A fictional desktop and mobile browser flow reproduced this behavior before the repair. It affected date-level reservations as well as incomplete timed appointments. The screenshot’s actual clock values were below the crop, so the repair does not attribute the friend’s error to a particular entered value.

## What changed

The shared controls now keep display blanks separate from optional request values. Date-level payloads omit clock fields. The controlled draft retains entered clocks when switching between date-level and timed modes.

Timed appointments still require a complete start and end time. The inputs explicitly use minute granularity. Missing or malformed values show clear inline messages, mark the affected controls, and focus the first invalid field. The wizard stays on Event Details until the interval is valid. A failed request preserves the entered values for correction or retry.

Client Booking, venue Booking Create, and Quick Booking use the same client validation and canonical payload logic. Their error displays no longer expose serialized Zod issues. Useful conflict and authorization messages remain visible. Quick Booking no longer inserts an unentered `19:00` informational time.

The Help Center includes a booking-time correction article. The assistant answers booking-time questions with the actual booking form instructions and a link to that article, rather than redirecting these users to private Workspace appointments.

## Rules preserved

The backend timing schema, booking request handlers, scheduling services, and database schema are unchanged. Both clock fields must be strict `HH:mm` for a timed booking. Seconds are neither rounded nor truncated. The selected named timezone, daylight-saving gap/fold rejection, explicit overnight end date, end-after-start requirement, date-span limit, buffers, conflict checks, and booking ownership rules remain in force.

No real booking was submitted. Adonis’s profile, the friend’s booking, payments, email, provider configuration, authentication, permissions, and rate-limit settings were not changed. No dependency or bundle-budget limit changed.

## Verification

- Before the repair, six actual Dev browser checks reproduced the raw error on desktop and mobile without sending a booking request. Three mounted component regressions also failed against the original UI behavior.
- The focused frontend run passed 100 tests across four files. The support-guidance and existing scheduling/canonical-answer run passed another 40 tests across three files.
- The final controlled full suite passed 5,196 tests in 406 files. The existing 80 tests in nine opt-in files remained skipped. There were no failures. The runner clears credentials and denies external network access.
- The actual repaired Dev frontend passed 26 desktop/mobile browser checks with zero JavaScript errors and no horizontal overflow. All API calls were intercepted with fictional auth, profile, and booking responses. The flow covered missing and cleared clocks, correction without lost data, mode toggles, same-day end rejection, January 1–2, 2027 overnight review, friendly server rejection, and retry with the exact canonical payload.
- TypeScript, the complete production client/SSR/server build, unchanged bundle limits, whitespace checks, and frozen source hashes passed. The application shell remains 599,302 bytes against its unchanged 600,000-byte ceiling.

The browser run used Chromium at desktop and mobile widths, not native iOS Safari. Service workers were blocked and external requests were denied. It validates the repaired Dev frontend, not a production booking or real delivery.

Detailed logs and synthetic evidence are retained outside the project in `/home/ubuntu/ologywood-booking-time-20261208/`. Earlier failing baselines remain intact.

## Publish and retry

Publish the checkpoint containing this repair, then have the friend refresh the booking page and retry. For a timed January 1–2 event, complete both clock fields in the displayed timezone and keep Next Day selected. The form will point to anything that still needs correction. Production deployment and the friend’s real successful booking are the next verification steps.
