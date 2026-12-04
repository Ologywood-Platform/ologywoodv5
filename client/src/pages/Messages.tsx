import { useEffect, useState } from "react";
import { Link, useSearch } from "wouter";
import { useInfiniteQuery } from "@tanstack/react-query";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { MessagingShell, Status } from "@/components/messaging/MessagingShell";
import { BookingSync } from "@/components/messaging/BookingSync";
import { RequestList } from "@/components/messaging/RequestList";
import {
  useMessagingScope,
  useScopedQuery,
} from "@/hooks/messaging/useMessaging";
import { scopeKey, sessionCurrent } from "@/lib/messaging/privacy";
import { errorText, threadUrl } from "@/lib/messaging/model";
import { Inbox, MessageSquarePlus, Users, Shield } from "lucide-react";

type InboxFolder = "inbox" | "requests" | "hidden" | "sent";
export function parseInboxDestination(search: string): {
  folder: InboxFolder;
  requestId?: number;
} | null {
  const params = new URLSearchParams(search);
  const folder = params.get("folder");
  if (!folder || !["inbox", "requests", "hidden", "sent"].includes(folder))
    return null;
  const rawId = params.get("requestId");
  const id = rawId && /^[1-9]\d*$/.test(rawId) ? Number(rawId) : NaN;
  return {
    folder: folder as InboxFolder,
    ...(folder === "requests" && Number.isSafeInteger(id)
      ? { requestId: id }
      : {}),
  };
}

