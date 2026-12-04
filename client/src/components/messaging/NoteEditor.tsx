import { useEffect, useState } from "react";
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
import { useIntent } from "@/hooks/messaging/useMessaging";
import type { Inputs, Note, TeamScope } from "@/lib/messaging/model";
import type { ThreadController } from "./ThreadScreen";
import { IntentFeedback } from "./MessagingShell";

export type NoteEditState = {
  note: Note;
  mode: "edit" | "delete";
  body: string;
  reason: string;
};
export function NoteEditor({
  value,
  setValue,
  team,
  controller: c,
}: {
  value: NoteEditState | null;
  setValue: (value: NoteEditState | null) => void;
  team: TeamScope;
  controller: ThreadController;
}) {
  const api = trpc.useUtils().client;
  const [, tick] = useState(0);
  const edit = useIntent(
    c.privateScope,
    "note.edit",
    async (i: Inputs["notes"]["edit"]) => {
      const s = await c.ensureFresh(true);
      if (!s?.capabilities.notesCreate) throw new Error("Notes are read-only.");
      return api.messaging.notes.edit.mutate(i);
    },
    note => {
      c.mergeNote(note);
      setValue(null);
    }
  );
  const remove = useIntent(
    c.privateScope,
    "note.delete",
    async (i: Inputs["notes"]["delete"]) => {
      const s = await c.ensureFresh(true);
      if (!s?.capabilities.notesCreate) throw new Error("Notes are read-only.");
      return api.messaging.notes.delete.mutate(i);
    },
    note => {
      c.mergeNote(note);
      setValue(null);
    }
  );
  useEffect(() => {
    if (!value) return;
    const timer = setInterval(() => tick(n => n + 1), 1000);
    return () => clearInterval(timer);
  }, [!!value]);
  if (!value) return null;
  const n = value.note,
    current = c.teamSnapshot?.notes.items.find(row => row.id === n.id);
  const editable =
    !!n.canEditUntil &&
    c.serverTime() < n.canEditUntil &&
    c.ready &&
    !current?.deletedAt;
  const review = async () => {
    await c.refresh();
  };
  const reload = () => {
    if (!current) return;
    setValue({ ...value, note: current });
    edit.review();
    remove.review();
  };
  // The state owner remains mounted across stale snapshots. Nothing private is
  // rendered in the dialog while authorization is not fresh/connected.
  if (!c.ready || !c.teamSnapshot) return null;
  return (
    <Dialog
      open
      onOpenChange={open => {
        if (!open && !edit.busy && !remove.busy) setValue(null);
      }}
    >
      <DialogContent className="messaging-shell dark max-h-[90dvh] overflow-y-auto bg-[#171829] text-slate-100">
        <DialogHeader>
          <DialogTitle>
            {value.mode === "edit"
              ? "Edit internal note"
              : "Remove internal note"}
          </DialogTitle>
          <DialogDescription>
            Only your team can see this. Author edits expire 15 minutes after
            creation; removal requires a reason and preserves a tombstone.
          </DialogDescription>
        </DialogHeader>
        {current && current.version !== n.version && (
          <div className="rounded-lg border border-amber-500/30 p-3 text-sm">
            <p>The saved note changed. Your draft has not overwritten it.</p>
            <Button variant="outline" onClick={reload}>
              Use latest version, keep my draft for review
            </Button>
          </div>
        )}
        {current?.deletedAt ? (
          <p>This note was removed. Its text cannot be restored by editing.</p>
        ) : value.mode === "edit" ? (
          <>
            <label htmlFor="note-edit-body">Revised internal note</label>
            <Textarea
              id="note-edit-body"
              rows={5}
              value={value.body}
              maxLength={10000}
              disabled={edit.phase === "pending" || edit.phase === "unknown"}
              onChange={e => setValue({ ...value, body: e.target.value })}
            />
            <p className="text-xs">
              Edit deadline:{" "}
              {n.canEditUntil
                ? new Date(n.canEditUntil).toLocaleTimeString()
                : "expired"}
            </p>
            <Button
              disabled={
                !editable ||
                !value.body.trim() ||
                [...value.body].length > 5000 ||
                edit.busy ||
                (!!current && current.version !== n.version)
              }
              onClick={() =>
                void edit.run({
                  workspaceId: team.workspaceId,
                  scopeId: team.scopeId,
                  noteId: n.id,
                  body: value.body.trim(),
                  expectedVersion: n.version,
                  idempotencyKey: "",
                })
              }
            >
              Save internal note
            </Button>
            <IntentFeedback intent={edit} onReview={() => void review()} />
          </>
        ) : (
          <>
            <label htmlFor="note-delete-reason">Reason for removal</label>
            <input
              id="note-delete-reason"
              value={value.reason}
              maxLength={100}
              disabled={remove.busy}
              onChange={e => setValue({ ...value, reason: e.target.value })}
            />
            <Button
              variant="destructive"
              disabled={
                !value.reason.trim() ||
                remove.busy ||
                !n.canDelete ||
                (!!current && current.version !== n.version)
              }
              onClick={() =>
                void remove.run({
                  workspaceId: team.workspaceId,
                  scopeId: team.scopeId,
                  noteId: n.id,
                  reason: value.reason.trim(),
                  expectedVersion: n.version,
                  idempotencyKey: "",
                })
              }
            >
              Confirm removal
            </Button>
            <IntentFeedback intent={remove} onReview={() => void review()} />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
