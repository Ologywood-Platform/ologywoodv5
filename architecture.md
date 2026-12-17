# Ologywood architecture

This scoped architecture record accompanies the December 17, 2026 Ology Live event-detail repair. The existing application and feature documentation remain authoritative for unrelated systems.

The web client uses React and Wouter. `client/src/App.tsx` registers lazy page routes inside page-level error boundaries. Client data access uses tRPC and TanStack Query; the Express/TypeScript backend uses the existing managed database and Stripe integration. The current managed development command is `pnpm dev` on port 3000; `pnpm build` builds the client, public SSR bundle, and server.

`OlogyLiveExperience` must read route parameters and navigate through Wouter, not require an additional React Router provider. Its existing query and booking endpoints remain unchanged. Persistent mounted regression tests use the real Wouter router and memory-location hook, with only external data and the unrelated site header isolated. Browser verification uses the actual development frontend with fully intercepted API fixtures to avoid shared-database writes.

The repair retains the existing visual design, controls, metadata, and platform-wide Ology Live access. It does not introduce infrastructure, dependencies, schema changes, or changes to payment or permission rules.
