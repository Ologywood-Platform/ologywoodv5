# Security remediation — December 22, 2026

The final managed source-code recheck reported zero open findings. The application repairs also passed their combined local checks and are saved for owner publication. They remain unpublished. Public database ingress, excessive runtime database privileges and remaining dependency advisories are unresolved.

The preserved incident investigation established probing. It did not establish successful compromise. This repair does not convert that historical observation into a breach finding. Original forensic records and the evidence manifest were kept outside the repository and were not overwritten.

## Authentication and identity repairs

Password recovery now consumes the current, unexpired capability in the same account-locking transaction as the credential update. It invalidates sibling links and increments the durable session generation. Credential linking, password setup/change and email verification revalidate current account state under the same locking policy. Public signup is insert-only and cannot replace an existing account's credentials.

The SDK validates the exact current session generation. Legacy versionless sessions work only while the persisted generation remains zero. Server-configured immutable owner identities remain supported. The email owner fallback now requires the verified enrolled account, rather than merely a matching submitted mailbox.

Google linking requires Google's strict verified-email claim and a locked current-mailbox/provider-subject check. Spotify uses its provider-scoped subject and does not silently link an existing account through an unproven mailbox. Manus login begins through the server, with browser-bound state, expiry and a fresh code exchange. All new failure codes reach the existing recovery banner. Preview HTTPS cookies use the cross-site attributes required for embedded Preview; normal custom-domain cookies retain their first-party policy.

## Consistent access and resource controls

| Area | Implemented policy |
| --- | --- |
| Private events | Legacy REST and alternate tRPC paths enforce parent visibility and actual ownership. Portfolio pagination, totals, recent photos and stats use the same SQL visibility predicate before limiting or counting. Dangling parents fail closed. |
| Paid downloads | A bound buyer account ID wins over mailbox matching. Unbound guest mailbox access requires current email verification. Existing exact guest-checkout capabilities remain supported. |
| Booking parties | Client sources use account IDs; venue sources use venue-profile IDs. The policy also covers contract dashboards/PDFs, calendar feeds, disputes, reviews/event authority, legacy messaging and booking counts. Receipts, reminders and display data resolve the actual account/profile domain. |
| Live-session links | Unpaid, cancelled or refunded fan bookings receive no private join link, including reminder mail. Host and legitimate free/public paths remain available. |
| Saved riders | Current paid/trial/owner/complimentary entitlement is checked on saved-template writes. Historical owned reads, export/removal and basic booking agreements retain their existing policy. |
| AI operations | Durable per-account/IP/global quotas and active leases bound expensive operations. Model output limits reach the actual transport. Canonical free Help responses remain available. |
| Performance requests | Durable admission precedes effects. The pending-request duplicate gate runs inside the existing participant-lock transaction, before booking/PDF/workflow effects. |
| Venue verification | Issuance is persisted and bound to the current account mailbox. Canonical and direct venue redemption share single-use account/venue transaction semantics. Proof of one mailbox never verifies a different public venue contact address. |
| Outbound fetches | Public A/AAAA validation and pinned DNS prevent re-resolution to unapproved destinations. Redirects and compression are refused. Streamed bytes, elapsed time and calendar entry/date ranges are bounded. |
| Return paths | Shared validation permits only bounded root-relative paths and checks each decoding layer. Google, Spotify and Manus HTML script sinks use one HTML-safe JSON serializer. Valid token/query encoding and mobile session exchange are preserved. |
| Uploads | Exact trusted Origin is checked before authentication, quotas or parsing. Authentication, ownership, entitlement/capacity and shared admission precede multipart/raw allocation. Multipart bodies spool to bounded disk storage. Storage calls carry cancellation signals. |
| Images, evidence and views | Profile/avatar bytes are normalized and dimension-bounded. Stable per-owner/type keys avoid new random replacement objects. Mutable proxy keys bypass caching. Evidence preflight/final append use short locks, with storage outside database connections. New venue views are deduplicated and linked to bounded retention. |

The parent also corrected the shared profile-upload deadline to start before durable lease acquisition. Late lease acknowledgments cannot start work after the absolute deadline. A late upload callback result cannot authorize subsequent metadata persistence.

Upload owner/global count and byte reservations now commit in one canonically ordered transaction. Any admission denial rolls back every counter. A bounded per-process attempt window reduces pressure before lease acquisition; durable SQL quotas remain the cross-instance authority. Admitted failed provider work stays charged.

