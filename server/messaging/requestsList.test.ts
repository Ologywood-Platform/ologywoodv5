import { describe, expect, it } from "vitest";
import { requestsList, type RequestRow } from "./requests";
import { mockSql } from "./testSupport";

const accepted: RequestRow = {
  id: 1,
  senderMailboxId: 11,
  recipientMailboxId: 22,
  actorUserId: 101,
  intro: "Venue introduction to Adonis",
  purpose: "general",
  inquiry: null,
  state: "accepted",
  visibility: "hidden",
  reason: "Private recipient filtering",
  version: 2,
  threadId: 7,
  createdAt: 1,
  // An accepted request must not expire when its original pending deadline passes.
  expiresAt: 2,
  decidedAt: 2,
};

function fixture(requests: RequestRow[] = [{ ...accepted }]) {
  return mockSql((query, values) => {
    if (query.includes("FROM messaging_mailboxes")) {
      return values[0] === 11 && values[1] === 101
        ? [{ id: 11, ownerUserId: 101 }]
        : [];
    }
    if (query.startsWith("SELECT * FROM messaging_requests WHERE")) {
      const incoming = query.includes("WHERE recipientMailboxId=?");
      // Assert the production SQL's direction/privacy shape, not merely stub output.
      expect(query).toContain("AND state=?");
      expect(query).toContain("AND id<? ORDER BY id DESC LIMIT ?");
      expect(query.includes("AND visibility=?")).toBe(incoming);
      const [mailboxId, state] = values;
      const cursor = Number(values[incoming ? 3 : 2]);
      const limit = Number(values[incoming ? 4 : 3]);
      return requests
        .filter(
          r =>
            (incoming ? r.recipientMailboxId : r.senderMailboxId) ===
              mailboxId &&
            r.state === state &&
            r.id < cursor &&
            (!incoming || r.visibility === values[2])
        )
        .sort((a, b) => b.id - a.id)
        .slice(0, limit)
        .map(r => ({ ...r }));
    }
    throw new Error(`Unexpected request fixture SQL: ${query}`);
  });
}

const outgoing = {
  mailboxId: 11,
  direction: "outgoing" as const,
  visibility: "normal" as const,
  state: "pending" as const,
  limit: 30,
};

describe("sent request state listing", () => {
  it("omits accepted Request #1 from pending but retains its introduction and Inbox thread under accepted", async () => {
    const { s, writes, reads } = fixture();
    expect(await requestsList(s, 101, outgoing)).toEqual({
      items: [],
      nextCursor: null,
    });
    const result = await requestsList(s, 101, {
      ...outgoing,
      state: "accepted",
    });
    expect(result.items).toHaveLength(1);
    expect(result.items[0]).toMatchObject({
      requestId: 1,
      intro: accepted.intro,
      state: "accepted",
      version: 2,
      threadId: 7,
    });
    expect(writes).toEqual([]);
    expect(
      reads
        .filter(r => r.query.includes("FROM messaging_requests"))
        .map(r => r.values)
    ).toEqual([
      [11, "pending", 2147483647, 31],
      [11, "accepted", 2147483647, 31],
    ]);
  });

  it.each(["normal", "hidden"] as const)(
    "does not filter outgoing history by %s recipient visibility or expose private reason/read state",
    async visibility => {
      const { s } = fixture();
      const result = await requestsList(s, 101, {
        ...outgoing,
        state: "accepted",
        visibility,
      });
      expect(result.items[0]).toMatchObject({ requestId: 1, threadId: 7 });
      expect(result.items[0]).not.toHaveProperty("visibility");
      expect(result.items[0]).not.toHaveProperty("reason");
      expect(result.items[0]).not.toHaveProperty("readAt");
    }
  );

  it("paginates accepted sent history without including pending requests", async () => {
    const { s } = fixture([
      { ...accepted, id: 3 },
      { ...accepted, id: 2, state: "pending", threadId: null },
      { ...accepted, id: 1 },
    ]);
    const first = await requestsList(s, 101, {
      ...outgoing,
      state: "accepted",
      limit: 1,
    });
    expect(first.items.map(r => r.requestId)).toEqual([3]);
    expect(first.nextCursor).toBe(3);
    const second = await requestsList(s, 101, {
      ...outgoing,
      state: "accepted",
      limit: 1,
      cursor: first.nextCursor!,
    });
    expect(second.items.map(r => r.requestId)).toEqual([1]);
    expect(second.nextCursor).toBeNull();
  });

  it("retains recipient visibility filtering for incoming history", async () => {
    const { s } = fixture([
      { ...accepted, senderMailboxId: 22, recipientMailboxId: 11 },
    ]);
    const input = {
      ...outgoing,
      direction: "incoming" as const,
      state: "accepted" as const,
    };
    expect((await requestsList(s, 101, input)).items).toEqual([]);
    const hidden = await requestsList(s, 101, {
      ...input,
      visibility: "hidden",
    });
    expect(hidden.items[0]).toMatchObject({
      visibility: "hidden",
      reason: accepted.reason,
    });
  });

  it("rejects non-owners before reading sent history", async () => {
    const { s, reads, writes } = fixture();
    await expect(
      requestsList(s, 999, { ...outgoing, state: "accepted" })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(reads.some(r => r.query.includes("FROM messaging_requests"))).toBe(
      false
    );
    expect(writes).toEqual([]);
  });
});
