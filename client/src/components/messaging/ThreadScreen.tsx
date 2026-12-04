import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import {
  useIntent,
  useMessagingScope,
  useScopedQuery,
} from "@/hooks/messaging/useMessaging";
import { useThreadController } from "@/hooks/messaging/useThreadController";
import {
  errorText,
  type Side,
  type Message,
  type Inputs,
} from "@/lib/messaging/model";
import { BookingSync } from "./BookingSync";
import { IntentFeedback, Status } from "./MessagingShell";
import { PublicMessage } from "./PublicMessage";
import { TeamPanel } from "./TeamPanel";
import { ShareThread } from "./ShareThread";
import { MessagingTools } from "./MessagingTools";

export type ThreadController = ReturnType<typeof useThreadController>;
export function ThreadScreen({ side }: { side: Side }) {
  const api = trpc.useUtils().client,
    scope = useMessagingScope(side);
  const details = useScopedQuery(scope, "details", side, signal =>
    api.messaging.threads.get.query(side, { signal })
  );
  const settings = useScopedQuery(scope, "settings", null, signal =>
    api.messaging.settings.get.query(undefined, { signal })
  );
  const [panel, setPanel] = useState(false),
    [tab, setTab] = useState("details");
  const [wide, setWide] = useState(
    () => window.matchMedia("(min-width:1200px)").matches
  );
  useEffect(() => {
    const m = window.matchMedia("(min-width:1200px)"),
      change = () => setWide(m.matches);
    m.addEventListener("change", change);
    return () => m.removeEventListener("change", change);
  }, []);
  const team = details.data?.teamScope ?? null;
  const controller = useThreadController(side, team, panel && tab === "team");
  const [draft, setDraft] = useState(""),
    [sent, setSent] = useState(false);
  const [search, setSearch] = useState(""),
    [searchTerm, setSearchTerm] = useState(""),
    [searchCursor, setSearchCursor] = useState<number | undefined>();
  const searchResults = useScopedQuery(
    scope,
    "thread-search",
    { searchTerm, searchCursor },
    signal =>
      api.messaging.messages.search.query(
        { ...side, query: searchTerm, limit: 30, cursor: searchCursor },
        { signal }
      ),
    !!searchTerm && !!settings.data?.capabilities.professional
  );
  const publicSend = useIntent(
    scope,
    "message.send",
    async (i: Inputs["messages"]["send"]) => {
      const snapshot = await controller.ensureFresh();
      if (!snapshot?.capabilities.publicSend || controller.historyPending)
        throw new Error(
          "Sending is unavailable until permissions and history are current."
        );
      return api.messaging.messages.send.mutate(i);
    },
    () => {
      setDraft("");
      setSent(true);
      void controller.refreshTimeline();
    }
  );
  const map = new Map<number, Message>();
  controller.timeline.data?.pages.forEach(p =>
    p.items.forEach(m => map.set(m.id, m))
  );
  const messages = [...map.values()].sort((a, b) => a.publicSeq - b.publicSeq);
  const end = useRef<HTMLDivElement>(null),
    container = useRef<HTMLDivElement>(null),
    initial = useRef(false),
    [newMessages, setNewMessages] = useState(false),
    lastSeq = useRef(0);
  const last = messages.at(-1)?.publicSeq ?? 0;
  useEffect(() => {
    if (!last) return;
    const el = container.current;
    if (!initial.current) {
      end.current?.scrollIntoView({ block: "nearest" });
      initial.current = true;
    } else if (last > lastSeq.current && el) {
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 160)
        end.current?.scrollIntoView({ block: "nearest" });
      else setNewMessages(true);
    }
    lastSeq.current = last;
  }, [last]);
  const sidebar = (
    <div className="space-y-3">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList className="w-full">
          <TabsTrigger value="details" className="flex-1">
            Details
          </TabsTrigger>
          <TabsTrigger value="team" className="flex-1">
            Team
          </TabsTrigger>
        </TabsList>
        <TabsContent value="details">
          <div className="msg-card space-y-3">
            <h3 className="font-medium">Conversation details</h3>
            <p className="text-sm text-slate-300">
              {details.data?.counterpartDisplayName}
            </p>
            {details.data?.bookingId ? (
              <>
                <p className="text-sm">Booking #{details.data.bookingId}</p>
                <Link
                  className="inline-block text-violet-200 underline"
                  href={`/booking/${details.data.bookingId}`}
                >
                  View booking, rider & agreement
                </Link>
                <p className="text-xs text-slate-400">
                  Opens the existing separately authorized booking workflow.
                  Team inbox access does not grant signing, finance, or payment
                  permissions.
                </p>
              </>
            ) : (
              <p className="text-sm text-slate-400">No booking linked.</p>
            )}
            <p className="text-xs text-slate-400">
              Messages do not confirm a booking. Review the agreement and
              required payment steps.
            </p>
          </div>
          {!side.workspaceId &&
            settings.data?.capabilities.workspaceOwner &&
            details.data && (
              <ShareThread
                side={side}
                summary={details.data}
                historyPending={controller.historyPending}
                onShared={() => void details.refetch()}
              />
            )}
          <MessagingTools
            side={side}
            onInsert={text => {
              setDraft(current => (current ? `${current}\n${text}` : text));
              setSent(false);
            }}
            enabled={!!settings.data?.capabilities.professional}
          />
        </TabsContent>
        <TabsContent value="team">
          {team?.canReadNotes ? (
            <TeamPanel
              key={`${team.workspaceId}:${team.scopeId}`}
              side={side}
              team={team}
              controller={controller}
            />
          ) : (
            <Status>
              Team panel unavailable. Owners can explicitly share this
              conversation from Details; staff need a thread-specific grant.
            </Status>
          )}
        </TabsContent>
      </Tabs>
    </div>
  );
  return (
    <div
      className={`grid gap-4 ${panel && wide ? "xl:grid-cols-[minmax(0,1fr)_350px]" : ""}`}
    >
      <section className="min-w-0 space-y-3">
        <div className="msg-card">
          <div className="msg-row justify-between">
            <div>
              <Link className="text-sm text-violet-200" href="/messages">
                ← Inbox
              </Link>
              <h2 className="mt-2 text-xl font-semibold">
                {details.data?.counterpartDisplayName ?? "Conversation"}
              </h2>
            </div>
            <Button variant="outline" onClick={() => setPanel(v => !v)}>
              {panel ? "Close details" : "Details / Team"}
            </Button>
          </div>
          <p className="mt-2 text-xs text-slate-400" aria-live="polite">
            {controller.status}
          </p>
          {!controller.ready && (
            <div className="msg-row mt-3">
              <Button
                variant="outline"
                disabled={!controller.active}
                onClick={() => void controller.refresh()}
              >
                Refresh connection
              </Button>
              <p className="text-xs text-slate-400">
                Return to this tab while online to refresh permissions and
                message history.
              </p>
            </div>
          )}
        </div>
        {details.isError && (
          <Status action={() => void details.refetch()}>
            {errorText(details.error)}
          </Status>
        )}
        {controller.historyPending &&
          details.data?.bookingId &&
          !side.workspaceId && (
            <BookingSync
              bookingId={details.data.bookingId}
              onDone={() => {
                void controller.refreshTimeline();
                void controller.refresh();
              }}
            />
          )}
        <div className="msg-card">
          {settings.data?.capabilities.professional && (
            <form
              className="msg-row mb-3"
              onSubmit={e => {
                e.preventDefault();
                setSearchTerm(search.trim());
                setSearchCursor(undefined);
              }}
            >
              <label className="sr-only" htmlFor="thread-search">
                Search this conversation
              </label>
              <input
                id="thread-search"
                className="min-w-0 flex-1"
                value={search}
                maxLength={100}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search full message text in this thread"
              />
              <Button variant="outline" disabled={!search.trim()}>
                Search
              </Button>
              {searchTerm && (
                <Button
                  variant="ghost"
                  type="button"
                  onClick={() => {
                    setSearchTerm("");
                    setSearch("");
                    setSearchCursor(undefined);
                  }}
                >
                  Clear
                </Button>
              )}
            </form>
          )}
          {searchTerm ? (
            <div className="space-y-3">
              <p className="text-xs text-slate-400">
                Search results · this conversation only, excluding notes
              </p>
              {searchResults.isPending ? (
                <Status>Searching…</Status>
              ) : searchResults.isError ? (
                <Status action={() => void searchResults.refetch()}>
                  {errorText(searchResults.error)}
                </Status>
              ) : searchResults.data?.items.length ? (
                searchResults.data.items.map(m => (
                  <div key={m.id} className="msg-bubble">
                    <p>{m.body}</p>
                    <time className="text-xs text-slate-400">
                      {new Date(m.createdAt).toLocaleString()}
                    </time>
                  </div>
                ))
              ) : (
                <p>No matching messages.</p>
              )}
              {searchResults.data?.nextCursor && (
                <Button
                  variant="outline"
                  onClick={() =>
                    setSearchCursor(searchResults.data!.nextCursor!)
                  }
                >
                  More results
                </Button>
              )}
            </div>
          ) : (
            <div
              ref={container}
              className="msg-timeline space-y-4"
              aria-label="Public conversation"
            >
              {controller.timeline.hasNextPage && (
                <Button
                  variant="outline"
                  disabled={controller.timeline.isFetchingNextPage}
                  onClick={() => void controller.timeline.fetchNextPage()}
                >
                  Load older messages
                </Button>
              )}
              {controller.timeline.isPending ? (
                <Status>
                  {controller.active && controller.publicSnapshot
                    ? "Loading messages…"
                    : "Waiting to refresh permissions and message history. Return to this tab while online; then use Refresh connection if needed."}
                </Status>
              ) : controller.timeline.isError ? (
                <Status action={() => void controller.refresh()}>
                  {errorText(controller.timeline.error)}
                </Status>
              ) : messages.length ? (
                messages.map(m => (
                  <PublicMessage
                    key={m.id}
                    message={m}
                    side={side}
                    controller={controller}
                    mailboxId={settings.data?.mailboxId}
                  />
                ))
              ) : (
                <p className="p-8 text-center text-sm text-slate-400">
                  The conversation is ready. Write the first message.
                </p>
              )}
              <div ref={end} />
            </div>
          )}
          {newMessages && (
            <Button
              variant="outline"
              className="mt-3"
              onClick={() => {
                end.current?.scrollIntoView({ block: "nearest" });
                setNewMessages(false);
              }}
            >
              New messages · jump to latest
            </Button>
          )}
        </div>
        <form
          className="msg-card pb-[max(1rem,env(safe-area-inset-bottom))]"
          onSubmit={e => {
            e.preventDefault();
            setSent(false);
            if (draft.trim())
              void publicSend.run({
                ...side,
                text: draft.trim(),
                idempotencyKey: "",
              });
          }}
        >
          <label htmlFor="public-draft" className="font-semibold">
            Message to{" "}
            {details.data?.counterpartDisplayName ?? "the other participant"}
          </label>
          <Textarea
            id="public-draft"
            rows={3}
            value={draft}
            maxLength={10000}
            disabled={publicSend.busy}
            onChange={e => {
              setDraft(e.target.value);
              setSent(false);
            }}
            placeholder="Write a public conversation message…"
          />
          <div className="msg-row mt-3 justify-between">
            <p className="text-xs text-slate-400">
              {[...draft].length}/5000 · sent only when you choose Send
            </p>
            <Button
              disabled={
                publicSend.busy ||
                !draft.trim() ||
                [...draft].length > 5000 ||
                !controller.ready ||
                controller.historyPending ||
                !controller.publicSnapshot?.capabilities.publicSend
              }
            >
              Send message
            </Button>
          </div>
          {(!controller.ready || controller.historyPending) && (
            <p className="mt-2 text-xs text-amber-200">
              Reconnect and finish history sync before sending. No offline queue
              is stored.
            </p>
          )}
          {sent && (
            <p className="mt-2 text-sm text-emerald-200" role="status">
              Message sent.
            </p>
          )}
          <IntentFeedback
            intent={publicSend}
            onReview={() => void controller.refresh()}
          />
        </form>
      </section>
      {panel &&
        (wide ? (
          <aside aria-label="Conversation details and team" className="min-w-0">
            {sidebar}
          </aside>
        ) : (
          <Sheet open={panel} onOpenChange={setPanel}>
            <SheetContent className="messaging-shell dark w-full overflow-y-auto bg-[#141524] p-4 text-slate-100 sm:max-w-lg">
              <SheetHeader className="px-0">
                <SheetTitle>Conversation details and team</SheetTitle>
                <SheetDescription>
                  Team notes stay separate from public messages.
                </SheetDescription>
              </SheetHeader>
              {sidebar}
            </SheetContent>
          </Sheet>
        ))}
    </div>
  );
}