export default function Messages() {
  return (
    <MessagingShell>
      <InboxContent />
    </MessagingShell>
  );
}
function InboxContent() {
  const api = trpc.useUtils().client;
  const search = useSearch();
  const destination = parseInboxDestination(search);
  const [workspaceId, setWorkspaceId] = useState<number | undefined>();
  const scope = useMessagingScope({ workspaceId });
  const settings = useScopedQuery(scope, "settings", null, signal =>
    api.messaging.settings.get.query(undefined, { signal })
  );
  const workspaces = useScopedQuery(scope, "workspaces", null, signal =>
    api.messaging.workspace.list.query(undefined, { signal })
  );
  const [tab, setTab] = useState<InboxFolder>(destination?.folder ?? "inbox");
  const [filter, setFilter] = useState("");
  useEffect(() => {
    const next = parseInboxDestination(search);
    // Query-only notification navigation must also work on an already-open inbox.
    // URL identifiers never select another mailbox or broaden authorization.
    if (next || !search) {
      setWorkspaceId(undefined);
      setTab(next?.folder ?? "inbox");
      setFilter("");
    }
  }, [search]);
  const threads = useInfiniteQuery({
    queryKey: [...scopeKey(scope), "inbox"],
    initialPageParam: undefined as number | undefined,
    enabled: !!scope.viewerId && !!settings.data,
    queryFn: async ({ pageParam, signal }) => {
      const result = await api.messaging.threads.list.query(
        {
          ...(workspaceId
            ? { workspaceId }
            : { mailboxId: settings.data!.mailboxId }),
          limit: 30,
          cursor: pageParam,
        },
        { signal }
      );
      if (!sessionCurrent(scope) || signal.aborted)
        throw new Error("Context changed");
      return result;
    },
    getNextPageParam: p => p.nextCursor ?? undefined,
    retry: false,
    gcTime: 0,
  });
  const [synced, setSynced] = useState(false);
  if (settings.isError)
    return (
      <Status action={() => void settings.refetch()}>
        {errorText(settings.error)}
      </Status>
    );
  if (!settings.data) return <Status>Opening your inbox…</Status>;
  const selected = workspaces.data?.items.find(
    w => w.workspaceId === workspaceId
  );
  const rows = threads.data?.pages.flatMap(p => p.items) ?? [];
  return (
    <div className="msg-grid">
      <aside className="msg-card space-y-5">
        <label>
          Active inbox
          <select
            aria-label="Active inbox"
            className="mt-2 w-full"
            value={workspaceId ?? "personal"}
            onChange={e => {
              setWorkspaceId(
                e.target.value === "personal"
                  ? undefined
                  : Number(e.target.value)
              );
              setTab("inbox");
              setFilter("");
            }}
          >
            <option value="personal">Personal inbox</option>
            {workspaces.data?.items.map(w => (
              <option key={w.workspaceId} value={w.workspaceId}>
                {w.name} · {w.role}
              </option>
            ))}
          </select>
        </label>
        <p className="text-xs text-slate-400">
          {selected
            ? "Only conversations explicitly shared with this workspace appear here."
            : "Your private conversations. Creating a workspace does not share them."}
        </p>
        <nav className="space-y-2" aria-label="Inbox folders">
          {(["inbox", "requests", "hidden", "sent"] as const).map(t => (
            <Button
              key={t}
              variant={tab === t ? "default" : "ghost"}
              className="w-full justify-start capitalize"
              disabled={!!workspaceId && t !== "inbox"}
              onClick={() => setTab(t)}
            >
              {t === "inbox" ? (
                <Inbox />
              ) : t === "hidden" ? (
                <Shield />
              ) : (
                <MessageSquarePlus />
              )}
              {t === "sent" ? "Sent requests" : t}
            </Button>
          ))}
        </nav>
        <div className="space-y-3 border-t border-white/10 pt-4 text-sm">
          <Link className="block text-violet-200" href="/messages/new">
            + New message request
          </Link>
          <Link className="block text-violet-200" href="/messages/team">
            <Users className="mr-2 inline h-4 w-4" />
            Team setup
          </Link>
          <Link className="block text-violet-200" href="/messages/settings">
            Saved replies, labels & reminders
          </Link>
          <Link
            className="block text-slate-400"
            href="/help?article=messaging-inbox"
          >
            Messaging guide
          </Link>
        </div>
      </aside>
      <section className="min-w-0 space-y-3">
        {!workspaceId && !synced && (
          <BookingSync
            onDone={() => {
              setSynced(true);
              void threads.refetch();
            }}
          />
        )}
        {tab === "inbox" ? (
          <>
            <div className="msg-card">
              <div className="msg-row justify-between">
                <h2 className="text-lg font-semibold">
                  {selected?.name ?? "Your inbox"}
                </h2>
                <Button
                  variant="outline"
                  onClick={() => void threads.refetch()}
                >
                  Refresh
                </Button>
              </div>
              <label>
                Filter loaded conversations
                <input
                  className="mt-2 w-full"
                  value={filter}
                  onChange={e => setFilter(e.target.value)}
                  placeholder="Name or visible message preview"
                />
              </label>
              <p className="text-xs text-slate-400">
                Newest thread first. Full-body search is available inside a
                selected conversation with Professional access.
              </p>
            </div>
            {threads.isPending ? (
              <Status>Loading conversations…</Status>
            ) : threads.isError ? (
              <Status action={() => void threads.refetch()}>
                {errorText(threads.error)}
              </Status>
            ) : (
              <div className="overflow-hidden rounded-2xl border border-white/10 bg-[#141524]">
                {rows
                  .filter(t =>
                    `${t.counterpartDisplayName} ${t.lastMessage?.body ?? ""}`
                      .toLowerCase()
                      .includes(filter.toLowerCase())
                  )
                  .map(t => (
                    <Link
                      key={`${t.threadId}:${t.sideId}`}
                      href={threadUrl({
                        threadId: t.threadId,
                        sideId: t.sideId,
                        workspaceId,
                      })}
                      className="flex items-start gap-3 border-b border-white/10 p-4 transition-colors hover:bg-violet-400/10"
                    >
                      <span
                        aria-hidden="true"
                        className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-violet-400/20 text-violet-200"
                      >
                        {t.counterpartDisplayName.slice(0, 2).toUpperCase()}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="msg-row justify-between">
                          <h3 className="font-medium">
                            {t.counterpartDisplayName}
                          </h3>
                          {t.unreadCount > 0 && (
                            <span className="rounded-full bg-violet-500 px-2 py-1 text-xs">
                              {t.unreadCount} unread
                            </span>
                          )}
                        </div>
                        <p className="truncate text-sm text-slate-300">
                          {t.lastMessage?.body ?? "Start the conversation"}
                        </p>
                        <p className="mt-1 text-xs text-slate-500">
                          {t.bookingId
                            ? `Booking #${t.bookingId}`
                            : "Conversation"}
                          {t.lastPublicAt
                            ? ` · ${new Date(t.lastPublicAt).toLocaleString()}`
                            : ""}
                        </p>
                      </div>
                    </Link>
                  ))}
                {!rows.length && (
                  <div className="p-8">
                    <h3 className="mb-2 font-medium">
                      A clearer next step starts here
                    </h3>
                    <p className="text-sm text-slate-400">
                      {workspaceId
                        ? "The owner must explicitly share a thread and grant you access."
                        : "Accepted conversations and authorized booking history appear here. New people arrive in Requests."}
                    </p>
                    <Link
                      className="mt-3 inline-block text-violet-200"
                      href="/messages/new"
                    >
                      Create a message request →
                    </Link>
                  </div>
                )}
              </div>
            )}
            {threads.hasNextPage && (
              <Button
                variant="outline"
                disabled={threads.isFetchingNextPage}
                onClick={() => void threads.fetchNextPage()}
              >
                Load more conversations
              </Button>
            )}
          </>
        ) : (
          <RequestList
            key={`${scope.epoch}:${tab}:${search}`}
            scope={scope}
            mailboxId={settings.data.mailboxId}
            folder={tab}
            targetRequestId={
              !workspaceId && tab === "requests"
                ? destination?.requestId
                : undefined
            }
          />
        )}
      </section>
    </div>
  );
}
