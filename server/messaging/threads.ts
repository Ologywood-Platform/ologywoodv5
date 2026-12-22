import { isClientBookingSource } from '../services/bookingPartyPolicy';
import {
  actor,
  ensureMailbox,
  entitlement,
  type Mailbox,
  ownMailbox,
  requireAllowedContact,
  scopeAccess,
  sideAccess,
  type Side,
  type Thread,
} from "./auth";
import { admitSend, plainBody, sendAdmissions } from "./policy";
import {
  audit,
  count,
  fail,
  found,
  json,
  one,
  page,
  publicEvent,
  replay,
  saveOperation,
  type Sql,
} from "./store";
import { clearThreadAlert, notifyThreadOwner } from "./notifications";
export type PublicMessage = {
  id: number;
  threadId: number;
  fromSideId: number;
  actorUserId: number;
  publicSeq: number;
  kind: string;
  body: string;
  approvedMetadata: unknown;
  createdAt: number;
};
export type ThreadInput = {
  threadId: number;
  sideId: number;
  workspaceId?: number;
};
export function publicDTO(m: PublicMessage) {
  return {
    id: m.id,
    threadId: m.threadId,
    fromSideId: m.fromSideId,
    actorUserId: m.actorUserId,
    publicSeq: m.publicSeq,
    kind: m.kind,
    body: m.body,
    approvedMetadata: m.approvedMetadata
      ? json(m.approvedMetadata as string)
      : null,
    createdAt: Number(m.createdAt),
  };
}
export async function newThread(
  s: Sql,
  a: number,
  b: number,
  bookingId?: number
) {
  const pair = [a, b].sort((x, y) => x - y).join(":");
  const existing = await one<Thread>(
    s,
    bookingId
      ? "SELECT * FROM messaging_threads WHERE bookingId=?"
      : "SELECT * FROM messaging_threads WHERE pairKey=?",
    [bookingId ?? pair]
  );
  if (existing) return existing;
  const result = await s.run(
    "INSERT INTO messaging_threads (kind,bookingId,pairKey,createdAt) VALUES (?,?,?,?)",
    [
      bookingId ? "booking" : "general",
      bookingId ?? null,
      bookingId ? null : pair,
      s.now,
    ]
  );
  for (const mailboxId of [a, b])
    await s.run(
      "INSERT INTO messaging_sides (threadId,mailboxId) VALUES (?,?)",
      [result.insertId, mailboxId]
    );
  return found(
    await one<Thread>(s, "SELECT * FROM messaging_threads WHERE id=?", [
      result.insertId,
    ])
  );
}
export async function append(
  s: Sql,
  input: {
    threadId: number;
    sideId: number;
    actorId: number;
    body: string;
    kind?: string;
    metadata?: unknown;
    legacyMessageId?: number;
    introRequestId?: number;
    createdAt?: number;
  }
) {
  const t = found(
    await one<Thread>(
      s,
      "SELECT * FROM messaging_threads WHERE id=? FOR UPDATE",
      [input.threadId]
    )
  );
  const seq = t.publicSeq + 1;
  const r = await s.run(
    "INSERT INTO messaging_messages (threadId,fromSideId,actorUserId,publicSeq,kind,body,approvedMetadata,legacyMessageId,introRequestId,createdAt) VALUES (?,?,?,?,?,?,?,?,?,?)",
    [
      input.threadId,
      input.sideId,
      input.actorId,
      seq,
      input.kind ?? "text",
      input.body,
      input.metadata ? JSON.stringify(input.metadata) : null,
      input.legacyMessageId ?? null,
      input.introRequestId ?? null,
      input.createdAt ?? s.now,
    ]
  );
  await s.run(
    "UPDATE messaging_threads SET publicSeq=?,lastPublicMessageId=?,lastPublicAt=? WHERE id=?",
    [seq, r.insertId, input.createdAt ?? s.now, input.threadId]
  );
  await publicEvent(s, input.threadId, "public.changed", r.insertId, seq);
  return publicDTO(
    found(
      await one<PublicMessage>(
        s,
        "SELECT id,threadId,fromSideId,actorUserId,publicSeq,kind,body,approvedMetadata,createdAt FROM messaging_messages WHERE id=?",
        [r.insertId]
      )
    )
  );
}
export async function bookingParticipants(s: Sql, bookingId: number) {
  const b = found(
    await one<{
      id: number;
      artistUserId: number;
      venueUserId: number;
      bookingSource: string;
      eventDetails: string | null;
    }>(
      s,
      `SELECT b.id,b.bookingSource,b.eventDetails,a.userId artistUserId,v.userId venueUserId FROM bookings b JOIN artist_profiles a ON a.id=b.artistId JOIN venue_profiles v ON v.id=b.venueId AND COALESCE(b.bookingSource,'') NOT IN ('client','client_booking') WHERE b.id=?`,
      [bookingId]
    )
  );
  // Client contact email and a coincidental profile numeric ID are not authenticated participation.
  if (isClientBookingSource(b.bookingSource) || b.artistUserId === b.venueUserId)
    fail("NOT_FOUND");
  return b;
}
export async function resolveBooking(
  s: Sql,
  userId: number,
  bookingId: number
) {
  const b = await bookingParticipants(s, bookingId);
  if (userId !== b.artistUserId && userId !== b.venueUserId) fail("NOT_FOUND");
  // Old calendar placeholder bookings are history, not consent for unrestricted new chat.
  const placeholder =
    b.eventDetails === "Quick inquiry from calendar" ||
    /^(Booking Inquiry|General Inquiry|Availability Check|Pricing Inquiry):/.test(
      b.eventDetails ?? ""
    );
  const [a, v] = await Promise.all([
    ensureMailbox(s, b.artistUserId),
    ensureMailbox(s, b.venueUserId),
  ]);
  const t = await newThread(s, a.id, v.id, bookingId);
  const sides = await s.rows<Side>(
    "SELECT * FROM messaging_sides WHERE threadId=?",
    [t.id]
  );
  const byOwner = new Map([
    [b.artistUserId, found(sides.find(x => x.mailboxId === a.id))],
    [b.venueUserId, found(sides.find(x => x.mailboxId === v.id))],
  ]);
  const legacy = await s.rows<{
    id: number;
    senderId: number;
    recipientId: number;
    content: string;
    messageType: string;
    metadata: unknown;
    createdAt: Date;
    isRead: boolean;
  }>(
    `SELECT m.* FROM messages m LEFT JOIN messaging_messages cm ON cm.legacyMessageId=m.id WHERE m.bookingId=? AND cm.id IS NULL AND NOT EXISTS (SELECT 1 FROM messaging_audit qa WHERE qa.action='legacy.quarantined' AND qa.entityId=m.id) ORDER BY m.createdAt,m.id LIMIT 501`,
    [bookingId]
  );
  for (const m of legacy.slice(0, 500)) {
    const side = byOwner.get(m.senderId);
    if (!side || !byOwner.has(m.recipientId) || m.recipientId === m.senderId) {
      await audit(s, userId, "legacy.quarantined", m.id);
      continue;
    }
    let metadata: unknown = null;
    if (m.messageType === "rider" && m.metadata) {
      const raw = json<Record<string, unknown>>(m.metadata as string);
      metadata = {
        riderTemplateId: raw.riderTemplateId,
        riderTemplateName: raw.riderTemplateName,
        riderTemplateData: raw.riderTemplateData,
      };
    }
    const saved = await append(s, {
      threadId: t.id,
      sideId: side.id,
      actorId: m.senderId,
      body: m.content,
      kind: m.messageType === "rider" ? "rider" : "text",
      metadata,
      legacyMessageId: m.id,
      createdAt: +new Date(m.createdAt),
    });
    // Seed an owner's cursor only over contiguous legacy reads. Never mark teammates read.
    const recipientSide = byOwner.get(m.recipientId)!;
    const unreadBefore = await count(
      s,
      "SELECT COUNT(*) n FROM messages WHERE bookingId=? AND recipientId=? AND isRead=0 AND (createdAt<? OR (createdAt=? AND id<=?))",
      [bookingId, m.recipientId, m.createdAt, m.createdAt, m.id]
    );
    if (m.isRead && !unreadBefore)
      await s.run(
        "INSERT INTO messaging_reads (sideId,userId,throughSeq) VALUES (?,?,?) ON DUPLICATE KEY UPDATE throughSeq=GREATEST(throughSeq,VALUES(throughSeq))",
        [recipientSide.id, m.recipientId, saved.publicSeq]
      );
  }
  const side = byOwner.get(userId)!;
  return {
    threadId: t.id,
    sideId: side.id,
    historySyncPending: legacy.length > 500,
    canSend: !placeholder,
  };
}
export async function synchronize(s: Sql, userId: number, input: ThreadInput) {
  const access = await sideAccess(s, userId, input);
  if (access.thread.bookingId) {
    const p = await bookingParticipants(s, access.thread.bookingId);
    const ownerId = access.mailbox.ownerUserId;
    if (ownerId !== p.artistUserId && ownerId !== p.venueUserId)
      fail("NOT_FOUND");
    return resolveBooking(s, ownerId, access.thread.bookingId);
  }
  return { historySyncPending: false, canSend: true };
}
export async function messagesList(
  s: Sql,
  userId: number,
  input: ThreadInput & { cursor?: number; limit: number }
) {
  const sync = await synchronize(s, userId, input);
  const a = await sideAccess(s, userId, input);
  const rows = await s.rows<PublicMessage>(
    "SELECT id,threadId,fromSideId,actorUserId,publicSeq,kind,body,approvedMetadata,createdAt FROM messaging_messages WHERE threadId=? AND publicSeq>=? AND publicSeq<? ORDER BY publicSeq DESC LIMIT ?",
    [input.threadId, a.floor, input.cursor ?? 2147483647, input.limit + 1]
  );
  return {
    ...page(rows.map(publicDTO), input.limit, x => x.publicSeq),
    historySyncPending: sync.historySyncPending,
  };
}
export async function send(
  s: Sql,
  userId: number,
  input: ThreadInput & { text: string; idempotencyKey: string }
) {
  const a = await sideAccess(s, userId, input, "send");
  const counterpart = found(
    await one<Mailbox>(
      s,
      "SELECT mb.* FROM messaging_sides side JOIN messaging_mailboxes mb ON mb.id=side.mailboxId WHERE side.threadId=? AND side.id<>?",
      [input.threadId, input.sideId]
    )
  );
  await requireAllowedContact(s, userId, a.mailbox, counterpart);
  // Existing authenticated booking history remains readable; new outreach/replies require verification.
  await actor(s, userId, true);
  const authorization = {
    threadId: input.threadId,
    sideId: input.sideId,
    workspaceId: input.workspaceId,
    capability: "send" as const,
  };
  const prior = await replay<ReturnType<typeof publicDTO>>(
    s,
    userId,
    "message.send",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  const sync = await synchronize(s, userId, input);
  if (sync.historySyncPending) fail("CONFLICT", "HISTORY_SYNC_REQUIRED");
  if (!sync.canSend) fail("FORBIDDEN", "Request acceptance required");
  const text = plainBody(input.text);
  await admitSend(s, userId, a.mailbox.id, input.threadId);
  let legacyId: number | undefined;
  if (a.thread.bookingId) {
    const r = await s.run(
      "INSERT INTO messages (bookingId,senderId,recipientId,content,messageType) VALUES (?,?,?,?,'text')",
      [a.thread.bookingId, userId, counterpart.ownerUserId, text]
    );
    legacyId = r.insertId;
  }
  const result = await append(s, {
    threadId: input.threadId,
    sideId: input.sideId,
    actorId: userId,
    body: text,
    legacyMessageId: legacyId,
  });
  await sendAdmissions(s, userId, a.mailbox.id, input.threadId, result.id);
  await audit(s, userId, "message.created", result.id);
  await notifyThreadOwner(s, input.threadId, counterpart);
  return saveOperation(
    s,
    userId,
    "message.send",
    input.idempotencyKey,
    input,
    result,
    authorization
  );
}
export async function markRead(
  s: Sql,
  userId: number,
  input: ThreadInput & { throughPublicSeq: number }
) {
  const a = await sideAccess(s, userId, input);
  if (
    input.throughPublicSeq > a.thread.publicSeq ||
    input.throughPublicSeq < a.floor - 1
  )
    fail("BAD_REQUEST", "Invalid read cursor");
  await s.run(
    "INSERT INTO messaging_reads (sideId,userId,throughSeq) VALUES (?,?,?) ON DUPLICATE KEY UPDATE throughSeq=GREATEST(throughSeq,VALUES(throughSeq))",
    [input.sideId, userId, input.throughPublicSeq]
  );
  if (a.mailbox.ownerUserId === userId && a.thread.bookingId)
    await s.run(
      "UPDATE messages m JOIN messaging_messages cm ON cm.legacyMessageId=m.id SET m.isRead=1,m.readAt=CURRENT_TIMESTAMP WHERE m.recipientId=? AND cm.threadId=? AND cm.publicSeq<=?",
      [userId, input.threadId, input.throughPublicSeq]
    );
  // The canonical gate prevents a concurrent send from slipping between this
  // sequence check and the bell update. A stale cursor cannot clear a new alert,
  // and a teammate's cursor never dismisses the mailbox owner's notification.
  if (a.mailbox.ownerUserId === userId && input.throughPublicSeq >= a.thread.publicSeq)
    await clearThreadAlert(s, userId, input.threadId, input.sideId);
  return {
    throughPublicSeq: Number(
      (await one<{ throughSeq: number }>(
        s,
        "SELECT throughSeq FROM messaging_reads WHERE sideId=? AND userId=?",
        [input.sideId, userId]
      ))!.throughSeq
    ),
  };
}
export async function summary(s: Sql, userId: number, input: ThreadInput) {
  const a = await sideAccess(s, userId, input);
  const last = await one<PublicMessage>(
    s,
    "SELECT id,threadId,fromSideId,actorUserId,publicSeq,kind,body,approvedMetadata,createdAt FROM messaging_messages WHERE threadId=? AND publicSeq>=? ORDER BY publicSeq DESC LIMIT 1",
    [input.threadId, a.floor]
  );
  const unread = await count(
    s,
    "SELECT COUNT(*) n FROM messaging_messages m WHERE m.threadId=? AND m.fromSideId<>? AND m.publicSeq>=? AND m.publicSeq>COALESCE((SELECT throughSeq FROM messaging_reads WHERE sideId=? AND userId=?),0)",
    [input.threadId, input.sideId, a.floor, input.sideId, userId]
  );
  const other = found(
    await one<{ displayName: string | null }>(
      s,
      "SELECT u.name displayName FROM messaging_sides side JOIN messaging_mailboxes mb ON mb.id=side.mailboxId JOIN users u ON u.id=mb.ownerUserId WHERE side.threadId=? AND side.id<>?",
      [input.threadId, input.sideId]
    )
  );
  return {
    threadId: a.thread.id,
    sideId: a.side.id,
    kind: a.thread.kind,
    bookingId: a.thread.bookingId,
    publicSeq: a.thread.publicSeq,
    lastPublicAt: a.thread.lastPublicAt,
    lastMessage: last ? publicDTO(last) : null,
    unreadCount: unread,
    counterpartDisplayName: other.displayName ?? "Member",
    visibleFromPublicSeq: a.floor,
  };
}
export async function threadList(
  s: Sql,
  userId: number,
  input: {
    mailboxId?: number;
    workspaceId?: number;
    cursor?: number;
    limit: number;
  }
) {
  let candidates: { threadId: number; sideId: number }[];
  if (input.workspaceId !== undefined) {
    const { workspaceAccess } = await import("./auth");
    const w = await workspaceAccess(s, userId, input.workspaceId);
    candidates = await s.rows<{ threadId: number; sideId: number }>(
      `SELECT side.threadId,side.id sideId FROM messaging_sides side JOIN messaging_scopes sc ON sc.sideId=side.id ${w.isOwner ? "" : "JOIN messaging_grants g ON g.scopeId=sc.id AND g.memberId=? AND g.active=1 AND g.canRead=1"} WHERE sc.workspaceId=? AND side.threadId<? ORDER BY side.threadId DESC LIMIT ?`,
      [
        ...(!w.isOwner ? [w.member.id] : []),
        input.workspaceId,
        input.cursor ?? 2147483647,
        input.limit + 1,
      ]
    );
  } else {
    const mb = input.mailboxId
      ? await ownMailbox(s, userId, input.mailboxId)
      : await ensureMailbox(s, userId);
    candidates = await s.rows<{ threadId: number; sideId: number }>(
      "SELECT threadId,id sideId FROM messaging_sides WHERE mailboxId=? AND threadId<? ORDER BY threadId DESC LIMIT ?",
      [mb.id, input.cursor ?? 2147483647, input.limit + 1]
    );
  }
  const rows = [];
  for (const c of candidates)
    rows.push(
      await summary(s, userId, { ...c, workspaceId: input.workspaceId })
    );
  return page(rows, input.limit, x => x.threadId);
}
export async function shareRider(
  s: Sql,
  userId: number,
  input: ThreadInput & { riderTemplateId: number; idempotencyKey: string }
) {
  const a = await sideAccess(s, userId, input, "send");
  if (a.mailbox.ownerUserId !== userId || !a.thread.bookingId)
    fail("NOT_FOUND");
  await actor(s, userId, true);
  const recipient = found(
    await one<Mailbox>(
      s,
      "SELECT mb.* FROM messaging_sides side JOIN messaging_mailboxes mb ON mb.id=side.mailboxId WHERE side.threadId=? AND side.id<>?",
      [input.threadId, input.sideId]
    )
  );
  await requireAllowedContact(s, userId, a.mailbox, recipient);
  const prior = await replay<ReturnType<typeof publicDTO>>(
    s,
    userId,
    "rider.share",
    input.idempotencyKey,
    input
  );
  if (prior) return prior;
  const template = found(
    await one<{ id: number; templateName: string; templateData: unknown }>(
      s,
      "SELECT r.id,r.templateName,r.templateData FROM rider_templates r WHERE r.id=? AND r.artistId=?",
      [input.riderTemplateId, userId]
    )
  );
  const sync = await synchronize(s, userId, input);
  if (sync.historySyncPending) fail("CONFLICT", "HISTORY_SYNC_REQUIRED");
  if (!sync.canSend) fail("FORBIDDEN", "Request acceptance required");
  await admitSend(s, userId, a.mailbox.id, input.threadId);
  const metadata = {
    riderTemplateId: template.id,
    riderTemplateName: template.templateName,
    riderTemplateData: template.templateData
      ? json(template.templateData as string)
      : {},
  };
  const body = `Rider: ${template.templateName}`;
  const legacy = await s.run(
    "INSERT INTO messages (bookingId,senderId,recipientId,content,messageType,metadata) VALUES (?,?,?,?,'rider',?)",
    [
      a.thread.bookingId,
      userId,
      recipient.ownerUserId,
      body,
      JSON.stringify(metadata),
    ]
  );
  const result = await append(s, {
    threadId: input.threadId,
    sideId: input.sideId,
    actorId: userId,
    body,
    kind: "rider",
    metadata,
    legacyMessageId: legacy.insertId,
  });
  await sendAdmissions(s, userId, a.mailbox.id, input.threadId, result.id);
  await notifyThreadOwner(s, input.threadId, recipient, "rider");
  // Sharing a rider never changes bookings.riderTemplateId; signing remains separate.
  return saveOperation(
    s,
    userId,
    "rider.share",
    input.idempotencyKey,
    input,
    result,
    {
      threadId: input.threadId,
      sideId: input.sideId,
      workspaceId: input.workspaceId,
      capability: "send",
    }
  );
}
export async function search(
  s: Sql,
  userId: number,
  input: ThreadInput & { query: string; cursor?: number; limit: number }
) {
  const a = await sideAccess(s, userId, input);
  const e = await entitlement(s, userId);
  if (!["professional", "enterprise"].includes(e.tier))
    fail("FORBIDDEN", "FEATURE_REQUIRED");
  // Plain substring search covers full public message bodies; no note joins/index.
  const rows = await s.rows<PublicMessage>(
    "SELECT id,threadId,fromSideId,actorUserId,publicSeq,kind,body,approvedMetadata,createdAt FROM messaging_messages WHERE threadId=? AND publicSeq>=? AND publicSeq<? AND LOCATE(?,body)>0 ORDER BY publicSeq DESC LIMIT ?",
    [
      input.threadId,
      a.floor,
      input.cursor ?? 2147483647,
      input.query,
      input.limit + 1,
    ]
  );
  return page(rows.map(publicDTO), input.limit, x => x.publicSeq);
}
