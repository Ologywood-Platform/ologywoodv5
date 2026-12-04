import { useState } from "react";
import { useInfiniteQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Status, IntentFeedback } from "./MessagingShell";
import { useIntent } from "@/hooks/messaging/useMessaging";
import {
  scopeKey,
  sessionCurrent,
  type CacheScope,
} from "@/lib/messaging/privacy";
import { errorText, type Inputs, type Outputs } from "@/lib/messaging/model";

type Request = Outputs["requests"]["list"]["items"][number];
export function RequestList({
  scope,
  mailboxId,
  folder,
  targetRequestId,
}: {
  scope: CacheScope;
  mailboxId: number;
  folder: "requests" | "hidden" | "sent";
  targetRequestId?: number;
}) {
  const api = trpc.useUtils().client;
  const [state, setState] =
    useState<NonNullable<Inputs["requests"]["list"]["state"]>>("pending");
  const input = {
    mailboxId,
    direction:
      folder === "sent" ? ("outgoing" as const) : ("incoming" as const),
    visibility: folder === "hidden" ? ("hidden" as const) : ("normal" as const),
    state,
    limit: 30,
  };
  const list = useInfiniteQuery({
    queryKey: [...scopeKey(scope), "requests", input],
    initialPageParam: undefined as number | undefined,
    queryFn: async ({ pageParam, signal }) => {
      const result = await api.messaging.requests.list.query(
        { ...input, cursor: pageParam },
        { signal }
      );
      if (!sessionCurrent(scope) || signal.aborted)
        throw new Error("Context changed");
      return result;
    },
    getNextPageParam: p => p.nextCursor ?? undefined,
    enabled: !!scope.viewerId,
    retry: false,
    gcTime: 0,
  });
  const rows = list.data?.pages.flatMap(p => p.items) ?? [];
  const target =
    folder === "requests" &&
    typeof targetRequestId === "number" &&
    Number.isSafeInteger(targetRequestId) &&
    targetRequestId > 0
      ? targetRequestId
      : undefined;
  return (
    <>
      <div className="msg-card">
        <h2 className="text-lg font-medium">
          {folder === "hidden"
            ? "Hidden requests"
            : folder === "sent"
              ? "Sent requests"
              : "Message requests"}
        </h2>
        <p className="my-2 text-sm text-slate-400">
          {folder === "sent"
            ? "Introductions wait for acceptance. Use Request state to view accepted or closed requests; accepted conversations are in Inbox. A recipient’s private filtering and read state are never shown."
            : "Accepting allows messages. It does not accept or confirm a booking. Opening a request does not send a read receipt."}
        </p>
        <label>
          Request state
          <select
            className="ml-3"
            value={state}
            onChange={e => setState(e.target.value as typeof state)}
          >
            {(
              [
                "pending",
                "accepted",
                "declined",
                "cancelled",
                "expired",
              ] as const
            ).map(s => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <Button variant="outline" onClick={() => void list.refetch()}>
          Refresh requests
        </Button>
      </div>
      {list.isPending ? (
        <Status>Loading requests…</Status>
      ) : list.isError ? (
        <Status action={() => void list.refetch()}>
          {errorText(list.error)}
        </Status>
      ) : (
        <>
          {target !== undefined && (
            <Status>
              {rows.some(r => r.requestId === target)
                ? "The request from your notification is highlighted below. No action has been taken."
                : "This request is not on the currently loaded page. It may be closed, expired, hidden, or no longer available to you. You can review request states or load more yourself; this link does not search other inboxes."}
            </Status>
          )}
          {!list.data?.pages.some(p => p.items.length) && (
            <Status>
              {folder === "sent" && state === "pending" ? (
                <>
                  <p>No pending sent requests.</p>
                  <p className="mt-2">
                    Accepted requests appear in the accepted state and their
                    conversations are in Inbox.
                  </p>
                  <div className="msg-row mt-3">
                    <Button
                      variant="outline"
                      onClick={() => setState("accepted")}
                    >
                      View accepted requests
                    </Button>
                    <Link
                      className="text-violet-200 underline"
                      href="/messages"
                    >
                      Go to Inbox →
                    </Link>
                  </div>
                </>
              ) : (
                <>No {state} requests here.</>
              )}
            </Status>
          )}
          {rows.map(r => (
            <RequestCard
              key={r.requestId}
              request={r}
              scope={scope}
              mailboxId={mailboxId}
              outgoing={folder === "sent"}
              hidden={folder === "hidden"}
              highlighted={r.requestId === target}
              refresh={() => void list.refetch()}
            />
          ))}
          {list.hasNextPage && (
            <Button
              variant="outline"
              disabled={list.isFetchingNextPage}
              onClick={() => void list.fetchNextPage()}
            >
              Load more requests
            </Button>
          )}
        </>
      )}
    </>
  );
}
function RequestCard({
  request: r,
  scope,
  mailboxId,
  outgoing,
  hidden,
  highlighted,
  refresh,
}: {
  request: Request;
  scope: CacheScope;
  mailboxId: number;
  outgoing: boolean;
  hidden: boolean;
  highlighted: boolean;
  refresh: () => void;
}) {
  const api = trpc.useUtils().client;
  const decide = useIntent(
    scope,
    "request.decide",
    (
      i: Omit<Inputs["requests"]["decide"], "idempotencyKey"> & {
        idempotencyKey: string;
      }
    ) => api.messaging.requests.decide.mutate(i),
    refresh
  );
  const cancel = useIntent(
    scope,
    "request.cancel",
    (i: Inputs["requests"]["cancel"]) =>
      api.messaging.requests.cancel.mutate(i),
    refresh
  );
  const report = useIntent(
    scope,
    "safety.report",
    (i: Inputs["safety"]["report"]) => api.messaging.safety.report.mutate(i)
  );
  const [reason, setReason] = useState<"spam" | "harassment" | "other">("spam");
  const action = (value: Inputs["requests"]["decide"]["action"]) => {
    if (
      (value === "block" || value === "decline") &&
      !window.confirm(
        `${value === "block" ? "Block this sender and close" : "Decline"} this request?`
      )
    )
      return;
    void decide.run({
      requestId: r.requestId,
      action: value,
      expectedVersion: r.version,
    });
  };
  let inquiry: Record<string, unknown> | null = null;
  try {
    const value =
      typeof r.inquiry === "string" ? JSON.parse(r.inquiry) : r.inquiry;
    if (value && typeof value === "object")
      inquiry = value as Record<string, unknown>;
  } catch {
    /* malformed historical metadata is not rendered */
  }
  return (
    <article
      className={`msg-card space-y-3${highlighted ? " ring-2 ring-violet-400" : ""}`}
      aria-label={highlighted ? "Request from your notification" : undefined}
    >
      <div className="msg-row justify-between">
        <h3 className="font-medium">
          {r.purpose === "booking" ? "Booking inquiry" : "Introduction"} · #
          {r.requestId}
        </h3>
        <span className="text-xs capitalize text-violet-200">{r.state}</span>
      </div>
      <p className="whitespace-pre-wrap break-words text-sm">{r.intro}</p>
      {inquiry && (
        <dl className="text-sm text-slate-300">
          {(
            [
              "eventDate",
              "location",
              "description",
              "budget",
              "currency",
            ] as const
          ).map(
            k =>
              typeof inquiry[k] === "string" && (
                <div key={k}>
                  <dt className="inline capitalize text-slate-400">{k}: </dt>
                  <dd className="inline whitespace-pre-wrap">
                    {String(inquiry[k])}
                  </dd>
                </div>
              )
          )}
        </dl>
      )}
      <p className="text-xs text-slate-500">
        {new Date(r.createdAt).toLocaleString()} · expires{" "}
        {new Date(r.expiresAt).toLocaleDateString()}
      </p>
      {!outgoing && r.reason && (
        <p className="text-xs text-amber-200">Hidden: {r.reason}</p>
      )}
      {r.state === "pending" && (
        <div className="msg-row">
          {outgoing ? (
            <Button
              variant="outline"
              disabled={cancel.busy}
              onClick={() => {
                if (window.confirm("Cancel this pending request?"))
                  void cancel.run({
                    requestId: r.requestId,
                    expectedVersion: r.version,
                    idempotencyKey: "",
                  });
              }}
            >
              Cancel request
            </Button>
          ) : (
            <>
              <Button disabled={decide.busy} onClick={() => action("accept")}>
                Accept conversation
              </Button>
              <Button
                variant="outline"
                disabled={decide.busy}
                onClick={() => action("decline")}
              >
                Decline
              </Button>
              <Button
                variant="outline"
                disabled={decide.busy}
                onClick={() => action(hidden ? "restore" : "hide")}
              >
                {hidden ? "Restore to Requests" : "Hide"}
              </Button>
              <Button
                variant="outline"
                disabled={decide.busy}
                onClick={() => action("block")}
              >
                Block sender
              </Button>
            </>
          )}
        </div>
      )}
      {r.threadId && (
        <Link className="text-sm text-violet-200 underline" href="/messages">
          Open accepted conversation in Inbox →
        </Link>
      )}
      {!outgoing && (
        <div className="msg-row">
          <label className="sr-only" htmlFor={`reason-${r.requestId}`}>
            Report reason
          </label>
          <select
            id={`reason-${r.requestId}`}
            value={reason}
            onChange={e => setReason(e.target.value as typeof reason)}
          >
            <option value="spam">Spam</option>
            <option value="harassment">Harassment</option>
            <option value="other">Other</option>
          </select>
          <Button
            variant="ghost"
            disabled={report.busy}
            onClick={() => {
              if (window.confirm("Report this request for review?"))
                void report.run({
                  mailboxId,
                  requestId: r.requestId,
                  reason,
                  idempotencyKey: "",
                });
            }}
          >
            Report request
          </Button>
        </div>
      )}
      <IntentFeedback intent={decide} onReview={refresh} />
      <IntentFeedback intent={cancel} onReview={refresh} />
      <IntentFeedback intent={report} />
    </article>
  );
}
