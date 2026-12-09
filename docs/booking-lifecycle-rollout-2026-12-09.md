# Booking lifecycle rollout — December 9, 2026

The booking corrections have passed the final source, actual-database, genuine Stripe TEST and responsive-browser gates. The corrected candidate is ready to save as an unpublished checkpoint. Owner publication remains separate. The prior published booking-time baseline is `903a307fae6272e29e83b9dcf9696aac60744b59`.

## Changes completed

Four reviewed lifecycle tables were installed on the actual application AWS RDS MySQL 8.4.8 database, `ologywood`. The native structural verifier passed. Protected existing users, bookings, signatures, rider templates and earnings schemas were unchanged. Installation performed no backfill or existing-row rewrite.

A final independent review identified two narrow source defects after checkpoint `541cc55aac6e5359331865c93ea3ac2d87f34b98`. Retained artist and venue confirmation routes could still confirm managed bookings through the legacy scheduling service. That service now rejects managed membership before a confirmed no-op, readiness, scheduling, calendar or status writes. Canonical confirmation remains the actual artist's exact revision/version/hash command. Markerless legacy bookings keep their existing behavior.

Artist requests to perform now preserve their selected compensation model during booking creation. Door split and guarantee-versus-percentage requests no longer silently use the default flat-guarantee model. Missing model-dependent terms still block agreement approval; no amounts or percentages are invented.

The permanent 25-case regression file covers both retained confirmation callers, direct-service rejection, missing/corrupt membership, markerless compatibility, canonical confirmation and compensation forwarding. Running the desired assertions against the original source produced 13 expected failures. The repaired source passes all 25 cases.

## Final source and SQL gates

The controlled credential-free, external-network-denied suite passed 5,559 tests across 419 files. It recorded 125 skipped tests in ten files and zero failures. These totals replace the earlier 5,534-test source gate; targeted overlapping suites are not added again.

The separate actual disposable MariaDB suite passed all 45 workflow SQL cases with zero provider calls. Its schema, user, process and data directory were removed. TypeScript passed on the corrected source. The complete production client, SSR and server build passed.

All unchanged bundle ceilings passed: shell 599,302/600,000 bytes; homepage 49,361/60,000; artist dashboard 229,075/240,000; venue dashboard 142,116/160,000. The shell remains close to its existing ceiling. No dependency, lockfile, bundle-budget, homepage or unrelated SEO changes were made. Source hashes and diff hygiene passed after the pilot.

## Genuine account and lifecycle pilot

An isolated schema on the same AWS RDS host cloned table structures only. No customer rows or source triggers were copied. Its generated database user had scoped rights and was denied source-database access. Two distinct actual HTTP application processes used the real app router, context, security middleware and rate limiter.

Three fictional non-admin users completed genuine application signup, app-generated email-token verification, password login and cookie authentication. Email was captured in a private fake local sink; this was not a customer email-delivery test. The account/nonfinancial HTTP pilot passed 42 checks, including actual creation, atomic enrollment, both-owner consent, encrypted signatures, immutable history, exact CAS/replays, concurrent single-winner proposals, outsider denial, artist-only confirmation/completion and scheduling conflicts.

The final isolated database contained four owned bookings and six immutable agreement versions. Eight signatures were stored encrypted. These QA records were never written into the shared `ologywood` database.

## Genuine Stripe TEST payments and refunds

The original hosted deposit Checkout charged $1.00. Its exact pre-click navigation listener captured Stripe's original success redirect. The remaining $1.00 Checkout did the same. Neither payment was confirmed through a synthetic provider API call. Both original hosted returns had zero page errors.

Original provider-signed raw webhooks reached the production handler behind the pilot's signature-first, exact-booking/payer whitelist. Native RDS receipt projection matched the saved package version/hash and actual payer. Manual return verification then replayed across both application instances without duplicating receipts. Deposit payment left the booking pending. The booker was denied confirmation; the artist explicitly confirmed it. Final payment left it confirmed, not completed.

Actual TEST refunds returned 50 cents, the remaining 50 cents of the deposit, and the final $1.00. Original signed cumulative `charge.refunded` evidence projected verified net receipts of 150, 100 and zero cents. Delayed success events did not restore refunded money. That last cross-instance check used manually signed replay of retrieved genuine events; it is separate from original provider delivery.

All $2.00 charged in this pilot was fully refunded. There were no persistent Stripe customers or subscriptions created by these Checkouts. Stripe refused to archive its automatically generated inline price. The rejected request is preserved; it was not retried. Those immutable inline receipt products/prices remain provider audit artifacts with no lookup keys or recurrence. No named LIVE or TEST subscription catalog price was changed.

