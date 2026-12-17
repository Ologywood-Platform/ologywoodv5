# Ologywood product requirements

This scoped record captures the December 17, 2026 Ology Live detail, broadcast viewing, ended-state follow-up, creator messaging discoverability improvements, and optional producer specialties. Existing requirements in `todo.md`, feature documentation, and source remain authoritative for unrelated systems.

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

The messaging discoverability improvement passed 121 affected tests across six files, TypeScript, the complete production build and unchanged bundle budgets, plus 74 fixture-only desktop/mobile/narrow-mobile browser checks with zero page errors and no message, booking or preference writes. Independent read-only review passed. The saved improvement subsequently has a successful deployment receipt; see `docs/messaging-discoverability-2026-12-17.md` for exact release and evidence boundaries.

## Producer specialties

Creators can optionally select Music Producer, Film/TV Producer and Video/Content Producer, including multiple specialties on one profile. These are public professional specialties, separate from the existing talent category, music genres, account role, billing tier and permissions. All existing creator categories can select them; category changes retain selected specialties. Onboarding drafts preserve selections, editing initializes saved values, and clearing saves an explicit empty array. Existing profiles remain unassigned until the owner selects a specialty; never infer or backfill roles from a name, biography or category.

Show readable specialty badges on public creator profiles and discovery cards. Add a valid URL-backed producer specialty filter that works independently with existing category/location/genre filters and pagination. Include specialty labels in existing text search and public header suggestions while retaining current privacy/exclusion/rate-limit behavior. The existing verified introduction/booking access and account permissions do not change.

Persist only one reviewed additive nullable JSON field, artist_profiles.producerRoles, with null/no-role defaults. Validate bounded canonical array input, deduplicate, reject unknown role values, and keep omitted fields unchanged on edit. Public projections normalize legacy/malformed values safely; public SSR exposes the same display roles without pricing or private fields. Test write/migration behavior only in isolated SQL, verify the reviewed additive installation on the actual runtime separately, and preserve all existing rows and unrelated schema. Validate affected tests, TypeScript, production build/bundle budgets and desktop/mobile fixtures, then save for owner publication without publishing automatically.

The producer enhancement passed 324 controlled affected tests and 35 separately executed disposable SQL tests, plus fixture-only desktop/mobile/narrow-mobile interaction checks. TypeScript and the complete production build passed with unchanged bundle ceilings. Only the reviewed nullable producer metadata field was installed on the verified runtime target; all 32 existing profiles remain unassigned and protected data/unrelated column metadata were unchanged. Mobile editor action rows now stack within phone widths. Independent read-only review passed; final checkpoint/publication status is recorded in `docs/producer-specialties-2026-12-17.md`. No automatic publication or real profile/message/booking edits during verification.

Producer setup guidance is available as a searchable Getting Started Help article at `/help?article=producer-specialties`. The selector opens it through a native, touch-sized new-tab link without replacing, submitting or saving the form. The guide explains multiple/empty selections, local onboarding drafts versus public saves, public badges, combined Browse filters and unchanged permissions. The existing support assistant reuses concise shared guidance for narrowly scoped producer profile/discovery questions; rate limits, model/provider behavior and unrelated answers remain unchanged.

On December 17, the owner reported publication. A supported public metadata POST independently confirmed checkpoint `5f9c93dd0aceb155aa1fe2922a8911deb58c7e4e` live, published at `2026-12-17T22:53:33.597005352Z`. Production health and bounded anonymous public search/filtered search/header/page reads passed; 30 discovery results and zero currently assigned producer results are observations, not inferred assignments. The small Help follow-up is separate and requires another owner publication after its validated checkpoint. Automatic publishing remains disabled.
