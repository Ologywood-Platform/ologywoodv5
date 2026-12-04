# OlogyWood messaging and Enterprise billing — readiness record

**Reviewed:** December 4, 2026. **Disposition:** implemented and validated for preview/pilot, not a production messaging/billing launch. This record supersedes stage-only completion statements in the backend and billing handoffs. It does not reassess unrelated platform features or authorize a LIVE charge.

## Implemented scope

The canonical inbox supports booking and consent-based general conversations, incoming Requests/Hidden and outgoing requests, public thread timelines, safe server-owned rider sharing, recipient verification, durable rate limits, cooldowns, blocking/reporting and risk-based request placement. Booking links resolve authorized booking identities into canonical thread/side IDs; bounded legacy import avoids mass data rewrites. Messages do not confirm a booking or grant signing/payment authority.

Professional tools include saved replies that insert drafts rather than auto-send, conversation labels, persisted in-app follow-up due items, selected-thread public-message search and personal metrics. Settings, onboarding, Help Center guidance and tier-benefit copy are integrated. Announcement copy remains a draft; no campaign was sent.

Enterprise adds one owner and two teammate seats, copy-link invitations, explicit selected-side thread scopes and per-member read/send/note/assignment grants, assignments and separately stored side-private notes. Assignment never grants access. Grants load their exact persisted version, history floor and capabilities after reload; future-only sharing is default, historical sharing requires explicit consent, and conflicts do not silently overwrite. Downgrade removes staff access without destroying owner history/read-only notes; re-upgrade requires deliberate member reactivation and regrant.

Updates use authenticated durable-cursor **short polling**, not SSE/WebSockets. Public and private streams/caches are distinct; snapshots and fresh server authorization gate access, with a 15-second permission freshness boundary. Session/context changes and revocation clear private state. Generic file attachments are disabled. Existing rider/booking authorization remains independent.

Billing retains the six canonical Starter ($9/$90), Professional ($29/$290) and Enterprise ($79/$790) monthly/yearly prices. Enterprise is **one subscription item at quantity one for three application seats**, not three Stripe units or an added seat SKU. Preview/confirm/status support expiring fixed-date exact-amount consent, idempotent paid same-item same-interval upgrades, native renewal schedules for supported downgrades/interval changes, verified paid evidence and one entitlement projector. Unsupported EDU/discount/tax/flexible/multi-item/conflicting schedule/cancellation states fail closed. Production plan-change APIs remain disabled while `ENTERPRISE_BILLING_ENABLED` is unset.

## Schema installation

The parent reviewed and applied 28 new messaging tables and five new billing tables through managed SQL, then verified **all 33 tables** via `information_schema`. These were additive CREATE-only changes: no legacy table/customer-record rewrite or test customer/message insertion was performed in the managed database. The two manual migration files now carry applied-status comments. **Do not replay them in this managed database; do not run db:push to reconcile the historical journal.** Comment updates after application do not alter the executable SQL.

## Validation evidence — separate layers, not one end-to-end claim

| Layer | Result | What it proves / boundary |
| --- | --- | --- |
| Controlled full Vitest regression | **380 files passed, 9 skipped; 4,580 tests passed, 60 skipped; zero failed** | Secret-free allowlisted environment, dotenv disabled, external network denied. Explicit configuration/provider and isolated-SQL opt-in suites account for skips; isolated SQL runs separately. |
| Actual disposable SQL | **9/9 passed**, MariaDB 10.11.14 | Production transactions, SQL, services and authorization, with only the database pool redirected to a restricted, fresh loopback test schema. Not managed TiDB/distributed HTTP validation. |
| Actual Stripe TEST-provider | **15 checks passed** | Real pinned Clover provider preview/upgrade/schedule/renewal/decline behavior with synthetic test-clock customers and memory-injected app persistence/projector. Not real webhook-plus-app-database end-to-end. |
| Browser UI | **169 intercepted API calls; zero JavaScript errors**, desktop 1280×900 and mobile 390×844 | Fixture-only Playwright; all `/api` calls intercepted. No real conversations, accounts or provider data modified. Not authenticated multi-account managed staging. |
| Static/build checks | TypeScript, production build, existing bundle budgets, shell syntax and `git diff --check` passed | Existing large-chunk advisory warnings remain; budget limits were not increased. |
| Managed preview diagnostics | Running server; language services report no TypeScript/LSP errors | Diagnostic health only, not a substitute for behavioral tests. |

### SQL races and lock fix

The actual SQL suite exercises fourth-seat reservation, idempotency replay, duplicate request acceptance, assignment CAS, note edit/revoke in both orderings and opposite-side isolation, concurrent owner billing leases, duplicate webhook claims, and a bounded polling contention probe. It exposed a real shared-lock upgrade deadlock at the global lock-row bootstrap. Replacing `INSERT IGNORE` with an exclusive upsert before the same `SELECT ... FOR UPDATE` resolved the tested deadlock without weakening authorization or removing serialization.

The final network-denied local probe observed p50 60.96 ms and p95/max 80.20 ms, with a poll delayed 108.76 ms behind a deliberate 100 ms lock. **This is not a throughput or production capacity guarantee.** The global durable mutex serializes reads, polling and writes across instances. Managed-engine/multi-instance capacity and an eventual ordered-lock redesign remain separate work.

