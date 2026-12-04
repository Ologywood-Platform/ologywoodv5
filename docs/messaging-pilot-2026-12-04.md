# Messaging permissions, billing and managed-RDS pilot — December 4, 2026

**Disposition: do not release the new messaging/Enterprise billing feature broadly yet.** The genuine multi-account permission pilot passed, but the ten-viewer load stage exceeded the unchanged latency guardrail. Production self-service plan changes remain disabled; this work does not publish or authorize a LIVE customer charge. Existing unrelated platform readiness is not reassessed here.

## Runtime database correction

The application actually uses `DATABASE_URL` on AWS RDS MySQL **8.4.8**, schema `ologywood`. The managed SQL tool and `DRIZZLE_DATABASE_URL` point to a different TiDB **8.5.3** database. The previous 33-table verification concerned TiDB only and was insufficient proof of runtime installation. This pilot discovered the discrepancy before any messaging release.

The parent reviewed and applied exactly **43 CREATE-only statements** to runtime RDS and verified **28 messaging plus five billing tables**. No preexisting table or customer row was rewritten. Both databases are now provisioned; do not replay either manual migration and do not run `db:push` to reconcile the historical journal. Subsequent migration-file edits clarify comments only; executable SQL matches the preceding checkpoint exactly.

Contact safety also contained an invalid query against nonexistent `artist_profiles.isMinor`. The query now reads only `id` from the existing private `nil_athlete_compliance_profiles` table by `athleteUserId`, testing the delegated actor and both mailbox owners. Missing/error cases do not fall back to permissive contact. Six new fail-closed regressions failed against the old query and passed after correction. No public minor flag or schema shortcut was added.

## Genuine identities and permission checks

Two current-source app instances on ports 3101/3102 use a separate disposable schema on the same RDS instance. Only **160 table structures** were copied: no customer rows or triggers. A schema-restricted account serves the pilot. It initially had CRUD plus the schema-ensure DDL permissions needed by legacy app paths; a temporary schema-only DROP grant enables the isolated inbox-outage test. That user and schema are disposable, not production credentials.

Exactly five unique non-admin `.test` accounts went through actual signup, service-generated email verification token, `auth.verifyEmail`, password login and returned session-cookie verification on both instances. No forged JWT, caller-context fixture, SQL email-verification update or messaging API interception was used. Email rendering/token generation were real; only the outbound delivery transport was replaced by an exact-recipient recording sink, so no email went to real recipients. Signup's existing first-user Professional trial was retained until genuine Stripe evidence replaced it.

The combined resumable permission run executed **26 distinct HTTP assertions successfully**. These included consent and Hidden/restore/accept, sender/outsider denial, no sendable conversation before acceptance, exact verified invitation email, a cross-instance invitation race limited to owner plus two reservations, membership without thread access, future-only versus explicitly confirmed history, exact grant CAS/reload, owner-only grant management, private-note/private-poll separation between opposite workspaces, assignment permission boundaries and revoked staff denials with assignment clearing.

Actual Chromium contexts loaded the current React frontend with legitimate returned cookies, with **no API interception**. Desktop and mobile removed revoked private-note content from the DOM in **1,915 ms** and **2,030 ms**, respectively, inside the 15-second permission boundary. Opposite-context privacy passed. Both viewport runs had zero page errors and no horizontal overflow. These observations measure foreground revocation separately, not revocation during capacity load.

The first attempt already passed the browser checks but hit a QA-client keep-alive socket error immediately after its synchronous browser subprocess. The harness now lets Node process socket-close events before the next HTTP request; the resumed run passed revoked-route checks and explicitly restored the owner's reviewed pilot grant. This was a harness transport correction, not a relaxed authorization assertion or application retry workaround. First-attempt evidence is retained separately.

This pilot uses consent-created conversations. It does **not** claim a genuine booking-creation/legacy-import or every complimentary/EDU/owner-source precedence scenario was executed.

## Managed-engine capacity: a measured failure boundary

The finite workload ran actual authenticated HTTP against both app instances and the restricted RDS schema. Public/private cursor polls targeted 2.5 seconds, snapshots 15 seconds, reads five seconds, and two occasional writes at six/twelve seconds. Stages targeted 17.5 seconds and at most 250 RPCs each. The unchanged stop thresholds were errors over 2%, p95 over 2,000 ms or maximum latency over 5,000 ms.

