# OlogyWood messaging — Dev-only revalidation, December 4, 2026

**Disposition: Dev checks completed; NOT PUBLISHED / production hosting verification remains outstanding.** This work follows the owner's instruction to keep the new messaging feature unpublished and test on Dev. Base checkpoint was `4c2a7ed5`. The owner reports the existing public site was last published December 3, before messaging implementation; the saved Dev checkpoint is not represented as deployed.

## Change made

The only executable/test-source change is `server/messaging/sql.integration.test.ts`. No application, authorization, entitlement, transaction adapter, billing, rate-limiter, service-worker, schema, package or bundle-budget implementation changed.

A repeated disposable-local SQL run caught an unreliable assertion that compared a reader's external JavaScript `.then` with a writer callback on another connection. A successful database COMMIT can release the shared lock and permit that writer before JavaScript delivers the reader's external result. Source/driver inspection and a deterministic real-driver experiment established that the old cross-connection callback-order assumption was unsound; the original failed run remains failed, and its later-denial assertion was not reached.

The one old case is replaced by two parameterized cases with real COMMIT barriers. Both retain the earlier permitted private body and post-revocation denial assertions. The tests additionally prove the writer remains blocked after reader work finishes but before real COMMIT dispatch, the reader cannot externally settle before its own COMMIT success, and later note-list, snapshot, private poll and opposite-actor reads deny after the revoked grant persists. The delayed-delivery case deliberately produces the reverse JavaScript callback order after real COMMIT, without changing SQL or production behavior. Barrier release, drained transactions, restored spies and unused reserved-connection cleanup are in `finally`.

## Final controlled checks

| Check | Final result |
|---|---|
| Full controlled Vitest suite | **385 files passed / 9 skipped; 4,791 tests passed / 75 skipped / 0 failed** |
| Disposable actual-service SQL run 1 | **24 passed / 0 failed / 0 skipped** |
| Disposable actual-service SQL run 2 | **24 passed / 0 failed / 0 skipped** |
| Disposable actual-service SQL run 3 | **24 passed / 0 failed / 0 skipped** |
| Cleared-environment TypeScript noEmit | Passed |
| Proper local production-format Vite + EDU shell + ESM server build | Passed; not deployed |
| Unchanged bundle budgets | Passed |
| Offline/nonconnecting Drizzle consistency check | Passed; not runtime schema/connectivity proof |
| Git diff whitespace check | Passed |

Full-suite totals are **394 files and 4,866 tests**. The extra opt-in SQL case increases skipped tests from 74 to 75 in the ordinary controlled suite; it is not falsely counted as a passed full-suite case. All 24 SQL cases execute separately under the reviewed opt-in runner. Earlier 4,791/74 and historical 4,714/74 results remain distinct evidence.

Application shell/Home/artist dashboard/venue dashboard bytes are unchanged: **580,213 / 49,337 / 228,997 / 142,116**. Existing pnpm/Vite advisories remain non-failing; no budget was relaxed.

SQL used fresh, empty, guarded loopback MariaDB `10.11.14-MariaDB-0ubuntu0.24.04.1` fixtures with actual production transaction/SQL/services and no provider calls. Coverage includes concurrent private readers, winning revocations, edit/revoke orders, seats, invitation idempotency, assignment CAS, verification/entitlement loss and continuity, complimentary source writers, owner leases and durable webhook inbox handling. This bounded local concurrency/polling evidence is not managed RDS/TiDB capacity or production cross-node load certification. Earlier genuine managed two-instance/load evidence is retained separately, not rerun or relabeled.

## Final actual Dev browser check

One new bounded **async** Playwright run completed in **53.824 seconds**, without retries: **21/21 page/viewport checks passed**, each with actual HTTP 200. Viewports were desktop **1280×900**, phone **390×844** and tablet **820×1180**. Each visited:

- `/messages`
- `/messages/new`
- `/messages/team`
- `/messages/settings`
- `/messages/thread/999999`
- `/messages/team/invite`
- `/help?article=messaging-team`