The disposable schema/user/data directory were removed and the temporary database stopped. No database test process remains. Runners reject application DATABASE_URL, nonlocal/root/nonempty/non-prefixed test targets and require explicit SQL opt-in.

### Provider verification and cleanup

A read-only TEST catalog check matched all six canonical prices and confirmed an enabled endpoint using `2025-12-15.clover`. Actual service/provider tests verified supported two-line proration composition, paid same-item quantity-one Enterprise upgrade, settled coverage, replay without another invoice, zero-immediate-charge renewal downgrade, preserved native phase configuration, Enterprise retained before renewal, applied downgrade after clock advancement, renewal coverage, and declined-upgrade preservation of Professional.

Provider resources carried no app `userId`, application DATABASE_URL was unset, and app persistence/projector were memory-injected. Both synthetic test clocks were successfully deleted. These were TEST-only provider mutations: **no LIVE charge, customer subscription change, catalog/key/price change, marketing email or deployment occurred.**

### Browser behaviors

Inbox/team/settings rendered without horizontal overflow. Introductions rejected links and clean consent requests submitted. The grant editor recovered version 7 and capabilities, sent the exact CAS version and explicit history consent, saved version 8, and recovered version 8 plus the changed send capability after a full reload. Public send and private-note creation used separate transports; private text was absent from the public DOM and send payload. Revocation removed note bodies from the DOM on both viewports.

## Required gates before a production messaging/billing launch

1. **Real multi-account managed pilot:** creator + recipient + scoped staff; invite acceptance/exact verified email, consent acceptance/block/Hidden, legacy booking import, grant sharing/revocation/history floors, two opposite-side workspaces, downgrade/renewal/source continuity and session clearing. Include current grant/source precedence and existing owner access. Fixture UI and local SQL are not this gate.
2. **Endpoint subscriptions and delivery proof:** the inspected TEST endpoint is missing new `customer.subscription.pending_update_applied/expired`, `customer.subscription.trial_will_end`, `invoice.payment_action_required`, `invoice.finalization_failed`, schedule lifecycle and `checkout.session.async_payment_succeeded` subscriptions. The endpoint was not changed; LIVE endpoint configuration was not inspected in this pass. Review the exact code event list, configure appropriate TEST events, then validate signed delivery/replay/recovery into app persistence. Audit LIVE configuration before enabling the production release flag. Existing commerce/FanClub dispatch must remain intact.
3. **Billing staging matrix:** provider + actual app persistence + signed webhook path, initial paid and zero-due coverage, trial/renewal/schedule boundaries, failure/action-required recovery, and cross-operation cancellation/pause/resume/EDU versus owner plan-change lease concurrency. Unsupported configurations stay blocked. Do not enable `ENTERPRISE_BILLING_ENABLED` merely because isolated provider checks pass.
4. **Capacity and operations:** managed-engine/multi-instance contention, bounded polling under representative load, ingress/TRUST_PROXY verification, dedicated matching-key configuration/rotation overlap, monitoring and recoverable replay procedures. Retention/legal-hold and moderation operations need an explicit launch policy; no purge/moderation case tooling is implied.

## Operational scope not implemented

Invitations are **copy-link only**, expire in seven days and rotate on copy; there is no invitation email sender. Digest preferences persist but no digest worker sends them. Follow-ups are persisted **in-app due items**, not scheduled email/push. The billing inbox processes synchronously and relies on provider retry/manual resend; there is no application-owned drain/reconciliation worker or notification outbox. No high-volume suggestion worker, retention purge/legal-hold tooling or moderation case/reversal worker was added. Inbox order is descending immutable thread ID, not last activity; search is selected-thread full-body only, not cross-inbox indexed search. No generic attachments or SSE transport are advertised as implemented.

These are explicit product boundaries, not invisible background services waiting to run. Do not send the messaging launch campaign as if all delivery/operations features exist. Optional delivery workers require their own supported execution environment, consent rules, failure handling and observability.

## Handoff map and evidence locations

- `docs/messaging-backend-handoff.md`: historical foundation API/security contracts, with current-status banner.
- `docs/messaging-frontend-handoff.md`: current frontend route/component/state handoff.
- `docs/enterprise-billing-handoff.md`: billing contracts and historical stage results, with current-status banner.
- `docs/messaging-integration-validation.md`: final controlled suite, grant fix, SQL deadlock diagnosis, reproduction commands and bundle results.
- `/home/ubuntu/ologywood-messaging-design/integration-validation/`: controlled suite, SQL, build/typecheck/budget logs, including `sql-network-denied.log`.
- `/home/ubuntu/ologywood-messaging-design/browser-qa/report.json` and `run.log`: final fixture-only browser result; harness is `messaging-browser-qa.py` in the parent design directory.
- `/home/ubuntu/ologywood-messaging-design/stripe-test-catalog-report.json` and `stripe-plan-change-provider-report.json`: read-only catalog and synthetic provider results/cleanup.

No active finite validation job or temporary database service is intended to remain at final handoff. The saved checkpoint is for review/pilot; publication and production billing enablement are separate decisions after the gates above.
