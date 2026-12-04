# OlogyWood messaging and Enterprise billing — readiness record

**Reviewed December 4, 2026, after the lock-contention retest. Disposition: save an unpublished checkpoint; do not publish or enable production Enterprise billing yet.** The original capacity blocker is resolved for the unchanged bounded workload. Genuine hosted Checkout/3DS, fresh permissions, booking-adapter and supported billing-race checks passed. A separate effective-entitlement continuity defect and the remaining privileged source/EDU and browser-return checks below prevent an unqualified release approval. This does not withdraw prior readiness assessments of unrelated, already-published platform features.

## Implemented scope and database state

The canonical inbox supports booking and consent-based general conversations, Requests/Hidden and sent requests, public timelines, verification, durable rate limits/cooldowns, blocking/reporting and request filtering. Booking compatibility does not grant booking confirmation, signing or payment authority. Generic attachments are disabled.

Professional includes saved draft replies, labels, in-app follow-up items, selected-thread public-message search, personal metrics and settings/onboarding/help. Enterprise adds one owner plus two teammates, copy-link invitations, selected-side scopes, exact per-member read/send/note/assignment grants, assignments and separately stored private notes. Assignment never grants access. Older history requires explicit owner confirmation and persisted CAS versions. Real loss of Enterprise suspends staff and revokes grants; re-upgrade must not silently restore them.

Updates use authenticated durable-cursor short polling, not SSE/WebSockets. Public/private streams and caches remain separate, with a 15-second permission boundary. Prices remain Starter $9/$90, Professional $29/$290 and Enterprise $79/$790 monthly/yearly. Enterprise is one subscription item at quantity one for three total app seats. Production `ENTERPRISE_BILLING_ENABLED` remains unset; it was enabled only inside the disposable QA launcher.

The earlier checkpoint separately installed and verified all 28 messaging and five billing tables in actual runtime AWS RDS MySQL 8.4.8, in addition to tooling TiDB 8.5.3. The original managed SQL verification concerned TiDB only; the RDS correction used 43 reviewed CREATE-only statements. Do not replay those migrations or run `db:push` against the historical journal. This retest introduced **no schema, migration, dependency, price or production release-flag change**. Cleanup reconfirmed all 33 foundation tables remain in runtime `ologywood`.

The prior canonical minor-contact correction is retained: private `nil_athlete_compliance_profiles`, actor and both owners, fail closed on errors; no public minor flag or permissive fallback.

## Messaging contention fix and security proof

The existing `security-v1` singleton is now a shared-reader/exclusive-writer gate held through commit. Stable transactions acquire the shared gate before snapshots or service reads, and canonical actor/user/subscription/grant reads use compatible current shared locks. Mutations remain globally serialized.

A speculative attempt that needs any write or exclusive service read rolls back completely, releases all shared locks, then recomputes authorization and work under the exclusive gate. There is no shared-to-exclusive lock upgrade and no cached authorization shortcut. Missing singleton/mailbox creation promotes safely; already-frozen workspaces and invitations without actual expiry avoid no-op writes. Ended adapters cannot be reused or commit a swallowed promotion.

A private action denied after entitlement loss rolls back its action. Separate nonrecursive cleanup then persists only fresh suspension, grant revocation, assignment clearing and audit work before returning denial. Six same-actor read operations overlap in actual SQL; barriers prove reader-before-writer and revoke-before-late-reader ordering, source freshness, bootstrap races and no silent access restoration.

Final integrated actual local MariaDB validation passed **16/16**; temporary database/process cleanup was verified. The messaging specialist also recorded three repeated 16-case runs before final cleanup hardening and one final pass afterward. Local SQL timing is supporting lock evidence, not managed capacity certification.

## Fresh managed-RDS permissions and capacity

A new disposable schema cloned **160 structures only**, without customer rows or triggers. Exactly five new non-admin `.test` identities used actual signup, rendered email-verification tokens, verification, password login and returned cookies accepted by both instances. Only outbound mail transport was replaced by an exact-five-recipient recording sink. No session forgery, SQL verification/role elevation, or messaging API interception was used. Both QA backends were restarted on frozen final source before these checks.

All **26 permission assertions** passed, including consent, exact-email invitations, the three-seat reservation race, history floors, grant CAS, side-private isolation, assignments and post-revocation denials. Genuine Chromium desktop/mobile sessions removed revoked note content from the DOM in **1,799/1,424 ms**, with zero page errors or horizontal overflow. Opposite-side privacy passed. Revocation was measured separately from load, not under load.

The capacity harness was unchanged: 2.5-second public/private polls, 15-second snapshots, five-second reads, writes at six/twelve seconds, 17.5-second stages and a 250-RPC ceiling. Stop thresholds remain errors over 2%, p95 over 2,000 ms or max over 5,000 ms.

