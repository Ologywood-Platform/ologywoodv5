# OlogyWood — messaging notification bell repair

**December 4, 2026 · Dev repair complete and validated · Not yet published.**

## Original live finding

Adonis's live Inbox showed the venue reply **“messaging test received”** with **1 unread**, while the header bell had no badge and its settled dropdown said **“No notifications yet.”** This was observed at **17:48:00 UTC**. Canonical messaging persisted its own unread messages, but did not create the separate records the bell reads. This finding does not invalidate the previously passed two-way message-delivery test; notification delivery was excluded from that pass.

The owner authorized the repair at 17:51:09 UTC. No production settings, provider configuration, billing, payments, schema, credentials, or permissions were changed during the work.

## Implemented behavior

Successful live sends and rider shares now create a generic bell alert for the counterpart **mailbox owner**, with the exact recipient-side conversation link. Eligible normal pending message requests create a generic alert opening **Personal → Requests**, highlighting the matching request only if it appears in the authorized loaded page. Acceptance clears the recipient request alert and creates an accepted-conversation alert for the sender owner.

Alerts use the **existing notifications and notification_preferences tables on the same canonical SQL transaction** as the action. Failed transactions leave no orphan alerts. Committed idempotent retries do not duplicate or reopen alerts. Alerts coalesce per owner/conversation link. Only genuinely new live sends or shares reopen read thread alerts. No schema migration or provider delivery is required.

Message preferences suppress new message/request alerts; rider shares additionally honor the rider preference. Hidden or spam-reported introductions do not alert. Hide, decline, block, cancellation and expiry clear associated request alerts; contact blocks also clear related conversation alerts. Unrelated notifications remain unchanged. No teammate fan-out, private-note content, message body, sender name, request filtering reason, or rider metadata is copied into the bell. Existing canonical authorization remains required when opening a link.

Reading the latest visible conversation as its owner clears its corresponding bell alert. A stale cursor, teammate cursor, or outsider cannot clear the owner's alert. Clicking a bell item or **Mark all read** acknowledges alerts only; it does **not** mark conversation messages read or accept a request. Opening/closing the bell alone does not acknowledge anything.

The bell now has an accessible red unread count, a visible unavailable indicator when its count check fails, clear loading/error/Retry states, keyboard-accessible actions, mobile-safe layout and close/swipe controls. It checks on foreground focus/reconnect and polls every 15 seconds while foregrounded. This is polling, not guaranteed immediate delivery. Confirmed visible reads invalidate notification queries to refresh the bell promptly.

The account settings form was also repaired: obsolete `bookingReminders`/`marketingUpdates` fields caused the strict preferences API to reject saves. It now submits supported fields, distinguishes in-app alerts from the separate Email tab, and prevents saving before preferences load or during an in-flight save.

Repeated clicks on the same request notification now carry a harmless fresh navigation token, reset to Personal Requests, and reset the request filter to pending. This closes the edge case discovered during independent review. Help, FAQ and deterministic assistant guidance were updated through the existing messaging guide.

## Final validation

- Controlled credential-free full suite: **392 files passed / 9 skipped; 4,867 tests passed / 80 skipped / 0 failed**.
- Disposable actual-service loopback SQL: **29/29 passed**, including preferences, request filtering, lifecycle cleanup, acceptance/send rollback, coalescing, concurrent/idempotent replay, owner-only delegated sends, latest/stale reads, staff blocks, outsider denial, private-note and legacy-import silence. Disposable server/schema/user/data directory cleanup verified.
- Mounted bell UI: **6 cases**; strict preference API/form contract: **3 cases**; request navigation: **33 cases**, including repeated same-alert re-entry from a workspace and closed-state filter. These are included in the full suite, not additional totals.
- Actual Dev desktop/mobile frontend with fictional intercepted APIs: **13/13 checks**, no page errors or horizontal overflow; visible count, panel copy, conversation-side links, request-folder links and error recovery. This is **not** a genuine live multi-account notification test or an integrated browser-plus-SQL test.
- TypeScript, production-format build, unchanged bundle ceilings, offline Drizzle, shell/diff checks and executable-source stability passed.
- Final bundle bytes: shell **582,574 / 600,000 limit**, homepage **49,337 / 60,000**, artist dashboard **229,075 / 240,000**, venue dashboard **142,116 / 160,000**. Budgets were not relaxed.
- Independent focused privacy/authorization/replay/rollback review found no critical defect. Its repeat-navigation finding was corrected and then the full gates were rerun. The earlier green pre-refinement run and original JSX-test failure remain separate evidence, not overwritten as final results.

## Publication and live retest

**This repair is ready for owner publication, not already live.** After publishing:

1. Send one new labeled private message from the authorized venue account to Adonis. Wait for the foreground bell check (up to the normal polling cadence), or refocus the tab.
2. Confirm a red count and a generic message alert on Adonis. Open it and verify the recipient-side conversation. Reading the latest visible message should clear that thread's bell alert.
3. Reply as Adonis and verify the venue's bell in the same way. A separately authorized normal request can test the Requests-folder alert if desired.

This rollout covers **new activity only**. It does not backfill messages sent before the repair or resurrect dismissed, deleted, restored or unblocked alerts. No additional messaging email, native background push, permission prompt, unattended worker, or Enterprise teammate notification fan-out was introduced. Existing notification permission behavior remains unchanged. Exact hosting/backend revision, proxy trust, shared Autoscale rate-limit storage and broad production launch readiness remain separate checks.

## Evidence

The original live observation is `/home/ubuntu/ologywood-messaging-design/thread-repair-20261204/post-republish-authenticated/notification-bell-observation.json`.

Current evidence is under `/home/ubuntu/ologywood-messaging-design/bell-repair-20261204/`: `validation/result.json` and logs; `browser/result.json` and desktop/mobile screenshots; `focused/` backend logs. `validation-before-repeat-navigation/` and `browser-before-repeat-navigation/` preserve the first green run. Browser requests were intercepted only in fictional Dev fixtures, never in the user's connected production session. The original mounted JSX import failure is retained in `/home/ubuntu/terminal_full_output/2026-12-04_17-55-57_96521_706414.txt`.