Only the existing TEST endpoint's destination URL was temporarily isolated. Its ID, signing secret, enabled event set, status and Clover API version were preserved. The exact original TEST destination was restored. Final read-only comparison verified the original TEST and LIVE endpoint configurations. No LIVE payment, customer, catalog, subscription, endpoint or payment-mode write occurred.

## Genuine phone, tablet and desktop checks

The actual-cookie, no-API-interception responsive run passed 44 checks at widths 360, 390, 820 and 1,280 pixels for both owners. Current and historical HTML downloads matched the exact saved RDS bytes. Five booking-section anchors worked. Executed packages were read-only. Premature performance completion was disabled. Eight document/body measurements had zero horizontal overflow, and there were zero page errors.

A separate zero-fee/no-deposit booking passed 13 genuine browser checks using an artist phone and booker tablet. The artist proposed revised terms; prior approval was cleared. Both owners reviewed and approved the new package. Typed signatures required explicit terms and authority consent. Booker confirmation was disabled. The artist confirmed and then explicitly completed the elapsed performance. The executed package became read-only. All observed workflow responses were HTTP 200; there were zero page errors or overflow.

The earlier broader 148-check, 30-scenario intercepted fixture matrix remains useful supplemental coverage. It is not counted as genuine account evidence. Current genuine runs blocked service workers. Native iOS Safari and a LIVE Connect artist payout were not exercised.

## Preserved stops and cleanup

Historical source failures remain preserved. Parent harness stops also remain recorded: the initial return-procedure router-group error; top-frame selectors against Stripe's nested form; optional Link save enrollment requiring a phone number; an ambiguous Pay/Link button selector; first-run onboarding-tour interception; and Stripe's immutable inline-price rejection. The ordinary tour close button and exact Stripe payment-frame/submit selectors resolved the browser harness stops. The original unpaid session was independently observed before retrying its form; no Checkout or refund creation was repeated blindly.

Before teardown, final native receipt, snapshot, signature and earnings evidence was captured. The shared application database was separately read and contained zero high-range QA users/bookings and zero lifecycle rows. The four installed lifecycle tables remain available for the release. Owned temporary processes and the isolated schema/user are removed; generated credentials, cookies, email-token capture and transient Checkout URLs are removed after sanitized evidence is retained.

## Owner publication and booking-writer handoff

Publication is the next owner-controlled release action. Use a brief booking pause during deployment. Do not submit real managed bookings through Dev while the old published baseline still runs against the shared database. Keep booking mutations and scheduled booking work paused until the corrected deployment has finished and old booking mutation/auto-completion workers have drained. Route booking payment and refund callbacks only to lifecycle-aware handlers. Sticky user routing alone does not isolate an old database-wide completion scan.

The marker policy is explicit: bookings created by old code without a managed marker remain legacy. Bookings created by new code commit their marker and first package together. There is no universal timestamp enrollment boundary. Old code must not mutate a managed booking, even if it was created on another instance.

Before any shared managed enrollment, rollback can leave the four empty additive tables in place and return to the baseline after candidate creation is stopped. After enrollment or a managed provider obligation exists, retain lifecycle-aware handlers or block those managed mutations while preserving safe signed-event receipt/retry. Do not remove markers or drop lifecycle tables to make bookings appear legacy. Do not roll back existing managed bookings to unmodified `903a307f` mutation, webhook or completion handlers.

After the owner publishes, verify the deployment's returned checkpoint ID and repeat a genuine artist/booker booking flow on the published platform. This release candidate establishes TEST provider behavior, not a LIVE funds/payout or broad production-capacity certification. The separate proxy-trust/shared-Autoscale-limiter support inquiry remains read-only and is not claimed resolved here.

## Evidence records

Current evidence is preserved under `/home/ubuntu/ologywood-booking-rollout-20261209`. Key records are `runtime-installation.json`, `full-controlled-final-01.log`, `sql-final-01.log`, `build-final-01.log`, `bundle-final-01.log`, `source-freeze-post-pilot.json`, `final-independent-review.md`, `pilot/handoff.json`, `payment-pilot.json`, `hosted-checkout-results.json`, `responsive-pilot-latest.json`, `consent-ui-latest.json`, `final-rds-evidence.json`, `shared-runtime-post-pilot.json`, `webhook-config-after.json` and the owned cleanup receipts.

The historical source-validation record remains in `docs/booking-lifecycle-validation-2026-12-09.md`. This rollout record supersedes its absent-runtime-table and unexecuted-genuine-pilot statements without erasing their historical context. No publication was performed in this task.
