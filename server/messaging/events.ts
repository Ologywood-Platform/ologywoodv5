import {
  actor,
  authorizeOperation,
  type Scope,
  scopeAccess,
  sideAccess,
} from "./auth";
import { assignmentGet } from "./workspaces";
import { listNotes } from "./notes";
import { summary, type ThreadInput } from "./threads";
import {
  fail,
  found,
  json,
  one,
  seal,
  stable,
  type Authorization,
  type OperationRow,
  type Sql,
} from "./store";
export type EventInput = ThreadInput & {
  scopeId?: number;
  channel: "public" | "private";
};
type Cursor = {
  viewer: number;
  threadId: number;
  sideId: number;
  workspaceId: number | null;
  scopeId: number | null;
  channel: string;
  revision: string;
  floor: number;
  seq: number;
  expiresAt: number;
};
export function encodeCursor(value: Cursor) {
  const text = Buffer.from(stable(value)).toString("base64url");
  return `${text}.${seal(value)}`;
}
export function decodeCursor(text: string): Cursor {
  try {
    const [body, signature] = text.split(".");
    const value = JSON.parse(
      Buffer.from(body!, "base64url").toString()
    ) as Cursor;
    if (signature !== seal(value)) throw new Error("Invalid");
    return value;
  } catch {
    fail("BAD_REQUEST", "Invalid event cursor");
  }
}
async function eventAccess(s: Sql, userId: number, input: EventInput) {
  const a = await sideAccess(s, userId, input);
  let revision = String(a.authRevision),
    high = a.thread.publicRevision,
    stream = `public:${input.threadId}`;
  if (input.channel === "private") {
    if (!input.workspaceId || !input.scopeId) fail("NOT_FOUND");
    const team = await scopeAccess(
      s,
      userId,
      {
        workspaceId: input.workspaceId,
        scopeId: input.scopeId,
        sideId: input.sideId,
      },
      "note"
    );
    if (team.side.threadId !== input.threadId) fail("NOT_FOUND");
    // One private stream is observable only with BOTH assignment/read and note
    // grants; notes stay inaccessible to read-only public delegates.
    revision = `${team.workspace.authRevision}:${team.scope.version}:${team.member.revision}:${team.grant?.version ?? 0}:${team.enterprise ? 1 : 0}`;
    high = team.scope.privateRevision;
    stream = `private:${team.scope.id}`;
  } else if (input.scopeId !== undefined)
    fail("BAD_REQUEST", "Public cursors do not take a private scope");
  return { a, revision, high, stream };
}
function cursorValue(
  s: Sql,
  userId: number,
  input: EventInput,
  revision: string,
  floor: number,
  seq: number
): Cursor {
  return {
    viewer: userId,
    threadId: input.threadId,
    sideId: input.sideId,
    workspaceId: input.workspaceId ?? null,
    scopeId: input.scopeId ?? null,
    channel: input.channel,
    revision,
    floor,
    seq,
    expiresAt: s.now + 15 * 60000,
  };
}
export async function eventPoll(
  s: Sql,
  userId: number,
  input: EventInput & { cursor?: string; limit: number }
) {
  // Re-resolve the complete authorization graph for every poll. Revocation is an
  // opaque NOT_FOUND, never a private event leaking the existence of another side.
  const auth = await eventAccess(s, userId, input);
  const current = cursorValue(
    s,
    userId,
    input,
    auth.revision,
    auth.a.floor,
    auth.high
  );
  if (!input.cursor)
    return {
      events: [],
      cursor: encodeCursor(current),
      highWater: auth.high,
      authRevision: auth.revision,
      resnapshotRequired: true,
      serverNow: s.now,
    };
  const previous = decodeCursor(input.cursor);
  const same =
    previous.viewer === userId &&
    previous.threadId === input.threadId &&
    previous.sideId === input.sideId &&
    previous.workspaceId === (input.workspaceId ?? null) &&
    previous.scopeId === (input.scopeId ?? null) &&
    previous.channel === input.channel &&
    previous.revision === auth.revision &&
    previous.floor === auth.a.floor;
  if (!same || previous.expiresAt < s.now || previous.seq > auth.high)
    return {
      events: [],
      cursor: encodeCursor(current),
      highWater: auth.high,
      authRevision: auth.revision,
      resnapshotRequired: true,
      serverNow: s.now,
    };
  const rows = await s.rows<{
    id: number;
    streamSeq: number;
    kind: string;
    entityId: number;
    entityVersion: number;
  }>(
    "SELECT id,streamSeq,kind,entityId,entityVersion FROM messaging_events WHERE stream=? AND streamSeq>? ORDER BY streamSeq LIMIT ?",
    [auth.stream, previous.seq, input.limit + 1]
  );
  const gap =
    rows.length > input.limit ||
    (auth.high > previous.seq && !rows.length) ||
    rows.some((e, i) => e.streamSeq !== previous.seq + i + 1);
  if (gap)
    return {
      events: [],
      cursor: encodeCursor(current),
      highWater: auth.high,
      authRevision: auth.revision,
      resnapshotRequired: true,
      serverNow: s.now,
    };
  // Sequence is local to this thread or workspace-side, never a global event ID.
  // Public history visibility floors also apply to newly imported legacy messages.
  const events = rows
    .filter(e => input.channel === "private" || e.entityVersion >= auth.a.floor)
    .map(e => ({
      eventId: `${input.channel}:${input.channel === "private" ? input.scopeId : input.threadId}:${e.streamSeq}`,
      streamSeq: e.streamSeq,
      kind: e.kind,
      entityId: e.entityId,
      entityVersion: e.entityVersion,
      threadId: input.threadId,
      sideId: input.sideId,
      ...(input.channel === "private"
        ? { workspaceId: input.workspaceId, scopeId: input.scopeId }
        : {}),
      authRevision: auth.revision,
    }));
  const last = rows.at(-1)?.streamSeq ?? previous.seq;
  return {
    events,
    cursor: encodeCursor({ ...current, seq: last }),
    highWater: auth.high,
    authRevision: auth.revision,
    resnapshotRequired: false,
    serverNow: s.now,
  };
}
export async function snapshot(
  s: Sql,
  userId: number,
  input: ThreadInput & { scopeId?: number }
) {
  const publicInput = {
    threadId: input.threadId,
    sideId: input.sideId,
    workspaceId: input.workspaceId,
    channel: "public" as const,
  };
  const pub = await eventAccess(s, userId, publicInput);
  const publicSummary = await summary(s, userId, input);
  const base = {
    scope: {
      viewerId: userId,
      threadId: input.threadId,
      sideId: input.sideId,
      workspaceId: input.workspaceId ?? null,
      scopeId: input.scopeId ?? null,
    },
    serverNow: s.now,
    validUntil: s.now + 15000,
    public: publicSummary,
    publicCursor: encodeCursor(
      cursorValue(s, userId, publicInput, pub.revision, pub.a.floor, pub.high)
    ),
    publicHighWater: pub.high,
    authRevision: pub.revision,
    capabilities: {
      detailsRead: true,
      publicRead: true,
      publicSend: pub.a.canSend && !!(await actor(s, userId)).emailVerified,
      teamPanel: false,
      assignmentRead: false,
      assignmentWrite: false,
      notesRead: false,
      notesCreate: false,
    },
  };
  if (input.scopeId === undefined) return base;
  if (!input.workspaceId) fail("NOT_FOUND");
  const a = await scopeAccess(
    s,
    userId,
    {
      workspaceId: input.workspaceId,
      scopeId: input.scopeId,
      sideId: input.sideId,
    },
    "note"
  );
  if (a.side.threadId !== input.threadId) fail("NOT_FOUND");
  const privateInput = {
    ...publicInput,
    scopeId: input.scopeId,
    channel: "private" as const,
  };
  const priv = await eventAccess(s, userId, privateInput);
  const assignment = await assignmentGet(s, userId, {
    workspaceId: input.workspaceId,
    scopeId: input.scopeId,
  });
  const notes = await listNotes(s, userId, {
    workspaceId: input.workspaceId,
    scopeId: input.scopeId,
    limit: 30,
  });
  return {
    ...base,
    authRevision: priv.revision,
    workspaceName: a.workspace.name,
    assignment,
    notes,
    privateCursor: encodeCursor(
      cursorValue(
        s,
        userId,
        privateInput,
        priv.revision,
        pub.a.floor,
        priv.high
      )
    ),
    privateHighWater: priv.high,
    capabilities: {
      ...base.capabilities,
      teamPanel: true,
      assignmentRead: true,
      assignmentWrite: assignment.canAssign,
      notesRead: true,
      notesCreate: a.enterprise,
    },
  };
}
export async function operationStatus(
  s: Sql,
  userId: number,
  input: { operation: string; idempotencyKey: string }
) {
  const row = await one<OperationRow>(
    s,
    "SELECT operation,result,authorization,createdAt FROM messaging_operations WHERE actorUserId=? AND operation=? AND `key`=?",
    [userId, input.operation, input.idempotencyKey]
  );
  if (!row) return { status: "unknown" as const, result: null };
  const authorization = json<Authorization>(row.authorization);
  await authorizeOperation(s, userId, { ...authorization, write: false });
  // Note operation receipts never resurrect earlier body revisions/tombstones.
  if (input.operation.startsWith("note.")) {
    const original = json<{ id: number }>(row.result as string);
    const current = found(
      await one<{
        id: number;
        scopeId: number;
        version: number;
        deletedAt: number | null;
      }>(
        s,
        "SELECT id,scopeId,version,deletedAt FROM messaging_notes WHERE id=? AND scopeId=?",
        [original.id, authorization.scopeId]
      )
    );
    return {
      status: "committed" as const,
      result: {
        id: current.id,
        scopeId: current.scopeId,
        version: current.version,
        deletedAt: current.deletedAt,
        refetchRequired: true,
      },
      committedAt: Number(row.createdAt),
    };
  }
  return {
    status: "committed" as const,
    result: json(row.result as string),
    committedAt: Number(row.createdAt),
  };
}