At **two viewers**, all **42 planned RPCs** completed in 17.52 seconds, with zero errors. p50 was **201.5 ms**, p95 **590.2 ms**, p99/max **648.3 ms**; achieved rate was **2.40 RPC/s**.

At **five viewers**, all **102 planned RPCs** completed in 17.53 seconds, with zero errors. p50 was **474.0 ms**, p95 **1,243.3 ms**, p99 **1,348.7 ms**, maximum **1,373.7 ms**; achieved rate was **5.82 RPC/s**.

At **ten viewers**, the guardrail stopped the stage after **40 of 202 planned RPCs**, at 3.58 seconds. There were no HTTP errors, but p50 was **2,124.0 ms**, p95 **3,204.2 ms**, and p99/max **3,268.2 ms**. That stage did not reach its occasional writes and is **not a completed representative-load pass**. Its brief 11.16 RPC/s observation is not sustainable capacity.

The loops reused four of the five genuine account identities across one consent-created conversation and two opposite private scopes. This is a small-data polling/concurrency pilot, not ten unique users, a large-history/index-size benchmark, a production-edge test or an AWS CPU/IOPS saturation measurement. It establishes neither a safe production account count nor broad throughput.

The production global security mutex deliberately serializes messaging preflights, reads/polls and mutations across instances. The observed rising latency is consistent with that known serialization bottleneck; this run does not prove the RDS instance itself is undersized. Do not increase limits, weaken authorization or claim that buying a larger database alone resolves it. Ordered resource-level lock/read-path work needs security proofs, the existing race suite and a repeated managed-engine load test before broad launch.

## Regression and build checks

After the canonical minor-query correction, the secret-free/network-denied complete suite passed **380 files, 4,585 tests**, with nine files/60 tests explicitly skipped and zero failures. The nine actual-SQL cases were separately rerun against temporary local MariaDB **10.11.14** and all passed. That rerun observed local p50 56.39 ms, p95/max 77.08 ms and 109.30 ms behind a deliberately held 100 ms global mutex; these are local observations, not the managed capacity figures above. The temporary MariaDB data directory/schema/user/process were removed.

Application TypeScript, production build, unchanged bundle budgets and whitespace checks passed. Application shell/home/artist dashboard/venue dashboard remained within their existing byte limits. No bundle budget was raised. Provider tests and their cleanup are recorded below separately from these regression results.

## Billing, endpoint configuration and cleanup

The initial genuine TEST provider stage already verified nonzero paid Professional coverage, an authenticated fixed-consent same-item quantity-one Enterprise upgrade, cross-instance confirmation replay with no extra invoice/operation, initial paid Enterprise, and a genuinely declined upgrade preserving paid Professional rather than granting Enterprise. Signed HTTPS delivery reached the raw production handler and durable inbox/projector in isolated RDS. An invalid signature returned HTTP 400 before inbox insertion.

A real provider event was successfully resent by the official Stripe CLI. The signature-verified receiver observed redelivery; inbox remained one row and no extra invoice, operation or authorization-loss generation appeared. The initial CLI launch failed only because its clean PATH omitted Node's actual runtime directory; the corrected test-only launcher and separate replay phase passed. This did not require a locally HMAC-signed substitute event.

Initial subscriptions are deliberately seeded through documented Stripe test tokens, **not completed hosted Checkout UI**. A complete hosted-Checkout browser/payment test is not claimed by this pilot. Additional trial, zero-due, renewal, recovery and cleanup outcomes are appended after their actual execution.

## Reproduction and evidence

QA artifacts are outside the app repository under `/home/ubuntu/ologywood-messaging-design/pilot/`. Sanitized records include account setup, both permission attempts, final browser revocation, per-stage capacity samples, billing phase reports, webhook receipts and cleanup reports. Private config, account cookies/passwords and captured email tokens are temporary and must be removed at cleanup; do not commit or publish those files.

