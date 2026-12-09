# Booking lifecycle Dev validation — December 9, 2026

Historical source-validation record for checkpoint `541cc55aac6e5359331865c93ea3ac2d87f34b98`. The subsequent [runtime rollout record](booking-lifecycle-rollout-2026-12-09.md) supersedes the absent-table and unexecuted-genuine-pilot statements below; this original evidence is preserved.

The booking lifecycle implementation has passed its source-validation gates and is ready to save as an unpublished Dev checkpoint. Production remains the published booking-time checkpoint `903a307fae6272e29e83b9dcf9696aac60744b59`. The four-table runtime installation and coordinated deployment remain separate release steps. Auto-publication is disabled.

## Agreements, owners and next actions

New-code booking creation enrolls the booking in the same transaction as its default rider document links. Agreement versions freeze complete party identities, schedule, financial terms, rider/NIL/venue data and exact document versions. Saved unsigned HTML and its hash support exact historical downloads. Signatures and approvals remain separate append-only evidence. Pending changes create a new candidate and require fresh consent. Confirmed and completed packages remain immutable; formal amendments are deferred.

The artist is the actual `artist_profiles.userId`. Client-source bookings use the booker user ID; other sources resolve the venue profile's actual owner. Two distinct actual users are required. Managers may retain their permitted document-management actions but cannot sign as an owner. Admin roles and profile-ID collisions cannot create consent. Commands require the expected revision, saved version, package hash and request ID. Signing transmits and persists both explicit terms consent and explicit authority consent.

A shared server-driven checklist explains the next action for each party. The existing booking page retains its overview, schedule, financials, documents and communication sections. Managed agreement review, signing, history and downloads work without requiring a rider template. Unknown or unavailable workflow state fails closed. Markerless historical bookings remain visibly legacy/unmanaged; no silent import or signature backfill occurs.

Confirmation is an explicit artist command after frozen requirements are satisfied and fresh scheduling checks pass. Completion is an explicit artist command after the confirmed event interval ends. Neither payment nor a background auto-completion handler advances managed booking status.

## Verified payments and refunds

Only an explicit positive agreed deposit creates a required managed deposit. Null and zero do not trigger the legacy 50% fallback. Zero fees and zero percentages remain valid. Percentage-based compensation can have no fixed total; final Checkout remains unavailable when the final amount is unknown.

Managed Checkout uses the saved package's amounts and actual payer. Trusted provider evidence must match booking, version, package hash, payer, original amount, currency, payment type and current platform account/mode. Wrong-mode/account, stale, conflicting and unknown-type observations remain review-only. No client API marks a booking paid. Legacy internal payment helpers now also require verified evidence before schema access or locks; caller status cannot substitute for it.

Receipt projection groups by provider/account-mode/PaymentIntent. Accepted incoming money counts once. Only individually qualifying current refunds subtract their maximum cumulative amount once. A genuine current refund remains effective after cancellation or delayed success. Rejected foreign observations cannot poison later genuine refunds or supply an authoritative identity anchor.

Immutable `observationHash` includes normalized original money identity, kind, cumulative refund amount and adapter review reason. Mutable booking-state classification is excluded. Exact retries preserve the original row, while corrected provider metadata appends a distinct observation. The unique scope includes this hash. Its blank default preserves legacy inserts that omit the new column. Earnings derive from accepted verified net evidence. Read-only runtime inspection confirmed the existing non-prefix unique `artist_earnings.bookingId` index.

The retained parallel rider, venue-contract and document mutation surfaces reject managed bypasses under canonical owner → booking → workflow locks. Legacy cancellation now reports actual partial, cumulative and failed provider refund outcomes rather than fabricated full success.

## Final validation results

The frozen-source controlled run passed **5,534 tests across 418 files**, with zero failures. There were 125 skipped tests in ten files. The opt-in 45-case workflow SQL suite was executed independently; existing opt-in provider/OAuth suites remain skipped in the controlled run. Controlled tests removed credentials and denied external HTTP(S)/fetch. The final log is `full-controlled-final-01.log`.

The real disposable loopback MariaDB 10.11.14 run passed **45/45** workflow SQL cases. It used production services and actual SQL constraints/locks with synthetic fixtures and zero provider calls. Cleanup removed the owned schema, user, server and data directory. Its log is `sql-observation-identity-01.log`. This is separate from actual AWS runtime execution.

