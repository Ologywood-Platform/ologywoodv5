import { randomBytes } from "node:crypto";
import {
  actor,
  ensureMailbox,
  entitlement,
  type Grant,
  type Member,
  ownMailbox,
  scopeAccess,
  sideAccess,
  type Scope,
  workspaceAccess,
  type Workspace,
} from "./auth";
import {
  audit,
  count,
  DAY,
  fail,
  found,
  hash,
  one,
  privateEvent,
  replay,
  saveOperation,
  type Sql,
} from "./store";
export function normalizeEmail(value: string) {
  return value.trim().toLowerCase();
}
export function invitationValid(
  email: string | null,
  verified: boolean,
  invited: string,
  expiresAt: number,
  now: number
) {
  return (
    verified &&
    !!email &&
    normalizeEmail(email) === normalizeEmail(invited) &&
    expiresAt > now
  );
}
export async function createWorkspace(
  s: Sql,
  userId: number,
  input: { name: string; idempotencyKey: string }
) {
  await actor(s, userId, true);
  const e = await entitlement(s, userId);
  if (e.tier !== "enterprise") fail("FORBIDDEN", "FEATURE_REQUIRED");
  const prior = await replay<{ workspaceId: number; mailboxId: number }>(
    s,
    userId,
    "workspace.create",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  if (
    await one(s, "SELECT id FROM messaging_workspaces WHERE ownerUserId=?", [
      userId,
    ])
  )
    fail("CONFLICT", "Workspace already exists");
  const r = await s.run(
    "INSERT INTO messaging_workspaces (ownerUserId,name,entitlementKey,createdAt) VALUES (?,?,?,?)",
    [userId, input.name, e.key, s.now]
  );
  await s.run(
    "INSERT INTO messaging_members (workspaceId,userId,role,createdAt) VALUES (?,?,'owner',?)",
    [r.insertId, userId, s.now]
  );
  const mb = await ensureMailbox(s, userId);
  await audit(s, userId, "workspace.created", r.insertId, r.insertId);
  return saveOperation(
    s,
    userId,
    "workspace.create",
    input.idempotencyKey,
    input,
    { workspaceId: r.insertId, mailboxId: mb.id },
    { workspaceId: r.insertId, capability: "workspaceOwner", write: true }
  );
}
export async function listWorkspaces(s: Sql, userId: number) {
  const rows = await s.rows<Workspace>(
    "SELECT DISTINCT w.* FROM messaging_workspaces w JOIN messaging_members m ON m.workspaceId=w.id WHERE w.ownerUserId=? OR (m.userId=? AND m.status='active')",
    [userId, userId]
  );
  const items = [];
  for (const w of rows) {
    // A fresh entitlement check is mandatory even for workspace discovery.
    try {
      const a = await workspaceAccess(s, userId, w.id);
      items.push({
        workspaceId: w.id,
        name: w.name,
        owner: a.isOwner,
        enterprise: a.enterprise,
        authRevision: a.workspace.authRevision,
        role: a.member.role,
      });
    } catch (error) {
      if (
        !(
          error &&
          typeof error === "object" &&
          "code" in error &&
          error.code === "NOT_FOUND"
        )
      )
        throw error;
    }
  }
  return { items };
}
async function expireInvites(s: Sql, workspaceId: number) {
  if (s.readOnly && !(await one(s,
    "SELECT id FROM messaging_invitations WHERE workspaceId=? AND status='pending' AND expiresAt<=? LIMIT 1",
    [workspaceId, s.now]))) return;
  await s.run(
    "UPDATE messaging_invitations SET status='expired' WHERE workspaceId=? AND status='pending' AND expiresAt<=?",
    [workspaceId, s.now]
  );
}
async function seats(s: Sql, workspaceId: number) {
  await expireInvites(s, workspaceId);
  return {
    active: await count(
      s,
      "SELECT COUNT(*) n FROM messaging_members WHERE workspaceId=? AND status='active'",
      [workspaceId]
    ),
    pending: await count(
      s,
      "SELECT COUNT(*) n FROM messaging_invitations WHERE workspaceId=? AND status='pending' AND expiresAt>?",
      [workspaceId, s.now]
    ),
  };
}
export async function invite(
  s: Sql,
  userId: number,
  input: {
    workspaceId: number;
    email: string;
    role: "manager" | "agent";
    idempotencyKey: string;
  }
) {
  const a = await workspaceAccess(s, userId, input.workspaceId, true, true);
  await actor(s, userId, true);
  const prior = await replay<{
    invitationId: number;
    status: string;
    expiresAt: number;
    delivery: "copy_required";
  }>(s, userId, "workspace.invite", input.idempotencyKey, input);
  if (prior) return prior;
  const email = normalizeEmail(input.email);
  if (
    email ===
    normalizeEmail((await actor(s, a.workspace.ownerUserId)).email ?? "")
  )
    fail("CONFLICT", "That seat is already in use");
  const n = await seats(s, input.workspaceId);
  if (n.active + n.pending >= 3)
    fail("CONFLICT", "All three seats are in use or reserved");
  if (
    await one(
      s,
      "SELECT id FROM messaging_invitations WHERE workspaceId=? AND email=? AND status='pending' AND expiresAt>?",
      [input.workspaceId, email, s.now]
    )
  )
    fail("CONFLICT", "An invitation already exists");
  if (
    await one(
      s,
      "SELECT m.id FROM messaging_members m JOIN users u ON u.id=m.userId WHERE m.workspaceId=? AND m.status='active' AND LOWER(TRIM(u.email))=?",
      [input.workspaceId, email]
    )
  )
    fail("CONFLICT", "That seat is already in use");
  // Only a token hash is stored. URL is issued only by the explicit owner copy action.
  const token = randomBytes(32).toString("base64url");
  const expiresAt = s.now + 7 * DAY;
  const r = await s.run(
    "INSERT INTO messaging_invitations (workspaceId,inviterUserId,email,tokenHash,role,expiresAt,createdAt) VALUES (?,?,?,?,?,?,?)",
    [
      input.workspaceId,
      userId,
      email,
      hash(token),
      input.role,
      expiresAt,
      s.now,
    ]
  );
  await audit(s, userId, "invitation.created", r.insertId, input.workspaceId);
  return saveOperation(
    s,
    userId,
    "workspace.invite",
    input.idempotencyKey,
    input,
    {
      invitationId: r.insertId,
      status: "pending",
      expiresAt,
      delivery: "copy_required" as const,
    },
    {
      workspaceId: input.workspaceId,
      capability: "workspaceOwner",
      write: true,
    }
  );
}
export async function copyInvitation(
  s: Sql,
  userId: number,
  input: { workspaceId: number; invitationId: number }
) {
  await workspaceAccess(s, userId, input.workspaceId, true, true);
  await expireInvites(s, input.workspaceId);
  const row = found(
    await one<{ id: number; status: string; expiresAt: number }>(
      s,
      "SELECT id,status,expiresAt FROM messaging_invitations WHERE id=? AND workspaceId=?",
      [input.invitationId, input.workspaceId]
    )
  );
  if (row.status !== "pending" || row.expiresAt <= s.now)
    fail("CONFLICT", "Invitation unavailable");
  // Every explicit copy rotates the token and invalidates older copied URLs. The
  // raw token is never persisted, logged, listed or placed in operation records.
  const token = randomBytes(32).toString("base64url");
  await s.run("UPDATE messaging_invitations SET tokenHash=? WHERE id=?", [
    hash(token),
    row.id,
  ]);
  await audit(s, userId, "invitation.link_copied", row.id, input.workspaceId);
  return {
    invitationId: row.id,
    invitePath: `/messages/team/invite#token=${token}`,
    expiresAt: Number(row.expiresAt),
    delivery: "copy_required" as const,
    previousLinksInvalidated: true,
  };
}
export async function invitationList(
  s: Sql,
  userId: number,
  input: { workspaceId: number }
) {
  await workspaceAccess(s, userId, input.workspaceId, true);
  const capacity = await seats(s, input.workspaceId);
  const invitations = await s.rows<{
    invitationId: number;
    email: string;
    role: string;
    status: string;
    expiresAt: number;
  }>(
    "SELECT id invitationId,email,role,status,expiresAt FROM messaging_invitations WHERE workspaceId=? ORDER BY id DESC LIMIT 100",
    [input.workspaceId]
  );
  return { invitations, capacity: { ...capacity, limit: 3 } };
}
export async function revokeInvitation(
  s: Sql,
  userId: number,
  input: { workspaceId: number; invitationId: number; idempotencyKey: string }
) {
  await workspaceAccess(s, userId, input.workspaceId, true, true);
  const prior = await replay<{ success: true }>(
    s,
    userId,
    "workspace.revokeInvite",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  const row = found(
    await one<{ status: string }>(
      s,
      "SELECT status FROM messaging_invitations WHERE id=? AND workspaceId=?",
      [input.invitationId, input.workspaceId]
    )
  );
  if (row.status !== "pending") fail("CONFLICT", "Invitation unavailable");
  await s.run("UPDATE messaging_invitations SET status='revoked' WHERE id=?", [
    input.invitationId,
  ]);
  await audit(
    s,
    userId,
    "invitation.revoked",
    input.invitationId,
    input.workspaceId
  );
  return saveOperation(
    s,
    userId,
    "workspace.revokeInvite",
    input.idempotencyKey,
    input,
    { success: true as const },
    {
      workspaceId: input.workspaceId,
      capability: "workspaceOwner",
      write: true,
    }
  );
}
export async function acceptInvite(
  s: Sql,
  userId: number,
  input: { token: string; idempotencyKey: string }
) {
  const u = await actor(s, userId, true);
  const invitation = found(
    await one<{
      id: number;
      workspaceId: number;
      inviterUserId: number;
      email: string;
      status: string;
      expiresAt: number;
      role: "manager" | "agent";
    }>(s, "SELECT * FROM messaging_invitations WHERE tokenHash=?", [
      hash(input.token),
    ])
  );
  const w = found(
    await one<Workspace>(s, "SELECT * FROM messaging_workspaces WHERE id=?", [
      invitation.workspaceId,
    ])
  );
  const e = await entitlement(s, w.ownerUserId);
  if (e.tier !== "enterprise" || invitation.inviterUserId !== w.ownerUserId)
    fail("NOT_FOUND");
  const inviter = await one<Member>(
    s,
    "SELECT * FROM messaging_members WHERE workspaceId=? AND userId=? AND status='active' AND role='owner'",
    [w.id, invitation.inviterUserId]
  );
  if (!inviter) fail("NOT_FOUND");
  if (normalizeEmail(u.email ?? "") !== normalizeEmail(invitation.email))
    fail("NOT_FOUND");
  const prior = await replay<{
    workspaceId: number;
    memberId: number;
    status: string;
  }>(s, userId, "workspace.acceptInvite", input.idempotencyKey, input);
  if (prior) {
    await workspaceAccess(s, userId, w.id);
    return prior;
  }
  const n = await seats(s, w.id);
  if (
    invitation.status !== "pending" ||
    !invitationValid(
      u.email,
      u.emailVerified,
      invitation.email,
      invitation.expiresAt,
      s.now
    )
  )
    fail("NOT_FOUND");
  if (n.active + n.pending > 3 || n.active >= 3)
    fail("CONFLICT", "Workspace is full");
  if (
    await one(
      s,
      "SELECT id FROM messaging_members WHERE workspaceId=? AND userId=? AND status='active'",
      [w.id, userId]
    )
  )
    fail("CONFLICT", "Already a member");
  await s.run(
    "INSERT INTO messaging_members (workspaceId,userId,role,createdAt) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE role=VALUES(role),status='active',revision=revision+1",
    [w.id, userId, invitation.role, s.now]
  );
  const member = found(
    await one<Member>(
      s,
      "SELECT * FROM messaging_members WHERE workspaceId=? AND userId=?",
      [w.id, userId]
    )
  );
  await s.run(
    "UPDATE messaging_invitations SET status='accepted',acceptedAt=? WHERE id=?",
    [s.now, invitation.id]
  );
  // Consuming a seat does not activate old grants or share any thread.
  await s.run(
    "UPDATE messaging_workspaces SET authRevision=authRevision+1 WHERE id=?",
    [w.id]
  );
  await audit(s, userId, "invitation.accepted", invitation.id, w.id);
  return saveOperation(
    s,
    userId,
    "workspace.acceptInvite",
    input.idempotencyKey,
    input,
    { workspaceId: w.id, memberId: member.id, status: "active" },
    { workspaceId: w.id }
  );
}
export async function membersList(
  s: Sql,
  userId: number,
  input: { workspaceId: number }
) {
  const w = await workspaceAccess(s, userId, input.workspaceId);
  const rows = await s.rows<{
    memberId: number;
    userId: number;
    displayName: string | null;
    role: string;
    status: string;
    revision: number;
  }>(
    `SELECT m.id memberId,m.userId,u.name displayName,m.role,m.status,m.revision FROM messaging_members m JOIN users u ON u.id=m.userId WHERE m.workspaceId=? ${w.isOwner ? "" : "AND m.status='active'"} ORDER BY m.id LIMIT 100`,
    [input.workspaceId]
  );
  return { items: rows, canManageTeam: w.isOwner, canManageBilling: false };
}
export async function memberChange(
  s: Sql,
  userId: number,
  input: {
    workspaceId: number;
    memberId: number;
    expectedVersion: number;
    action: "remove" | "reactivate";
    idempotencyKey: string;
  }
) {
  const w = await workspaceAccess(s, userId, input.workspaceId, true, true);
  const prior = await replay<{
    memberId: number;
    status: string;
    version: number;
  }>(s, userId, "workspace.memberChange", input.idempotencyKey, input);
  if (prior) return prior;
  const member = found(
    await one<Member>(
      s,
      "SELECT * FROM messaging_members WHERE workspaceId=? AND id=?",
      [input.workspaceId, input.memberId]
    )
  );
  if (member.role === "owner")
    fail("BAD_REQUEST", "Owner seat cannot be changed");
  if (member.revision !== input.expectedVersion)
    fail("CONFLICT", "Version changed");
  if (input.action === "reactivate") {
    const n = await seats(s, input.workspaceId);
    if (member.status !== "active" && n.active + n.pending >= 3)
      fail("CONFLICT", "Workspace is full");
    // Explicit reactivation adopts the reviewed entitlement generation, not old grants.
    await s.run("UPDATE messaging_workspaces SET entitlementKey=? WHERE id=?", [
      w.entitlementKey,
      input.workspaceId,
    ]);
  }
  const status = input.action === "remove" ? "revoked" : "active";
  await s.run(
    "UPDATE messaging_members SET status=?,revision=revision+1 WHERE id=?",
    [status, member.id]
  );
  await s.run(
    "UPDATE messaging_grants SET active=0,version=version+1 WHERE memberId=?",
    [member.id]
  );
  const assigned = await s.rows<Scope>(
    "SELECT * FROM messaging_scopes WHERE workspaceId=? AND assigneeMemberId=?",
    [input.workspaceId, member.id]
  );
  for (const scope of assigned) {
    await s.run(
      "UPDATE messaging_scopes SET assigneeMemberId=NULL,assignmentVersion=assignmentVersion+1 WHERE id=?",
      [scope.id]
    );
    await privateEvent(
      s,
      scope.id,
      "assignment.changed",
      scope.id,
      scope.assignmentVersion + 1
    );
  }
  await s.run(
    "UPDATE messaging_workspaces SET authRevision=authRevision+1 WHERE id=?",
    [input.workspaceId]
  );
  await audit(
    s,
    userId,
    `member.${input.action}`,
    member.id,
    input.workspaceId
  );
  return saveOperation(
    s,
    userId,
    "workspace.memberChange",
    input.idempotencyKey,
    input,
    { memberId: member.id, status, version: member.revision + 1 },
    {
      workspaceId: input.workspaceId,
      capability: "workspaceOwner",
      write: true,
    }
  );
}
export async function shareThread(
  s: Sql,
  userId: number,
  input: {
    workspaceId: number;
    threadId: number;
    sideId: number;
    visibleFromPublicSeq: number;
    confirmHistorySharing: boolean;
    idempotencyKey: string;
  }
) {
  await workspaceAccess(s, userId, input.workspaceId, true, true);
  const a = await sideAccess(s, userId, {
    threadId: input.threadId,
    sideId: input.sideId,
  });
  await ownMailbox(s, userId, a.mailbox.id);
  if (a.thread.bookingId) {
    const { resolveBooking } = await import("./threads");
    const sync = await resolveBooking(s, userId, a.thread.bookingId);
    if (sync.historySyncPending) fail("CONFLICT", "HISTORY_SYNC_REQUIRED");
  }
  const prior = await replay<{
    scopeId: number;
    version: number;
    visibleFromPublicSeq: number;
  }>(s, userId, "workspace.shareThread", input.idempotencyKey, input);
  if (prior) return prior;
  if (input.visibleFromPublicSeq > a.thread.publicSeq + 1)
    fail("BAD_REQUEST", "Invalid history range");
  if (
    input.visibleFromPublicSeq <= a.thread.publicSeq &&
    !input.confirmHistorySharing
  )
    fail("BAD_REQUEST", "Explicit history confirmation required");
  if (
    await one(s, "SELECT id FROM messaging_scopes WHERE sideId=?", [
      input.sideId,
    ])
  )
    fail("CONFLICT", "This side has already been shared");
  const r = await s.run(
    "INSERT INTO messaging_scopes (workspaceId,sideId,visibleFromSeq) VALUES (?,?,?)",
    [input.workspaceId, input.sideId, input.visibleFromPublicSeq]
  );
  await s.run(
    "UPDATE messaging_workspaces SET authRevision=authRevision+1 WHERE id=?",
    [input.workspaceId]
  );
  await audit(
    s,
    userId,
    "thread.shared",
    input.threadId,
    input.workspaceId,
    r.insertId
  );
  return saveOperation(
    s,
    userId,
    "workspace.shareThread",
    input.idempotencyKey,
    input,
    {
      scopeId: r.insertId,
      version: 1,
      visibleFromPublicSeq: input.visibleFromPublicSeq,
    },
    {
      workspaceId: input.workspaceId,
      capability: "workspaceOwner",
      write: true,
    }
  );
}
/** Owner-only recovery snapshot. Never return raw rows, private notes, or the other side. */
export async function grantsGet(
  s: Sql,
  userId: number,
  input: { workspaceId: number; scopeId: number }
) {
  const a = await scopeAccess(s, userId, input, "read");
  if (!a.isOwner) fail("NOT_FOUND");
  const thread = found(await one<ThreadSeq>(s,
    "SELECT publicSeq FROM messaging_threads WHERE id=?", [a.side.threadId]));
  const rows = await s.rows<Grant>(
    "SELECT g.id,g.memberId,g.version,g.active,g.visibleFromSeq,g.canRead,g.canSend,g.canNote,g.canAssign FROM messaging_grants g JOIN messaging_members m ON m.id=g.memberId AND m.workspaceId=? WHERE g.scopeId=? ORDER BY g.memberId",
    [input.workspaceId, input.scopeId]
  );
  return {
    workspaceId: a.workspace.id,
    scopeId: a.scope.id,
    visibleFromPublicSeq: a.scope.visibleFromSeq,
    publicSeq: thread.publicSeq,
    canManage: a.enterprise,
    items: rows.map(g => ({
      grantId: g.id, memberId: g.memberId, version: g.version,
      active: !!g.active, visibleFromPublicSeq: g.visibleFromSeq,
      canRead: !!g.canRead, canSend: !!g.canSend,
      canNote: !!g.canNote, canAssign: !!g.canAssign,
    })),
  };
}
export async function setGrant(
  s: Sql,
  userId: number,
  input: {
    workspaceId: number;
    scopeId: number;
    memberId: number;
    visibleFromPublicSeq: number;
    confirmHistorySharing: boolean;
    canRead: boolean;
    canSend: boolean;
    canNote: boolean;
    canAssign: boolean;
    active: boolean;
    expectedVersion: number;
    idempotencyKey: string;
  }
) {
  const a = await scopeAccess(s, userId, input, "read", true);
  if (!a.isOwner) fail("NOT_FOUND");
  const prior = await replay<{ grantId: number; version: number }>(
    s,
    userId,
    "workspace.setGrant",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  const member = found(
    await one<Member>(
      s,
      "SELECT * FROM messaging_members WHERE workspaceId=? AND id=? AND status='active'",
      [input.workspaceId, input.memberId]
    )
  );
  if (member.role === "owner")
    fail("BAD_REQUEST", "Owner does not need a grant");
  const t = found(
    await one<ThreadSeq>(
      s,
      "SELECT publicSeq FROM messaging_threads WHERE id=?",
      [a.side.threadId]
    )
  );
  if (
    input.visibleFromPublicSeq < a.scope.visibleFromSeq ||
    input.visibleFromPublicSeq > t.publicSeq + 1
  )
    fail("BAD_REQUEST", "Invalid history range");
  if (input.visibleFromPublicSeq <= t.publicSeq && !input.confirmHistorySharing)
    fail("BAD_REQUEST", "Explicit history confirmation required");
  const old = await one<Grant>(
    s,
    "SELECT * FROM messaging_grants WHERE scopeId=? AND memberId=?",
    [input.scopeId, input.memberId]
  );
  if ((old?.version ?? 0) !== input.expectedVersion)
    fail("CONFLICT", "Version changed");
  if (!input.canRead && (input.canSend || input.canNote || input.canAssign))
    fail("BAD_REQUEST", "Read permission required");
  if (old)
    await s.run(
      "UPDATE messaging_grants SET visibleFromSeq=?,canRead=?,canSend=?,canNote=?,canAssign=?,active=?,version=version+1 WHERE id=?",
      [
        input.visibleFromPublicSeq,
        input.canRead,
        input.canSend,
        input.canNote,
        input.canAssign,
        input.active,
        old.id,
      ]
    );
  else
    await s.run(
      "INSERT INTO messaging_grants (scopeId,memberId,visibleFromSeq,canRead,canSend,canNote,canAssign,active) VALUES (?,?,?,?,?,?,?,?)",
      [
        input.scopeId,
        input.memberId,
        input.visibleFromPublicSeq,
        input.canRead,
        input.canSend,
        input.canNote,
        input.canAssign,
        input.active,
      ]
    );
  if (
    (!input.active || !input.canRead) &&
    a.scope.assigneeMemberId === member.id
  ) {
    await s.run(
      "UPDATE messaging_scopes SET assigneeMemberId=NULL,assignmentVersion=assignmentVersion+1 WHERE id=?",
      [input.scopeId]
    );
    await privateEvent(
      s,
      input.scopeId,
      "assignment.changed",
      input.scopeId,
      a.scope.assignmentVersion + 1
    );
  }
  await s.run("UPDATE messaging_scopes SET version=version+1 WHERE id=?", [
    input.scopeId,
  ]);
  await s.run(
    "UPDATE messaging_workspaces SET authRevision=authRevision+1,entitlementKey=? WHERE id=?",
    [a.entitlementKey, input.workspaceId]
  );
  const grant = found(
    await one<Grant>(
      s,
      "SELECT * FROM messaging_grants WHERE scopeId=? AND memberId=?",
      [input.scopeId, input.memberId]
    )
  );
  await audit(
    s,
    userId,
    "thread.grant_changed",
    grant.id,
    input.workspaceId,
    input.scopeId
  );
  return saveOperation(
    s,
    userId,
    "workspace.setGrant",
    input.idempotencyKey,
    input,
    { grantId: grant.id, version: grant.version },
    {
      workspaceId: input.workspaceId,
      scopeId: input.scopeId,
      capability: "owner",
      write: true,
    }
  );
}
type ThreadSeq = { publicSeq: number };
export async function assignmentGet(
  s: Sql,
  userId: number,
  input: { workspaceId: number; scopeId: number }
) {
  const a = await scopeAccess(s, userId, input, "read");
  const candidates = await s.rows<{
    memberId: number;
    displayName: string | null;
    role: string;
  }>(
    `SELECT m.id memberId,u.name displayName,m.role FROM messaging_members m JOIN users u ON u.id=m.userId LEFT JOIN messaging_grants g ON g.memberId=m.id AND g.scopeId=? AND g.active=1 AND g.canRead=1 WHERE m.workspaceId=? AND m.status='active' AND (m.role='owner' OR g.id IS NOT NULL) ORDER BY m.id`,
    [input.scopeId, input.workspaceId]
  );
  return {
    scopeId: a.scope.id,
    assigneeMemberId: a.scope.assigneeMemberId,
    version: a.scope.assignmentVersion,
    candidates,
    canAssign: a.enterprise && (a.isOwner || !!a.grant?.canAssign),
  };
}
export async function assignmentSet(
  s: Sql,
  userId: number,
  input: {
    workspaceId: number;
    scopeId: number;
    assigneeMemberId: number | null;
    expectedVersion: number;
    idempotencyKey: string;
  }
) {
  const a = await scopeAccess(s, userId, input, "assign", true);
  const prior = await replay<{
    scopeId: number;
    assigneeMemberId: number | null;
    version: number;
  }>(s, userId, "assignment.set", input.idempotencyKey, input);
  if (prior) return prior;
  if (a.scope.assignmentVersion !== input.expectedVersion)
    fail("CONFLICT", "Assignment changed; refresh and review");
  if (input.assigneeMemberId !== null) {
    const assignee = found(
      await one<Member>(
        s,
        "SELECT * FROM messaging_members WHERE workspaceId=? AND id=? AND status='active'",
        [input.workspaceId, input.assigneeMemberId]
      )
    );
    if (assignee.role !== "owner")
      found(
        await one(
          s,
          "SELECT id FROM messaging_grants WHERE scopeId=? AND memberId=? AND active=1 AND canRead=1",
          [input.scopeId, assignee.id]
        )
      );
  }
  // The exclusive DB authorization gate serializes this CAS with member removal,
  // grant revocation and invitation acceptance on every application instance.
  const r = await s.run(
    "UPDATE messaging_scopes SET assigneeMemberId=?,assignmentVersion=assignmentVersion+1 WHERE id=? AND assignmentVersion=?",
    [input.assigneeMemberId, input.scopeId, input.expectedVersion]
  );
  if (r.affectedRows !== 1)
    fail("CONFLICT", "Assignment changed; refresh and review");
  await privateEvent(
    s,
    input.scopeId,
    "assignment.changed",
    input.scopeId,
    input.expectedVersion + 1
  );
  await audit(
    s,
    userId,
    "assignment.changed",
    input.scopeId,
    input.workspaceId,
    input.scopeId
  );
  return saveOperation(
    s,
    userId,
    "assignment.set",
    input.idempotencyKey,
    input,
    {
      scopeId: input.scopeId,
      assigneeMemberId: input.assigneeMemberId,
      version: input.expectedVersion + 1,
    },
    {
      workspaceId: input.workspaceId,
      scopeId: input.scopeId,
      capability: "assign",
      write: true,
    }
  );
}

export async function previewInvite(
  s: Sql,
  userId: number,
  input: { token: string }
) {
  const u = await actor(s, userId, true);
  const row = found(
    await one<{
      workspaceId: number;
      email: string;
      role: string;
      status: string;
      expiresAt: number;
      inviterUserId: number;
    }>(
      s,
      "SELECT workspaceId,email,role,status,expiresAt,inviterUserId FROM messaging_invitations WHERE tokenHash=?",
      [hash(input.token)]
    )
  );
  if (
    row.status !== "pending" ||
    !invitationValid(u.email, u.emailVerified, row.email, row.expiresAt, s.now)
  )
    fail("NOT_FOUND");
  const workspace = found(
    await one<Workspace>(s, "SELECT * FROM messaging_workspaces WHERE id=?", [
      row.workspaceId,
    ])
  );
  if (
    workspace.ownerUserId !== row.inviterUserId ||
    (await entitlement(s, workspace.ownerUserId)).tier !== "enterprise"
  )
    fail("NOT_FOUND");
  return {
    workspaceName: workspace.name,
    role: row.role,
    expiresAt: Number(row.expiresAt),
    historySharedAutomatically: false,
    seatPurchaseRequired: false,
  };
}
