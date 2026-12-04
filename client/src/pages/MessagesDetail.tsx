import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation, useParams } from "wouter";
import { trpc } from "@/lib/trpc";
import { MessagingShell, Status } from "@/components/messaging/MessagingShell";
import { ThreadScreen } from "@/components/messaging/ThreadScreen";
import { useMessagingScope } from "@/hooks/messaging/useMessaging";
import { sessionCurrent } from "@/lib/messaging/privacy";
import {
  errorText,
  parseThreadRoute,
  positiveId,
  threadUrl,
} from "@/lib/messaging/model";
import { Button } from "@/components/ui/button";

export default function MessagesDetail() {
  const { threadId } = useParams<{ threadId: string }>();
  const search = window.location.search;
  const side = useMemo(
    () => parseThreadRoute(threadId, search),
    [threadId, search]
  );
  return (
    <MessagingShell>
      {side ? (
        <ThreadScreen
          key={`${side.threadId}:${side.sideId}:${side.workspaceId ?? "personal"}`}
          side={side}
        />
      ) : (
        <Status>
          Invalid conversation link.{" "}
          <Link className="underline" href="/messages">
            Return to Inbox
          </Link>
        </Status>
      )}
    </MessagingShell>
  );
}
export function LegacyMessageRedirect() {
  return (
    <MessagingShell>
      <LegacyResolver />
    </MessagingShell>
  );
}
function LegacyResolver() {
  const { id } = useParams<{ id: string }>(),
    scope = useMessagingScope(),
    api = trpc.useUtils().client,
    [, navigate] = useLocation();
  const [state, setState] = useState(
      "Resolving authorized booking conversation…"
    ),
    [retry, setRetry] = useState(0),
    running = useRef(false);
  const lookup = useRef<Promise<
    Awaited<ReturnType<typeof api.messaging.threads.resolveBooking.mutate>>
  > | null>(null);
  const bookingId = positiveId(id);
  useEffect(() => {
    let alive = true;
    if (!bookingId || !scope.viewerId) return;
    const run = async () => {
      running.current = true;
      try {
        lookup.current ??= api.messaging.threads.resolveBooking.mutate({
          bookingId,
        });
        const result = await lookup.current;
        if (alive && sessionCurrent(scope))
          navigate(threadUrl(result), { replace: true });
      } catch (e) {
        if (alive && sessionCurrent(scope)) setState(errorText(e));
      } finally {
        running.current = false;
        lookup.current = null;
      }
    };
    void run();
    return () => {
      alive = false;
    };
  }, [scope, bookingId, retry]);
  return (
    <div className="msg-card">
      <p>{bookingId ? state : "Invalid booking link."}</p>
      <div className="msg-row mt-3">
        <Button variant="outline" onClick={() => setRetry(x => x + 1)}>
          Retry authorized lookup
        </Button>
        <Link href="/messages" className="text-violet-200">
          Back to Inbox
        </Link>
      </div>
    </div>
  );
}