The final focused canonical/schema/legacy selection passed **232/232** tests in seven files. The independent final receipt review passed **115/115** tests, including 26 independent cases. These overlap the permanent suites and are not added to the full-suite total. Both previously reproduced P1 mechanisms and all five historical failing desired-safety assertions passed the re-review. Earlier failures and launch errors remain preserved.

The final desktop/mobile fixture-only Dev browser matrix passed **148/148** checks across 30 scenarios. It recorded 40 no-overflow measurements and zero page errors. All seven tracked frontend source hashes match current source. APIs were intercepted; no real booking, signature, payment or email was submitted. Two downloaded historical packages matched saved HTML exactly. The legacy NIL header now fits a 390-pixel viewport; its original overflow failure remains preserved. Permanent mounted coverage includes all four signature statuses. Native iOS Safari was not separately executed.

TypeScript passed. The complete production client, SSR and server build passed. All unchanged bundle ceilings passed: shell 599,302/600,000 bytes; Home 49,361/60,000; artist dashboard 229,075/240,000; venue dashboard 142,116/160,000. The shell remains close to its existing ceiling. Existing pnpm configuration and build-size warnings remain; no dependency, lockfile or budget changes were made.

Offline final Drizzle generation reported no schema changes. Shell syntax and `git diff --check` passed. The 62 frozen source/test/schema/JSON hashes remained unchanged after final checks. Package, lockfile, Dockerfile, homepage, App and tRPC client were unchanged. The approved homepage description and unrelated SEO work were preserved.

## Runtime and migration boundary

Read-only inspection confirmed the shell and active Dev processes use AWS RDS MySQL 8.4.8, database `ologywood`. None of the four lifecycle tables exists there. The older managed SQL tooling points at a separate TiDB target. No lifecycle DDL, backfill or production record mutation was performed.

`drizzle/0128_fluffy_earthquake.sql` contains exactly four additive CREATE TABLE statements, with two inline lookup indexes. It includes the receipt observation fingerprint and exact unique scope. SHA-256: `f172e449e26a532f582bb4c2e2859f076499f7f2483d48cb78f8aaa92f10df0e`. The Drizzle schema, native CREATE-only statements and final snapshot agree. The initially generated unrelated messaging/billing CREATE output was rejected and retained outside the repository. Do not replay all historical migrations.

The next runtime step is a separately reviewed installation of only these four tables on the verified application target, followed by structural verification and a coordinated booking-writer rollout. Do not publish this candidate before that step and a genuine account/provider lifecycle pilot. Fixture tests have not created real bookings, signatures or financial evidence on the shared runtime. New code can create its required tables through its existing CREATE-only schema guard; that capability is not proof of installation or production cutover.

## Preserved infrastructure and Stripe health

The migrated managed runtime uses the existing `pnpm dev` command on port 3000. Local health, homepage and managed Preview returned HTTP 200. The new `manus-routes.json` contains 122 source-derived page routes and returned actual HTTP 200 JSON. Project metadata uses the uploaded existing OlogyWood logo. Public routing, favicon, site identity, hosting/proxy settings and secrets were not changed.

The outstanding LIVE Stripe catalog health check passed all six canonical Starter, Professional and Enterprise monthly/yearly tiers. Amounts, USD, intervals/count, active prices/products and LIVE mode matched. No alerts or Stripe mutations were needed. Recurring automation was not changed. The report is `/home/ubuntu/ologywood-stripe-health-20261209T1506/result.json`.

The separate hosting-support inquiry remains read-only. This implementation does not add native workflow notification fan-out or email delivery. Formal amendments and unknown-final-amount settlement are deferred. Genuine hosted Checkout/webhook/app-database behavior, production writer coordination and broad capacity remain rollout gates.

## Evidence locations

Detailed logs, historical failures, independent review fixtures, screenshots, downloads and SHA manifests are preserved under `/home/ubuntu/ologywood-booking-lifecycle-20261208`. Key records are `final-canonical-review-final.md`, `browser-handoff-final.md`, `browser/run-08-full/summary.json`, `source-freeze-final-01.json`, `runtime-prerequisites-final-01.json`, `drizzle-generate-final-01.log`, `typecheck-final-01.log`, `build-final-01.log` and `bundle-final-01.log`. Parent corrections supersede the older foundation/UI/SQL handoff limitations through appended addenda; the earlier records remain intact.
