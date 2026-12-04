import { beforeAll, describe, expect, it } from "vitest";
import { send, publicDTO } from "./threads";
import { eventPoll, encodeCursor } from "./events";
import { saveOperation } from "./store";
import { mockSql } from "./testSupport";
beforeAll(() => {
  process.env.MESSAGING_MATCHING_SECRET = "test-event-secret";
});
function personal() {
  return mockSql((q, v) => {
    if (q.includes("FROM messaging_sides") && q.includes("mb.*"))
      return [{ id: 22, ownerUserId: 2, protectedMode: false }];
    if (q.includes("FROM messaging_sides"))
      return [{ id: 11, threadId: 5, mailboxId: 10 }];
    if (q.includes("FROM messaging_mailboxes"))
      return [{ id: 10, ownerUserId: 1, version: 1 }];
    if (q.includes("FROM messaging_threads"))
      return [{ id: 5, bookingId: null, publicSeq: 0, publicRevision: 1 }];
    if (q.includes("FROM users"))
      return [
        {
          id: 1,
          email: "verified@test.com",
          emailVerified: 1,
          createdAt: new Date(0),
        },
      ];
    if (q.includes("SELECT id,threadId,fromSideId"))
      return [
        {
          id: 99,
          threadId: 5,
          fromSideId: 11,
          actorUserId: 1,
          publicSeq: 1,
          kind: "text",
          body: "Hello accepted connection",
          approvedMetadata: null,
          createdAt: 1000,
        },
      ];
    return [];
  });
}
describe("canonical delivery SQL contract", () => {
  it("persists general messages without bookings and atomically records quota, event and operation writes", async () => {
    const { s, writes } = personal();
    const result = await send(s, 1, {
      threadId: 5,
      sideId: 11,
      text: "Hello accepted connection",
      idempotencyKey: "message-123",
    });
    expect(result.id).toBe(99);
    expect(
      writes.some(w => w.query.includes("INSERT INTO messaging_messages"))
    ).toBe(true);
    expect(
      writes.filter(w => w.query.includes("INSERT INTO messaging_admissions"))
    ).toHaveLength(3);
    expect(
      writes.some(w => w.query.includes("INSERT INTO messaging_events"))
    ).toBe(true);
    expect(
      writes.some(w => w.query.includes("INSERT INTO messaging_operations"))
    ).toBe(true);
    expect(
      writes.some(
        w =>
          w.query.includes("INSERT INTO messages ") ||
          w.query.includes("INSERT INTO bookings")
      )
    ).toBe(false);
    const authorization = JSON.parse(
      writes.find(w => w.query.includes("INSERT INTO messaging_operations"))!
        .values[5] as string
    );
    expect(authorization).toEqual({
      threadId: 5,
      sideId: 11,
      capability: "send",
    });
  });
  it("never stores note bodies in idempotency receipts or authorization metadata", async () => {
    const { s, writes } = mockSql();
    await saveOperation(
      s,
      1,
      "note.create",
      "note-1234",
      { body: "VERY PRIVATE" },
      { id: 7, version: 1, body: "VERY PRIVATE" },
      { scopeId: 100, workspaceId: 10, capability: "note", write: true }
    );
    expect(JSON.stringify(writes)).not.toContain("VERY PRIVATE");
  });
  it("public DTO allowlist drops internal fields even if a query row is accidentally widened", () => {
    const dto = publicDTO({
      id: 1,
      threadId: 2,
      fromSideId: 3,
      actorUserId: 1,
      publicSeq: 1,
      kind: "text",
      body: "public",
      createdAt: 1,
      approvedMetadata: null,
      notes: "PRIVATE",
      assignment: "OTHER TEAM",
    } as any);
    expect(JSON.stringify(dto)).not.toMatch(
      /PRIVATE|OTHER TEAM|notes|assignment/
    );
  });
  it("public event polling queries only its public stream; no global note-induced gaps", async () => {
    const { s, reads } = personal();
    const cursor = encodeCursor({
      viewer: 1,
      threadId: 5,
      sideId: 11,
      workspaceId: null,
      scopeId: null,
      channel: "public",
      revision: "1",
      floor: 1,
      seq: 1,
      expiresAt: s.now + 1000,
    });
    const result = await eventPoll(s, 1, {
      threadId: 5,
      sideId: 11,
      channel: "public",
      cursor,
      limit: 100,
    });
    expect(result.resnapshotRequired).toBe(false);
    expect(result.events).toEqual([]);
    expect(
      reads.find(x => x.query.includes("FROM messaging_events"))!.values[0]
    ).toBe("public:5");
    expect(
      reads.some(
        x =>
          x.query.includes("messaging_notes") ||
          x.query.includes("messaging_scopes")
      )
    ).toBe(false);
  });
  it("expired or another-viewer event cursors require resnapshot, never partial replay", async () => {
    const { s } = personal();
    const cursor = encodeCursor({
      viewer: 999,
      threadId: 5,
      sideId: 11,
      workspaceId: null,
      scopeId: null,
      channel: "public",
      revision: "1",
      floor: 1,
      seq: 1,
      expiresAt: s.now - 1,
    });
    const result = await eventPoll(s, 1, {
      threadId: 5,
      sideId: 11,
      channel: "public",
      cursor,
      limit: 100,
    });
    expect(result.resnapshotRequired).toBe(true);
    expect(result.events).toEqual([]);
  });
});
