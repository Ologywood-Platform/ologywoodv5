# Ology Live — ended broadcasts and optional replay

## Product decision

The owner ended the YouTube test stream and asked whether OlogyWood should show the event as done, then approved the recommended implementation. A public broadcast now has a separate, explicit host-controlled **Ended** state. **Pause** remains a visibility control and is not relabeled as completion. The system does not infer provider status from duration, active state, or a stored video link, and it does not stop or modify a YouTube stream.

In the Ology Live dashboard, an eligible free public YouTube broadcast has **Mark broadcast ended**. A confirmation dialog explains that the stream must first be ended on YouTube. **Offer a public replay** is off by default; hosts should verify provider playback before enabling it. The dialog supports cancellation without a mutation, disabled pending controls, visible errors, and retry without losing the replay choice. Existing ended offerings show **Replay settings** for a subsequent preference change.

## Viewer behavior and durable boundaries

Active ended events keep their original `/ology-live/:id` URL and remain visible on existing profile/browse cards with **Ended**. With an eligible explicitly enabled replay, cards and detail offer **Watch replay**, a click-loaded privacy-enhanced iframe, and the existing canonical provider fallback. Copy says replay is enabled, not certified available: YouTube can still be processing the recording or require sign-in/allow embedding.

Without public replay, the detail page says **This broadcast has ended** and exposes no player, provider playback link, booking form, or enabled slot query. Cards link to **View event details**. The detail refreshes status every 15 seconds while foregrounded; a loaded iframe is removed when replay is withdrawn, and identity changes reset click-to-load rather than automatically loading a new provider frame. Ongoing free public broadcasts and paid/private booking experiences retain their respective flows.

`broadcastEndedAt` is a nullable timestamp and `broadcastReplayEnabled` a boolean with false default on the existing experience table. Legacy rows remain ongoing/null/off. The owner-only mutation runs under the existing talent/experience schedule lock, validates free/public/YouTube eligibility and the trusted raw video URL, and uses COALESCE/UTC_TIMESTAMP to preserve the first end time. Replay toggles, editing, Pause, and Activate never erase it. A future broadcast should be a new experience. Ending paused offerings does not activate them.

Editing now shares that authoritative lock and cannot convert an ended offering into paid/private/unsupported access. Ended reservations fail under the lock before slot/booking/Checkout work, including when the end commits after an outside lookup. Availability checks return no slots for ended offerings and recheck status in their final SQL. Existing booking receipts, confirmed/pending participant access, confirmations/cancellations, payment records, refunds, slot/capacity records, and provider settings are not rewritten by ending. Public projection normalizes lifecycle fields and never exposes raw private platform links or recurring schedules.

## Verification

- Frozen-source affected regressions: 18 files passed, 397 tests passed, 27 opt-in SQL cases skipped in the credential-free controlled run.
- Separately, actual disposable MariaDB 10.11.14: all 37 lifecycle projection/SQL tests passed (including all 27 opt-in cases); actual route/service/lock/migration logic, only database/provider transport isolated. Verified anonymous/fan/outsider/nonowner-admin denial, paid/private/unsafe URL rejection, first timestamp across retries and a later clock tick, concurrent replay/edit/end/reservation behavior, snapshots proving no booking/payment/slot/earnings/provider changes, paused visibility, public reads, protected attendee history and unchanged confirm/cancel actions. Owned server/schema/user/data directory cleaned; zero provider calls.
- Actual Dev desktop 1280×900 and mobile 390×844 Chromium: 36 fixture checks passed, zero JavaScript page exceptions. Real browse/detail/host dialog tested with fully intercepted APIs and provider frame. Verified ended notice, no slot/booking, retained links, safe replay/16:9 fit, cancellation, explicit replay opt-in, and paid exclusion. No real media playback/native Safari/production lifecycle certification.
- TypeScript, complete production client/SSR/server build, unchanged bundle budgets and source whitespace checks passed. Shell 599453/600000 bytes; homepage 49361/60000; artist dashboard 229075/240000; venue dashboard 140931/160000.
- Independent read-only review found no confirmed scoped regression. Existing Ology Live detail/browse are intentionally client-rendered; unrelated SSR/SEO was not changed.
- Actual Dev read-only HTTP 200 checks for getExperienceById, getTalentExperiences, and browseExperiences verified new lifecycle fields and safe public projections after installing the columns.

The initial broader regression failed one obsolete recurring-slot source assertion (`!existing`) that had incidentally matched an unrelated experience-not-found check. It was replaced with a real recurring-slot engine regression asserting duplicate candidates create no slot and never reach inserts; the full affected set then passed. The scheduling engine itself was not changed.

The first browser pass reached successful host ending but an introductory tour for the incomplete fictional account blocked the subsequent replay-settings click. The fixture account's existing tour-completion state was supplied, without changing application onboarding or suppressing JS errors, and the full run passed. Initial failure evidence is preserved. Final screenshots use an already-set-up fictional host and completed animations.

## Reviewed additive deployment

The standalone utility `scripts/migrate-ology-live-broadcast-lifecycle.mjs` supports explicit-target dry-run/apply/verify, checks exact existing column definitions before DDL, adds only missing reviewed fields, uses bounded lock timeout/duplicate-column retries, closes its connection, and performs no backfill, migration-history replay, or destructive repair. It was first tested on disposable SQL.

The parent identified the actual Dev and shell database as the same AWS RDS target and verified MySQL 8.4.8 / `ologywood`. Only the two reviewed columns were then installed and independently metadata-verified. Hashes confirm the existing real test event fields and protected table schemas remained unchanged. A first installer attempt stopped before DDL because the evidence wrapper omitted the utility's exact SET SESSION lock_wait_timeout statement; the guard was narrowly corrected, the stop preserved, and installation/verification passed. No test event was marked ended and no replay preference was chosen on the real account.

Evidence: `/home/ubuntu/ologywood-broadcast-ended-20261217/` contains tests, browser script/results/screenshots, projected fixtures, actual Dev read observations, build/bundle logs, isolated SQL logs, runtime dry-run/apply/verify records and preserved initial failures. No secrets or credentials are intentional evidence fields.

## Handoff

Save this new validated candidate for owner publication; do not publish automatically. After publication, refresh the Ology Live dashboard, select **Mark broadcast ended** for the test event, leave replay off or explicitly enable it after checking the YouTube recording, then select **Mark ended**. The existing event link will show the ended notice or replay view. Ending on YouTube alone does not synchronize OlogyWood. Genuine published lifecycle/provider playback verification remains distinct from the fixture and read-only checks above.
