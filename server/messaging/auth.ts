import { grantLossGeneration, type GrantHistoryEntry } from "../services/billingAuthorizationGeneration";
import type { User, UserSubscription } from "../../drizzle/schema";
import { getEffectiveSubscriptionTier } from "../../shared/subscriptionEntitlements";
import { resolveComplimentarySubscription } from "../services/complimentaryAccessResolution";
import type { GrantState } from "../../shared/complimentaryAccess";
import { resolveOwnerSubscription } from "../services/ownerSubscriptionAccess";
import {
  audit,
  DAY,
  fail,
  found,
  hash,
  one,
  type Authorization,
  type Sql,
} from "./store";
export type Actor = Pick<
  User,
  "id" | "email" | "emailVerified" | "name" | "openId" | "createdAt"
>;
export type Mailbox = {
  id: number;
  ownerUserId: number;
  protectedMode: boolean;
  inquiriesOpen: boolean;
  digest: string;
  timezone: string;
  version: number;
};
export type Workspace = {
  id: number;
  ownerUserId: number;
  name: string;
  authRevision: number;
  entitlementKey: string;
};
export type Member = {
  id: number;
  userId: number;
  workspaceId: number;
  role: "owner" | "manager" | "agent";
  status: string;
  revision: number;
};
export type Scope = {
  id: number;
  sideId: number;
  workspaceId: number;
  visibleFromSeq: number;
  noteSeq: number;
  privateRevision: number;
  version: number;
  assigneeMemberId: number | null;
  assignmentVersion: number;
};
export type Grant = {
  id: number;
  memberId: number;
  scopeId: number;
  visibleFromSeq: number;
  canRead: boolean;
  canSend: boolean;
  canNote: boolean;
  canAssign: boolean;
  active: boolean;
  version: number;
};
export type Thread = {
  id: number;
  bookingId: number | null;
  kind: string;
  publicSeq: number;
  publicRevision: number;
  lastPublicAt: number | null;
  lastPublicMessageId: number | null;
};
export type Side = { id: number; threadId: number; mailboxId: number };
export async function actor(
  s: Sql,
  id: number,
  verified = false
): Promise<Actor> {
  const u = found(
    await one<Actor>(
      s,
      `SELECT id,email,emailVerified,name,openId,createdAt FROM users WHERE id=? ${s.readOnly ? "LOCK IN SHARE MODE" : "FOR UPDATE"}`,
      [id]
    )
  );
  if (verified && (!u.emailVerified || !u.email))
    fail("FORBIDDEN", "VERIFY_EMAIL_REQUIRED");
  return { ...u, emailVerified: !!u.emailVerified };
}
export async function ensureMailbox(s: Sql, userId: number): Promise<Mailbox> {
  await actor(s, userId);
  if (s.readOnly) {
    const existing = await one<Mailbox>(s,
      "SELECT * FROM messaging_mailboxes WHERE ownerUserId=?", [userId]);
    if (existing) return existing;
  }
  await s.run(
    "INSERT IGNORE INTO messaging_mailboxes (ownerUserId,createdAt) VALUES (?,?)",
    [userId, s.now]
  );
  return found(
    await one<Mailbox>(
      s,
      "SELECT * FROM messaging_mailboxes WHERE ownerUserId=?",
      [userId]
    )
  );
}
export async function ownMailbox(
  s: Sql,
  userId: number,
  mailboxId: number
): Promise<Mailbox> {
  const m = found(
    await one<Mailbox>(
      s,
      "SELECT * FROM messaging_mailboxes WHERE id=? AND ownerUserId=?",
      [mailboxId, userId]
    )
  );
  return m;
}
export async function entitlement(s: Sql, userId: number) {
  const u = await actor(s, userId);
  const subscription = await one<UserSubscription>(
    s,
    `SELECT * FROM user_subscriptions WHERE userId=? ${s.readOnly ? "LOCK IN SHARE MODE" : "FOR UPDATE"}`,
    [userId]
  );
  const grant = await one<GrantState>(
    s,
    `SELECT * FROM complimentary_access_grants WHERE userId=? ${s.readOnly ? "LOCK IN SHARE MODE" : "FOR UPDATE"}`,
    [userId]
  );
  const owner = resolveOwnerSubscription(
    { ...u, emailVerified: !!u.emailVerified },
    subscription ?? null
  );
  const projection = resolveComplimentarySubscription(
    userId,
    owner,
    grant ?? null,
    new Date(s.now)
  );
  const tier = getEffectiveSubscriptionTier(projection, new Date(s.now));
  // Billing renewal dates and access-source switches are not authorization
  // generations. A persisted effective Enterprise loss is; re-upgrade requires
  // explicit member/grant review instead of silently restoring delegation.
  const billingRevision = await one<{ authorizationRevision: number }>(s,
    "SELECT authorizationRevision FROM billing_projections WHERE userId=? LOCK IN SHARE MODE", [userId]);
  const grantEvents = await s.rows<GrantHistoryEntry>(
    "SELECT id,action,tier,expiresAt,createdAt FROM complimentary_access_events WHERE userId=? ORDER BY id ASC LOCK IN SHARE MODE", [userId]);
  const grantGeneration = grantLossGeneration(grantEvents);
  const key = hash({ tier, authorizationRevision: billingRevision?.authorizationRevision ?? 1,
    ...(grantGeneration ? { grantLossGeneration: grantGeneration } : {}) });
  return { tier, key };
}
export async function workspaceAccess(
  s: Sql,
  userId: number,
  workspaceId: number,
  ownerOnly = false,
  write = false
) {
  const workspace = found(
    await one<Workspace>(s, "SELECT * FROM messaging_workspaces WHERE id=?", [
      workspaceId,
    ])
  );
  const isOwner = workspace.ownerUserId === userId;
  const e = await entitlement(s, workspace.ownerUserId);
  // Freeze persisted delegation; no silent restoration following upgrade.
  if (e.tier !== "enterprise" || workspace.entitlementKey !== e.key) {
    s.onDenied?.(fresh => refreshActorWorkspaces(fresh, userId));
    if (await freezeDelegation(s, userId, workspaceId)) workspace.authRevision++;
  }
  const member = await one<Member>(
    s,
    "SELECT * FROM messaging_members WHERE workspaceId=? AND userId=? AND status='active'",
    [workspaceId, userId]
  );
  if (
    !isOwner &&
    (!member || e.tier !== "enterprise" || workspace.entitlementKey !== e.key)
  )
    fail("NOT_FOUND");
  if (ownerOnly && !isOwner) fail("NOT_FOUND");
  if (write && e.tier !== "enterprise") fail("FORBIDDEN", "FEATURE_REQUIRED");
  if (write && workspace.entitlementKey !== e.key && !isOwner)
    fail("NOT_FOUND");
  return {
    workspace,
    member: found(member),
    isOwner,
    enterprise: e.tier === "enterprise",
    entitlementKey: e.key,
  };
}
export async function sideAccess(
  s: Sql,
  userId: number,
  input: { threadId: number; sideId: number; workspaceId?: number },
  capability: "read" | "send" = "read"
) {
  const side = found(
    await one<Side>(
      s,
      "SELECT * FROM messaging_sides WHERE id=? AND threadId=?",
      [input.sideId, input.threadId]
    )
  );
  const mailbox = found(
    await one<Mailbox>(s, "SELECT * FROM messaging_mailboxes WHERE id=?", [
      side.mailboxId,
    ])
  );
  const thread = found(
    await one<Thread>(s, "SELECT * FROM messaging_threads WHERE id=?", [
      input.threadId,
    ])
  );
  if (input.workspaceId === undefined) {
    if (mailbox.ownerUserId !== userId) fail("NOT_FOUND");
    return {
      side,
      mailbox,
      thread,
      floor: 1,
      authRevision: mailbox.version,
      canSend: true,
    };
  }
  const team = await scopeAccess(
    s,
    userId,
    { workspaceId: input.workspaceId, sideId: input.sideId },
    capability === "send" ? "send" : "read",
    capability === "send"
  );
  return {
    side,
    mailbox,
    thread,
    floor: team.floor,
    authRevision:
      team.workspace.authRevision +
      team.scope.version +
      (team.grant?.version ?? 0),
    canSend: team.isOwner || !!team.grant?.canSend,
  };
}
export async function scopeAccess(
  s: Sql,
  userId: number,
  input: { workspaceId: number; scopeId?: number; sideId?: number },
  capability: "read" | "send" | "note" | "assign" = "note",
  write = false
) {
  const scope = found(
    await one<Scope>(
      s,
      `SELECT * FROM messaging_scopes WHERE workspaceId=? AND ${input.scopeId !== undefined ? "id" : "sideId"}=?`,
      [input.workspaceId, input.scopeId ?? input.sideId]
    )
  );
  if (input.sideId !== undefined && scope.sideId !== input.sideId)
    fail("NOT_FOUND");
  const w = await workspaceAccess(s, userId, input.workspaceId, false, write);
  const side = found(
    await one<Side>(s, "SELECT * FROM messaging_sides WHERE id=?", [
      scope.sideId,
    ])
  );
  const mailbox = found(
    await one<Mailbox>(s, "SELECT * FROM messaging_mailboxes WHERE id=?", [
      side.mailboxId,
    ])
  );
  // A workspace belongs only to its owner's side, never to the counterpart side.
  if (mailbox.ownerUserId !== w.workspace.ownerUserId) fail("NOT_FOUND");
  const grant = await one<Grant>(
    s,
    "SELECT * FROM messaging_grants WHERE scopeId=? AND memberId=? AND active=1",
    [scope.id, w.member.id]
  );
  if (
    !w.isOwner &&
    (!grant?.canRead ||
      (capability === "send" && !grant.canSend) ||
      (capability === "note" && !grant.canNote) ||
      (capability === "assign" && !grant.canAssign))
  )
    fail("NOT_FOUND");
  return {
    ...w,
    scope,
    side,
    mailbox,
    grant,
    floor: w.isOwner
      ? 1
      : Math.max(scope.visibleFromSeq, grant!.visibleFromSeq),
  };
}
export async function authorizeOperation(
  s: Sql,
  userId: number,
  authorization: Authorization
) {
  if (authorization.capability === "owner" && authorization.workspaceId)
    return workspaceAccess(
      s,
      userId,
      authorization.workspaceId,
      true,
      !!authorization.write
    );
  if (authorization.capability === "workspaceOwner")
    return workspaceAccess(
      s,
      userId,
      authorization.workspaceId!,
      true,
      !!authorization.write
    );
  if (authorization.scopeId && authorization.workspaceId)
    return scopeAccess(
      s,
      userId,
      {
        scopeId: authorization.scopeId,
        workspaceId: authorization.workspaceId,
      },
      authorization.capability === "assign" ? "assign" : "note",
      !!authorization.write
    );
  if (authorization.capability === "send") await actor(s, userId, true);
  if (authorization.sideId && authorization.threadId)
    return sideAccess(
      s,
      userId,
      {
        sideId: authorization.sideId,
        threadId: authorization.threadId,
        workspaceId: authorization.workspaceId,
      },
      authorization.capability === "send" ? "send" : "read"
    );
  if (authorization.mailboxId)
    return ownMailbox(s, userId, authorization.mailboxId);
  if (authorization.workspaceId)
    return workspaceAccess(s, userId, authorization.workspaceId);
  return actor(s, userId);
}
export async function requireAllowedContact(
  s: Sql,
  actorId: number,
  sender: Mailbox,
  recipient: Mailbox,
  purpose?: string
) {
  const blocked = await one(
    s,
    `SELECT id FROM messaging_blocks WHERE (mailboxId=? AND ((principalType='actor' AND principalId=?) OR (principalType='mailbox' AND principalId=?))) OR (mailboxId=? AND ((principalType='actor' AND principalId=?) OR (principalType='mailbox' AND principalId=?))) LIMIT 1`,
    [
      recipient.id,
      actorId,
      sender.id,
      sender.id,
      recipient.ownerUserId,
      recipient.id,
    ]
  );
  const restriction = await one<{ restrictedUntil: number | null }>(
    s,
    "SELECT restrictedUntil FROM messaging_actor_state WHERE userId=?",
    [actorId]
  );
  const minor = await one(
    s,
    "SELECT id FROM nil_athlete_compliance_profiles WHERE athleteUserId IN (?,?,?) AND isMinor=1 LIMIT 1",
    [actorId, sender.ownerUserId, recipient.ownerUserId]
  );
  if (
    blocked ||
    minor ||
    (restriction?.restrictedUntil && restriction.restrictedUntil > s.now) ||
    (purpose &&
      recipient.protectedMode &&
      (purpose === "general" || !recipient.inquiriesOpen))
  )
    fail("FORBIDDEN", "This account is not accepting this request");
}
export async function observeVerification(s: Sql, u: Actor) {
  await s.run(
    "INSERT IGNORE INTO messaging_actor_state (userId,verifiedObservedAt) VALUES (?,?)",
    [u.id, u.emailVerified ? s.now : null]
  );
  if (u.emailVerified)
    await s.run(
      "UPDATE messaging_actor_state SET verifiedObservedAt=COALESCE(verifiedObservedAt,?) WHERE userId=?",
      [s.now, u.id]
    );
  return found(
    await one<{
      verifiedObservedAt: number | null;
      restrictedUntil: number | null;
      confirmedEnforcementAt: number | null;
    }>(s, "SELECT * FROM messaging_actor_state WHERE userId=?", [u.id])
  );
}
export async function established(s: Sql, userId: number, mailboxId?: number) {
  const u = await actor(s, userId);
  const state = await observeVerification(s, u);
  if (
    !u.emailVerified ||
    +new Date(u.createdAt) > s.now - 14 * DAY ||
    !state.verifiedObservedAt ||
    state.verifiedObservedAt > s.now - 7 * DAY ||
    (state.restrictedUntil && state.restrictedUntil > s.now) ||
    (state.confirmedEnforcementAt &&
      state.confirmedEnforcementAt > s.now - 30 * DAY)
  )
    return false;
  const rows = await s.rows<{ recipientMailboxId: number }>(
    `SELECT DISTINCT recipientMailboxId FROM messaging_requests WHERE ${mailboxId ? "senderMailboxId" : "actorUserId"}=? AND state='accepted' AND reputationEligible=1 AND decidedAt>? LIMIT 3`,
    [mailboxId ?? userId, s.now - 28 * DAY]
  );
  return rows.length >= 3;
}

