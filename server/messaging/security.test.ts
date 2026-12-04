import { beforeAll, describe, expect, it } from "vitest";
import {
  actor,
  ensureMailbox,
  ownMailbox,
  requireAllowedContact,
  scopeAccess,
  sideAccess,
} from "./auth";
import { assignmentSet, grantsGet, invitationValid, setGrant, shareThread } from "./workspaces";
import { mayEdit, noteDTO, listNotes, changeNote } from "./notes";
import { resolveRecipient } from "./requests";
import { decodeCursor, encodeCursor, eventPoll } from "./events";
import { hash, replay } from "./store";
import { mockSql } from "./testSupport";
import { continuityKey, continuityEvidence } from "../services/messagingEntitlementContinuity";
beforeAll(() => {
  process.env.MESSAGING_MATCHING_SECRET = "test-only";
  process.env.OWNER_EMAIL = "platform-owner@example.com";
});
const user = (id: number) => ({
  id,
  email: `u${id}@test.com`,
  emailVerified: 1,
  name: `U${id}`,
  createdAt: new Date(0),
  openId: `user-${id}`,
});
function teams() {
  const { s, writes, reads } = mockSql((q, v) => {
    if (q.includes("FROM messaging_scopes")) {
      const [workspace, scope] = v as number[];
      if (workspace === 10 && (scope === 100 || scope === 11))
        return [
          {
            id: 100,
            workspaceId: 10,
            sideId: 11,
            visibleFromSeq: 8,
            noteSeq: 0,
            privateRevision: 0,
            version: 1,
            assigneeMemberId: null,
            assignmentVersion: 3,
          },
        ];
      if (workspace === 20 && (scope === 200 || scope === 22))
        return [
          {
            id: 200,
            workspaceId: 20,
            sideId: 22,
            visibleFromSeq: 3,
            noteSeq: 0,
            privateRevision: 0,
            version: 1,
            assigneeMemberId: null,
            assignmentVersion: 1,
          },
        ];
      return [];
    }
    if (q.includes("FROM messaging_workspaces"))
      return [
        {
          id: Number(v[0]),
          ownerUserId: Number(v[0]) === 10 ? 1 : 2,
          name: "Team",
          authRevision: 1,
          entitlementKey: continuityKey("security-fixture", 1),
        },
      ];
    if (q.includes("FROM messaging_entitlement_continuity")) return [{ userId: v[0], epoch: "security-fixture", generation: 1,
      evidence: continuityEvidence(user(Number(v[0])) as any, { tier: "enterprise", status: "active" } as any, null, s.now, 0, 1).evidence }];
    if (q.includes("FROM users")) return [user(Number(v[0]))];
    if (q.includes("FROM user_subscriptions"))
      return [{ tier: "enterprise", status: "active" }];
    if (q.includes("FROM complimentary_access_grants")) return [];
    if (q.includes("FROM messaging_members")) {
      if (q.includes("AND id=?"))
        return Number(v[1]) === 999
          ? []
          : [
              {
                id: v[1],
                workspaceId: v[0],
                userId: 3,
                role: "agent",
                status: "active",
                revision: 1,
              },
            ];
      return [
        {
          id: Number(v[0]) * 10 + Number(v[1]),
          workspaceId: v[0],
          userId: v[1],
          role:
            Number(v[1]) === (Number(v[0]) === 10 ? 1 : 2) ? "owner" : "agent",
          status: "active",
          revision: 1,
        },
      ];
    }
    if (q.includes("FROM messaging_sides"))
      return [
        {
          id: Number(v[0]),
          threadId: 5,
          mailboxId: Number(v[0]) === 11 ? 101 : 202,
        },
      ];
    if (q.includes("FROM messaging_mailboxes"))
      return [
        { id: v[0], ownerUserId: Number(v[0]) === 101 ? 1 : 2, version: 1 },
      ];
    if (q.includes("FROM messaging_threads"))
      return [{ id: 5, publicSeq: 20, publicRevision: 0, bookingId: null }];
    if (q.includes("FROM messaging_grants"))
      return [
        {
          id: 8,
          memberId: v[1],
          scopeId: v[0],
          canRead: 1,
          canSend: 1,
          canNote: 1,
          canAssign: 1,
          active: 1,
          version: 1,
          visibleFromSeq: 9,
        },
      ];
    return [];
  });
  return { s, writes, reads };
}
describe("canonical identities and participant authorization", () => {
  it("resolves profile ownership to user IDs, never treats profile ID as user ID", async () => {
    const { s, writes } = mockSql((q, v) =>
      q.includes("FROM artist_profiles")
        ? [{ userId: 900 }]
        : q.includes("FROM users")
          ? [user(Number(v[0]))]
          : q.includes("FROM messaging_mailboxes")
            ? [
                {
                  id: 44,
                  ownerUserId: 900,
                  protectedMode: false,
                  inquiriesOpen: true,
                },
              ]
            : []
    );
    const result = await resolveRecipient(s, 3, {
      profileType: "artist",
      profileId: 42,
    });
    expect(result.mailboxId).toBe(44);
    expect(
      writes.find(w => w.query.includes("messaging_mailboxes"))!.values[0]
    ).toBe(900);
  });
  it("does not give an arbitrary actor somebody else’s mailbox", async () => {
    const { s } = mockSql(() => []);
    await expect(ownMailbox(s, 1, 900)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it("rechecks canonical email verification, not session/client claims", async () => {
    const { s } = mockSql(() => [{ ...user(1), emailVerified: 0 }]);
    await expect(actor(s, 1, true)).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "VERIFY_EMAIL_REQUIRED",
    });
  });
  it("blocks actual staff sender even when the mailbox is not the actor", async () => {
    const { s, reads } = mockSql(q =>
      q.includes("FROM messaging_blocks") ? [{ id: 1 }] : []
    );
    await expect(
      requireAllowedContact(
        s,
        33,
        { id: 1, ownerUserId: 11 } as any,
        { id: 2, ownerUserId: 22 } as any
      )
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      message: "This account is not accepting this request",
    });
    expect(reads[0]!.values).toContain(33);
  });
  it.each([
    { role: "delegated actor", userId: 33 },
    { role: "sender owner", userId: 11 },
    { role: "recipient owner", userId: 22 },
  ])(
    "blocks a known-minor $role using only a canonical existence lookup",
    async ({ userId }) => {
      const { s, reads, writes } = mockSql((q, v) =>
        q.includes("FROM nil_athlete_compliance_profiles") && v.includes(userId)
          ? [{ id: 9 }]
          : []
      );
      await expect(
        requireAllowedContact(
          s,
          33,
          { id: 101, ownerUserId: 11 } as any,
          { id: 202, ownerUserId: 22 } as any,
          "general"
        )
      ).rejects.toMatchObject({
        code: "FORBIDDEN",
        message: "This account is not accepting this request",
      });
      // Exact projection prevents reading guardian, institution, or contact details.
      expect(
        reads.filter(r => r.query.includes("nil_athlete_compliance_profiles"))
      ).toEqual([
        {
          query:
            "SELECT id FROM nil_athlete_compliance_profiles WHERE athleteUserId IN (?,?,?) AND isMinor=1 LIMIT 1",
          values: [33, 11, 22],
        },
      ]);
      expect(reads.some(r => r.query.includes("artist_profiles"))).toBe(false);
      expect(writes).toEqual([]);
    }
  );
  it.each(["ER_NO_SUCH_TABLE", "ER_BAD_FIELD_ERROR", "ER_QUERY_INTERRUPTED"])(
    "does not treat a failed minor lookup (%s) as adult clearance",
    async code => {
      const error = Object.assign(new Error("Minor lookup unavailable"), {
        code,
      });
      const { s, writes } = mockSql(q => {
        if (q.includes("FROM nil_athlete_compliance_profiles")) throw error;
        return [];
      });
      await expect(
        requireAllowedContact(
          s,
          33,
          { id: 101, ownerUserId: 11 } as any,
          { id: 202, ownerUserId: 22 } as any
        )
      ).rejects.toBe(error);
      expect(writes).toEqual([]);
    }
  );
});
describe("two Enterprise organizations on opposite thread sides", () => {
  it("returns only exact owner-side grant recovery fields and boolean capabilities", async () => {
    const { s, reads } = teams();
    const result = await grantsGet(s, 1, { workspaceId: 10, scopeId: 100 });
    expect(result).toEqual({ workspaceId: 10, scopeId: 100, visibleFromPublicSeq: 8,
      publicSeq: 20, canManage: true, items: [{ grantId: 8, memberId: 100,
        version: 1, active: true, visibleFromPublicSeq: 9, canRead: true,
        canSend: true, canNote: true, canAssign: true }] });
    expect(reads.some(r => /messaging_notes|messaging_note_revisions|messaging_events/.test(r.query))).toBe(false);
    expect(reads.some(r => r.query.includes("m.workspaceId=? WHERE g.scopeId=?") && r.values[0] === 10 && r.values[1] === 100)).toBe(true);
  });
  it("rejects staff, counterpart owners, mismatched scope and missing fresh membership", async () => {
    for (const [userId, workspaceId, scopeId] of [[3, 10, 100], [2, 10, 100], [1, 10, 200]]) {
      const { s } = teams();
      await expect(grantsGet(s, userId, { workspaceId, scopeId })).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    const { s } = teams(); const original = s.rows.bind(s);
    s.rows = async <T>(q: string, v: unknown[] = []) => q.includes("FROM messaging_members") ? [] : original<T>(q, v);
    await expect(grantsGet(s, 1, { workspaceId: 10, scopeId: 100 })).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("never blindly overwrites a recovered grant version or omits history consent", async () => {
    const { s, writes } = teams();
    const input = { workspaceId: 10, scopeId: 100, memberId: 103, visibleFromPublicSeq: 9,
      confirmHistorySharing: true, canRead: true, canSend: false, canNote: false,
      canAssign: false, active: true, expectedVersion: 0, idempotencyKey: "grant-conflict" };
    await expect(setGrant(s, 1, input)).rejects.toMatchObject({ code: "CONFLICT" });
    await expect(setGrant(s, 1, { ...input, expectedVersion: 1, confirmHistorySharing: false })).rejects.toMatchObject({ code: "BAD_REQUEST" });
    expect(writes.some(w => w.query.startsWith("UPDATE messaging_grants"))).toBe(false);
  });
  it("keeps scope identities separate even when the same user belongs to both", async () => {
    const { s } = teams();
    const a = await scopeAccess(
      s,
      3,
      { workspaceId: 10, scopeId: 100 },
      "note"
    );
    const b = await scopeAccess(
      s,
      3,
      { workspaceId: 20, scopeId: 200 },
      "note"
    );
    expect(a.side.id).toBe(11);
    expect(b.side.id).toBe(22);
    expect(a.scope.id).not.toBe(b.scope.id);
    await expect(
      scopeAccess(s, 3, { workspaceId: 10, scopeId: 200 }, "note")
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(
      scopeAccess(s, 3, { workspaceId: 10, scopeId: 100, sideId: 22 }, "note")
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("requires explicit public-history floor on delegated reads", async () => {
    const { s } = teams();
    const a = await sideAccess(s, 3, {
      threadId: 5,
      sideId: 11,
      workspaceId: 10,
    });
    expect(a.floor).toBe(9);
  });
  it("membership alone does not expose a thread", async () => {
    const t = teams();
    const original = t.s.rows.bind(t.s);
    t.s.rows = async function <T>(q: string, v: unknown[] = []) {
      return q.includes("FROM messaging_grants") ? [] : original<T>(q, v);
    };
    await expect(
      scopeAccess(t.s, 3, { workspaceId: 10, scopeId: 100 }, "note")
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("note-list query is side scoped and never joins public tables or counterpart scopes", async () => {
    const { s, reads } = teams();
    await listNotes(s, 3, { workspaceId: 10, scopeId: 100, limit: 30 });
    const noteReads = reads.filter(x =>
      x.query.includes("FROM messaging_notes")
    );
    expect(noteReads.length).toBe(2);
    for (const r of noteReads) {
      expect(r.values[0]).toBe(100);
      expect(r.query).not.toContain("JOIN");
    }
  });
  it("refuses private events with another workspace side", async () => {
    const { s } = teams();
    await expect(
      eventPoll(s, 3, {
        threadId: 5,
        sideId: 11,
        workspaceId: 10,
        scopeId: 200,
        channel: "private",
        limit: 100,
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("assignment CAS rejects stale version and unauthorized assignee", async () => {
    const { s, writes } = teams();
    await expect(
      assignmentSet(s, 3, {
        workspaceId: 10,
        scopeId: 100,
        assigneeMemberId: null,
        expectedVersion: 2,
        idempotencyKey: "assign-123",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(writes.some(w => w.query.includes("SET assigneeMemberId="))).toBe(
      false
    );
    await expect(
      assignmentSet(s, 3, {
        workspaceId: 10,
        scopeId: 100,
        assigneeMemberId: 999,
        expectedVersion: 3,
        idempotencyKey: "assign-124",
      })
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
});
describe("note policy, receipts and invitation boundaries", () => {
  it("edit boundary is strictly fifteen minutes, author only, tombstones terminal", () => {
    expect(mayEdit(1, 1, 0, 899999, null)).toBe(true);
    expect(mayEdit(1, 1, 0, 900000, null)).toBe(false);
    expect(mayEdit(1, 2, 0, 1, null)).toBe(false);
    expect(mayEdit(1, 1, 0, 1, 1)).toBe(false);
  });
  it("tombstone DTO cannot contain original body or revision history", () => {
    const result = noteDTO(
      {
        id: 1,
        scopeId: 100,
        authorUserId: 1,
        noteSeq: 1,
        body: "PRIVATE",
        version: 2,
        createdAt: 1,
        editedAt: 2,
        deletedAt: 3,
      },
      1,
      4,
      true,
      true
    );
    expect(result.body).toBeNull();
    expect(JSON.stringify(result)).not.toContain("PRIVATE");
    expect(result.canDelete).toBe(false);
  });
  it("requires exact normalized verified invitation email and unexpired token", () => {
    expect(
      invitationValid(" A@Example.com ", true, "a@example.com", 100, 99)
    ).toBe(true);
    expect(
      invitationValid("a+alias@example.com", true, "a@example.com", 100, 99)
    ).toBe(false);
    expect(
      invitationValid("a@example.com", false, "a@example.com", 100, 99)
    ).toBe(false);
    expect(
      invitationValid("a@example.com", true, "a@example.com", 100, 100)
    ).toBe(false);
  });
  it("cursor signatures detect tampering and bind viewer, side and workspace", () => {
    const value = {
      viewer: 3,
      threadId: 5,
      sideId: 11,
      workspaceId: 10,
      scopeId: 100,
      channel: "private",
      revision: "1",
      floor: 9,
      seq: 0,
      expiresAt: 10,
    };
    const encoded = encodeCursor(value);
    expect(decodeCursor(encoded)).toEqual(value);
    expect(() => decodeCursor(encoded.replace(/^./, "Z"))).toThrow();
  });
});
