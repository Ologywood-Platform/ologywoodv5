import type { Mailbox } from "./auth";
import { found, one, type Sql } from "./store";

// These helpers run ONLY on the caller's canonical transaction. No provider IO,
// bodies, names, request reasons, rider metadata, teammates or legacy backfill.
const threadCopy = {
  message: ["New message", "You have a new message in a conversation."],
  rider: ["New message", "A document was shared in a conversation."],
  accepted: ["Message request accepted", "Your message request was accepted. Open the conversation to continue."],
} as const;
export function threadAlertUrl(threadId: number, sideId: number) {
  return `/messages/thread/${threadId}?sideId=${sideId}`;
}
export function requestAlertUrl(requestId: number) {
  return `/messages?folder=requests&requestId=${requestId}`;
}

async function ownerAlert(
  s: Sql,
  userId: number,
  actionUrl: string,
  title: string,
  message: string,
  reopenRead: boolean,
  rider = false
) {
  const prefs = await one<{ messageNotifications: boolean | number; riderNotifications?: boolean | number }>(
    s,
    "SELECT messageNotifications,riderNotifications FROM notification_preferences WHERE userId=? FOR UPDATE",
    [userId]
  );
  const disabled = (value: unknown) => value === false || value === 0;
  if (disabled(prefs?.messageNotifications) || (rider && disabled(prefs?.riderNotifications))) return;
  // Messaging writers are serialized by the canonical security gate. Bell read
  // and delete operations also serialize on this existing row lock. There is no
  // schema/unique-key change and no scan outside this owner's exact action URL.
  const existing = await one<{ id: number; isRead: boolean | number }>(
    s,
    "SELECT id,isRead FROM notifications WHERE userId=? AND type='message' AND actionUrl=? ORDER BY isRead ASC,id DESC LIMIT 1 FOR UPDATE",
    [userId, actionUrl]
  );
  if (existing) {
    // Only a genuinely new live send/share may reopen a dismissed/read alert.
    // In particular acceptance, restore, polling and idempotent replay must not.
    if (existing.isRead && !reopenRead) return;
    await s.run(
      "UPDATE notifications SET title=?,message=?,isRead=0,createdAt=?,updatedAt=? WHERE id=? AND userId=? AND type='message' AND actionUrl=?",
      [title, message, new Date(s.now), new Date(s.now), existing.id, userId, actionUrl]
    );
    // Coalesce any pre-existing duplicate unread rows on this exact owner/link.
    await s.run(
      "UPDATE notifications SET title=?,message=?,isRead=1,updatedAt=? WHERE userId=? AND type='message' AND actionUrl=? AND isRead=0 AND id<>?",
      [title, message, new Date(s.now), userId, actionUrl, existing.id]
    );
  } else {
    await s.run(
      "INSERT INTO notifications (userId,type,title,message,actionUrl,isRead,createdAt,updatedAt) VALUES (?,'message',?,?,?,0,?,?)",
      [userId, title, message, actionUrl, new Date(s.now), new Date(s.now)]
    );
  }
}

export async function notifyThreadOwner(
  s: Sql,
  threadId: number,
  recipient: Pick<Mailbox, "id" | "ownerUserId">,
  event: keyof typeof threadCopy = "message"
) {
  const side = found(await one<{ id: number }>(
    s,
    "SELECT id FROM messaging_sides WHERE threadId=? AND mailboxId=?",
    [threadId, recipient.id]
  ));
  const [title, message] = threadCopy[event];
  await ownerAlert(s, recipient.ownerUserId, threadAlertUrl(threadId, side.id), title, message, event !== "accepted", event === "rider");
}

export async function notifyRequestOwner(
  s: Sql,
  requestId: number,
  recipient: Pick<Mailbox, "id" | "ownerUserId">
) {
  // Recheck the canonical row rather than trusting a visibility argument. Hidden,
  // spam-reported and non-pending introductions never materialize bell alerts.
  const eligible = await one(s,
    "SELECT id FROM messaging_requests WHERE id=? AND recipientMailboxId=? AND state='pending' AND visibility='normal' AND negativeOutcome=0",
    [requestId, recipient.id]
  );
  if (!eligible) return;
  await ownerAlert(s, recipient.ownerUserId, requestAlertUrl(requestId), "New message request", "You have a new message request. Review it in your requests inbox.", false);
}