/** Commit downgrade/revision invalidation even when the subsequent request is denied. */
export async function refreshActorWorkspaces(s: Sql, userId: number) {
  const workspaces = await s.rows<Workspace>(
    "SELECT DISTINCT w.* FROM messaging_workspaces w JOIN messaging_members m ON m.workspaceId=w.id WHERE w.ownerUserId=? OR (m.userId=? AND m.status='active')",
    [userId, userId]
  );
  for (const w of workspaces) {
    const e = await entitlement(s, w.ownerUserId);
    if (e.tier === "enterprise" && w.entitlementKey === e.key) continue;
    await freezeDelegation(s, userId, w.id);
  }
}

async function freezeDelegation(s: Sql, userId: number, workspaceId: number) {
  // Under S, all messaging rows are stable. Avoid even a no-op UPDATE for an
  // already-frozen workspace; an actual suspension restarts the WHOLE callback
  // under X before any write/user-lock upgrade can happen.
  if (s.readOnly && !(await one(s,
    "SELECT id FROM messaging_members WHERE workspaceId=? AND role<>'owner' AND status='active' LIMIT 1",
    [workspaceId]))) return false;
  const changed = await s.run(
    "UPDATE messaging_members SET status='suspended',revision=revision+1 WHERE workspaceId=? AND role<>'owner' AND status='active'",
    [workspaceId]);
  if (!changed.affectedRows) return false;
  await s.run(
    "UPDATE messaging_grants g JOIN messaging_scopes sc ON sc.id=g.scopeId SET g.active=0,g.version=g.version+1 WHERE sc.workspaceId=? AND g.active=1",
    [workspaceId]);
  await s.run(
    "UPDATE messaging_scopes SET assigneeMemberId=NULL,assignmentVersion=assignmentVersion+1 WHERE workspaceId=? AND assigneeMemberId IS NOT NULL",
    [workspaceId]);
  await s.run("UPDATE messaging_workspaces SET authRevision=authRevision+1 WHERE id=?", [workspaceId]);
  await audit(s, userId, "workspace.delegation_frozen", workspaceId, workspaceId);
  return true;
}
