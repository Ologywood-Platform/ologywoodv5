# OlogyWood messaging recovery repair — December 4, 2026

**Disposition: implemented and validated in Dev; repair not published. The original production conversation test remains open until the repaired build is published and tested with Adonis and The Velvet Room Jazz Lounge.** Base checkpoint: `eadacd06`.

## What was fixed

The controller now rechecks permissions and history when focus returns, a page is restored, or the network reconnects. The activity hook samples current browser state after registering listeners, closing the render-to-subscription race. An activity revision and cancellation fence prevent responses from an old foreground cycle from overwriting a later paused state or restoring private team data. A quick suspend/resume requires a new permission snapshot.

History refresh now uses `refetch({ throwOnError: true })`. A failed refresh cannot count as completed synchronization or show the thread as securely live. Retained successful history cannot enable sending after a failed refresh. Manual denied refresh purges the public snapshot/history and private team data. Retries preserve the permission-snapshot-before-timeline barrier.

The conversation has a visible **Refresh connection** action. An inactive/offline thread explains the actual pause instead of indefinitely showing “Loading messages…”. The action and sending remain disabled while the browser reports the document hidden or offline. Sending, verification, per-side grants, history floors, revocation, durable cursor binding, private-note separation and server authorization are not relaxed. No offline-send queue was added.

Sent Requests now explains state filters and offers **View accepted requests** and an Inbox link when the pending sent view is empty. State-specific empty copy reflects the selected filter. This is a clarity improvement, not proof that the original live accepted-filter observation has been resolved.

## Incident diagnosis: supported findings versus limits

The old exact text **“Paused · permission refresh required”** is produced only when the browser reports offline or a document that is not visible. Authorization denials and server/transport failures produce different statuses. In the existing connected production browser, the old thread continued to show that paused text while its participant details loaded. We did not extract its actual `visibilityState` or network flag, and no exact production root cause is asserted.

The unchanged controller passed initial history/readiness in an isolated naturally foreground Dev browser. Therefore it would be inaccurate to claim the original accepted request necessarily lost its grant, required an Enterprise workspace, or had a backend history defect. The repair addresses genuine independently reproduced recovery and synchronization defects without inventing a permission bypass.

The original live observation, request lifecycle and failure record are retained unchanged. Request #1 and the real accounts were not modified in this repair. The accepted filter was observed empty in the original connected browser; no production RPC result was captured to establish its cause. Local service and component regressions prove that the supported outgoing accepted filter returns an accepted request under controlled conditions; the real filter needs retesting after publication.

## Validation completed on frozen executable source

| Gate | Result and scope |
|---|---|
| Full controlled Vitest suite | **388 files passed / 9 skipped; 4,814 tests passed / 76 skipped / 0 failed** |
| Mounted React controller regressions | **11/11 passed**; actual hook and QueryClient, mocked account/RPC responses and browser lifecycle |
| Request service/component regressions | **12/12 passed**; isolated service/query and real component event-handler fixtures |
| Disposable actual-service SQL suite | **25/25 passed**, including the new personal request-to-two-way-message lifecycle |
| Two-account Dev browser regression | **11/11 checks passed**, desktop 1280×900 and phone 390×844; all APIs intercepted with fictional accounts |
| TypeScript noEmit | Passed for the project's configured application scope |
| Local production-format build | Passed; not deployed |
| Existing bundle budgets | Passed without changing thresholds |
| Offline Drizzle consistency | Passed; not runtime-schema proof |
| Shell syntax and diff whitespace | Passed |
| Source stability and cleanup | Executable source and Git HEAD unchanged during full gates; disposable database/schema/user/data directory removed; QA browser contexts closed |

The new SQL case uses actual production messaging SQL, transactions and services against an empty, guarded loopback MariaDB fixture. It creates a real local request, checks pending/accepted state and owner-side Inbox entries, accepts as the correct recipient, loads both permission snapshots and histories, sends and reads in both directions, and proves idempotent replay does not duplicate messages. Outsider access, owner/opposite-side confusion, and unverified sends/replays remain denied. Final local state is exactly one thread, three messages (one introduction plus two sends) and two send receipts. This is **local actual-service proof**, not a production login, managed multi-instance capacity or live delivery test.

The browser run exercises the real Dev frontend and actual UI actions with fictional intercepted API responses. It checks two-way display, reload, offline/reconnect, explicit hidden/focus fault injection, failed-history/send gating and visible recovery. There were zero page errors and no mobile horizontal overflow. This is not genuine account authentication, real database delivery, production or service-worker-enabled proof. Browser and SQL evidence are complementary and are not represented as one integrated authenticated end-to-end run.

Application shell/Home/artist dashboard/venue dashboard remain **580,213 / 49,337 / 228,997 / 142,116 bytes**. Test-only React renderer dependencies were added; they do not ship in the runtime bundle. Existing tooling/large-chunk advisories and the renderer deprecation advisory are non-failing. The ordinary full suite skips opt-in SQL tests, which execute separately. Configured application TypeScript excludes `.test.ts`; tests are executed by Vitest. A separate test-file compiler check encountered an unchanged historical heterogeneous callback typing diagnostic, not a new application build failure.

## Preserved failures

Before the repair, the first seven mounted cases produced **five failures and two passes**: focus recovery, pageshow recovery, failed initial history readiness, offline manual-refresh status and stale snapshot recovery. Those results remain in `controller-before.log`. The final expanded 11-case run is separate evidence, not a relabeling of the original failures. The earlier live and release validation records are also unchanged.

## Publication and follow-up

This is a narrow Dev repair candidate ready for owner publication. No production publish, migration, provider setting, billing/payment action, email action, secret retrieval/rotation, proxy change, profile change or team access change occurred. Production proxy/ingress/client-IP/shared Autoscale limit evidence remains outstanding and is not proven by this repair.

After publishing the repair, test the existing Request #1 conversation first with each real account in a foreground online tab. Verify that history loads, a clearly labeled private message is sent and received in each direction, reload retains history, and outgoing accepted requests agree with Inbox. If desired, then repeat a fresh labeled request and recipient acceptance. Keep the original live issue open until those real results pass; do not silently replace the production record with fixture success.

## Evidence

Evidence directory: `/home/ubuntu/ologywood-messaging-design/thread-repair-20261204/`.

- `before/result.json`: unchanged-source foreground fixture pass.
- `controller-before.log`: preserved mounted failures.
- `controller-after-final.log`: 11-case mounted pass.
- `browser-after/result.json` and screenshots: 11-check isolated desktop/mobile browser pass.
- `validation/result.json` and gate logs: complete frozen-source validation and cleanup.
- `repair-review.diff`: reviewed controller/UI/new SQL regression diff.

Original authenticated live report: `/home/ubuntu/ologywood-messaging-design/post-publish-live-check-20261204/authenticated-messaging-test.md`.