Dispute evidence is uploaded between a short preflight and a fresh locked append. The final transaction rechecks reporter, status and capacity, and appends to the current array. Persisted attempt receipts limit new failed/unreferenced evidence to the existing ten-file/50 MB ten-year policy. Storage has no deletion API; orphan cleanup is a separate operation. SQL calls are not cancellable, so ambiguous commits remain charged and late results cannot return success.

Upload Origin trust uses exact production/configured frontend origins, never a request host or a domain suffix. Cookie-only requests without Origin are denied. The two exact current sandbox Preview origins are explicitly allowed only in development. Reconcile that public configuration after runtime replacement; production does not inherit it. Preview cookie attributes are unchanged.

## Runtime preparation already completed

Only reviewed additive compatibility statements were applied to the matching runtime database. They used certificate- and hostname-verified TLS after backup readiness checks and disposable SQL validation.

| Preparation | UTC completion | Verification |
| --- | --- | --- |
| `users.sessionVersion INT NOT NULL DEFAULT 0` | 15:35:29 | MySQL INSTANT addition; all prior column metadata unchanged; all existing generations remained zero. |
| Three operation-budget/lease tables and one venue-view receipt table | 15:52:39 | Exact columns, binary collations, indexes, uniqueness and InnoDB checked; all prior application column metadata unchanged. |
| Read-only prepared-schema check | 15:57:47 | Existing complimentary grants, venue lifecycle, video portfolio, eBook fields and all new security tables were present. |

No existing credential, token, session or application row was rewritten during preparation. No account was logged out. The runtime installers are private completed-operation records, not deployment scripts to replay.

Retain the additive column and tables during a code rollback. Never reset session generations, erase quota usage, drop these tables or rerun the repository's entire migration history as a rollback shortcut.

## Dependency and deployment reproducibility

The targeted compatible vendor fixes install `fast-xml-parser` 5.12.1, `jspdf` 4.2.1 and `proxy-addr` 2.0.8. The saved production audit changed from three critical advisory entries to zero. It still reports **66 high, 90 moderate and 14 low** entries. Those remaining entries were not resolved or classified as harmless.

The project pins pnpm 10.18.0. The older 10.4.1 manager ignored the required workspace policy. The accepted lockfile preserves the existing Wouter patch and reviewed native-build allowlist. A frozen-lockfile install and real bcrypt, Sharp and esbuild operations passed. The Dockerfile differs from the baseline only by adding `--frozen-lockfile` to installation; its continuation syntax is intact. A Docker image build was not executed in this sandbox.

The initial application shell exceeded its unchanged ceiling by 153 bytes. Deferring the existing 404 page reduced the final shell to 596,807 bytes. The security validator and all size ceilings were preserved. The 404 page passed desktop/mobile rendering checks.

## First candidate validation before the recheck

All unit/router checks ran through `scripts/test-controlled.sh`, with runtime secrets removed, dotenv disabled and external HTTP/fetch denied. Database mutation proofs used fresh disposable loopback MariaDB instances, not the shared runtime database.

| Gate | Final outcome |
| --- | --- |
| Complete controlled regression | 484 files passed; 16 opt-in files skipped. 7,691 tests passed; 297 skipped; zero failures. |
| Actual authentication/provider lifecycle SQL | 35 passed. |
| Actual durable quota/lease SQL | 24 passed. |
| Actual view/evidence resource SQL | 10 passed. |
| Actual paid-live-link SQL | 17 passed. |
| Actual request/venue lifecycle SQL | 26 passed, including concurrent single-use and twelve concurrent creators with one pending-request winner. |
| TypeScript | `tsc --noEmit` passed with secrets removed. |
| Production build | Client, SSR and server builds passed. |
| Original bundle ceilings | Shell 596,807/600,000; Home 49,625/60,000; artist dashboard 229,074/240,000; venue dashboard 140,930/160,000 bytes. |
| Auth recovery browser | Ten desktop/mobile checks passed; no page errors or horizontal overflow. |
| Deferred 404 browser | Four desktop/mobile checks passed; no page errors or horizontal overflow. |
| Static checks | Shell syntax, whitespace and application-source stability checks passed. |

Each disposable SQL runner confirmed cleanup of its owned process, credentials, schema and data directory. Browser runs used fictional intercepted APIs, blocked service workers/WebSockets and made no authentication submissions. They are not real provider-login or production-cookie certification.

