import { useCallback, useEffect, useRef, useState } from "react";
import { trpc } from "@/lib/trpc";
import { useMessagingScope } from "@/hooks/messaging/useMessaging";
import { sessionCurrent } from "@/lib/messaging/privacy";
import { errorText } from "@/lib/messaging/model";
import { Button } from "@/components/ui/button";

export function BookingSync({
  bookingId,
  onDone,
}: {
  bookingId?: number;
  onDone: () => void;
}) {
  const api = trpc.useUtils().client,
    scope = useMessagingScope();
  const [state, setState] = useState({ phase: "ready", count: 0, error: "" });
  const cursor = useRef<number | undefined>(undefined),
    pending = useRef<number[]>([]),
    running = useRef(false),
    alive = useRef(true),
    done = useRef(false),
    onComplete = useRef(onDone);
  onComplete.current = onDone;
  const run = useCallback(async () => {
    if (
      running.current ||
      !scope.viewerId ||
      (done.current && !pending.current.length)
    )
      return;
    running.current = true;
    setState(s => ({ ...s, phase: "running", error: "" }));
    let complete = false;
    try {
      // At most 8 bounded RPCs per run. Continue explicitly on unusually large imports.
      for (let i = 0; i < 8; i++) {
        if (!alive.current || !sessionCurrent(scope)) return;
        if (bookingId || pending.current.length) {
          const id = bookingId ?? pending.current[0];
          const result = await api.messaging.threads.resolveBooking.mutate({
            bookingId: id,
          });
          if (!alive.current || !sessionCurrent(scope)) return;
          setState(s => ({ ...s, count: s.count + 1 }));
          if (!result.historySyncPending) {
            if (bookingId) {
              complete = true;
              break;
            }
            pending.current.shift();
          }
        } else {
          const page = await api.messaging.threads.syncBookingInbox.mutate({
            limit: 30,
            cursor: cursor.current,
          });
          if (!alive.current || !sessionCurrent(scope)) return;
          pending.current = page.items
            .filter(t => t.historySyncPending)
            .map(t => t.bookingId);
          cursor.current = page.nextCursor ?? undefined;
          setState(s => ({ ...s, count: s.count + page.items.length }));
          if (page.nextCursor === null) {
            done.current = true;
            if (!pending.current.length) {
              complete = true;
              break;
            }
          }
        }
        if (done.current && !pending.current.length) {
          complete = true;
          break;
        }
      }
      if (alive.current && sessionCurrent(scope)) {
        setState(s => ({ ...s, phase: complete ? "done" : "continue" }));
        if (complete) onComplete.current();
      }
    } catch (e) {
      if (alive.current && sessionCurrent(scope))
        setState(s => ({ ...s, phase: "error", error: errorText(e) }));
    } finally {
      running.current = false;
    }
  }, [api, scope, bookingId]);
  useEffect(() => {
    alive.current = true;
    void run();
    return () => {
      alive.current = false;
    };
  }, [run]);
  if (state.phase === "done")
    return (
      <p className="text-xs text-slate-400">Booking history synchronized.</p>
    );
  return (
    <div className="msg-card mb-3 text-sm" role="status">
      <p>Sync booking history · {state.count} bounded imports processed</p>
      <p className="text-slate-400">
        Older messages must finish importing before sending or sharing history.
      </p>
      {state.error && <p className="text-amber-200">{state.error}</p>}
      {state.phase !== "running" && (
        <Button className="mt-2" variant="outline" onClick={() => void run()}>
          {state.phase === "error"
            ? "Retry history sync"
            : "Continue history sync"}
        </Button>
      )}
    </div>
  );
}
