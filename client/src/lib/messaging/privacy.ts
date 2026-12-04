import type { QueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";

let state = {
  viewerId: null as number | null,
  nonce: "initial",
  epoch: 0,
  locked: false,
};
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(fn => fn());
export const privacyState = () => state;
export function clearPrivateSession(client: QueryClient, locked = true) {
  // Invalidate callbacks synchronously, before cancellation or React rendering.
  state = {
    viewerId: null,
    nonce: `session-${state.epoch + 1}`,
    epoch: state.epoch + 1,
    locked,
  };
  notify();
  void client.cancelQueries();
  client.getQueryCache().clear();
  client.getMutationCache().clear();
}
export function observeViewer(client: QueryClient, viewerId: number | null) {
  if (state.locked && viewerId !== null) return; // logout still in flight
  if (state.viewerId === viewerId && !state.locked) return;
  const wasLocked = state.locked;
  if (state.viewerId !== viewerId) {
    state = {
      viewerId,
      nonce: `session-${state.epoch + 1}`,
      epoch: state.epoch + 1,
      locked: false,
    };
    const isAuth = (key: readonly unknown[]) =>
      JSON.stringify(key).includes('"auth","me"');
    void client.cancelQueries({ predicate: q => !isAuth(q.queryKey) });
    client.removeQueries({ predicate: q => !isAuth(q.queryKey) });
    client.getMutationCache().clear();
  }
  state = { ...state, viewerId, locked: wasLocked && viewerId !== null };
  notify();
}
export function usePrivacySession() {
  return useSyncExternalStore(
    fn => {
      listeners.add(fn);
      return () => {
        listeners.delete(fn);
      };
    },
    privacyState,
    privacyState
  );
}
export type CacheScope = {
  viewerId: number;
  nonce: string;
  epoch: number;
  workspaceId?: number;
  sideId?: number;
  threadId?: number;
  scopeId?: number;
};
export const scopeKey = (s: CacheScope) =>
  [
    "messaging-private",
    s.viewerId,
    s.nonce,
    s.epoch,
    s.workspaceId ?? null,
    s.sideId ?? null,
    s.threadId ?? null,
    s.scopeId ?? null,
  ] as const;
export const sessionCurrent = (s: CacheScope) =>
  state.viewerId === s.viewerId && state.epoch === s.epoch && !state.locked;