Earlier failures remain in the private evidence directory. They include the initial combined failures, obsolete fixture assumptions, a bad Dockerfile continuation edit, the initial bundle excess, a browser selector collision and a preview restart interruption. Test fixes retained permission denials and adapted only obsolete source expectations or external transport fixtures. No unsafe parser order or ownership fallback was restored.

## Follow-up repair validation

The final full suite ran against a frozen executable/test source set. TypeScript was rerun after the only subsequent test changes. The production build's application source remained unchanged through final validation.

| Gate | Follow-up outcome |
| --- | --- |
| Complete controlled regression | 493 files passed; 17 opt-in files skipped. 8,032 tests passed; 322 skipped; zero failures. |
| Actual quota/lease and evidence SQL | 59 distinct tests passed across three fresh disposable suites, including 25 new atomicity/concurrency/no-connection-during-storage cases. The parent independently repeated those 25 cases on another fresh database. |
| Exact Preview Origin integration | 159 controlled middleware/handler tests passed, including two new development-only exact-origin regressions. These tests overlap the complete suite. |
| TypeScript | Fresh secret-free check passed. |
| Production build and bundle limits | Client, public SSR and server passed; the four original bundle sizes/ceilings above are unchanged. |
| Static and runtime checks | Shell syntax, whitespace and executable/test source stability passed. Existing managed Preview health returned HTTP 200. |

The first follow-up full run preserved four failures in old source-string assertions. They expected a one-source client exclusion, direct numeric equality or an artist/venue-only dispute message. The tests now require the shared two-source policy, party resolver and denial-before-write checks. No application source changed to accommodate them. All four remain covered by new direct-handler collision cases and passed in the final full run.

Provider callbacks were tested locally with fictional identity/session transports. Callback HTML was inspected and parsed as data, not executed. Notification, webhook, cron and historical invoice checks used actual handlers with isolated transports. No provider operation, scheduled job or shared runtime test write was performed. Historical `server/check-reminders.mjs` remains outside the active-entrypoint scope; no old data or notification backfill was attempted.

## Managed recheck result

The first managed recheck completed at 16:22:54 UTC. It resolved eleven original findings and left one booking finding plus three new findings open. Its interrupted upload was retried only after a status check confirmed the missing effect.

The follow-up repair checkpoint is `0ce76162c3a733d59be1e88ed9fe3cca801533b0`. Its independent final recheck completed at 16:53:53 UTC. It found none of the four open findings still present and reported no new findings. The managed finish response confirmed zero open findings at every severity. The reviewer also identified no confirmed non-security regression in the reviewed changes.

The saved source remained byte-identical during the review. Only this handoff and the requirements status were updated afterward. No further scan, application edit, publication or infrastructure/credential cutover was performed. A static source review does not replace deployment, provider-login or infrastructure verification.

## Remaining work before a security-complete release

The application repairs can now be reviewed and published by the owner. After publication, verify the deployed revision and real Google/email sign-in before proceeding with the separate database cutover. No new runtime schema installation is required for the follow-up repairs.

The RDS security group still permits public TCP 3306. The runtime credential retains global administrative privileges with grant capability. Existing runtime schema helpers complicate a blind DML-only credential change. A supported private or stable-egress connection path has not been established. Do not guess an IP allowlist, close ingress or revoke grants without a tested cutover.

RDS server-side mandatory TLS is still off. Deploy and verify the new client first, identify/drain old writers and only then consider enforcing TLS at the server. Verify the deployed revision, real provider login and browser cookie behavior during that controlled rollout. No secrets were rotated and no AWS/provider configuration was changed here.

The legacy general rate limiter still lacks guaranteed shared storage across Autoscale instances. New targeted SQL quotas cover their specified operations; they do not make every old limiter durable. The actual deployment proxy boundary has not been newly certified by this work.

Remaining dependency advisories need bounded compatibility and reachability assessment. Fixed-key provider overwrite/version retention and historical orphan cleanup remain unverified. Existing reminder delivery lacks a durable deduplication receipt. The inherited mismatched cron-task-header branch fails closed but does not complete an HTTP response. These limitations were not silently represented as repaired.

The owner should enable or confirm MFA on Google and AWS and review security activity directly in those accounts. No recurring automation, email campaign, payment, royalty action or automatic publication was added during this repair.
