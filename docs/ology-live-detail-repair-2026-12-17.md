# Ology Live event-detail repair — December 17, 2026

## Report and diagnosis

The owner opened the Ology Live experience link on the Adonis profile and reached the page-level “Something went wrong” error at `/ology-live/1`. Read-only inspection of the canonical production page reproduced that error. A public GET of `ologyLive.getExperienceById` returned the existing active experience “Test SouthernSoul Party,” ID 1, talent ID 7, price USD 0.00, duration 15 minutes, and array tags containing “Party Session.” No event recreation or tag-data repair was needed.

`client/src/App.tsx` routes the application with Wouter, while `OlogyLiveExperience.tsx` imported React Router's `useParams` and `useNavigate` without a React Router provider. The new mounted regression suite failed all nine baseline cases with `useNavigate() may be used only in the context of a <Router> component.` The error occurred before the event hooks could load their data.

## Narrow correction

Use Wouter's `useParams` and `useLocation` in the event-detail page, matching the existing application routing. Validate the route ID as a positive safe integer represented only by digits; invalid IDs show the existing not-found state and keep experience and slot queries disabled. No extra router provider or dependency was added.

Booking query/mutation endpoints, payment handling, scheduling, capacity, host self-booking restrictions, other permissions, saved event data, schema, middleware, profile-link generation, and SEO remain unchanged. Ology Live remains available to the existing platform-wide user types. Loading, missing-experience, notes, time-slot selection, booking payload, and confirmation behavior are preserved.

## Verification

- Persistent mounted regression: real Wouter `Router`/`Route` and memory-location hook, nine cases passed after the repair. External query/mutation responses and the unrelated site header were isolated; the routing layer under test was not mocked.
- Affected regression run: six test files and 125 tests passed, covering the new page tests and existing Ology Live feature, Phase 2, scheduling, and security checks. Baseline failures are preserved outside the repository.
- Actual development frontend in desktop 1280×900 and mobile 390×844 Chromium: 20 checks passed and zero JavaScript page errors. Verified the saved public event title/details/tags, disabled booking until slot selection, notes, viewport fit, back navigation, listing-to-detail return, and invalid-ID state. All APIs were intercepted; time slots were fictional and no booking mutation was sent. Service workers and external network access were blocked. This is not native Safari, actual authenticated host/guest booking, live scheduling, or payment certification.
- TypeScript check, complete production client/SSR/server build, existing bundle budgets, and `git diff --check` passed. Application shell 599400/600000 bytes; homepage 49361/60000; artist dashboard 229075/240000; venue dashboard 140931/160000. Existing package-manager/build warnings were not treated as new runtime failures.
- Independent read-only code review found no concrete regression introduced by the narrow diff.
- The owner-authorized YouTube stream link opened “Test Southern Soul Party” in the owner's browser at approximately 3:10 p.m. EST and displayed December 17, 3:15 p.m. as its scheduled start. No YouTube settings were changed; broadcast start or playback was not certified.

## Evidence and release boundary

External evidence directory: `/home/ubuntu/ologywood-live-detail-20261217/`, containing the public event GET, baseline and focused test logs, browser script/results/screenshots, and typecheck/build/bundle logs. No secrets or authenticated session material were saved in these artifacts.

This tested correction is intended as a checkpoint for owner publication. Saving is not publication. After publishing, refresh Adonis's profile and open the Ology Live experience again. The genuine production profile-to-detail retest remains pending until then. No real booking, payment, Stripe configuration change, event update, schema change, or YouTube setting change was performed for this repair. Separate root-domain forwarding behavior was not changed or certified.
