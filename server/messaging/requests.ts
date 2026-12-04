import {
  actor,
  ensureMailbox,
  ownMailbox,
  requireAllowedContact,
  type Mailbox,
} from "./auth";
import {
  admission,
  attempt,
  introduction,
  POLICY,
  quotas,
  risk,
} from "./policy";
import {
  audit,
  count,
  DAY,
  fail,
  found,
  one,
  page,
  replay,
  saveOperation,
  type Sql,
  transaction,
} from "./store";
import { append, newThread } from "./threads";
import { clearBlockedAlerts, clearRequestAlert, notifyRequestOwner, notifyThreadOwner } from "./notifications";
export type Recipient =
  | { profileType: "artist" | "venue"; profileId: number }
  | { mailboxId: number };
export type CreateRequest = {
  senderMailboxId: number;
  recipient: Recipient;
  purpose: "general" | "booking";
  intro: string;
  inquiry?: {
    eventDate?: string;
    dateFlexible?: boolean;
    location?: string;
    description?: string;
    budget?: string;
    currency?: string;
  };
  idempotencyKey: string;
};
export type RequestRow = {
  id: number;
  senderMailboxId: number;
  recipientMailboxId: number;
  actorUserId: number;
  intro: string;
  purpose: string;
  inquiry: unknown;
  state: string;
  visibility: string;
  reason: string | null;
  version: number;
  threadId: number | null;
  createdAt: number;
  expiresAt: number;
  decidedAt: number | null;
};
export type Edge = {
  id: number;
  pendingRequestId: number | null;
  acceptedThreadId: number | null;
  cooldownUntil: number | null;
};
export async function recipient(s: Sql, ref: Recipient) {
  if ("mailboxId" in ref)
    return found(
      await one<Mailbox>(s, "SELECT * FROM messaging_mailboxes WHERE id=?", [
        ref.mailboxId,
      ])
    );
  const table =
    ref.profileType === "artist" ? "artist_profiles" : "venue_profiles";
  const profile = found(
    await one<{ userId: number }>(s, `SELECT userId FROM ${table} WHERE id=?`, [
      ref.profileId,
    ])
  );
  return ensureMailbox(s, profile.userId);
}
export async function resolveRecipient(s: Sql, userId: number, ref: Recipient) {
  await actor(s, userId);
  const mb = await recipient(s, ref);
  const u = await actor(s, mb.ownerUserId);
  return {
    mailboxId: mb.id,
    displayName: u.name ?? "Member",
    acceptsGeneralRequests: !mb.protectedMode,
    acceptsBookingInquiries: !mb.protectedMode || !!mb.inquiriesOpen,
  };
}
export async function edge(s: Sql, a: number, b: number) {
  await s.run(
    "INSERT IGNORE INTO messaging_edges (senderMailboxId,recipientMailboxId) VALUES (?,?)",
    [a, b]
  );
  return found(
    await one<Edge>(
      s,
      "SELECT * FROM messaging_edges WHERE senderMailboxId=? AND recipientMailboxId=? FOR UPDATE",
      [a, b]
    )
  );
}
async function closePending(
  s: Sql,
  r: RequestRow,
  state: string,
  actorId: number,
  cooldown: number
) {
  await s.run(
    "UPDATE messaging_requests SET state=?,version=version+1,decidedAt=?,decisionActorId=? WHERE id=?",
    [state, s.now, actorId, r.id]
  );
  await s.run(
    "UPDATE messaging_edges SET pendingRequestId=NULL,cooldownUntil=GREATEST(COALESCE(cooldownUntil,0),?) WHERE senderMailboxId=? AND recipientMailboxId=?",
    [s.now + cooldown, r.senderMailboxId, r.recipientMailboxId]
  );
  await s.run(
    "INSERT INTO messaging_actor_contacts (actorUserId,recipientMailboxId,cooldownUntil) VALUES (?,?,?) ON DUPLICATE KEY UPDATE cooldownUntil=GREATEST(COALESCE(cooldownUntil,0),VALUES(cooldownUntil))",
    [r.actorUserId, r.recipientMailboxId, s.now + cooldown]
  );
  await clearRequestAlert(s, r.id, r.recipientMailboxId);
}
export async function expire(s: Sql, r: RequestRow) {
  if (r.state === "pending" && r.expiresAt <= s.now) {
    // Expiry cooldown starts at actual expiry, not each later list operation.
    const savedNow = s.now;
    s.now = r.expiresAt;
    try {
      await closePending(s, r, "expired", 0, DAY);
    } finally {
      s.now = savedNow;
    }
    r.state = "expired";
    r.version++;
    await audit(s, 0, "request.expired", r.id);
  }
}
export async function createRequest(
  userId: number,
  input: CreateRequest,
  ip?: string
) {
  if (process.env.MESSAGING_REQUESTS_ENABLED === "false")
    fail("FORBIDDEN", "New message requests are temporarily unavailable");
  input = { ...input, intro: input.intro.normalize("NFC").trim() };
  // Canonicalize display text only after durable burst debit; raw payload is hashed,
  // never stored in the operation record. Strict input size bounds exist at router.
  await transaction(async s => {
    await ownMailbox(s, userId, input.senderMailboxId);
    // Bounded lazy fingerprint erasure, not request/body deletion. No scheduler.
    const old = await s.rows<{ id: number }>(
      "SELECT id FROM messaging_requests WHERE createdAt<? AND fingerprint<>'' ORDER BY id LIMIT 200",
      [s.now - (25 * DAY) / 24]
    );
    if (old.length)
      await s.run(
        `UPDATE messaging_requests SET fingerprint='',trigrams=JSON_ARRAY() WHERE id IN (${old.map(() => "?").join(",")})`,
        old.map(r => r.id)
      );
    const expired = await s.rows<RequestRow>(
      "SELECT * FROM messaging_requests WHERE senderMailboxId=? AND state='pending' AND expiresAt<=? LIMIT 100",
      [input.senderMailboxId, s.now]
    );
    for (const r of expired) await expire(s, r);
  });
  const prior = await attempt(
    userId,
    input.senderMailboxId,
    input.idempotencyKey,
    input,
    ip
  );
  if (prior) {
    await transaction(async s => {
      const sender = await ownMailbox(s, userId, input.senderMailboxId);
      const to = await recipient(s, input.recipient);
      await requireAllowedContact(s, userId, sender, to, input.purpose);
    });
    return prior;
  }
  const intro = introduction(input.intro);
  return transaction(async s => {
    await actor(s, userId, true);
    const sender = await ownMailbox(s, userId, input.senderMailboxId);
    const to = await recipient(s, input.recipient);
    if (sender.id === to.id) fail("BAD_REQUEST", "Choose another account");
    await requireAllowedContact(s, userId, sender, to, input.purpose);
    const repeated = await replay<{
      requestId: number;
      state: string;
      version: number;
    }>(s, userId, "request.create", input.idempotencyKey, input);
    if (repeated) return repeated;
    let e = await edge(s, sender.id, to.id);
    if (e.pendingRequestId) {
      const pending = await one<RequestRow>(
        s,
        "SELECT * FROM messaging_requests WHERE id=?",
        [e.pendingRequestId]
      );
      if (pending) await expire(s, pending);
      e = await edge(s, sender.id, to.id);
    }
    const ac = await one<{ cooldownUntil: number | null }>(
      s,
      "SELECT cooldownUntil FROM messaging_actor_contacts WHERE actorUserId=? AND recipientMailboxId=?",
      [userId, to.id]
    );
    if (e.pendingRequestId) fail("CONFLICT", "A request is already pending");
    if (e.acceptedThreadId) fail("CONFLICT", "Use the existing conversation");
    if ((e.cooldownUntil ?? 0) > s.now || (ac?.cooldownUntil ?? 0) > s.now)
      fail("FORBIDDEN", "This account is not accepting this request");
    await quotas(s, userId, sender.id);
    const decision = await risk(s, userId, sender.id, to.id, intro);
    const ru = await actor(s, to.ownerUserId);
    const reputationEligible =
      ru.emailVerified &&
      +new Date(ru.createdAt) <= s.now - 30 * DAY &&
      (await count(
        s,
        "SELECT COUNT(*) n FROM messaging_requests WHERE (senderMailboxId=? OR recipientMailboxId=?) AND state='accepted' AND decidedAt<=?",
        [to.id, to.id, s.now - 7 * DAY]
      )) > 0;
    const r = await s.run(
      "INSERT INTO messaging_requests (senderMailboxId,recipientMailboxId,actorUserId,intro,purpose,inquiry,visibility,reason,createdAt,expiresAt,fingerprint,trigrams,keyGeneration,reputationEligible) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
      [
        sender.id,
        to.id,
        userId,
        intro,
        input.purpose,
        input.inquiry ? JSON.stringify(input.inquiry) : null,
        decision.score >= 40 ? "hidden" : "normal",
        decision.score >= 40 ? "Repeated unsolicited introduction" : null,
        s.now,
        s.now + 30 * DAY,
        decision.fp.fingerprint,
        JSON.stringify(decision.fp.trigrams),
        decision.fp.keyGeneration,
        reputationEligible,
      ]
    );
    await s.run("UPDATE messaging_edges SET pendingRequestId=? WHERE id=?", [
      r.insertId,
      e.id,
    ]);
    for (const principal of [`actor:${userId}`, `mailbox:${sender.id}`])
      await admission(s, principal, "request", r.insertId);
    await s.run(
      "INSERT INTO messaging_risk_decisions (requestId,policyVersion,score,signals,reviewRequired) VALUES (?,?,?,?,?)",
      [
        r.insertId,
        POLICY,
        decision.score,
        JSON.stringify(decision.signals),
        decision.score >= 70,
      ]
    );
    await audit(s, userId, "request.created", r.insertId);
    await notifyRequestOwner(s, r.insertId, to);
    // In-app only, in this successful mutation's transaction. No email/provider IO.
    return saveOperation(
      s,
      userId,
      "request.create",
      input.idempotencyKey,
      input,
      { requestId: r.insertId, state: "pending", version: 1 },
      { mailboxId: sender.id, capability: "owner" }
    );
  });
}
export async function requestsList(
  s: Sql,
  userId: number,
  input: {
    mailboxId: number;
    direction: "incoming" | "outgoing";
    visibility: "normal" | "hidden";
    state: "pending" | "accepted" | "declined" | "cancelled" | "expired";
    cursor?: number;
    limit: number;
  }
) {
  await ownMailbox(s, userId, input.mailboxId);
  const col =
    input.direction === "incoming" ? "recipientMailboxId" : "senderMailboxId";
  const rows = await s.rows<RequestRow>(
    `SELECT * FROM messaging_requests WHERE ${col}=? AND state=? ${input.direction === "incoming" ? "AND visibility=?" : ""} AND id<? ORDER BY id DESC LIMIT ?`,
    [
      input.mailboxId,
      input.state,
      ...(input.direction === "incoming" ? [input.visibility] : []),
      input.cursor ?? 2147483647,
      input.limit + 1,
    ]
  );
  for (const r of rows) await expire(s, r);
  const dto = rows
    .filter(x => x.state === input.state)
    .map(r => ({
      requestId: r.id,
      senderMailboxId: r.senderMailboxId,
      recipientMailboxId: r.recipientMailboxId,
      intro: r.intro,
      purpose: r.purpose,
      inquiry: r.inquiry,
      state: r.state,
      version: r.version,
      threadId: r.threadId,
      createdAt: Number(r.createdAt),
      expiresAt: Number(r.expiresAt),
      ...(input.direction === "incoming"
        ? { visibility: r.visibility, reason: r.reason }
        : {}),
    }));
  const result = page(dto, input.limit, x => x.requestId);
  // Preserve progress if lazy expiration removed an entire page.
  if (!result.nextCursor && rows.length > input.limit)
    result.nextCursor = rows[rows.length - 1]!.id;
  return result;
}
export async function decide(
  s: Sql,
  userId: number,
  input: {
    requestId: number;
    action: "accept" | "decline" | "hide" | "restore" | "block";
    expectedVersion: number;
    idempotencyKey: string;
  }
) {
  const r = found(
    await one<RequestRow>(s, "SELECT * FROM messaging_requests WHERE id=?", [
      input.requestId,
    ])
  );
  const to = await ownMailbox(s, userId, r.recipientMailboxId);
  const authorization = { mailboxId: to.id, capability: "owner" as const };
  const prior = await replay<{
    requestId: number;
    state: string;
    version: number;
    threadId: number | null;
  }>(s, userId, "request.decide", input.idempotencyKey, input);
  if (prior) return prior;
  await expire(s, r);
  if (r.version !== input.expectedVersion) fail("CONFLICT", "Version changed");
  if (r.state !== "pending") fail("CONFLICT", "Request is no longer pending");
  await edge(s, r.senderMailboxId, r.recipientMailboxId);
  let threadId = r.threadId,
    state = r.state;
  if (input.action === "hide" || input.action === "restore") {
    await s.run(
      "UPDATE messaging_requests SET visibility=?,version=version+1 WHERE id=?",
      [input.action === "hide" ? "hidden" : "normal", r.id]
    );
    if (input.action === "hide") await clearRequestAlert(s, r.id, to.id);
    // Restoring visibility is not a new request and must not resurrect dismissal.
  } else if (input.action === "accept") {
    await actor(s, userId, true);
    const from = found(
      await one<Mailbox>(s, "SELECT * FROM messaging_mailboxes WHERE id=?", [
        r.senderMailboxId,
      ])
    );
    await requireAllowedContact(s, r.actorUserId, from, to);
    const t = await newThread(s, from.id, to.id);
    threadId = t.id;
    state = "accepted";
    const side = found(
      await one<{ id: number }>(
        s,
        "SELECT id FROM messaging_sides WHERE threadId=? AND mailboxId=?",
        [t.id, from.id]
      )
    );
    await append(s, {
      threadId: t.id,
      sideId: side.id,
      actorId: r.actorUserId,
      body: r.intro,
      introRequestId: r.id,
    });
    // Crossing requests remain private pending introductions until each is accepted.
    for (const [a, b] of [
      [from.id, to.id],
      [to.id, from.id],
    ]) {
      const e = await edge(s, a, b);
      await s.run("UPDATE messaging_edges SET acceptedThreadId=? WHERE id=?", [
        t.id,
        e.id,
      ]);
    }
    const recipientActor = await actor(s, to.ownerUserId);
    const eligible =
      recipientActor.emailVerified &&
      +new Date(recipientActor.createdAt) <= s.now - 30 * DAY &&
      (await count(
        s,
        "SELECT COUNT(*) n FROM messaging_requests WHERE (senderMailboxId=? OR recipientMailboxId=?) AND state='accepted' AND decidedAt<=?",
        [to.id, to.id, s.now - 7 * DAY]
      )) > 0;
    await s.run(
      "UPDATE messaging_requests SET state='accepted',threadId=?,version=version+1,decidedAt=?,decisionActorId=?,reputationEligible=? WHERE id=?",
      [t.id, s.now, userId, eligible, r.id]
    );
    await s.run(
      "UPDATE messaging_edges SET pendingRequestId=NULL WHERE senderMailboxId=? AND recipientMailboxId=?",
      [from.id, to.id]
    );
    await clearRequestAlert(s, r.id, to.id);
    await notifyThreadOwner(s, t.id, from, "accepted");
  } else {
    state = "declined";
    await closePending(s, r, state, userId, 30 * DAY);
    if (input.action === "block") {
      for (const [type, id] of [
        ["actor", r.actorUserId],
        ["mailbox", r.senderMailboxId],
      ] as const)
        await s.run(
          "INSERT IGNORE INTO messaging_blocks (mailboxId,principalType,principalId,createdBy,createdAt) VALUES (?,?,?,?,?)",
          [to.id, type, id, userId, s.now]
        );
      await s.run(
        "UPDATE messaging_requests SET negativeOutcome=1,decidedAt=COALESCE(decidedAt,?) WHERE id=?",
        [s.now, r.id]
      );
      await clearBlockedAlerts(s, to.id, "actor", r.actorUserId);
      await clearBlockedAlerts(s, to.id, "mailbox", r.senderMailboxId);
    }
  }
  await audit(s, userId, `request.${input.action}`, r.id);
  return saveOperation(
    s,
    userId,
    "request.decide",
    input.idempotencyKey,
    input,
    { requestId: r.id, state, version: r.version + 1, threadId },
    authorization
  );
}
export async function cancel(
  s: Sql,
  userId: number,
  input: { requestId: number; expectedVersion: number; idempotencyKey: string }
) {
  const r = found(
    await one<RequestRow>(s, "SELECT * FROM messaging_requests WHERE id=?", [
      input.requestId,
    ])
  );
  await ownMailbox(s, userId, r.senderMailboxId);
  const prior = await replay<{
    requestId: number;
    state: string;
    version: number;
  }>(s, userId, "request.cancel", input.idempotencyKey, input);
  if (prior) return prior;
  await expire(s, r);
  if (r.version !== input.expectedVersion || r.state !== "pending")
    fail("CONFLICT", "Request changed");
  await closePending(s, r, "cancelled", userId, DAY);
  await audit(s, userId, "request.cancelled", r.id);
  return saveOperation(
    s,
    userId,
    "request.cancel",
    input.idempotencyKey,
    input,
    { requestId: r.id, state: "cancelled", version: r.version + 1 },
    { mailboxId: r.senderMailboxId }
  );
}
export async function block(
  s: Sql,
  userId: number,
  input: {
    mailboxId: number;
    principalType: "actor" | "mailbox";
    principalId: number;
    blocked: boolean;
    idempotencyKey: string;
  }
) {
  await ownMailbox(s, userId, input.mailboxId);
  const prior = await replay<{ success: true }>(
    s,
    userId,
    "safety.block",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  // Require a delivered relationship; do not offer a private identity enumeration oracle.
  const related = await one(
    s,
    `SELECT r.id FROM messaging_requests r WHERE (r.recipientMailboxId=? OR r.senderMailboxId=?) AND ${input.principalType === "actor" ? "r.actorUserId=?" : "(r.senderMailboxId=? OR r.recipientMailboxId=?)"} LIMIT 1`,
    [
      input.mailboxId,
      input.mailboxId,
      input.principalId,
      ...(input.principalType === "mailbox" ? [input.principalId] : []),
    ]
  );
  const conversation = await one(
    s,
    `SELECT side.id FROM messaging_sides side JOIN messaging_sides other ON other.threadId=side.threadId JOIN messaging_mailboxes mb ON mb.id=other.mailboxId WHERE side.mailboxId=? AND other.id<>side.id AND ${input.principalType === "actor" ? "mb.ownerUserId" : "other.mailboxId"}=? LIMIT 1`,
    [input.mailboxId, input.principalId]
  );
  const staffMessage =
    input.principalType === "actor"
      ? await one(
          s,
          "SELECT m.id FROM messaging_messages m JOIN messaging_sides side ON side.threadId=m.threadId WHERE side.mailboxId=? AND m.fromSideId<>side.id AND m.actorUserId=? LIMIT 1",
          [input.mailboxId, input.principalId]
        )
      : undefined;
  if (!related && !conversation && !staffMessage) fail("NOT_FOUND");
  if (input.blocked)
    await s.run(
      "INSERT IGNORE INTO messaging_blocks (mailboxId,principalType,principalId,createdBy,createdAt) VALUES (?,?,?,?,?)",
      [input.mailboxId, input.principalType, input.principalId, userId, s.now]
    );
  else
    await s.run(
      "DELETE FROM messaging_blocks WHERE mailboxId=? AND principalType=? AND principalId=?",
      [input.mailboxId, input.principalType, input.principalId]
    );
  if (input.blocked)
    await clearBlockedAlerts(s, input.mailboxId, input.principalType, input.principalId);
  await audit(
    s,
    userId,
    input.blocked ? "safety.blocked" : "safety.unblocked",
    input.principalId
  );
  return saveOperation(
    s,
    userId,
    "safety.block",
    input.idempotencyKey,
    input,
    { success: true as const },
    { mailboxId: input.mailboxId }
  );
}
export async function report(
  s: Sql,
  userId: number,
  input: {
    mailboxId: number;
    requestId?: number;
    messageId?: number;
    reason: "spam" | "harassment" | "other";
    idempotencyKey: string;
  }
) {
  await ownMailbox(s, userId, input.mailboxId);
  const prior = await replay<{ reportId: number }>(
    s,
    userId,
    "safety.report",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  if (input.requestId) {
    const r = found(
      await one<RequestRow>(
        s,
        "SELECT * FROM messaging_requests WHERE id=? AND recipientMailboxId=?",
        [input.requestId, input.mailboxId]
      )
    );
    if (input.reason === "spam") {
      await s.run(
        "UPDATE messaging_requests SET negativeOutcome=1,decidedAt=COALESCE(decidedAt,?) WHERE id=?",
        [s.now, r.id]
      );
      await clearRequestAlert(s, r.id, r.recipientMailboxId);
    }
  } else {
    found(
      await one(
        s,
        "SELECT m.id FROM messaging_messages m JOIN messaging_sides side ON side.threadId=m.threadId WHERE m.id=? AND side.mailboxId=? AND m.fromSideId<>side.id",
        [input.messageId, input.mailboxId]
      )
    );
  }
  const result = await s.run(
    "INSERT INTO messaging_reports (reporterUserId,mailboxId,requestId,messageId,reason,createdAt) VALUES (?,?,?,?,?,?)",
    [
      userId,
      input.mailboxId,
      input.requestId ?? null,
      input.messageId ?? null,
      input.reason,
      s.now,
    ]
  );
  await audit(s, userId, "safety.reported", result.insertId);
  return saveOperation(
    s,
    userId,
    "safety.report",
    input.idempotencyKey,
    input,
    { reportId: result.insertId },
    { mailboxId: input.mailboxId }
  );
}