- **Two viewers:** 42/42 RPCs, zero errors; p95 **296.8 ms**, max **323.5 ms**.
- **Five viewers:** 102/102 RPCs, zero errors; p95 **327.6 ms**, max **457.7 ms**.
- **Ten viewers:** 202/202 RPCs, zero errors; p95 **407.1 ms**, max **558.9 ms**, achieved **11.52 RPC/s**.

The prior ten-viewer run stopped at 40/202 requests with p95 3,204.2 ms and did not reach its writes. This final-source run completed the full workload, including writes, within the original guardrails. Viewers reuse four genuine identities, one conversation and two private scopes: this is small-data, two-instance capacity evidence, **not ten distinct people, a production ingress test, large-history certification or a general production throughput/user limit**. Writes still serialize globally.

## Hosted Checkout, 3DS and signed billing evidence

All financial execution in this run used Stripe TEST mode, genuine signed HTTPS delivery to the exact raw-body handler, durable inbox/projector and isolated RDS. LIVE customers, subscriptions, charges, catalog, keys and endpoint settings were not mutated in this retest.

A paid Professional→Enterprise upgrade and consent replay, paid Enterprise baseline, actual declined upgrade preserving Professional, invalid-signature HTTP 400 before inbox insertion, and official-CLI genuine event redelivery passed. The preceding checkpoint's trial conversion, zero-due credit, native renewal/downgrade, delegation-loss/explicit-restoration and real inbox-outage HTTP 500/manual-resend recovery remain distinct historical evidence; they were not all rerun here.

D's app-created annual Enterprise hosted Checkout was reused across instances. Its **same real issuer challenge** was cancelled, retried and explicitly failed, then retried and completed. Cancellation/failure left Checkout open without paid Enterprise access. Success produced an active quantity-one subscription, a genuinely paid **79,000-cent** invoice, `three_d_secure.authentication_flow='challenge'`, `result='authenticated'`, version 2.1.0, completed genuine Checkout/invoice inbox events, exact RDS paid evidence and Enterprise on both authenticated app instances. This is a real TEST issuer challenge, not a frictionless card, server token or fabricated signature.

C's actual monthly Professional hosted form displayed 14 days free, then $29/month. Browser submission completed Checkout, a paid zero-value trial invoice, a future trial end, genuine Checkout/invoice inbox events and Professional on both instances. **Its initial approved-origin browser return assertion is unverified:** the browser matcher stalled after completion and was stopped; a read-only revisit correctly showed Stripe's completed-session screen, not a new redirect. No duplicate payment was attempted. Do not describe this as proven end-to-end success-page navigation or a paid trial-conversion test.

An unused setup test-clock/customer was removed before adopting D's exact app-created resource: Stripe's customer list omits test-clock customers by default, so the preseed assumption was wrong. Adoption required exact QA email/user/session/customer ownership and preserved existing metadata; this was a harness correction, not a billing bypass.

## Billing serialization and actual races

Plan changes, Checkout, cancel/pause/resume/reactivate and real EDU repository billing writes now share the durable per-owner lease across instances. Same-owner nested Checkout→EDU reuses and validates its token; cross-owner nesting rejects. Legacy/EDU writes reject unresolved operations and fresh provider pending updates/schedules. The paid-evidence projector remains independent of that lease and is the only writer of tracked Stripe financial entitlements.

Actual concurrent renewal-confirm versus cancel/pause on B passed: pause won, both competing operations returned CONFLICT, and authenticated resume restored state. Separate old-consent confirm versus resume and versus reactivate passed: restoration won and stale confirmation returned CONFLICT. E's real declined pending upgrade rejected cancel, pause, resume and reactivate. Provider/RDS convergence verified one ongoing subscription, the same quantity-one item, prior paid tier and **no extra invoice**. Reports include genuine completed inbox observations. No native schedule won these particular races; earlier native renewal tests and controlled barriers are separate evidence.

The specialist's **26 new controlled concurrency tests** cover both acquisition orders and in-flight barriers, shared SQL state, reentrancy, expired-token non-stealing, uncertain failure retention, pending/provider gates, late EDU evidence and projector progress. Its focused compatibility run passed 15 files/429 tests. Actual finite HTTP overlap is not deterministic overlap proof, a paid immediate-upgrade race or a genuine approved-EDU race.

**Recovery tradeoff:** expired non-null owner tokens are never stolen, because provider writes cannot be fenced after expiry. Ambiguous dependency failures retain ownership for reviewed recovery. This deliberately favors financial safety over automatic liveness. Do not clear a token solely because its expiry is old or retry an uncertain financial write. See the billing runbook for reconciliation and operator-authorized recovery; no reset endpoint, drain worker or automatic stale-token cleanup was added.

