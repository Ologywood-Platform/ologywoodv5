import { describe, expect, it, vi } from "vitest";
// Local to this test file: importing the real SQL helpers must never initialize DB.
vi.mock("../db", () => ({ getDb: async () => null, getPool: () => null }));
import {
  clearBlockedAlerts,
  notifyRequestOwner,
  notifyThreadOwner,
  requestAlertUrl,
  threadAlertUrl,
} from "./notifications";
import { append, markRead, send } from "./threads";
import { hash } from "./store";
import { mockSql } from "./testSupport";

const owner = { id: 20, ownerUserId: 2 };
const input = { threadId: 5, sideId: 11, text: "SECRET PUBLIC BODY", idempotencyKey: "live-send-fixture" };
function personal(replayed = false, publicSeq = 2) {
  return mockSql((q, v) => {
    if (q.includes("FROM messaging_operations")) return replayed ? [{ payloadHash: hash(input), result: { id: 99, publicSeq: 2 } }] : [];
    if (q.includes("mb.* FROM messaging_sides")) return [owner];
    if (q.startsWith("SELECT id FROM messaging_sides")) return [{ id: 22 }];
    if (q.includes("FROM messaging_sides")) return [{ id: 11, mailboxId: 10, threadId: 5 }];
    if (q.includes("FROM messaging_mailboxes")) return [{ id: 10, ownerUserId: 1, version: 1 }];
    if (q.includes("FROM messaging_threads")) return [{ id: 5, publicSeq, publicRevision: 1, bookingId: null }];
    if (q.includes("FROM users")) return [{ id: 1, emailVerified: 1, email: "fixture@example.test" }];
    if (q.includes("SELECT id,threadId,fromSideId")) return [{ id: 99, threadId: 5, fromSideId: 11, actorUserId: 1, publicSeq: 2, body: input.text, approvedMetadata: null, createdAt: 1 }];
    if (q.includes("SELECT throughSeq")) return [{ throughSeq: Number(v[0]) }];
    return [];
  });
}