export async function clearRequestAlert(s: Sql, requestId: number, recipientMailboxId: number) {
  await s.run(
    "UPDATE notifications n JOIN messaging_mailboxes mb ON mb.ownerUserId=n.userId SET n.isRead=1,n.title=?,n.message=?,n.updatedAt=? WHERE mb.id=? AND n.type='message' AND n.actionUrl=? AND n.isRead=0",
    ["Message request", "Review your message requests in your inbox.", new Date(s.now), recipientMailboxId, requestAlertUrl(requestId)]
  );
}

export async function clearThreadAlert(s: Sql, userId: number, threadId: number, sideId: number) {
  await s.run(
    "UPDATE notifications SET isRead=1,title=?,message=?,updatedAt=? WHERE userId=? AND type='message' AND actionUrl=? AND isRead=0",
    ["Conversation update", "Open the conversation to view messages.", new Date(s.now), userId, threadAlertUrl(threadId, sideId)]
  );
}

export async function clearBlockedAlerts(
  s: Sql,
  mailboxId: number,
  principalType: "actor" | "mailbox",
  principalId: number
) {
  // Start from the blocking owner's mailbox, never from all notifications. Actor
  // matches include delivered staff authors, not only counterpart mailbox owners.
  const sides = await s.rows<{ threadId: number; sideId: number; ownerUserId: number }>(
    `SELECT side.threadId,side.id sideId,owner.ownerUserId FROM messaging_sides side JOIN messaging_mailboxes owner ON owner.id=side.mailboxId WHERE side.mailboxId=? AND EXISTS (SELECT 1 FROM messaging_sides other JOIN messaging_mailboxes mb ON mb.id=other.mailboxId WHERE other.threadId=side.threadId AND other.id<>side.id AND ${principalType === "mailbox" ? "other.mailboxId=?" : "(mb.ownerUserId=? OR EXISTS (SELECT 1 FROM messaging_messages m WHERE m.threadId=side.threadId AND m.fromSideId=other.id AND m.actorUserId=?))"})`,
    [mailboxId, principalId, ...(principalType === "actor" ? [principalId] : [])]
  );
  for (const side of sides) {
    await clearThreadAlert(s, side.ownerUserId, side.threadId, side.sideId);
    // Contact blocking is bidirectional. Clear the counterpart OWNER's bell too,
    // without touching teammate cursors or unrelated conversations.
    const counterparts = await s.rows<{ sideId: number; ownerUserId: number }>(
      "SELECT side.id sideId,mb.ownerUserId FROM messaging_sides side JOIN messaging_mailboxes mb ON mb.id=side.mailboxId WHERE side.threadId=? AND side.id<>?",
      [side.threadId, side.sideId]
    );
    for (const other of counterparts) await clearThreadAlert(s, other.ownerUserId, side.threadId, other.sideId);
  }
  const incoming = await s.rows<{ id: number }>(
    `SELECT id FROM messaging_requests WHERE recipientMailboxId=? AND ${principalType === "actor" ? "actorUserId=?" : "senderMailboxId=?"}`,
    [mailboxId, principalId]
  );
  for (const request of incoming) await clearRequestAlert(s, request.id, mailboxId);
  const outgoing = await s.rows<{ id: number; recipientMailboxId: number }>(
    `SELECT r.id,r.recipientMailboxId FROM messaging_requests r JOIN messaging_mailboxes mb ON mb.id=r.recipientMailboxId WHERE r.senderMailboxId=? AND ${principalType === "actor" ? "mb.ownerUserId=?" : "r.recipientMailboxId=?"}`,
    [mailboxId, principalId]
  );
  for (const request of outgoing) await clearRequestAlert(s, request.id, request.recipientMailboxId);
}
