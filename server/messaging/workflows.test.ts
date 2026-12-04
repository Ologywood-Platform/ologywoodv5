import { beforeAll, describe, expect, it } from "vitest";
import {
  actor,
  entitlement,
  refreshActorWorkspaces,
  workspaceAccess,
} from "./auth";
import {
  assignmentSet,
  acceptInvite,
  invite,
  memberChange,
} from "./workspaces";
import { markRead, resolveBooking } from "./threads";
import { cancel, decide, expire } from "./requests";
import { quotas } from "./policy";
import { DAY, hash } from "./store";
import { mockSql } from "./testSupport";
beforeAll(() => {
  process.env.OWNER_EMAIL = "not-this-user@example.com";
  process.env.MESSAGING_MATCHING_SECRET = "test";
});
const u = {
  id: 1,
  email: "owner@test.com",
  emailVerified: 1,
  openId: "owner-1",
  createdAt: new Date(0),
};
const ekey = hash({
  tier: "enterprise",
  source: "billing",
  grantRevision: 0,
  periodStart: undefined,
  periodEnd: undefined,
  trialEnd: undefined,
});
const request = {
  id: 5,
  senderMailboxId: 11,
  recipientMailboxId: 22,
  actorUserId: 1,
  intro: "Hello",
  purpose: "general",
  state: "pending",
  visibility: "normal",
  reason: null,
  version: 1,
  threadId: null,
  createdAt: 0,
  expiresAt: 1000,
  decidedAt: null,
};
describe("request transitions and quota boundaries", () => {
  it("expires once and derives cancellation cooldown from expiry, not later visits", async () => {
    const { s, writes } = mockSql();
    s.now = 100000;
    const r = { ...request };
    await expire(s, r as any);
    await expire(s, r as any);
    const edges = writes.filter(x =>
      x.query.includes("UPDATE messaging_edges")
    );
    expect(edges).toHaveLength(1);
    expect(edges[0]!.values[0]).toBe(1000 + DAY);
    expect(r.state).toBe("expired");
    expect(s.now).toBe(100000);
  });
  it("fifth/sixth rolling request and pending limits are checked for actual actor AND mailbox", async () => {
    const { s, reads } = mockSql((q, v) => {
      if (q.includes("FROM users")) return [{ ...u, createdAt: new Date(0) }];
      if (q.includes("FROM messaging_actor_state"))
        return [
          {
            verifiedObservedAt: 1,
            restrictedUntil: null,
            confirmedEnforcementAt: null,
          },
        ];
      if (q.includes("FROM messaging_mailboxes"))
        return [{ id: 11, ownerUserId: 1 }];
      if (q.includes("SELECT DISTINCT recipientMailboxId")) return [];
      if (q.includes("COUNT(*) n")) return [{ n: 0 }];
      if (q.includes("SELECT createdAt FROM messaging_admissions"))
        return v[0] === "mailbox:11"
          ? Array.from({ length: 5 }, () => ({ createdAt: s.now - 1000 }))
          : [];
      return [];
    });
    await expect(quotas(s, 1, 11)).rejects.toMatchObject({
      code: "TOO_MANY_REQUESTS",
    });
    expect(
      reads
        .filter(x => x.query.includes("messaging_admissions"))
        .map(x => x.values[0])
    ).toEqual(["actor:1", "mailbox:11"]);
  });
  it("cancelled requests retain the daily admission record and release only pending pointer", async () => {
    const { s, writes } = mockSql(q =>
      q.includes("FROM messaging_requests")
        ? [{ ...request, expiresAt: Number.MAX_SAFE_INTEGER }]
        : q.includes("FROM messaging_mailboxes")
          ? [{ id: 11, ownerUserId: 1 }]
          : []
    );
    const result = await cancel(s, 1, {
      requestId: 5,
      expectedVersion: 1,
      idempotencyKey: "cancel-123",
    });
    expect(result.state).toBe("cancelled");
    expect(
      writes.some(x => x.query.includes("DELETE FROM messaging_admissions"))
    ).toBe(false);
    expect(
      writes.find(x => x.query.includes("UPDATE messaging_edges"))!.values[0]
    ).toBe(s.now + DAY);
  });
  it("stale request decision never publishes introduction", async () => {
    const { s, writes } = mockSql(q =>
      q.includes("FROM messaging_requests")
        ? [{ ...request, expiresAt: Number.MAX_SAFE_INTEGER, version: 2 }]
        : q.includes("FROM messaging_mailboxes")
          ? [{ id: 22, ownerUserId: 2 }]
          : []
    );
    await expect(
      decide(s, 2, {
        requestId: 5,
        action: "accept",
        expectedVersion: 1,
        idempotencyKey: "accept-123",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      writes.some(x => x.query.includes("INSERT INTO messaging_messages"))
    ).toBe(false);
  });
});
describe("seat reservations and downgrade fail closed", () => {
  it("pending seats reserve capacity including owner; fourth seat cannot be invited", async () => {
    const { s, writes } = mockSql((q, v) => {
      if (q.includes("FROM messaging_workspaces"))
        return [
          { id: 10, ownerUserId: 1, entitlementKey: ekey, authRevision: 1 },
        ];
      if (q.includes("FROM users")) return [u];
      if (q.includes("FROM user_subscriptions"))
        return [{ tier: "enterprise", status: "active" }];
      if (q.includes("FROM messaging_members") && !q.includes("COUNT"))
        return [
          {
            id: 1,
            workspaceId: 10,
            userId: 1,
            role: "owner",
            status: "active",
          },
        ];
      if (q.includes("COUNT(*) n FROM messaging_members")) return [{ n: 1 }];
      if (q.includes("COUNT(*) n FROM messaging_invitations"))
        return [{ n: 2 }];
      return [];
    });
    await expect(
      invite(s, 1, {
        workspaceId: 10,
        email: "third@test.com",
        role: "agent",
        idempotencyKey: "invite-123",
      })
    ).rejects.toMatchObject({ code: "CONFLICT" });
    expect(
      writes.some(x => x.query.includes("INSERT INTO messaging_invitations"))
    ).toBe(false);
  });
  it("fresh downgrade request commits staff/grant freeze in preflight independently of denied action", async () => {
    const { s, writes } = mockSql(q =>
      q.includes("FROM messaging_workspaces")
        ? [{ id: 10, ownerUserId: 1, entitlementKey: ekey }]
        : q.includes("FROM users")
          ? [u]
          : []
    );
    await refreshActorWorkspaces(s, 2);
    expect(writes.some(x => x.query.includes("status='suspended'"))).toBe(true);
    expect(writes.some(x => x.query.includes("g.active=0"))).toBe(true);
  });
  it("downgraded owner retains read-only workspace but staff lose fresh access", async () => {
    const { s } = mockSql((q, v) => {
      if (q.includes("FROM messaging_workspaces"))
        return [
          { id: 10, ownerUserId: 1, entitlementKey: ekey, authRevision: 1 },
        ];
      if (q.includes("FROM users")) return [u];
      if (q.includes("FROM messaging_members"))
        return v[1] === 1
          ? [{ id: 1, userId: 1, role: "owner", status: "active" }]
          : [];
      return [];
    });
    expect((await workspaceAccess(s, 1, 10)).enterprise).toBe(false);
    await expect(workspaceAccess(s, 1, 10, false, true)).rejects.toMatchObject({
      code: "FORBIDDEN",
    });
    await expect(workspaceAccess(s, 2, 10)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
  });
  it("uses shared complimentary/trial resolver and canonical numeric verification for owner access", async () => {
    const { s } = mockSql(q =>
      q.includes("FROM users")
        ? [u]
        : q.includes("FROM user_subscriptions")
          ? [
              {
                tier: "professional",
                status: "trialing",
                trialEndsAt: new Date(Date.UTC(2027, 0, 1)),
              },
            ]
          : []
    );
    expect((await entitlement(s, 1)).tier).toBe("professional");
  });
  it("quarantines client bookings rather than trusting contact email or numeric profile collision", async () => {
    const { s, writes } = mockSql(() => [
      {
        id: 5,
        artistUserId: 1,
        venueUserId: 2,
        bookingSource: "client_booking",
      },
    ]);
    await expect(resolveBooking(s, 1, 5)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(writes).toHaveLength(0);
  });
});