The durable source handoffs remain `messaging-readiness-2026-12-04.md`, `messaging-integration-validation.md`, `messaging-backend-handoff.md`, `messaging-frontend-handoff.md` and `enterprise-billing-handoff.md`. This pilot record supersedes their old statements that genuine authenticated managed-engine/webhook validation had not been attempted, but does not turn unexecuted matrix cases into passes.

## Final billing and operational outcomes

The trial-control account genuinely qualified while Stripe trialing, then converted through test-clock advancement to a settled invoice and real paid SQL coverage. The credit-control account had a real $29 invoice, $29 starting credit, $0 due/$0 paid, and qualified from that settled evidence. A separate real 10% discount then caused app plan-change preview to reject the unsupported composition. The coupon fixture initially exceeded Stripe's 40-character name limit; shortening that QA-only name resolved provider validation, and the discount gate passed. Original trial/conversion PASS lines remain in `billing-secondary-run.log`; resumed secondary reports omit already-journaled checks rather than pretending to repeat them.

A real native renewal schedule was created through authenticated preview/confirm at zero immediate charge and retained Enterprise before its boundary. At the boundary Stripe settled the $29 Professional renewal, the production projector persisted covered Professional plus an incremented authorization revision, and the durable operation became applied. Fresh staff reads, private polls, snapshots and sends were denied on both instances; membership suspended and grants disabled. The validator first timed out because it assumed a native schedule kept the prior item ID. Read-only provider/SQL comparison proved the app already held correct new-item coverage. The corrected validator accepts the real single approved bundle after phase transition and resumes from the originally observed authorization revision; no application correction or fabricated paid row was needed.

A clearly identified direct TEST-provider re-upgrade at the future test-clock date reset the billing cycle to obtain a full recurring Enterprise invoice. Genuine webhook projection restored paid Enterprise but **did not restore staff access automatically**. Ten cross-instance staff requests remained denied. Explicit owner member reactivation and a fresh CAS grant restored the scoped staff session. This future-clock step is not claimed as an authenticated app quote at a simulated future wall time.

On the credit-control account, actual authenticated cancellation and pause ran concurrently across instances; both succeeded. Resume/reactivate then converged to one subscription at quantity one with paid coverage. This is **cancel versus pause**, not simultaneous new plan-change confirmation versus those legacy paths, and not an EDU transition test. The lifecycle stage's generic `partial` label includes default limitations superseded by this optional race and the separate actual recovery probe; the observed pass records, not that generic label alone, govern the claims here.

The recovery probe temporarily renamed **only the disposable inbox**, after separately permitting table rename within that owned schema. A genuine metadata-only subscription event returned HTTP 500 when durable acceptance could not occur. The table was restored in a `finally`-guarded sequence, and the official CLI resent the genuine event. The signed receiver returned HTTP 200 and persisted exactly one completed inbox row with no extra invoice or authorization-generation change. This proves an actual failed-acceptance/manual-redelivery recovery path, not every crash-after-projection or unattended drain scenario. Invalid signatures separately returned HTTP 400 before insertion.

Both existing TEST and LIVE webhook destinations now include the 12 missing billing subscriptions while retaining every original commerce subscription, for **23 total events** each. Eighteen platform billing events are covered. Their URL, original enabled status and pinned Clover version stayed unchanged. LIVE mutation was **event-list only**; no LIVE payment/customer/subscription/catalog price/product or production billing flag was changed. Configuration completeness is not proof of delivery against unpublished code.

The published TEST destination was paused only while pilot resources existed. Cleanup verified deletion of **five owned TEST clocks/customers and one test coupon**, deletion of the ephemeral endpoint, restoration of the existing TEST endpoint, termination of all QA processes/listeners, absence of the disposable RDS schema/user, and removal of private DB/config/password/session/mail-token/CLI-payload files. Application RDS still contains all 33 new foundation tables. No real-recipient email, LIVE charge, customer-row rewrite or deployment occurred.

Remaining checks are explicitly hosted subscription Checkout/payment UI, actual booking/legacy import, all owner/complimentary/EDU source precedence, plan-change-versus-legacy/EDU concurrency and full 3DS action-required recovery. The global-mutex capacity failure remains the principal measured release blocker. The existing platform can remain live; do not publish or market the new high-volume messaging release or enable production plan changes from this checkpoint until those gates are closed.
