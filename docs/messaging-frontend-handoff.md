# Messaging frontend handoff

> **Current continuity-run status (2026-12-04):** Durable entitlement continuity is repaired without silent restoration; genuine protected source/EDU, paid 4,999-cent contention/replay, permanent-loss/review/irrelevant-revoke and original D/E Checkout returns passed. Current permissions 26, protected checks12; no-interception desktop/mobile/tablet revocation 2216/2314/2086ms; unchanged2/5/10-viewer p95 296/331/422ms, zeroerrors. Final controlled suite4,714passed/74skipped/0failed; typecheck/productionbuild/budgets/offlinecheck passed. Runtime34tables+3existingEDUauditfields retained; all owned current QA financial/endpoint/schema/process/private artifacts cleaned and original TEST delivery restored. **Unpublished:** actual deployed ingress/TRUST_PROXY/secrets/shared-limits and coordinated rollout remain unverified. E paid1,450c/50% EDU activation passed, but original hosted Checkout created flexible billing and existing classic-only EDU lifecycle review guards remain an explicit OPEN release gate; cleanup-only ownership acceptance is not production flexible support. No LIVE financial/config change, rotation or production billing enablement. The detailed current record in `messaging-readiness-2026-12-04.md` supersedes older stage statements below; historical tests are not current reruns.

## Historical stage record (current status above takes precedence)

## Scope and status

The final-source five-account/two-instance permission retest passed all 26 HTTP checks. Separate genuine-cookie Chromium contexts used no API interception and cleared revoked note content in **1,799 ms desktop / 1,424 ms mobile**, with zero page errors/overflow; opposite-side privacy passed. These were foreground checks, not revocation under load. After the backend shared-read gate fix, unchanged 2/5/10-viewer RDS workloads all completed with zero errors and p95 296.8/327.6/407.1 ms. No frontend or bundle-budget changes were needed. Genuine monthly trial and annual real-3DS Checkout completed with signed webhook/RDS evidence, but the trial's initial browser return was not captured and must not be claimed. Broad publication is still held for effective-source continuity and the remaining source/EDU/race/return gates. QA resources/private material were cleaned; production billing remains disabled. See `messaging-readiness-2026-12-04.md` for authoritative current scope; fixture-only examples below remain historical supporting evidence.

## Canonical routes and booking compatibility

- `/messages` — personal inbox, with an active workspace selector when available. Personal history and workspace history are separate.
- `/messages/thread/:threadId?sideId=:sideId[&workspaceId=:workspaceId]` — canonical conversation route. A side ID is required; a bare numeric path is not interpreted as a thread.
- `/messages/new` — new message request composer. Public artist and venue profile Message actions prefill `profileType` and `profileId`; optional `purpose=booking` starts a structured booking inquiry.
- `/messages/team` — Enterprise team workspace, members, invitations, and seat administration.
- `/messages/team/invite#token=...` — signed-in invitation acceptance. The token is captured only after authentication, then removed from the URL and never stored in browser storage.
- `/messages/settings` — inbox boundaries, Professional tools, usage summary, onboarding, and messaging help links.
- `/messages/:id` — legacy booking-message compatibility route. It treats `id` as a booking ID, calls the authorized booking-thread resolver, and redirects to the canonical thread URL. It does not guess a thread from a booking number.

A conversation’s Details panel links an associated booking to `/booking/:bookingId`; booking, rider, agreement, signing, finance, and payment authorization remain separate. `BookingSync` performs bounded import/backfill of eligible booking history and reports pending progress; importing history does not broaden team access.

## Inbox and conversation behavior

The personal inbox provides **Inbox**, **Requests**, **Hidden**, and **Sent requests**. Workspace inboxes intentionally expose only the Inbox folder; the owner must explicitly share a thread and grant member capabilities. Threads are newest first and paginated. Inbox filtering searches only conversations already loaded in the current inbox; it is not a server-wide search. Professional users can search full message text only inside the selected conversation, excluding private notes, with pagination.

New requests are consent-first: a sender submits one normalized plain-text introduction (1–500 Unicode characters), without links, HTML, or attachments. Verified email is required, and the recipient’s request preferences still apply regardless of plan. A booking inquiry is an inquiry, not a booking confirmation. Request creation shows an in-app result; it sends no invitation or campaign email.

Public messages and internal team notes use separate composers, API operations, timelines, and DOM regions. Assignments are separate from grants: assignment selects only a server-approved authorized candidate and does not create access. Private notes never enter the public message transport or search. Safe rider sharing remains limited to the separately authorized booking workflow; generic message attachments are disabled.

## Professional and Enterprise surfaces

Professional tools include saved replies, labels/reminders, selected-thread search, and in-app due items. Saved replies insert into a public draft; they do not send automatically. Reminder items are displayed in-app only. Digest preferences are persisted, but no digest delivery worker exists.

Enterprise provides one owner plus two teammate seats, with pending invitations reserving capacity. Invitations require the exact verified email, are accepted by signing in with that email, and use a seven-day copy-link flow. The owner explicitly copies and shares the link; this implementation sends no invitation email. Re-copying rotates/invalidate earlier links. Team seats do not grant billing, finance, payouts, signing, or general account authority.

Workspace/thread access is explicit. A thread owner grants read, send, note, and assignment capabilities per member. The grant editor uses the server’s persisted owner-only snapshot: exact `expectedVersion`, visibility floor, public sequence, active state, and capabilities. New access defaults to current public sequence + 1 (future-only). Sharing historical messages requires explicit floor confirmation. Owner-only grant management is disabled after authorization loss.

After reload, the editor recovers the actual grant record/version and capabilities; it never guesses version zero when a snapshot exists. The validated CAS example used `expectedVersion=7`, saved as version 8, and reloaded version 8 with a changed send capability. Revoked records remain revoked; member reactivation does not silently restore old grants. Conflicts require review and a fresh snapshot rather than an automatic overwrite.

## Privacy, freshness, and transport contract

The active implementation uses short, scoped polling with distinct public/private cursors—not SSE or WebSocket delivery. Permission snapshots are fresh for at most 15 seconds (or the shorter server validity), and sending/private operations wait for a current authorized snapshot. Polling stops or clears private team state when context, visibility, authorization, or revocation changes.

Private query and mutation caches are memory-only and scoped by viewer, session nonce/epoch, workspace, side, thread, and scope. Logout and definitive viewer changes synchronously cancel and clear query/mutation caches before stale callbacks can commit. No message bodies, notes, drafts, tokens, or intent queues are persisted in localStorage, sessionStorage, IndexedDB, or a service-worker API cache. No offline send queue is stored.

## Validation evidence and limits

Parent fixture-only Playwright validation covered desktop `1280x900` and mobile `390x844` inbox/team/settings flows without overflow, consent-link rejection, clean request submission, public-send/private-note transport and DOM separation, revocation clearing, and the extended grant CAS, historical-floor consent, save, and reload recovery cases. The final run recorded **169 intercepted API calls and zero JavaScript errors**. These are intercepted API fixtures, not real multi-account end-to-end browser tests.

Actual local SQL and Stripe TEST-only provider results are separate evidence and should be read from the forthcoming `docs/messaging-readiness-2026-12-04.md`; they do not establish production launch. The current production billing release flag remains unset. There is no invite-email worker, reminder delivery worker, digest-sending worker, SSE/realtime service, or production notification guarantee. Inbox ordering is by thread ID/order contract as implemented, inbox filter is selected loaded content only, and full search is selected-thread only. Apply/review required database changes, provider configuration, deployment flags, and managed-environment gates separately before any launch claim.
