import {
  actor,
  ensureMailbox,
  entitlement,
  ownMailbox,
  sideAccess,
  workspaceAccess,
} from "./auth";
import {
  audit,
  count,
  fail,
  found,
  one,
  page,
  replay,
  saveOperation,
  type Sql,
} from "./store";
import { plainBody } from "./policy";
export async function settingsGet(s: Sql, userId: number) {
  const mailbox = await ensureMailbox(s, userId);
  const u = await actor(s, userId);
  const e = await entitlement(s, userId);
  return {
    mailboxId: mailbox.id,
    protectedMode: !!mailbox.protectedMode,
    inquiriesOpen: !!mailbox.inquiriesOpen,
    requestDigest: mailbox.digest,
    timezone: mailbox.timezone,
    version: mailbox.version,
    verifiedEmail: !!u.emailVerified,
    effectiveTier: e.tier,
    capabilities: {
      requests: !!u.emailVerified,
      professional: ["professional", "enterprise"].includes(e.tier),
      workspaceOwner: e.tier === "enterprise",
      genericAttachments: false,
    },
  };
}
export async function settingsUpdate(
  s: Sql,
  userId: number,
  input: {
    mailboxId: number;
    protectedMode: boolean;
    inquiriesOpen: boolean;
    requestDigest: "daily" | "never";
    timezone: string;
    expectedVersion: number;
    idempotencyKey: string;
  }
) {
  const m = await ownMailbox(s, userId, input.mailboxId);
  const prior = await replay<Awaited<ReturnType<typeof settingsGet>>>(
    s,
    userId,
    "settings.update",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  try {
    new Intl.DateTimeFormat("en", { timeZone: input.timezone });
  } catch {
    fail("BAD_REQUEST", "Invalid timezone");
  }
  if (m.version !== input.expectedVersion) fail("CONFLICT", "Settings changed");
  await s.run(
    "UPDATE messaging_mailboxes SET protectedMode=?,inquiriesOpen=?,digest=?,timezone=?,version=version+1 WHERE id=? AND version=?",
    [
      input.protectedMode,
      input.inquiriesOpen,
      input.requestDigest,
      input.timezone,
      m.id,
      input.expectedVersion,
    ]
  );
  await audit(s, userId, "settings.updated", m.id);
  return saveOperation(
    s,
    userId,
    "settings.update",
    input.idempotencyKey,
    input,
    await settingsGet(s, userId),
    { mailboxId: m.id }
  );
}
export async function onboardingGet(
  s: Sql,
  userId: number,
  input: { onboardingVersion: number; workspaceId?: number }
) {
  if (input.workspaceId) await workspaceAccess(s, userId, input.workspaceId);
  const progress = await one<{
    step: string;
    action: string;
    updatedAt: number;
  }>(
    s,
    "SELECT step,action,updatedAt FROM messaging_onboarding WHERE userId=? AND workspaceId=? AND onboardingVersion=?",
    [userId, input.workspaceId ?? 0, input.onboardingVersion]
  );
  return {
    onboardingVersion: input.onboardingVersion,
    workspaceId: input.workspaceId ?? null,
    progress: progress ?? null,
  };
}
export async function onboardingSave(
  s: Sql,
  userId: number,
  input: {
    onboardingVersion: number;
    workspaceId?: number;
    step: string;
    action: "viewed" | "completed" | "skipped" | "dismissed";
    idempotencyKey: string;
  }
) {
  if (input.workspaceId) await workspaceAccess(s, userId, input.workspaceId);
  const prior = await replay<Awaited<ReturnType<typeof onboardingGet>>>(
    s,
    userId,
    "onboarding.save",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  await s.run(
    "INSERT INTO messaging_onboarding (userId,workspaceId,onboardingVersion,step,action,updatedAt) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE step=VALUES(step),action=VALUES(action),updatedAt=VALUES(updatedAt)",
    [
      userId,
      input.workspaceId ?? 0,
      input.onboardingVersion,
      input.step,
      input.action,
      s.now,
    ]
  );
  return saveOperation(
    s,
    userId,
    "onboarding.save",
    input.idempotencyKey,
    input,
    await onboardingGet(s, userId, input),
    input.workspaceId ? { workspaceId: input.workspaceId } : {}
  );
}
async function professional(s: Sql, userId: number) {
  const e = await entitlement(s, userId);
  if (!["professional", "enterprise"].includes(e.tier))
    fail("FORBIDDEN", "FEATURE_REQUIRED");
}
export type Tool = {
  id: number;
  userId: number;
  kind: string;
  sideId: number | null;
  title: string;
  body: string | null;
  dueAt: number | null;
  done: boolean;
  version: number;
};
export async function toolsList(
  s: Sql,
  userId: number,
  input: {
    kind: "saved_reply" | "label" | "reminder";
    cursor?: number;
    limit: number;
  }
) {
  await professional(s, userId);
  const rows = await s.rows<Tool>(
    "SELECT id,userId,kind,sideId,title,body,dueAt,done,version FROM messaging_tools WHERE userId=? AND kind=? AND id<? ORDER BY id DESC LIMIT ?",
    [userId, input.kind, input.cursor ?? 2147483647, input.limit + 1]
  );
  const visible = [];
  for (const t of rows) {
    if (t.sideId) {
      const side = await one<{ threadId: number }>(
        s,
        "SELECT threadId FROM messaging_sides WHERE id=?",
        [t.sideId]
      );
      if (!side) continue;
      await sideAccess(s, userId, {
        sideId: t.sideId,
        threadId: side.threadId,
      });
    }
    visible.push({ ...t, userId: undefined });
  }
  return page(visible, input.limit, x => x.id);
}
export async function toolSave(
  s: Sql,
  userId: number,
  input: {
    id?: number;
    kind: "saved_reply" | "label" | "reminder";
    threadId?: number;
    sideId?: number;
    title: string;
    body?: string;
    dueAt?: number;
    done: boolean;
    expectedVersion: number;
    idempotencyKey: string;
  }
) {
  await professional(s, userId);
  if (input.kind !== "saved_reply") {
    if (!input.sideId || !input.threadId)
      fail("BAD_REQUEST", "A thread side is required");
    const a = await sideAccess(s, userId, {
      threadId: input.threadId,
      sideId: input.sideId,
    });
    await ownMailbox(s, userId, a.mailbox.id);
  }
  const prior = await replay<{ id: number; version: number }>(
    s,
    userId,
    "tool.save",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  if (input.kind === "saved_reply" && !input.body)
    fail("BAD_REQUEST", "Reply text required");
  const body = input.body ? plainBody(input.body) : null;
  if (
    input.kind === "reminder" &&
    !input.done &&
    (!input.dueAt || input.dueAt <= s.now)
  )
    fail("BAD_REQUEST", "Choose a future reminder time");
  const old = input.id
    ? found(
        await one<Tool>(
          s,
          "SELECT * FROM messaging_tools WHERE id=? AND userId=?",
          [input.id, userId]
        )
      )
    : undefined;
  if ((old?.version ?? 0) !== input.expectedVersion)
    fail("CONFLICT", "Version changed");
  if (old && (old.kind !== input.kind || old.sideId !== (input.sideId ?? null)))
    fail("BAD_REQUEST", "Cannot move this item");
  let id = old?.id;
  if (old)
    await s.run(
      "UPDATE messaging_tools SET title=?,body=?,dueAt=?,done=?,version=version+1 WHERE id=?",
      [input.title, body, input.dueAt ?? null, input.done, old.id]
    );
  else {
    if (
      (await count(s, "SELECT COUNT(*) n FROM messaging_tools WHERE userId=?", [
        userId,
      ])) >= 500
    )
      fail("CONFLICT", "Organization item limit reached");
    id = (
      await s.run(
        "INSERT INTO messaging_tools (userId,kind,sideId,title,body,dueAt,done) VALUES (?,?,?,?,?,?,?)",
        [
          userId,
          input.kind,
          input.sideId ?? null,
          input.title,
          body,
          input.dueAt ?? null,
          input.done,
        ]
      )
    ).insertId;
  }
  return saveOperation(
    s,
    userId,
    "tool.save",
    input.idempotencyKey,
    input,
    { id: id!, version: (old?.version ?? 0) + 1 },
    input.sideId ? { threadId: input.threadId, sideId: input.sideId } : {}
  );
}
export async function toolDelete(
  s: Sql,
  userId: number,
  input: { id: number; expectedVersion: number; idempotencyKey: string }
) {
  await professional(s, userId);
  const prior = await replay<{ success: true }>(
    s,
    userId,
    "tool.delete",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  const t = found(
    await one<Tool>(
      s,
      "SELECT * FROM messaging_tools WHERE id=? AND userId=?",
      [input.id, userId]
    )
  );
  if (t.version !== input.expectedVersion) fail("CONFLICT", "Version changed");
  await s.run("DELETE FROM messaging_tools WHERE id=?", [t.id]);
  return saveOperation(
    s,
    userId,
    "tool.delete",
    input.idempotencyKey,
    input,
    { success: true as const },
    {}
  );
}
export async function metrics(s: Sql, userId: number) {
  await professional(s, userId);
  const m = await ensureMailbox(s, userId);
  const counts = await s.rows<{ state: string; count: number }>(
    "SELECT state,COUNT(*) count FROM messaging_requests WHERE senderMailboxId=? GROUP BY state",
    [m.id]
  );
  const messages = await count(
    s,
    "SELECT COUNT(*) n FROM messaging_messages m JOIN messaging_sides side ON side.id=m.fromSideId WHERE side.mailboxId=? AND m.actorUserId=?",
    [m.id, userId]
  );
  const reminders = await count(
    s,
    "SELECT COUNT(*) n FROM messaging_tools WHERE userId=? AND kind='reminder' AND done=0 AND dueAt<=?",
    [userId, s.now]
  );
  return {
    requestCounts: counts.map(r => ({
      state: r.state,
      count: Number(r.count),
    })),
    publicMessagesSent: messages,
    dueReminders: reminders,
    serverNow: s.now,
  };
}
