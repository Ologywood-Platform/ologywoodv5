import { scopeAccess } from "./auth";
import { plainBody } from "./policy";
import {
  audit,
  fail,
  found,
  one,
  page,
  privateEvent,
  replay,
  saveOperation,
  type Sql,
} from "./store";
export type Note = {
  id: number;
  scopeId: number;
  authorUserId: number;
  noteSeq: number;
  body: string;
  version: number;
  createdAt: number;
  editedAt: number | null;
  deletedAt: number | null;
};
export type NoteInput = { workspaceId: number; scopeId: number };
export function mayEdit(
  author: number,
  viewer: number,
  createdAt: number,
  now: number,
  deletedAt: number | null
) {
  return author === viewer && !deletedAt && now < createdAt + 15 * 60000;
}
export function noteDTO(
  n: Note,
  userId: number,
  now: number,
  enterprise: boolean,
  manager: boolean
) {
  return {
    id: n.id,
    scopeId: n.scopeId,
    noteSeq: n.noteSeq,
    authorUserId: n.authorUserId,
    body: n.deletedAt ? null : n.body,
    version: n.version,
    createdAt: Number(n.createdAt),
    editedAt: n.editedAt ? Number(n.editedAt) : null,
    deletedAt: n.deletedAt ? Number(n.deletedAt) : null,
    canEditUntil:
      enterprise &&
      mayEdit(n.authorUserId, userId, Number(n.createdAt), now, n.deletedAt)
        ? Number(n.createdAt) + 15 * 60000
        : null,
    canDelete: enterprise && manager && !n.deletedAt,
  };
}
export async function listNotes(
  s: Sql,
  userId: number,
  input: NoteInput & { cursor?: number; limit: number }
) {
  const a = await scopeAccess(s, userId, input, "note");
  const rows = await s.rows<Note>(
    "SELECT id,scopeId,authorUserId,noteSeq,body,version,createdAt,editedAt,deletedAt FROM messaging_notes WHERE scopeId=? AND noteSeq<? ORDER BY noteSeq DESC LIMIT ?",
    [input.scopeId, input.cursor ?? 2147483647, input.limit + 1]
  );
  const read = await one<{ throughSeq: number }>(
    s,
    "SELECT throughSeq FROM messaging_note_reads WHERE scopeId=? AND userId=?",
    [input.scopeId, userId]
  );
  const unread = await one<{ n: number }>(
    s,
    "SELECT COUNT(*) n FROM messaging_notes WHERE scopeId=? AND noteSeq>? AND authorUserId<>? AND deletedAt IS NULL",
    [input.scopeId, read?.throughSeq ?? 0, userId]
  );
  return {
    ...page(
      rows.map(n =>
        noteDTO(
          n,
          userId,
          s.now,
          a.enterprise,
          a.isOwner || a.member.role === "manager"
        )
      ),
      input.limit,
      n => n.noteSeq
    ),
    throughNoteSeq: Number(read?.throughSeq ?? 0),
    unreadCount: Number(unread?.n ?? 0),
    canCreate: a.enterprise,
    serverNow: s.now,
  };
}
export async function createNote(
  s: Sql,
  userId: number,
  input: NoteInput & { body: string; idempotencyKey: string }
) {
  const a = await scopeAccess(s, userId, input, "note", true);
  const prior = await replay<ReturnType<typeof noteDTO>>(
    s,
    userId,
    "note.create",
    input.idempotencyKey,
    input
  );
  if (prior) {
    const current = found(
      await one<Note>(
        s,
        "SELECT * FROM messaging_notes WHERE id=? AND scopeId=?",
        [prior.id, input.scopeId]
      )
    );
    return noteDTO(
      current,
      userId,
      s.now,
      a.enterprise,
      a.isOwner || a.member.role === "manager"
    );
  }
  const body = plainBody(input.body),
    seq = a.scope.noteSeq + 1;
  const r = await s.run(
    "INSERT INTO messaging_notes (scopeId,authorUserId,noteSeq,body,createdAt) VALUES (?,?,?,?,?)",
    [input.scopeId, userId, seq, body, s.now]
  );
  await s.run("UPDATE messaging_scopes SET noteSeq=? WHERE id=?", [
    seq,
    input.scopeId,
  ]);
  await privateEvent(s, input.scopeId, "note.changed", r.insertId, 1);
  await audit(
    s,
    userId,
    "note.created",
    r.insertId,
    input.workspaceId,
    input.scopeId
  );
  const n = found(
    await one<Note>(s, "SELECT * FROM messaging_notes WHERE id=?", [r.insertId])
  );
  return saveOperation(
    s,
    userId,
    "note.create",
    input.idempotencyKey,
    input,
    noteDTO(n, userId, s.now, true, a.isOwner || a.member.role === "manager"),
    {
      workspaceId: input.workspaceId,
      scopeId: input.scopeId,
      capability: "note",
      write: true,
    }
  );
}
export async function changeNote(
  s: Sql,
  userId: number,
  input: NoteInput & {
    noteId: number;
    expectedVersion: number;
    body?: string;
    reason?: string;
    idempotencyKey: string;
  },
  remove: boolean
) {
  const a = await scopeAccess(s, userId, input, "note", true);
  const n = found(
    await one<Note>(
      s,
      "SELECT * FROM messaging_notes WHERE id=? AND scopeId=?",
      [input.noteId, input.scopeId]
    )
  );
  const operation = remove ? "note.delete" : "note.edit";
  const prior = await replay<ReturnType<typeof noteDTO>>(
    s,
    userId,
    operation,
    input.idempotencyKey,
    input
  );
  if (prior)
    return noteDTO(
      n,
      userId,
      s.now,
      a.enterprise,
      a.isOwner || a.member.role === "manager"
    );
  if (n.version !== input.expectedVersion || n.deletedAt)
    fail("CONFLICT", "Note changed; refresh and review");
  const manager = a.isOwner || a.member.role === "manager";
  if (remove) {
    if (!manager) fail("NOT_FOUND");
    if (!input.reason?.trim()) fail("BAD_REQUEST", "A reason is required");
  } else if (
    !mayEdit(n.authorUserId, userId, Number(n.createdAt), s.now, n.deletedAt)
  )
    fail("FORBIDDEN", "The 15-minute edit window has ended");
  const body = remove ? "" : plainBody(input.body ?? "");
  await s.run(
    "INSERT INTO messaging_note_revisions (noteId,version,body,editorUserId,reason,createdAt) VALUES (?,?,?,?,?,?)",
    [
      n.id,
      n.version,
      n.body,
      userId,
      remove ? input.reason : "author_edit",
      s.now,
    ]
  );
  const saved = await s.run(
    "UPDATE messaging_notes SET body=?,version=version+1,editedAt=?,deletedAt=? WHERE id=? AND version=?",
    [body, s.now, remove ? s.now : null, n.id, n.version]
  );
  if (saved.affectedRows !== 1)
    fail("CONFLICT", "Note changed; refresh and review");
  await privateEvent(s, input.scopeId, "note.changed", n.id, n.version + 1);
  await audit(s, userId, operation, n.id, input.workspaceId, input.scopeId);
  const result = found(
    await one<Note>(s, "SELECT * FROM messaging_notes WHERE id=?", [n.id])
  );
  return saveOperation(
    s,
    userId,
    operation,
    input.idempotencyKey,
    input,
    noteDTO(result, userId, s.now, true, manager),
    {
      workspaceId: input.workspaceId,
      scopeId: input.scopeId,
      capability: "note",
      write: true,
    }
  );
}
export async function markNotesRead(
  s: Sql,
  userId: number,
  input: NoteInput & { throughNoteSeq: number }
) {
  const a = await scopeAccess(s, userId, input, "note");
  if (input.throughNoteSeq > a.scope.noteSeq)
    fail("BAD_REQUEST", "Invalid note cursor");
  await s.run(
    "INSERT INTO messaging_note_reads (scopeId,userId,throughSeq) VALUES (?,?,?) ON DUPLICATE KEY UPDATE throughSeq=GREATEST(throughSeq,VALUES(throughSeq))",
    [input.scopeId, userId, input.throughNoteSeq]
  );
  return {
    throughNoteSeq: Number(
      (await one<{ throughSeq: number }>(
        s,
        "SELECT throughSeq FROM messaging_note_reads WHERE scopeId=? AND userId=?",
        [input.scopeId, userId]
      ))!.throughSeq
    ),
  };
}
