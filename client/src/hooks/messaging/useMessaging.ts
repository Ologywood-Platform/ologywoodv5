import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";
import { useAuth } from "@/_core/hooks/useAuth";
import {
  scopeKey,
  sessionCurrent,
  usePrivacySession,
  type CacheScope,
} from "@/lib/messaging/privacy";
import { IntentSlot, type PendingIntent } from "@/lib/messaging/intent";
import {
  errorCode,
  errorText,
  intentKey,
  isUncertain,
  type Operation,
} from "@/lib/messaging/model";

export function useMessagingScope(
  extra: {
    workspaceId?: number;
    threadId?: number;
    sideId?: number;
    scopeId?: number;
  } = {}
) {
  const { user } = useAuth();
  const session = usePrivacySession();
  const viewerId =
    typeof user?.id === "number" &&
    user.id === session.viewerId &&
    !session.locked
      ? user.id
      : 0;
  return useMemo<CacheScope>(
    () => ({ viewerId, nonce: session.nonce, epoch: session.epoch, ...extra }),
    [
      viewerId,
      session.nonce,
      session.epoch,
      extra.workspaceId,
      extra.threadId,
      extra.sideId,
      extra.scopeId,
    ]
  );
}
export function useScopedQuery<T>(
  scope: CacheScope,
  resource: string,
  args: unknown,
  load: (signal: AbortSignal) => Promise<T>,
  enabled = true
) {
  const client = useQueryClient();
  const argsKey = JSON.stringify(args);
  const key = useMemo(
    () => [...scopeKey(scope), resource, argsKey],
    [scope, resource, argsKey]
  );
  const loader = useRef(load);
  loader.current = load;
  const query = useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const result = await loader.current(signal);
      if (signal.aborted || !sessionCurrent(scope))
        throw new Error("Context changed");
      return result;
    },
    enabled: !!scope.viewerId && enabled,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    networkMode: "always",
  });
  useEffect(
    () => () => {
      void client.cancelQueries({ queryKey: key, exact: true });
      client.removeQueries({ queryKey: key, exact: true });
    },
    [client, key]
  );
  return query;
}

export function useIntent<I, O>(
  scope: CacheScope,
  operation: Operation,
  execute: (input: I & { idempotencyKey: string }) => Promise<O>,
  after?: (output: O) => void
) {
  const api = trpc.useUtils().client;
  const [state, setState] = useState<{
    phase: "idle" | "pending" | "unknown" | "conflict" | "error";
    error?: string;
  }>({ phase: "idle" });
  const slot = useRef(new IntentSlot<I>());
  const inFlight = useRef(false);
  const alive = useRef(true),
    identity = useRef(scope);
  identity.current = scope;
  useEffect(() => {
    alive.current = true;
    slot.current.clear();
    setState({ phase: "idle" });
    return () => {
      alive.current = false;
      slot.current.clear();
    };
  }, [scope]);
  const valid = (captured: CacheScope) =>
    alive.current &&
    sessionCurrent(captured) &&
    JSON.stringify(scopeKey(captured)) ===
      JSON.stringify(scopeKey(identity.current));
  const perform = async (intent: PendingIntent<I>) => {
    const captured = scope;
    if (!valid(captured) || !slot.current.owns(intent) || inFlight.current)
      return;
    inFlight.current = true;
    setState({ phase: "pending" });
    try {
      const output = await execute({
        ...intent.input,
        idempotencyKey: intent.key,
      });
      if (!valid(captured) || !slot.current.owns(intent)) return;
      slot.current.clear(intent);
      setState({ phase: "idle" });
      after?.(output);
      return output;
    } catch (error) {
      if (!valid(captured) || !slot.current.owns(intent)) return;
      const unknown = isUncertain(error);
      if (!unknown) slot.current.clear(intent);
      setState({
        phase: unknown
          ? "unknown"
          : errorCode(error) === "CONFLICT"
            ? "conflict"
            : "error",
        error: unknown
          ? "Outcome unknown. Check status or explicitly retry the identical action. Do not send it again as a new action."
          : errorText(error),
      });
    } finally {
      inFlight.current = false;
    }
  };
  return {
    ...state,
    busy:
      state.phase === "pending" ||
      state.phase === "unknown" ||
      state.phase === "conflict",
    run: (input: I) => {
      if (state.phase === "conflict" || !sessionCurrent(scope))
        return Promise.resolve(undefined);
      const next = slot.current.begin(input, intentKey());
      return next ? perform(next) : Promise.resolve(undefined);
    },
    retry: () => {
      const intent = slot.current.current();
      return intent ? perform(intent) : Promise.resolve(undefined);
    },
    review: () => {
      slot.current.clear();
      setState({ phase: "idle" });
    },
    check: async () => {
      const intent = slot.current.current(),
        captured = scope;
      if (!intent || state.phase === "pending") return;
      try {
        const result = await api.messaging.operationStatus.query({
          operation,
          idempotencyKey: intent.key,
        });
        if (!valid(captured)) return;
        if (result.status === "committed") {
          // Replay still performs current authorization and supplies the typed, current DTO.
          return perform(intent);
        }
        setState({
          phase: "unknown",
          error:
            "No retained receipt yet. This does not prove failure. Retry only the identical action with its original key.",
        });
      } catch (e) {
        if (valid(captured))
          setState({ phase: "unknown", error: errorText(e) });
      }
    },
  };
}
export type IntentStatus = {
  phase: string;
  error?: string;
  retry: () => unknown;
  check: () => unknown;
  review: () => void;
};
export function useVisibleRead(
  seq: number,
  mark: (through: number) => Promise<unknown>,
  enabled = true
) {
  const ref = useRef<HTMLDivElement>(null),
    marked = useRef(0),
    fn = useRef(mark);
  fn.current = mark;
  useEffect(() => {
    const node = ref.current;
    if (!node || !enabled || seq <= marked.current) return;
    const observer = new IntersectionObserver(
      entries => {
        if (
          entries.some(e => e.isIntersecting) &&
          document.visibilityState === "visible"
        ) {
          marked.current = seq;
          void fn.current(seq).catch(() => {
            marked.current = 0;
          });
        }
      },
      { threshold: 0.8 }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [seq, enabled]);
  return ref;
}
export function useDocumentActive() {
  const [active, setActive] = useState(
    () => navigator.onLine && document.visibilityState === "visible"
  );
  useEffect(() => {
    const update = () =>
      setActive(navigator.onLine && document.visibilityState === "visible");
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    document.addEventListener("visibilitychange", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
      document.removeEventListener("visibilitychange", update);
    };
  }, []);
  return active;
}