## Booking compatibility and source-continuity blocker

After permissions/capacity, A and E selected venue/artist through actual non-admin role APIs and created profiles plus one pending booking through real routers. An explicit fictional-QA Bill of Rights acknowledgment was recorded privately after reviewing the document; this is neither real-person consent nor proof of a persisted onboarding checkbox. **15 available HTTP checks passed**, including four cross-instance resolutions to one thread, legacy/canonical dual-write idempotency, changed-payload rejection, repeated sync without duplication, read/unread bridging, cross-side spoof denial and six outsider denials for each of B/C/D. Messaging left the booking pending without payment authority.

Fresh booking creation inserts no initial legacy message. Genuine compatibility sends dual-write canonical and legacy records atomically, so this run proves interoperability, **not import of preexisting legacy-only history**, quarantine or a greater-than-500-row historical batch. No SQL history was manufactured. An initial harness stop preserved JSON null incorrectly; only the external HTTP helper was corrected and the resumable run passed without blindly retrying booking creation.

**Unfixed effective-source defect:** irrelevant complimentary grant-loss audit events can change a continuously paid or platform-owner Enterprise authorization key and unnecessarily freeze staff/revoke grants. The two passing characterization cases explicitly demonstrate current wrong behavior; they are not fix evidence. This is fail-closed unnecessary suspension/regrant, not unauthorized private-content access. Dropping grant history based only on today's source can erase a genuine prior loss or reintroduce old events on renewal. A safe repair needs durable effective-source continuity/relevance evidence and loss/renewal/regrant regressions; none was invented or migrated here.

All five genuine QA identities lacked owner/admin review authority. Local source/EDU fixtures passed (41 new source tests; supporting eight-file/182-test run), but **genuine owner/complimentary and approved-EDU transitions/races remain open**. Do not elevate QA identities or fabricate proof. A real authorized operator and reviewed QA-only EDU evidence are required for that matrix.

## Integrated build, cleanup and publication

Final secret-free, dotenv-disabled, network-denied regression: **382 files passed, nine skipped; 4,663 tests passed, 67 skipped; zero failed**. Actual SQL's 16 cases ran separately. TypeScript, production build, unchanged bundle budgets, nonconnecting Drizzle check, shell syntax and `git diff --check` passed; managed preview diagnostics show no TypeScript/LSP errors.

The first artifact build incorrectly retained `NODE_ENV=test`, including development React code and failing bundle budgets. The proper production build passed the unchanged limits: application shell 580,213/600,000 bytes; Home 49,337/60,000; artist dashboard 228,997/240,000; venue dashboard 142,116/160,000. No frontend or budget change was needed. Drizzle's config requires a URL even for offline `check`; it passed with an explicit dummy loopback URL, without a database connection or migration. Known large-chunk advisories remain.

Cleanup verified deletion of the three owned TEST clocks/customers A/B/E and two app-created customers C/D, plus the earlier unused setup clock. With other TEST delivery still paused, only owned resources were removed; then the owned QA endpoint was deleted and the original TEST destination restored to its original enabled state and 23-event set. LIVE configuration remained untouched. Owned QA/browser listeners/processes, schema and restricted DB user were removed. Private DB/JWT/provider/signing configuration, cookies/passwords, mail tokens, Checkout URLs/HTML, consent sidecars and browser/cache directories were removed. All 33 runtime foundation tables remain; no customer rows were copied into QA or changed by the pilot.

**Publication remains held.** Before release: repair and prove effective-source continuity; complete genuine privileged source/EDU and paid-change race coverage plus the unverified Checkout return; verify intended deployed ingress/TRUST_PROXY, matching/signing overlap, delivery monitoring and moderation/retention policies. Read-only production health headers do not prove forwarded-client-IP trust. LIVE delivery/canary checks must use the actual deployed version and do not authorize arbitrary LIVE charges.

Copy-link invitations have no invitation email sender. Follow-ups are in-app; digest preferences do not imply delivery. There is no unattended inbox drain/reconciliation worker, billing notification outbox, generic attachment support, cross-inbox indexed search, retention purge/legal hold or moderation case tooling advertised as complete.

## Evidence and handoffs

`docs/messaging-pilot-2026-12-04.md` preserves the prior pilot and adds this distinct retest. Backend/frontend/billing/integration handoffs carry updated current-status notices. Sanitized measured results are preserved in `docs/messaging-validation-evidence-2026-12-04.json`; external technical handoffs and sanitized run artifacts remain under `/home/ubuntu/ologywood-messaging-design/release-20261204/` and `/home/ubuntu/ologywood-messaging-design/billing-release-tests/`. Private credentials/session material is not retained or committed. A checkpoint is not a deployment or authorization to enable production billing.
