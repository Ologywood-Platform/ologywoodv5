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
import { useIntent, useVisibleRead } from "@/hooks/messaging/useMessaging";
import { sessionCurrent } from "@/lib/messaging/privacy";
import {
  type Inputs,
  type Side,
  type TeamScope,
  type Note,
  visibleAssignment,
  type AssignmentOverlay,
} from "@/lib/messaging/model";
import { NoteEditor, type NoteEditState } from "./NoteEditor";
import { IntentFeedback, Status } from "./MessagingShell";
import type { ThreadController } from "./ThreadScreen";

export function TeamPanel({
  side,
  team,
  controller: c,
}: {
  side: Side;
  team: TeamScope;
  controller: ThreadController;
}) {
  const api = trpc.useUtils().client,
    scope = c.privateScope;
  const [draft, setDraft] = useState(""),
    [overlay, setOverlay] = useState<AssignmentOverlay>();
  const [editing, setEditing] = useState<NoteEditState | null>(null);
  const assignment = c.teamSnapshot?.assignment;
  const noteCreate = useIntent(
    scope,
    "note.create",
    async (i: Inputs["notes"]["create"]) => {
      const s = await c.ensureFresh(true);
      if (!s?.capabilities.notesCreate)
        throw new Error("Internal notes are read-only.");
      return api.messaging.notes.create.mutate(i);
    },
    note => {
      c.mergeNote(note);
      setDraft("");
    }
  );
  const assign = useIntent(
    scope,
    "assignment.set",
    async (i: Inputs["assignments"]["set"]) => {
      const s = await c.ensureFresh(true);
      if (!s?.capabilities.assignmentWrite)
        throw new Error("Assignment unavailable.");
      setOverlay({
        mutationId: i.idempotencyKey,
        expectedVersion: i.expectedVersion,
        assignee: i.assigneeMemberId,
      });
      return api.messaging.assignments.set.mutate(i);
    },
    () => {
      setOverlay(undefined);
      void c.refresh();
    }
  );
  useEffect(() => {
    if (
      assign.phase === "conflict" ||
      assign.phase === "error" ||
      (assignment && overlay && assignment.version > overlay.expectedVersion)
    )
      setOverlay(undefined);
  }, [assign.phase, assignment?.version, overlay]);
  const snapshot = c.teamSnapshot;
  return (
    <>
      <NoteEditor
        value={editing}
        setValue={setEditing}
        team={team}
        controller={c}
      />
      {!c.ready || !snapshot ? (
        <Status action={() => void c.refresh()}>
          Team content is hidden until a new authorized snapshot is available.{" "}
          {c.status}
        </Status>
      ) : (
        <div className="msg-team space-y-4">
          <header>
            <h3 className="font-semibold">{snapshot.workspaceName}</h3>
            <p className="mt-1 text-sm font-medium text-violet-200">
              Only your team can see this
            </p>
            <p className="mt-1 text-xs text-slate-400">
              Your side of this conversation. Internal notes are never sent to
              the other participant or their team.
            </p>
          </header>
          {snapshot.capabilities.assignmentRead && assignment && (
            <section className="space-y-2 border-y border-white/10 py-3">
              <label htmlFor="assignment">Assigned teammate</label>
              <select
                id="assignment"
                className="w-full"
                value={visibleAssignment(assignment, overlay) ?? "none"}
                disabled={
                  !snapshot.capabilities.assignmentWrite ||
                  assign.busy ||
                  !c.ready
                }
                onChange={e =>
                  void assign.run({
                    workspaceId: team.workspaceId,
                    scopeId: team.scopeId,
                    assigneeMemberId:
                      e.target.value === "none" ? null : Number(e.target.value),
                    expectedVersion: assignment.version,
                    idempotencyKey: "",
                  })
                }
              >
                <option value="none">Unassigned</option>
                {assignment.candidates.map(m => (
                  <option key={m.memberId} value={m.memberId}>
                    {m.displayName} · {m.role}
                  </option>
                ))}
              </select>
              <p className="text-xs text-slate-400">
                Only server-authorized candidates are shown. Assignment does not
                grant access.
              </p>
              <IntentFeedback
                intent={assign}
                onReview={() => void c.refresh()}
              />
            </section>
          )}
          <section aria-label="Internal notes" className="space-y-3">
            <h4 className="font-medium">Internal notes</h4>
            {snapshot.notes.items.length ? (
              [...snapshot.notes.items]
                .sort((a, b) => a.noteSeq - b.noteSeq)
                .map(note => (
                  <InternalNote
                    key={note.id}
                    note={note}
                    team={team}
                    controller={c}
                    onEdit={mode =>
                      setEditing({
                        note,
                        mode,
                        body: note.body ?? "",
                        reason: "",
                      })
                    }
                  />
                ))
            ) : (
              <p className="text-sm text-slate-400">No internal notes yet.</p>
            )}
            {snapshot.notes.nextCursor && (
              <Button variant="outline" onClick={() => void c.loadNotes()}>
                Load older notes
              </Button>
            )}
          </section>
          <form
            className="rounded-xl border border-violet-400/30 bg-violet-950/40 p-3"
            onSubmit={e => {
              e.preventDefault();
              void noteCreate.run({
                workspaceId: team.workspaceId,
                scopeId: team.scopeId,
                body: draft.trim(),
                idempotencyKey: "",
              });
            }}
          >
            <label className="font-semibold" htmlFor="internal-note-draft">
              Internal note · only your team
            </label>
            <Textarea
              id="internal-note-draft"
              rows={4}
              value={draft}
              maxLength={10000}
              onChange={e => setDraft(e.target.value)}
              disabled={!snapshot.capabilities.notesCreate || noteCreate.busy}
              placeholder="Private team context, not a reply…"
            />
            <p className="my-2 text-xs text-slate-400">
              Avoid payment credentials and sensitive personal information.
              Drafts are memory-only and discarded when you leave this thread.
            </p>
            <Button
              disabled={
                !snapshot.capabilities.notesCreate ||
                !draft.trim() ||
                [...draft].length > 5000 ||
                noteCreate.busy ||
                !c.ready
              }
            >
              Add internal note
            </Button>
            {!snapshot.capabilities.notesCreate && (
              <p className="mt-2 text-xs text-amber-200">
                Existing notes are read-only.
              </p>
            )}
            <IntentFeedback
              intent={noteCreate}
              onReview={() => void c.refresh()}
            />
          </form>
        </div>
      )}
    </>
  );
}
function InternalNote({
  note: n,
  team,
  controller: c,
  onEdit,
}: {
  note: Note;
  team: TeamScope;
  controller: ThreadController;
  onEdit: (mode: "edit" | "delete") => void;
}) {
  const ref = useVisibleRead(
    n.noteSeq,
    async through => {
      c.markNoteVisible(through);
    },
    c.ready
  );
  const editable =
    !!n.canEditUntil && c.serverTime() < n.canEditUntil && c.ready;
  return (
    <div
      ref={ref}
      className="rounded-lg border border-white/10 bg-[#121321] p-3"
    >
      <p className="text-xs text-violet-200">
        {n.authorUserId === c.scope.viewerId ? "You" : "Teammate"} ·{" "}
        {new Date(n.createdAt).toLocaleString()}
        {n.editedAt ? " · edited" : ""}
      </p>
      <p className="mt-2 whitespace-pre-wrap break-words text-sm">
        {n.deletedAt ? "Internal note removed (tombstone)" : n.body}
      </p>
      {!n.deletedAt && (
        <div className="msg-row mt-2">
          {n.canEditUntil && (
            <Button
              variant="ghost"
              disabled={!editable}
              onClick={() => onEdit("edit")}
            >
              Edit note
            </Button>
          )}
          {n.canDelete && (
            <Button variant="ghost" onClick={() => onEdit("delete")}>
              Remove note
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