The 18 signed-out messaging checks verified visible header/logo and messaging navigation, the private-inbox sign-in gate, no private editor, correct destinations, and invitation exact-email guidance. Each viewport actually opened and dismissed the sign-in dialog without submitting it, then clicked Settings & tools → Inbox. All three Help checks verified updated explicit grant/history-review instructions and absence of obsolete warnings.

All 21 checks recorded complete documents, loaded fonts, zero pending requests at UI readiness, **zero JavaScript page errors** and **no horizontal document/body overflow**. Nine screenshots were reviewed. Normal screenshot font waiting succeeded; no font-wait bypass or visual/style override was used in this final run.

**Browser scope is intentionally limited:** fresh anonymous contexts, no API-response mocking, no authentication/form submission and no account, messaging, billing or grant mutation. Service workers were blocked in this browser harness so request restrictions could be enforced; the application service worker was unchanged. WebSocket connections were closed before server connection. This is isolated actual Dev responsive/navigation/auth-gating/help evidence, **not service-worker-enabled, authenticated messaging, real-time, billing or production ingress proof**. All 2,394 observed HTTP requests were GET; no app mutation attempt occurred.

## Preserved failures and distinct continuations

The original disposable SQL sequence remains **23 passed**, **23 passed**, then **22 passed / 1 failed**. That failure is not relabeled; source diagnosis and expanded final runs are separate evidence.

The original synchronous browser screenshot timeout remains a failure. Its first instrumented continuation remains **18 passed / 3 timed out**: desktop new-request navigation, phone settings sign-in-gate wait and phone invitation navigation. The second instrumented continuation completed two desktop routes, then stalled at team navigation and was explicitly interrupted after inspection; it is incomplete/failed execution evidence. Exact causes of those historical browser stalls are not asserted from a later passing run. Their scripts, logs, progress and screenshots remain preserved. The final async run has no remaining assertion failures in its stated isolated browser scope.

## Cleanup and unchanged production boundary

All owned temporary MariaDB processes, disposable schemas/users/data directories and QA browser/driver processes were removed. The managed browser and Dev server remain available. No `.env` or managed database was used by the controlled/SQL runners. No historical disposed financial helper was executed. No new Stripe purchase, financial resource, provider endpoint change, email submission, live audit, configuration change, migration or publication occurred.

The final test file SHA-256 is `3cd8220b20dda1ef79ca4330039316c64ba22df01322065917c8863e38fcb09e`; the reviewed test-only diff SHA-256 is `7058e724dd64a4d543b2be7d169be028b1397c94608230443590b0e35dfe15a7`. Browser source checks confirmed 1,431 source hashes unchanged during the final browser run; preceding original evidence hashes were also verified unchanged.

Production proxy/ingress trust, client-IP attribution and shared rate-limit storage across Autoscale still require actual hosting/runtime evidence. Local settings, builds, Dev screenshots and the owner's existing Live badge cannot prove those production facts. No safe proxy setting is guessed and no new request to publish is made. Previously documented all-writer rollout and billing/operator boundaries remain unchanged by this test-only correction.

## Evidence index

Evidence is outside the app at `/home/ubuntu/ologywood-messaging-design/dev-only-validation-20261204-1508/`:

- `sql-results.json` and `sql-01.log` through `sql-03.log`: original repeated SQL sequence, including the preserved failure.
- `regression-results.json`: original fresh unchanged-checkpoint controlled run.
- `final-after-test-fix/final-results.json`: exact commands, final counts, commit traces, diff/source hashes and independent SQL cleanup.
- `final-after-test-fix/sql-01.log` through `sql-03.log`: expanded 24-case passes.
- `final-after-test-fix/regression-test.log` and other `regression-*` logs: final controlled checks.
- `browser.log`, `browser-continuation-01/` and `browser-continuation-02/`: preserved original browser failures/stall.
- `browser-async-final/browser-results.json`, `browser-report.md`, `browser.log`, screenshots and `post-browser-verification.json`: final 21-check isolated async browser run and cleanup.

The separate source/driver diagnosis and targeted two-case experiment are retained at `/home/ubuntu/ologywood-messaging-design/sql-order-diagnosis-20261204/`. That experiment's **2 passed / 22 intentionally skipped** is not counted as the final 24-case SQL suite.