describe("transaction-only owner bell notifications", () => {
  it("uses the recipient mailbox OWNER and side-specific link with generic parameterized copy", async () => {
    const { s, reads, writes } = mockSql(q => q.includes("FROM messaging_sides") ? [{ id: 22 }] : []);
    await notifyThreadOwner(s, 5, owner);
    expect(reads.find(r => r.query.includes("FROM notification_preferences"))!.values).toEqual([2]);
    const insert = writes.find(w => w.query.startsWith("INSERT INTO notifications"))!;
    expect(insert.values.slice(0, 4)).toEqual([2, "New message", "You have a new message in a conversation.", threadAlertUrl(5, 22)]);
    expect(insert.query).not.toContain("/messages");
    expect(reads.some(r => /users|members|grants|notes|metadata/.test(r.query))).toBe(false);
  });

  it.each([false, 0])("honors explicit message opt-out %s, defaulting true only when absent", async value => {
    const { s, writes } = mockSql(q => q.includes("FROM messaging_sides") ? [{ id: 22 }] : q.includes("notification_preferences") ? [{ messageNotifications: value }] : []);
    await notifyThreadOwner(s, 5, owner);
    expect(writes).toEqual([]);
  });

  it("honors rider preference too, without suppressing ordinary messages", async () => {
    const { s, writes } = mockSql(q => q.includes("FROM messaging_sides") ? [{ id: 22 }] : q.includes("notification_preferences") ? [{ messageNotifications: true, riderNotifications: false }] : []);
    await notifyThreadOwner(s, 5, owner, "rider");
    expect(writes).toEqual([]);
    await notifyThreadOwner(s, 5, owner);
    expect(writes).toHaveLength(1);
  });

  it("coalesces an unread exact owner/link and sanitizes duplicate rows without a global scan", async () => {
    const { s, reads, writes } = mockSql(q => q.includes("FROM messaging_sides") ? [{ id: 22 }] : q.includes("FROM notifications") ? [{ id: 7, isRead: 0 }] : []);
    await notifyThreadOwner(s, 5, owner);
    expect(writes).toHaveLength(2);
    expect(writes.every(w => w.query.startsWith("UPDATE notifications"))).toBe(true);
    expect(writes[0].values.slice(4)).toEqual([7, 2, threadAlertUrl(5, 22)]);
    expect(writes[1].values.slice(3)).toEqual([2, threadAlertUrl(5, 22), 7]);
    expect(reads.find(r => r.query.includes("FROM notifications"))!.query).toContain("WHERE userId=? AND type='message' AND actionUrl=?");
  });

  it("only a new live message may reset a read thread alert; acceptance cannot", async () => {
    const { s, writes } = mockSql(q => q.includes("FROM messaging_sides") ? [{ id: 22 }] : q.includes("FROM notifications") ? [{ id: 7, isRead: 1 }] : []);
    await notifyThreadOwner(s, 5, owner, "accepted");
    expect(writes).toEqual([]);
    await notifyThreadOwner(s, 5, owner);
    expect(writes[0].query).toContain("isRead=0");
    expect(writes[0].values[4]).toBe(7);
  });

  it("checks normal pending/non-spam request eligibility and never resets a dismissed request", async () => {
    const hidden = mockSql();
    await notifyRequestOwner(hidden.s, 8, owner);
    expect(hidden.writes).toEqual([]);
    expect(hidden.reads[0]).toMatchObject({ values: [8, 20], query: expect.stringContaining("state='pending' AND visibility='normal' AND negativeOutcome=0") });
    const normal = mockSql(q => q.includes("messaging_requests") ? [{ id: 8 }] : []);
    await notifyRequestOwner(normal.s, 8, owner);
    expect(normal.writes[0].values[3]).toBe(requestAlertUrl(8));
    const dismissed = mockSql(q => q.includes("messaging_requests") ? [{ id: 8 }] : q.includes("FROM notifications") ? [{ id: 7, isRead: 1 }] : []);
    await notifyRequestOwner(dismissed.s, 8, owner);
    expect(dismissed.writes).toEqual([]);
  });

  it("performs notification IO after replay only, never on already committed message retries", async () => {
    const prior = personal(true);
    expect(await send(prior.s, 1, input)).toEqual({ id: 99, publicSeq: 2 });
    expect(prior.writes).toEqual([]);
    expect(prior.reads.some(r => r.query.includes("notifications"))).toBe(false);
    const live = personal();
    await send(live.s, 1, input);
    const notification = live.writes.findIndex(w => w.query.startsWith("INSERT INTO notifications"));
    expect(notification).toBeGreaterThan(live.writes.findIndex(w => w.query.startsWith("INSERT INTO messaging_messages")));
    expect(notification).toBeLessThan(live.writes.findIndex(w => w.query.startsWith("INSERT INTO messaging_operations")));
    expect(JSON.stringify(live.writes.filter(w => w.query.includes("notifications")))).not.toContain(input.text);
  });

  it("canonical current read clears only the exact owner/thread side; stale and outsider reads do not", async () => {
    const stale = personal(false, 3);
    await markRead(stale.s, 1, { threadId: 5, sideId: 11, throughPublicSeq: 2 });
    expect(stale.writes.some(w => w.query.includes("notifications"))).toBe(false);
    const current = personal(false, 3);
    await markRead(current.s, 1, { threadId: 5, sideId: 11, throughPublicSeq: 3 });
    expect(current.writes.find(w => w.query.includes("notifications"))!.values.slice(3)).toEqual([1, threadAlertUrl(5, 11)]);
    const outsider = personal(false, 3);
    await expect(markRead(outsider.s, 9, { threadId: 5, sideId: 11, throughPublicSeq: 3 })).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(outsider.writes).toEqual([]);
  });

  it("low-level legacy append never notifies", async () => {
    const { s, reads, writes } = personal();
    await append(s, { threadId: 5, sideId: 11, actorId: 1, body: input.text, legacyMessageId: 100, createdAt: 1 });
    expect([...reads, ...writes].some(r => r.query.includes("notifications"))).toBe(false);
  });

  it("blocking staff actors clears scoped relationship alerts without inspecting body/private metadata", async () => {
    const { s, reads, writes } = mockSql(q => q.startsWith("SELECT side.threadId") ? [{ threadId: 5, sideId: 22, ownerUserId: 2 }] : q.startsWith("SELECT side.id sideId") ? [{ sideId: 11, ownerUserId: 1 }] : q.startsWith("SELECT id FROM messaging_requests") ? [{ id: 8 }] : q.startsWith("SELECT r.id,r.recipientMailboxId") ? [{ id: 9, recipientMailboxId: 10 }] : []);
    await clearBlockedAlerts(s, 20, "actor", 3);
    expect(reads[0].values).toEqual([20, 3, 3]);
    expect(reads[0].query).toContain("m.actorUserId=?");
    expect(reads[0].query).toContain("m.fromSideId=other.id");
    expect(reads.some(r => /body|intro|notes|approvedMetadata|grants/.test(r.query))).toBe(false);
    expect(writes[0].values.slice(3)).toEqual([2, threadAlertUrl(5, 22)]);
    expect(writes[1].values.slice(3)).toEqual([1, threadAlertUrl(5, 11)]);
    expect(writes[2].values.slice(3)).toEqual([20, requestAlertUrl(8)]);
    expect(writes[3].values.slice(3)).toEqual([10, requestAlertUrl(9)]);
  });
});
