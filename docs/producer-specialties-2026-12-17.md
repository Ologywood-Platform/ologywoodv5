# Producer specialties

## Product behavior

A creator can now choose Music Producer, Film/TV Producer and Video/Content Producer on the same profile, including multiple specialties. These are optional professional specialties, not account permission roles, subscription tiers, genres or replacement creator categories. All eight existing creator categories can use them. Changing a category keeps selected specialties.

The selector appears in creator onboarding and Edit Profile. Onboarding drafts autosave and restore the selection, including a specialty-only resumable draft. Edit Profile initializes the saved selection and submits an explicit empty array when all boxes are cleared. Required profile fields, Bill of Rights, athlete compliance, uploads, and the existing owner/verified-creation rules remain unchanged.

Public creator profiles and Browse cards show full readable specialty badges. Browse has an independent URL-backed Producer specialty filter, retained through pagination and combined with category and current discovery filters. Clearing it preserves other filters and tracking parameters and resets pagination. Existing text search recognizes readable specialty phrases; header suggestions use parameterized canonical JSON membership and safe labels. Short header/name searches retain their existing restrictive behavior. Message remains beside Follow and its ownership/recipient handling is unchanged.

## Persistence and public data

`shared/producerRoles.ts` owns the canonical values, labels, normalization and human-readable matching. Profile create/update/legacy owner-update contracts accept at most three canonical values, reject unknown/scalar/null/oversized arrays and permission-field injection, and normalize duplicates. An omitted edit field leaves the stored value alone; `[]` clears it.

Only `artist_profiles.producerRoles JSON NULL DEFAULT NULL` was added. The reviewed standalone migration supports dry-run/apply/verify, refuses incompatible existing definitions, never backfills, and reads only an explicit target secret in its CLI. It accepts native MySQL JSON or a verified MariaDB JSON alias with the actual column's JSON-validity check. It is not a startup migration or a replay of prior project migrations.

The actual Dev process and shell database identity were compared privately before installation. The actual AWS RDS MySQL 8.4.8 `ologywood` target passed dry-run, the single additive application, and verify. All 32 existing profiles remained unassigned. Original profile rows, account rows and unrelated column metadata hashes were unchanged before/after each operation. No creator was automatically labeled or edited. Development and production share this database; the additive storage field is installed, but the new application feature still requires publication.

The existing repository normalizes metadata on reads and supplied writes. The existing application-side artist search architecture is unchanged except for canonical producer membership. Public DTO and SELECT-only SSR projection/seed normalization keep private booking defaults omitted. Filtered Browse retains its established client-rendered policy instead of placing unfiltered data under a filtered hydration key. Existing homepage titles/descriptions, metadata and unrelated SEO are unchanged.

## Verification

The final credential-free, external-network-denied affected run passed 324 tests across 17 files, with 33 opt-in SQL tests skipped in that ordinary run. The dedicated disposable MariaDB runner separately passed 28 migration/contract tests and seven actual-repository persistence tests. These exercise real Drizzle create/reload, omission, clearing, cross-category membership, combined filters, team-member exclusion and safe malformed-value reads. The disposable engine/schema/user/data directory were removed.

TypeScript passed. The final complete production client, public SSR and server build passed, with unchanged bundle ceilings: application shell 599,553/600,000 bytes, homepage 49,361/60,000, artist dashboard 229,075/240,000 and venue dashboard 140,931/160,000. The final responsive form rerun passed 28/28. Actual anonymous Dev read-only requests confirmed normalized public profile/search metadata, stripped private booking defaults, empty producer-filter results before any owner assignments, successful header suggestions, and healthy homepage/Browse responses. Independent read-only implementation and responsive-delta reviews found no confirmed defects; they did not execute the application themselves.

Actual Dev Chromium passed all 56 fixture-browser checks at desktop, mobile and narrow-mobile widths, with 174 intercepted API calls, zero JavaScript page errors and no horizontal overflow on the verified editor/profile/discovery pages. Selection, category retention, save/reload/clear, public badges, URL filter reset/preservation and the Message/Follow entry row passed. Onboarding draft behavior is covered by mounted form tests; it was not additionally exercised in this browser run. During that verification, the existing editor action rows were adjusted to stack on phones, with touch-sized controls, retaining desktop alignment and all handlers. The bottom row's original Save Changes button extended beyond a 390-pixel viewport. The original measurement/failures and the final results are retained; no application guards were weakened to satisfy a harness.

Original failures remain available: a TypeScript run occurred before schema activation and reported the then-missing field; the new SQL fixture initially used `role` rather than the existing physical `teamRole` column; the first browser selector matched both existing Save Changes controls; mobile layout testing exposed the real action-row overflow. These are not counted as successful runs. The schema-aware TypeScript run and corrected disposable fixture passed, and the selector was refined without changing the duplicate save actions.

## Release boundary

This validated candidate is saved for owner publication. Automatic publishing remains disabled; this task does not publish the producer feature. Once published, owners can go to Dashboard → Edit Profile → Producer specialties, select what applies and save. No profile assignment, billing/provider change, message, booking or notification send was performed as verification. Browser saves use wholly intercepted fictional transport; actual persistence tests use only disposable SQL. Native Safari and positive production profile edits are not separately certified.

Evidence: `/home/ubuntu/ologywood-producer-roles-20261217/`, including runtime migration reports, controlled and disposable SQL logs, typecheck/build/bundle logs, independent review, fixture browser results/screenshots and preserved failures.
