# Ologywood architecture

This scoped architecture record accompanies the December 17, 2026 Ology Live event-detail repair. The existing application and feature documentation remain authoritative for unrelated systems.

The web client uses React and Wouter. `client/src/App.tsx` registers lazy page routes inside page-level error boundaries. Client data access uses tRPC and TanStack Query; the Express/TypeScript backend uses the existing managed database and Stripe integration. The current managed development command is `pnpm dev` on port 3000; `pnpm build` builds the client, public SSR bundle, and server.

`OlogyLiveExperience` reads route parameters and navigates through Wouter without a second router provider. `shared/ologyLiveBroadcast.ts` provides strict free-public-YouTube eligibility and allowlisted provider URL validation. `server/services/ologyLivePublicExperience.ts` constructs public experience display responses and conditionally exposes a canonical public broadcast URL; raw access links and recurring schedules are excluded. The three public experience reads use this projection. Protected owner management and attendee session responses, booking writes, and financial/scheduling rules remain unchanged.

The detail page renders `OlogyLiveBroadcastViewer` instead of booking controls for an eligible broadcast and disables the available-slot query. The viewer loads a responsive privacy-enhanced YouTube iframe only after explicit Watch broadcast interaction and always offers a canonical Open on YouTube link. It does not infer live status or create a booking. Non-public experiences retain their booking view. Booking confirmation navigates to the existing protected My Sessions page for access details.

Persistent mounted regression tests use the real Wouter router and memory-location hook, isolating external data and unrelated navigation. Actual-router public-response tests isolate the database transport only. Browser verification uses the actual development frontend with fully intercepted API fixtures to avoid shared-database writes. The existing CSP already permits the YouTube iframe origin and is not modified.

The work retains existing visual design, metadata, and platform-wide Ology Live access. It introduces no infrastructure, dependencies, schema changes, payment changes, or new role restrictions.
## Completion status

On December 17, 2026, the owner reported that the corrected Ology Live broadcast experience is working on both mobile and desktop. The watch-first implementation is accepted and is not an open repair task. The implementation checkpoint is `9b5a54d80f70e7700b3eb4e79ab7b6d443519fc3`; the owner's confirmation is distinct from the prior intercepted browser checks. No independent deployment-metadata or provider-playback certification is inferred. This follow-up records acceptance only and changes no application behavior.
