import { useState } from "react";
import { Link } from "wouter";
import { trpc } from "@/lib/trpc";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from "@/components/ui/dialog";
import {
  useIntent,
  useMessagingScope,
  useScopedQuery,
} from "@/hooks/messaging/useMessaging";
import {
  type Inputs,
  type Outputs,
  type Side,
  errorText,
} from "@/lib/messaging/model";
import { IntentFeedback, Status } from "./MessagingShell";

type Tool = Outputs["tools"]["list"]["items"][number];
type Kind = Inputs["tools"]["list"]["kind"];
export function MessagingTools({
  side,
  onInsert,
  enabled,
}: {
  side?: Side;
  onInsert?: (body: string) => void;
  enabled: boolean;
}) {
  const [open, setOpen] = useState(false),
    [kind, setKind] = useState<Kind>("saved_reply");
  const api = trpc.useUtils().client,
    scope = useMessagingScope(side);
  const quick = useScopedQuery(
    scope,
    "quick-replies",
    null,
    signal =>
      api.messaging.tools.list.query(
        { kind: "saved_reply", limit: 100 },
        { signal }
      ),
    enabled && !!onInsert
  );
  return (
    <section className="msg-card">
      <h3 className="font-medium">Organization tools</h3>
      <p className="my-2 text-xs text-slate-400">
        Saved replies insert a draft, never send. Follow-ups are persisted
        in-app due items, not scheduled email or push.
      </p>
      {enabled ? (
        <>
          <div className="msg-row">
            {onInsert && (
              <select
                aria-label="Insert a saved reply into public message draft"
                value="choose"
                onChange={e => {
                  const row = quick.data?.items.find(
                    t => t.id === Number(e.target.value)
                  );
                  if (row?.body) onInsert(row.body);
                }}
              >
                <option value="choose">Insert saved reply…</option>
                {quick.data?.items.map(t => (
                  <option key={t.id} value={t.id}>
                    {t.title}
                  </option>
                ))}
              </select>
            )}
            <Button variant="outline" onClick={() => setOpen(true)}>
              Manage tools
            </Button>
          </div>
          <Dialog open={open} onOpenChange={setOpen}>
            <DialogContent className="messaging-shell dark max-h-[90dvh] max-w-3xl overflow-y-auto bg-[#141524] text-slate-100">
              <DialogHeader>
                <DialogTitle>Messaging tools</DialogTitle>
                <DialogDescription>
                  Personal tools require your own Professional access. A team
                  seat does not include unrelated premium tools.
                </DialogDescription>
              </DialogHeader>
              <div className="msg-row">
                {(["saved_reply", "label", "reminder"] as const).map(k => (
                  <Button
                    variant={kind === k ? "default" : "outline"}
                    key={k}
                    onClick={() => setKind(k)}
                  >
                    {k === "saved_reply"
                      ? "Saved replies"
                      : k === "label"
                        ? "Labels"
                        : "In-app follow-ups"}
                  </Button>
                ))}
              </div>
              <ToolManager
                key={kind}
                kind={kind}
                side={side}
                onInsert={onInsert}
                onChanged={() => void quick.refetch()}
              />
            </DialogContent>
          </Dialog>
        </>
      ) : (
        <p className="text-sm text-slate-300">
          Professional adds organization tools. Your existing conversations
          remain available.{" "}
          <Link className="text-violet-200 underline" href="/pricing">
            Review plans
          </Link>
        </p>
      )}
    </section>
  );
}
function ToolManager({
  kind,
  side,
  onInsert,
  onChanged,
}: {
  kind: Kind;
  side?: Side;
  onInsert?: (body: string) => void;
  onChanged: () => void;
}) {
  const api = trpc.useUtils().client,
    scope = useMessagingScope(side);
  const [cursor, setCursor] = useState<number | undefined>(),
    [editing, setEditing] = useState<Tool | null>(null),
    [title, setTitle] = useState(""),
    [body, setBody] = useState(""),
    [due, setDue] = useState(""),
    [done, setDone] = useState(false);
  const list = useScopedQuery(scope, "tools", { kind, cursor }, signal =>
    api.messaging.tools.list.query({ kind, cursor, limit: 30 }, { signal })
  );
  const clear = () => {
    setEditing(null);
    setTitle("");
    setBody("");
    setDue("");
    setDone(false);
  };
  const save = useIntent(
    scope,
    "tool.save",
    (i: Inputs["tools"]["save"]) => api.messaging.tools.save.mutate(i),
    () => {
      clear();
      void list.refetch();
      onChanged();
    }
  );
  const remove = useIntent(
    scope,
    "tool.delete",
    (i: Inputs["tools"]["delete"]) => api.messaging.tools.delete.mutate(i),
    () => {
      void list.refetch();
      onChanged();
    }
  );
  const rows =
    list.data?.items.filter(
      t => kind === "saved_reply" || !side || t.sideId === side.sideId
    ) ?? [];
  const canCreate = kind === "saved_reply" || (!!side && !side.workspaceId);
  const canEditItem = (t: Tool) =>
    kind === "saved_reply" ||
    (!!side && !side.workspaceId && t.sideId === side.sideId);
  return (
    <div className="space-y-4">
      {list.isPending ? (
        <Status>Loading tools…</Status>
      ) : list.isError ? (
        <Status action={() => void list.refetch()}>
          {errorText(list.error)}
        </Status>
      ) : (
        rows.map(t => (
          <article key={t.id} className="rounded-lg border border-white/10 p-3">
            <div className="msg-row justify-between">
              <strong className="text-sm">{t.title}</strong>
              {t.done && <span className="text-xs text-emerald-200">Done</span>}
            </div>
            {t.body && (
              <p className="my-2 whitespace-pre-wrap text-sm text-slate-300">
                {t.body}
              </p>
            )}
            {t.dueAt && (
              <p className="text-xs text-amber-200">
                {t.dueAt <= Date.now() && !t.done ? "Due now · " : ""}
                {new Date(t.dueAt).toLocaleString()}
              </p>
            )}
            <div className="msg-row mt-2">
              {t.sideId && !side && (
                <span className="text-xs text-slate-400">
                  Edit labels and follow-ups from the original thread’s Details
                  panel; deletion is available here.
                </span>
              )}
              {kind === "saved_reply" && onInsert && (
                <Button
                  variant="outline"
                  onClick={() => {
                    if (t.body) onInsert(t.body);
                  }}
                >
                  Insert into public draft
                </Button>
              )}
              <Button
                variant="ghost"
                disabled={save.busy || !canEditItem(t)}
                onClick={() => {
                  setEditing(t);
                  setTitle(t.title);
                  setBody(t.body ?? "");
                  setDone(t.done);
                  setDue(
                    t.dueAt
                      ? new Date(
                          t.dueAt - new Date().getTimezoneOffset() * 60000
                        )
                          .toISOString()
                          .slice(0, 16)
                      : ""
                  );
                }}
              >
                Edit
              </Button>
              <Button
                variant="ghost"
                disabled={remove.busy}
                onClick={() => {
                  if (window.confirm(`Delete “${t.title}”?`))
                    void remove.run({
                      id: t.id,
                      expectedVersion: t.version,
                      idempotencyKey: "",
                    });
                }}
              >
                Delete
              </Button>
            </div>
          </article>
        ))
      )}
      {!list.isPending && !rows.length && (
        <p className="text-sm text-slate-400">
          No{" "}
          {kind === "saved_reply"
            ? "saved replies"
            : kind === "label"
              ? "labels"
              : "follow-ups"}{" "}
          on this page.
        </p>
      )}
      {list.data?.nextCursor && (
        <Button
          variant="outline"
          onClick={() => setCursor(list.data!.nextCursor!)}
        >
          Next page
        </Button>
      )}
      {cursor && (
        <Button variant="ghost" onClick={() => setCursor(undefined)}>
          First page
        </Button>
      )}
      {(canCreate || editing) && (
        <form
          className="space-y-3 border-t border-white/10 pt-4"
          onSubmit={e => {
            e.preventDefault();
            void save.run({
              kind,
              ...(editing ? { id: editing.id } : {}),
              ...(side && kind !== "saved_reply"
                ? { threadId: side.threadId, sideId: side.sideId }
                : {}),
              title: title.trim(),
              ...(body.trim() ? { body: body.trim() } : {}),
              ...(kind === "reminder"
                ? { dueAt: new Date(due).getTime() }
                : {}),
              done,
              expectedVersion: editing?.version ?? 0,
              idempotencyKey: "",
            });
          }}
        >
          <h4 className="font-medium">
            {editing ? "Edit item" : "Create item"}
          </h4>
          <label>
            Title
            <input
              className="mt-1 w-full"
              maxLength={100}
              value={title}
              disabled={save.busy}
              onChange={e => setTitle(e.target.value)}
            />
          </label>
          <label>
            {kind === "saved_reply" ? "Reply text" : "Optional details"}
            <Textarea
              rows={4}
              value={body}
              maxLength={10000}
              disabled={save.busy}
              onChange={e => setBody(e.target.value)}
            />
          </label>
          {kind === "reminder" && (
            <>
              <label>
                Follow up at (your local time)
                <input
                  type="datetime-local"
                  className="mt-1 w-full"
                  value={due}
                  onChange={e => setDue(e.target.value)}
                />
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={done}
                  onChange={e => setDone(e.target.checked)}
                />
                Completed
              </label>
              <p className="text-xs text-slate-400">
                Choose a future time for an unfinished follow-up, or mark it
                completed. This item appears in-app; there is no background
                email or push delivery.
              </p>
            </>
          )}
          <div className="msg-row">
            <Button
              disabled={
                save.busy ||
                !title.trim() ||
                [...body].length > 5000 ||
                (kind === "saved_reply" && !body.trim()) ||
                (kind === "reminder" &&
                  !done &&
                  (!due || new Date(due).getTime() <= Date.now()))
              }
            >
              {editing ? "Save changes" : "Create item"}
            </Button>
            {editing && (
              <Button type="button" variant="ghost" onClick={clear}>
                Cancel edit
              </Button>
            )}
          </div>
          <IntentFeedback intent={save} onReview={() => void list.refetch()} />
        </form>
      )}
      {!canCreate && !editing && (
        <p className="text-xs text-slate-400">
          Open one of your personally owned conversations to create a label or
          follow-up.
        </p>
      )}
      <IntentFeedback intent={remove} onReview={() => void list.refetch()} />
    </div>
  );
}
