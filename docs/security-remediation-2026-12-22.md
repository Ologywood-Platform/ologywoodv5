# Security remediation — December 22, 2026

The application repair candidate passed its combined local release checks. It remains unpublished. The managed security recheck is the next gate; the twelve earlier findings remain open until that service confirms their status. Public database ingress, excessive runtime database privileges and remaining dependency advisories are unresolved.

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
| Booking parties | Client sources use account IDs; venue sources use venue-profile IDs. Client lists use the dedicated account-scoped repository. |
| Live-session links | Unpaid, cancelled or refunded fan bookings receive no private join link, including reminder mail. Host and legitimate free/public paths remain available. |
| Saved riders | Current paid/trial/owner/complimentary entitlement is checked on saved-template writes. Historical owned reads, export/removal and basic booking agreements retain their existing policy. |
| AI operations | Durable per-account/IP/global quotas and active leases bound expensive operations. Model output limits reach the actual transport. Canonical free Help responses remain available. |
| Performance requests | Durable admission precedes effects. The pending-request duplicate gate runs inside the existing participant-lock transaction, before booking/PDF/workflow effects. |
| Venue verification | Issuance is persisted and bound to the current account mailbox. Canonical and direct venue redemption share single-use account/venue transaction semantics. Proof of one mailbox never verifies a different public venue contact address. |
| Outbound fetches | Public A/AAAA validation and pinned DNS prevent re-resolution to unapproved destinations. Redirects and compression are refused. Streamed bytes, elapsed time and calendar entry/date ranges are bounded. |
| Return paths | Shared validation permits only bounded root-relative paths and checks each decoding layer. Valid token/query encoding is preserved. |
| Uploads | Authentication, ownership, entitlement/capacity and shared admission precede multipart/raw allocation. Multipart bodies spool to bounded disk storage. Storage calls carry cancellation signals. |
| Images, evidence and views | Profile/avatar bytes are normalized and dimension-bounded. Stable per-owner/type keys avoid new random replacement objects. Mutable proxy keys bypass caching. Evidence appends are locked; new venue views are deduplicated and linked to bounded retention. |

The parent also corrected the shared profile-upload deadline to start before durable lease acquisition. Late lease acknowledgments cannot start work after the absolute deadline. A late upload callback result cannot authorize subsequent metadata persistence.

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

## Combined validation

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

## Remaining work before a security-complete release

The managed recheck must confirm whether the twelve source findings are repaired. Its result must be recorded separately from the passing local tests.

The RDS security group still permits public TCP 3306. The runtime credential retains global administrative privileges with grant capability. Existing runtime schema helpers complicate a blind DML-only credential change. A supported private or stable-egress connection path has not been established. Do not guess an IP allowlist, close ingress or revoke grants without a tested cutover.

RDS server-side mandatory TLS is still off. Deploy and verify the new client first, identify/drain old writers and only then consider enforcing TLS at the server. Verify the deployed revision, real provider login and browser cookie behavior during that controlled rollout. No secrets were rotated and no AWS/provider configuration was changed here.

The legacy general rate limiter still lacks guaranteed shared storage across Autoscale instances. New targeted SQL quotas cover their specified operations; they do not make every old limiter durable. The actual deployment proxy boundary has not been newly certified by this work.

Remaining dependency advisories need bounded compatibility and reachability assessment. Fixed-key provider overwrite/version retention and historical orphan cleanup remain unverified. Existing reminder delivery lacks a durable deduplication receipt. The inherited mismatched cron-task-header branch fails closed but does not complete an HTTP response. These limitations were not silently represented as repaired.

The owner should enable or confirm MFA on Google and AWS and review security activity directly in those accounts. No recurring automation, email campaign, payment, royalty action or automatic publication was added during this repair.
