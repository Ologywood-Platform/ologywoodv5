import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import mysql, { type Pool, type RowDataPacket } from "mysql2/promise";
import { readFileSync } from "node:fs";
import { performance } from "node:perf_hooks";
import { messagingSqlTestConfig } from "./sqlTestGuard";

const isolated = vi.hoisted(() => ({ pool: null as Pool | null }));
// Only the driver provider is replaced: transaction adapter, SQL statements,
// authorization graph, CAS, receipts, and billing leases are production code.
vi.mock("../db", () => ({
  getDb: async () => ({}),
  getPool: () => isolated.pool,
}));
import { transaction, type Sql } from "./store";
import {
  createWorkspace,
  invite,
  shareThread,
  setGrant,
  assignmentSet,
  grantsGet,
} from "./workspaces";
import { actor, ensureMailbox, refreshActorWorkspaces, entitlement } from "./auth";
import { reconcileContinuity } from "../services/messagingEntitlementContinuity";
import { COMPLIMENTARY_ACCESS_DDL } from "../services/complimentaryAccessSchemaService";
import { grantComplimentaryAccess, revokeComplimentaryAccess } from "../services/complimentaryAccessService";
import { newThread, messagesList, threadList, send } from "./threads";
import { createRequest, decide, requestsList } from "./requests";
import { createNote, changeNote, listNotes } from "./notes";
import { eventPoll, snapshot } from "./events";
import { threadContext } from "./inbox";
import { durableBillingStore } from "../services/billingStore";
import { durableBillingInbox } from "../services/billingWebhookInbox";

const enabled = process.env.MESSAGING_SQL_TEST_OPT_IN === "1";
const suite = enabled ? describe : describe.skip;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
function signal() {
  let resolve!: () => void;
  const promise = new Promise<void>(r => { resolve = r; });
  return { promise, resolve };
}
async function until(predicate: () => boolean) {
  const end = performance.now() + 1500;
  while (!predicate()) {
    if (performance.now() > end) throw new Error("SQL barrier not reached (possible serialization/deadlock)");
    await sleep(5);
  }
}
// Exactly the production router's two-transaction preflight/operation protocol.
async function authorized<T>(userId: number, work: (s: Sql) => Promise<T>) {
  await transaction(s => refreshActorWorkspaces(s, userId));
  return transaction(work);
}
async function rows(sql: string, values: unknown[] = []) {
  const [result] = await isolated.pool!.query<RowDataPacket[]>(sql, values);
  return result;
}
async function run(sql: string, values: unknown[] = []) {
  await isolated.pool!.query(sql, values);
}
const good = (r: PromiseSettledResult<unknown>) => r.status === "fulfilled";

suite("actual isolated messaging and billing SQL races (no providers)", () => {
  beforeAll(async () => {
    const config = messagingSqlTestConfig(process.env);
    isolated.pool = mysql.createPool(config);
    const existing = await rows("SHOW TABLES");
    if (existing.length)
      throw new Error(
        "SQL fixture schema must be empty; refusing to modify existing data"
      );
    for (const ddl of [
      "CREATE TABLE users (id INT PRIMARY KEY,email VARCHAR(320),emailVerified BOOLEAN,name VARCHAR(100),openId VARCHAR(64),role VARCHAR(20) DEFAULT 'user',createdAt DATETIME)",
      "CREATE TABLE user_subscriptions (id INT AUTO_INCREMENT PRIMARY KEY,userId INT UNIQUE,tier VARCHAR(20),status VARCHAR(20),trialEndsAt DATETIME NULL,stripeSubscriptionId VARCHAR(191) NULL,stripeCustomerId VARCHAR(191) NULL,stripePriceId VARCHAR(191) NULL,currentPeriodStart DATETIME NULL,currentPeriodEnd DATETIME NULL,cancelledAt DATETIME NULL,pausedAt DATETIME NULL,pauseExpiresAt DATETIME NULL,createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP)",
      ...COMPLIMENTARY_ACCESS_DDL,
      "CREATE TABLE artist_profiles (id INT PRIMARY KEY,userId INT)",
      "CREATE TABLE nil_athlete_compliance_profiles (id INT PRIMARY KEY,athleteUserId INT NOT NULL UNIQUE,isMinor BOOLEAN NOT NULL DEFAULT FALSE)",
    ])
      await run(ddl);
    for (const file of [
      "drizzle/manual/20261204_messaging_foundation.sql",
      "drizzle/manual/20261204_enterprise_billing.sql",
      "drizzle/manual/20261204_messaging_entitlement_continuity.sql",
    ]) {
      const source = readFileSync(file, "utf8")
        .replace(/--> statement-breakpoint/g, "")
        .replace(/^--.*$/gm, "");
      for (const sql of source
        .split(";")
        .map(x => x.trim())
        .filter(Boolean))
        await run(sql);
    }
    process.env.MESSAGING_MATCHING_SECRET = "isolated-fixture-only";
    process.env.OWNER_EMAIL = "unrelated-fixture@example.test";
    console.log(
      "ISOLATED_SQL engine=" +
        (await rows("SELECT VERSION() version"))[0]!.version +
        " schemaPrefix=ologywood_messaging_test_ providerCalls=0"
    );
  }, 30000);
  afterAll(async () => {
    await isolated.pool?.end();
    isolated.pool = null;
  });
  beforeEach(async () => {
    for (const table of await rows("SHOW TABLES")) {
      const name = String(Object.values(table)[0]);
      if (!/^[a-z_]+$/.test(name))
        throw new Error("Unexpected fixture table name");
      await run(`TRUNCATE TABLE \`${name}\``);
    }
    for (let id = 1; id <= 5; id++) {
      await run(
        "INSERT INTO users (id,email,emailVerified,name,openId,createdAt) VALUES (?,?,1,?,?,?)",
        [
          id,
          `fixture${id}@example.test`,
          `Fixture ${id}`,
          `fixture-${id}`,
          new Date(0),
        ]
      );
      await run(
        "INSERT INTO user_subscriptions (userId,tier,status) VALUES (?,'enterprise','active')",
        [id]
      );
    }
  });
  async function fixture() {
    const workspace = await transaction(s =>
      createWorkspace(s, 1, {
        name: "Isolated team",
        idempotencyKey: "workspace-fixture",
      })
    );
    const other = await transaction(s => ensureMailbox(s, 2));
    const thread = await transaction(s =>
      newThread(s, workspace.mailboxId, other.id)
    );
    const [side] = await rows(
      "SELECT id FROM messaging_sides WHERE threadId=? AND mailboxId=?",
      [thread.id, workspace.mailboxId]
    );
    const [opposite] = await rows(
      "SELECT id FROM messaging_sides WHERE threadId=? AND mailboxId=?",
      [thread.id, other.id]
    );
    const shared = await transaction(s =>
      shareThread(s, 1, {
        workspaceId: workspace.workspaceId,
        threadId: thread.id,
        sideId: side!.id,
        visibleFromPublicSeq: 1,
        confirmHistorySharing: false,
        idempotencyKey: "share-fixture",
      })
    );
    await run(
      "INSERT INTO messaging_members (workspaceId,userId,role,createdAt) VALUES (?,3,'agent',?)",
      [workspace.workspaceId, Date.now()]
    );
    const [member] = await rows(
      "SELECT id FROM messaging_members WHERE workspaceId=? AND userId=3",
      [workspace.workspaceId]
    );
    const scope = {
      workspaceId: workspace.workspaceId,
      scopeId: shared.scopeId,
    };
    const grant = {
      ...scope,
      memberId: member!.id as number,
      visibleFromPublicSeq: 1,
      confirmHistorySharing: false,
      canRead: true,
      canSend: true,
      canNote: true,
      canAssign: true,
      active: true,
      expectedVersion: 0,
      idempotencyKey: "grant-fixture",
    };
    await transaction(s => setGrant(s, 1, grant));
    return {
      ...scope,
      memberId: member!.id as number,
      threadId: thread.id,
      sideId: side!.id as number,
      oppositeId: opposite!.id as number,
      grant,
    };
  }
  it("personal owners complete request acceptance, recover ready history and send both ways without relaxing authorization", async () => {
    const sender = await authorized(1, s => ensureMailbox(s, 1));
    const recipient = await authorized(2, s => ensureMailbox(s, 2));
    expect(sender.ownerUserId).toBe(1);
    expect(recipient.ownerUserId).toBe(2);
    expect(sender.id).not.toBe(recipient.id);

    const intro = "Hello, I would like to discuss a collaboration.";
    // createRequest owns its production admission/operation transactions; do not nest it.
    const created = await createRequest(1, {
      senderMailboxId: sender.id,
      recipient: { mailboxId: recipient.id },
      purpose: "general",
      intro,
      idempotencyKey: "personal-lifecycle-request",
    });
    expect(created).toMatchObject({ state: "pending", version: 1 });
    const requestListInput = {
      visibility: "normal" as const,
      state: "pending" as const,
      limit: 10,
    };
    for (const [userId, mailboxId, direction] of [
      [1, sender.id, "outgoing"],
      [2, recipient.id, "incoming"],
    ] as const) {
      const pending = await authorized(userId, s => requestsList(s, userId, {
        ...requestListInput, mailboxId, direction,
      }));
      expect(pending.items).toHaveLength(1);
      expect(pending.items[0]).toMatchObject({
        requestId: created.requestId,
        senderMailboxId: sender.id,
        recipientMailboxId: recipient.id,
        state: "pending",
        version: 1,
        threadId: null,
        intro,
      });
    }
    const acceptInput = {
      requestId: created.requestId,
      action: "accept" as const,
      expectedVersion: created.version,
      idempotencyKey: "personal-lifecycle-accept",
    };
    for (const userId of [1, 3])
      await expect(authorized(userId, s => decide(s, userId, acceptInput)))
        .rejects.toMatchObject({ code: "NOT_FOUND" });
    const accepted = await authorized(2, s => decide(s, 2, acceptInput));
    expect(accepted).toMatchObject({
      requestId: created.requestId, state: "accepted", version: 2,
    });
    expect(accepted.threadId).not.toBeNull();
    const threadId = accepted.threadId!;
    expect(await authorized(2, s => decide(s, 2, acceptInput))).toEqual(accepted);

    const outgoing = await authorized(1, s => requestsList(s, 1, {
      ...requestListInput,
      mailboxId: sender.id,
      direction: "outgoing",
      state: "accepted",
    }));
    expect(outgoing.items).toHaveLength(1);
    expect(outgoing.items[0]).toMatchObject({
      requestId: created.requestId, state: "accepted", version: 2, threadId,
    });
    const senderInbox = await authorized(1, s => threadList(s, 1, {
      mailboxId: sender.id, limit: 10,
    }));
    const recipientInbox = await authorized(2, s => threadList(s, 2, {
      mailboxId: recipient.id, limit: 10,
    }));
    expect(senderInbox.items).toHaveLength(1);
    expect(recipientInbox.items).toHaveLength(1);
    const from = { threadId, sideId: senderInbox.items[0]!.sideId };
    const to = { threadId, sideId: recipientInbox.items[0]!.sideId };
    expect(from.sideId).not.toBe(to.sideId);
    expect(senderInbox.items[0]).toMatchObject({
      ...from, counterpartDisplayName: "Fixture 2",
    });
    expect(recipientInbox.items[0]).toMatchObject({
      ...to, counterpartDisplayName: "Fixture 1",
    });
    expect(await rows(
      "SELECT id,threadId,mailboxId FROM messaging_sides WHERE threadId=? ORDER BY id",
      [threadId]
    )).toEqual([
      { id: from.sideId, threadId, mailboxId: sender.id },
      { id: to.sideId, threadId, mailboxId: recipient.id },
    ]);

    for (const [userId, side] of [[1, from], [2, to]] as const) {
      const ready = await authorized(userId, s => snapshot(s, userId, side));
      expect(ready.scope).toEqual({
        viewerId: userId, ...side, workspaceId: null, scopeId: null,
      });
      expect(ready.capabilities).toMatchObject({
        publicRead: true, publicSend: true, teamPanel: false,
      });
      expect(ready.public).toMatchObject({ ...side, publicSeq: 1 });
      expect(ready.publicCursor).toEqual(expect.any(String));
      expect(ready.validUntil).toBeGreaterThan(ready.serverNow);
      const history = await authorized(userId, s => messagesList(s, userId, {
        ...side, limit: 10,
      }));
      expect(history.historySyncPending).toBe(false);
      expect(history.items).toHaveLength(1);
      expect(history.items[0]).toMatchObject({
        threadId, fromSideId: from.sideId, actorUserId: 1, publicSeq: 1, body: intro,
      });
    }

    const senderInput = {
      ...from, text: "The sender can continue after acceptance.",
      idempotencyKey: "personal-lifecycle-send-owner-1",
    };
    const recipientInput = {
      ...to, text: "The recipient can reply from the recipient side.",
      idempotencyKey: "personal-lifecycle-send-owner-2",
    };
    const sent = await authorized(1, s => send(s, 1, senderInput));
    const reply = await authorized(2, s => send(s, 2, recipientInput));
    expect(sent).toMatchObject({
      threadId, fromSideId: from.sideId, actorUserId: 1, publicSeq: 2, body: senderInput.text,
    });
    expect(reply).toMatchObject({
      threadId, fromSideId: to.sideId, actorUserId: 2, publicSeq: 3, body: recipientInput.text,
    });
    expect(reply.id).not.toBe(sent.id);
    expect(await authorized(1, s => send(s, 1, senderInput))).toEqual(sent);
    expect(await authorized(2, s => send(s, 2, recipientInput))).toEqual(reply);
    for (const [userId, side] of [[1, from], [2, to]] as const) {
      const history = await authorized(userId, s => messagesList(s, userId, {
        ...side, limit: 10,
      }));
      expect(history.historySyncPending).toBe(false);
      expect(history.nextCursor).toBeNull();
      expect(history.items.map(m => m.body)).toEqual([recipientInput.text, senderInput.text, intro]);
      expect(history.items.slice(0, 2)).toEqual([reply, sent]);
    }

    // Even a participant cannot substitute the opposite owner's side/mailbox.
    for (const [userId, side, mailboxId] of [
      [1, to, recipient.id], [2, from, sender.id],
      [3, from, sender.id], [3, to, recipient.id],
    ] as const) {
      await expect(authorized(userId, s => snapshot(s, userId, side)))
        .rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(authorized(userId, s => messagesList(s, userId, { ...side, limit: 10 })))
        .rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(authorized(userId, s => send(s, userId, {
        ...side, text: "Unauthorized side must never send.",
        idempotencyKey: `personal-lifecycle-denied-${userId}-${side.sideId}`,
      }))).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(authorized(userId, s => threadList(s, userId, { mailboxId, limit: 10 })))
        .rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(authorized(userId, s => requestsList(s, userId, {
        ...requestListInput, mailboxId, direction: "outgoing", state: "accepted",
      }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    }
    for (const [userId, input] of [[1, senderInput], [2, recipientInput]] as const) {
      // Disposable local fixture only: verification loss must also deny committed replay.
      await run("UPDATE users SET emailVerified=0 WHERE id=?", [userId]);
      const ready = await authorized(userId, s => snapshot(s, userId, input));
      expect(ready.capabilities).toMatchObject({ publicRead: true, publicSend: false });
      const history = await authorized(userId, s => messagesList(s, userId, { ...input, limit: 10 }));
      expect(history.historySyncPending).toBe(false);
      expect(history.items).toHaveLength(3);
      for (const sendInput of [input, {
        ...input, text: "Unverified sender must never send.",
        idempotencyKey: `personal-lifecycle-unverified-${userId}`,
      }])
        await expect(authorized(userId, s => send(s, userId, sendInput)))
          .rejects.toMatchObject({ code: "FORBIDDEN", message: "VERIFY_EMAIL_REQUIRED" });
    }
    expect((await rows("SELECT COUNT(*) n FROM messaging_threads"))[0]!.n).toBe(1);
    expect((await rows("SELECT COUNT(*) n FROM messaging_messages WHERE threadId=?", [threadId]))[0]!.n).toBe(3);
    expect((await rows("SELECT COUNT(*) n FROM messaging_messages WHERE introRequestId=?", [created.requestId]))[0]!.n).toBe(1);
    expect((await rows("SELECT COUNT(*) n FROM messaging_operations WHERE operation='message.send'"))[0]!.n).toBe(2);
    expect((await rows("SELECT publicSeq,publicRevision FROM messaging_threads WHERE id=?", [threadId]))[0])
      .toMatchObject({ publicSeq: 3, publicRevision: 3 });
  }, 15000);
  it("concurrent invitations cannot reserve a fourth seat", async () => {
    const w = await transaction(s =>
      createWorkspace(s, 1, { name: "Seats", idempotencyKey: "seat-workspace" })
    );
    await run(
      "INSERT INTO messaging_members (workspaceId,userId,role,createdAt) VALUES (?,3,'agent',?)",
      [w.workspaceId, Date.now()]
    );
    const results = await Promise.allSettled(
      [4, 5].map(id =>
        transaction(s =>
          invite(s, 1, {
            workspaceId: w.workspaceId,
            email: `fixture${id}@example.test`,
            role: "agent",
            idempotencyKey: `invite-seat-${id}`,
          })
        )
      )
    );
    expect(results.filter(good)).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT" },
    });
    expect(
      (
        await rows(
          "SELECT COUNT(*) n FROM messaging_invitations WHERE status='pending'"
        )
      )[0]!.n
    ).toBe(1);
  });
  it("simultaneous identical idempotency replay returns one reservation and one identical receipt", async () => {
    const w = await transaction(s =>
      createWorkspace(s, 1, {
        name: "Replay",
        idempotencyKey: "replay-workspace",
      })
    );
    const input = {
      workspaceId: w.workspaceId,
      email: "fixture4@example.test",
      role: "agent" as const,
      idempotencyKey: "invite-identical",
    };
    const results = await Promise.all([
      transaction(s => invite(s, 1, input)),
      transaction(s => invite(s, 1, input)),
    ]);
    expect(results[0]).toEqual(results[1]);
    expect(
      (await rows("SELECT COUNT(*) n FROM messaging_invitations"))[0]!.n
    ).toBe(1);
    expect(
      (
        await rows(
          "SELECT COUNT(*) n FROM messaging_operations WHERE operation='workspace.invite'"
        )
      )[0]!.n
    ).toBe(1);
    await expect(
      transaction(s =>
        invite(s, 1, { ...input, email: "different@example.test" })
      )
    ).rejects.toMatchObject({ code: "CONFLICT" });
  });
  it("concurrent duplicate acceptance produces only one thread and one introduction", async () => {
    const a = await transaction(s => ensureMailbox(s, 1));
    const b = await transaction(s => ensureMailbox(s, 2));
    await run(
      "INSERT INTO messaging_requests (senderMailboxId,recipientMailboxId,actorUserId,intro,purpose,createdAt,expiresAt,fingerprint,keyGeneration) VALUES (?,?,1,'Private introduction','general',?,?,'fixture','fixture')",
      [a.id, b.id, Date.now(), Date.now() + 60000]
    );
    const [r] = await rows("SELECT id FROM messaging_requests");
    const results = await Promise.allSettled(
      ["accept-first", "accept-other"].map(idempotencyKey =>
        transaction(s =>
          decide(s, 2, {
            requestId: r!.id,
            action: "accept",
            expectedVersion: 1,
            idempotencyKey,
          })
        )
      )
    );
    expect(results.filter(good)).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT" },
    });
    expect((await rows("SELECT COUNT(*) n FROM messaging_threads"))[0]!.n).toBe(
      1
    );
    expect(
      (
        await rows(
          "SELECT COUNT(*) n FROM messaging_messages WHERE introRequestId=?",
          [r!.id]
        )
      )[0]!.n
    ).toBe(1);
    const winner = results.find(good) as PromiseFulfilledResult<
      Awaited<ReturnType<typeof decide>>
    >;
    const key =
      results[0]!.status === "fulfilled" ? "accept-first" : "accept-other";
    expect(
      await transaction(s =>
        decide(s, 2, {
          requestId: r!.id,
          action: "accept",
          expectedVersion: 1,
          idempotencyKey: key,
        })
      )
    ).toEqual(winner.value);
  });
  it("assignment compare-and-swap has exactly one concurrent winner", async () => {
    const f = await fixture();
    const results = await Promise.allSettled(
      [null, f.memberId].map((assigneeMemberId, i) =>
        transaction(s =>
          assignmentSet(s, 1, {
            workspaceId: f.workspaceId,
            scopeId: f.scopeId,
            assigneeMemberId,
            expectedVersion: 1,
            idempotencyKey: `assignment-race-${i}`,
          })
        )
      )
    );
    expect(results.filter(good)).toHaveLength(1);
    expect(results.find(r => r.status === "rejected")).toMatchObject({
      reason: { code: "CONFLICT" },
    });
    expect(
      (
        await rows(
          "SELECT assignmentVersion FROM messaging_scopes WHERE id=?",
          [f.scopeId]
        )
      )[0]!.assignmentVersion
    ).toBe(2);
  });
  it.each([true, false])(
    "note edit versus revocation never leaks after revoke (edit submitted first=%s)",
    async editFirst => {
      const f = await fixture();
      const n = await transaction(s =>
        createNote(s, 3, {
          ...f,
          body: "PRIVATE NOTE",
          idempotencyKey: "note-create-fixture",
        })
      );
      const publicBefore = await rows(
        "SELECT publicSeq,publicRevision FROM messaging_threads WHERE id=?",
        [f.threadId]
      );
      const editInput = {
        workspaceId: f.workspaceId,
        scopeId: f.scopeId,
        noteId: n.id,
        body: "EDITED PRIVATE NOTE",
        expectedVersion: 1,
        idempotencyKey: "note-edit-fixture",
      };
      const edit = () => transaction(s => changeNote(s, 3, editInput, false));
      const revoke = () =>
        transaction(s =>
          setGrant(s, 1, {
            ...f.grant,
            active: false,
            canRead: false,
            canSend: false,
            canNote: false,
            canAssign: false,
            expectedVersion: 1,
            idempotencyKey: "grant-revoke-fixture",
          })
        );
      const results = await Promise.allSettled(
        editFirst ? [edit(), revoke()] : [revoke(), edit()]
      );
      const revokeResult = results[editFirst ? 1 : 0]!;
      expect(revokeResult.status).toBe("fulfilled");
      const editResult = results[editFirst ? 0 : 1]!;
      if (editResult.status === "rejected")
        expect(editResult.reason).toMatchObject({ code: "NOT_FOUND" });
      for (const request of [
        () => transaction(s => changeNote(s, 3, editInput, false)),
        () =>
          transaction(s =>
            listNotes(s, 3, {
              workspaceId: f.workspaceId,
              scopeId: f.scopeId,
              limit: 10,
            })
          ),
        () =>
          transaction(s =>
            eventPoll(s, 3, { ...f, channel: "private", limit: 10 })
          ),
        () =>
          transaction(s =>
            eventPoll(s, 2, {
              threadId: f.threadId,
              sideId: f.oppositeId,
              workspaceId: f.workspaceId,
              scopeId: f.scopeId,
              channel: "private",
              limit: 10,
            })
          ),
      ])
        await expect(request()).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect(
        await rows(
          "SELECT publicSeq,publicRevision FROM messaging_threads WHERE id=?",
          [f.threadId]
        )
      ).toEqual(publicBefore);
      const events = await rows("SELECT * FROM messaging_events");
      expect(events.every(e => e.stream === `private:${f.scopeId}`)).toBe(true);
      expect(JSON.stringify(events)).not.toMatch(/PRIVATE NOTE|EDITED/);
      const snapshot = await transaction(s =>
        grantsGet(s, 1, { workspaceId: f.workspaceId, scopeId: f.scopeId })
      );
      expect(snapshot.items[0]).toMatchObject({ version: 2, active: false });
      expect(JSON.stringify(snapshot)).not.toContain("PRIVATE NOTE");
    }
  );
  it("billing owner SQL leases allow only one concurrent operation", async () => {
    let entries = 0;
    const work = () =>
      durableBillingStore.withOwnerLease(1, async () => {
        entries++;
        await durableBillingStore.assertOwnerLease!(1);
        await sleep(80);
        return "won";
      });
    const result = await Promise.allSettled([work(), work()]);
    expect(result.filter(good)).toHaveLength(1);
    expect(entries).toBe(1);
    expect(result.find(r => r.status === "rejected")).toMatchObject({
      reason: {
        message: expect.stringMatching(/^Billing change already processing/),
      },
    });
    expect(
      (
        await rows(
          "SELECT token,expiresAt FROM billing_owner_locks WHERE userId=1"
        )
      )[0]
    ).toMatchObject({ token: null, expiresAt: 0 });
  });
  it("durable webhook same-event duplicates get one SQL lease and completed replay", async () => {
    const event = {
      id: "evt_fixture",
      type: "customer.subscription.updated",
    } as any;
    const scope = { mode: "test" as const, accountId: "acct_fixture" },
      key = "acct_fixture:test:evt_fixture";
    await Promise.all([
      durableBillingInbox.accept(key, event, scope, "sub_fixture"),
      durableBillingInbox.accept(key, event, scope, "sub_fixture"),
    ]);
    const claims = await Promise.all([
      durableBillingInbox.claim(key, "token-first"),
      durableBillingInbox.claim(key, "token-other"),
    ]);
    expect([...claims].sort()).toEqual(["busy", "claimed"]);
    const winner = claims[0] === "claimed" ? "token-first" : "token-other";
    await expect(
      durableBillingInbox.finish(
        key,
        winner === "token-first" ? "token-other" : "token-first",
        true
      )
    ).rejects.toThrow("Billing event lease lost");
    await durableBillingInbox.finish(key, winner, true);
    expect(await durableBillingInbox.claim(key, "token-replay")).toBe("done");
    expect(
      (await rows("SELECT COUNT(*) n FROM billing_event_inbox"))[0]!.n
    ).toBe(1);
    expect(
      (await rows("SELECT attempts FROM billing_event_inbox"))[0]!.attempts
    ).toBe(1);
  });
  it("concurrent empty-gate bootstrap and conditional mailbox creation have no lock-upgrade deadlock", async () => {
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      transaction(s => ensureMailbox(s, 1))));
    expect(new Set(results.map(r => r.id)).size).toBe(1);
    expect((await rows("SELECT COUNT(*) n FROM messaging_locks"))[0]!.n).toBe(1);
    expect((await rows("SELECT COUNT(*) n FROM messaging_mailboxes"))[0]!.n).toBe(1);
  });
  it("stable RPC preflights, private snapshots/polls, note/history/context/inbox reads overlap even for the SAME actor", async () => {
    const f = await fixture();
    await transaction(s => createNote(s, 3, { ...f, body: "PRIVATE OVERLAP", idempotencyKey: "note-overlap-fixture" }));
    const release = signal();
    let entered = 0;
    const readers = [
      (s: Sql) => snapshot(s, 3, f),
      (s: Sql) => eventPoll(s, 3, { ...f, channel: "private", limit: 10 }),
      (s: Sql) => listNotes(s, 3, { ...f, limit: 10 }),
      (s: Sql) => messagesList(s, 3, { ...f, limit: 10 }),
      (s: Sql) => threadContext(s, 3, f),
      (s: Sql) => threadList(s, 3, { workspaceId: f.workspaceId, limit: 10 }),
    ].map(read => authorized(3, async s => {
      expect(s.readOnly).toBe(true);
      const result = await read(s);
      entered++;
      await release.promise;
      return result;
    }));
    try { await until(() => entered === readers.length); }
    finally { release.resolve(); await Promise.all(readers); }
    expect(entered).toBe(6);
  });
  it.each([false, true])("writer waits through earlier private read SQL COMMIT; later reads deny (delayed delivery=%s)", async delayPostCommit => {
    const f = await fixture();
    await transaction(s => createNote(s, 3, { ...f, body: "PRIVATE PRIOR READ", idempotencyKey: "note-prior-read" }));
    const [readConnection, writerConnection] = await Promise.all([
      isolated.pool!.getConnection(), isolated.pool!.getConnection(),
    ]);
    const acquire = vi.spyOn(isolated.pool!, "getConnection")
      .mockResolvedValueOnce(readConnection).mockResolvedValueOnce(writerConnection);
    const releaseWork = signal(), releaseCommit = signal(), writerCallback = signal();
    let readEntered = false, readWorkFinished = false, commitRequested = false;
    let commitSent = false, writerSubmitted = false, writerEntered = false, readSettled = false;
    const trace: { event: string; ms: number; connection?: number }[] = [];
    const start = performance.now();
    const mark = (event: string, connection?: number) => trace.push({ event, ms: +(performance.now() - start).toFixed(3), connection });
    const realCommit = readConnection.commit.bind(readConnection);
    const realQuery = writerConnection.query.bind(writerConnection);
    const commit = vi.spyOn(readConnection, "commit").mockImplementation(async () => {
      commitRequested = true; mark("read COMMIT requested; held BEFORE dispatch", readConnection.threadId);
      await releaseCommit.promise;
      commitSent = true; mark("read real driver COMMIT dispatched", readConnection.threadId);
      const result = await realCommit();
      mark("read real driver COMMIT resolved", readConnection.threadId);
      if (delayPostCommit) {
        mark("read post-COMMIT delivery held until writer callback", readConnection.threadId);
        await writerCallback.promise;
      }
      mark("read COMMIT promise delivered to store", readConnection.threadId);
      return result;
    });
    const query = vi.spyOn(writerConnection, "query").mockImplementation((...args: any[]) => {
      const sql = args[0];
      const gate = typeof sql === "string" && (sql.startsWith("INSERT INTO messaging_locks") || sql.includes("principal='security-v1' FOR UPDATE"));
      if (gate) {
        writerSubmitted = true; mark("writer gate SQL submitted: " + sql.split(" ")[0], writerConnection.threadId);
      }
      return (realQuery as any)(...args).then((result: any) => {
        if (gate) mark("writer gate SQL resolved: " + sql.split(" ")[0], writerConnection.threadId);
        return result;
      });
    });
    const read = transaction(async s => {
      expect(s.readOnly).toBe(true);
      const result = await listNotes(s, 3, { ...f, limit: 10 });
      readEntered = true; mark("read private result loaded under S gate", readConnection.threadId);
      await releaseWork.promise;
      readWorkFinished = true; mark("read work finished", readConnection.threadId);
      return result;
    }).then(result => {
      readSettled = true; mark("read transaction external then: read committed", readConnection.threadId); return result;
    });
    let writer: Promise<unknown> | undefined;
    try {
      await until(() => readEntered);
      writer = transaction(async s => {
        expect(s.readOnly).toBe(false);
        writerEntered = true; mark("writer entered", writerConnection.threadId);
        writerCallback.resolve();
        expect(readWorkFinished).toBe(true);
        expect(commitSent).toBe(true);
        return setGrant(s, 1, { ...f.grant, active: false, expectedVersion: 1, idempotencyKey: "revoke-after-read" });
      }, "write");
      await until(() => writerSubmitted);
      await sleep(60);
      expect(writerEntered).toBe(false);
      mark("ASSERT writer blocked while reader callback held");
      releaseWork.resolve();
      await until(() => commitRequested);
      await sleep(60);
      expect(readWorkFinished).toBe(true);
      expect(commitSent).toBe(false);
      expect(readSettled).toBe(false);
      expect(writerEntered).toBe(false);
      expect(acquire).toHaveBeenCalledTimes(2);
      mark("ASSERT writer STILL blocked after read work, before COMMIT dispatch");
      releaseCommit.resolve();
      await Promise.all([read, writer]);
      expect((await read).items[0]!.body).toBe("PRIVATE PRIOR READ");
      expect(commitSent).toBe(true);
      expect(writerEntered).toBe(true);
      const callbackOrder = trace.filter(t => t.event === "writer entered" || t.event.startsWith("read transaction external then")).map(t => t.event === "writer entered" ? "writer entered" : "read committed");
      if (delayPostCommit) expect(callbackOrder).toEqual(["writer entered", "read committed"]);
      // Real COMMIT must resolve before the read result is externally delivered, regardless of other connection callback order.
      expect(trace.findIndex(t => t.event === "read real driver COMMIT resolved")).toBeLessThan(trace.findIndex(t => t.event.startsWith("read transaction external then")));
      acquire.mockRestore(); query.mockRestore(); commit.mockRestore();
      for (const laterRead of [
        (s: Sql) => listNotes(s, 3, { ...f, limit: 10 }),
        (s: Sql) => snapshot(s, 3, f),
        (s: Sql) => eventPoll(s, 3, { ...f, channel: "private", limit: 10 }),
      ]) await expect(authorized(3, laterRead)).rejects.toMatchObject({ code: "NOT_FOUND" });
      await expect(transaction(s => listNotes(s, 2, { ...f, limit: 10 }))).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await rows("SELECT active,version FROM messaging_grants WHERE memberId=?", [f.memberId]))[0]).toMatchObject({ active: 0, version: 2 });
      expect((await rows("SHOW TABLE STATUS WHERE Name='messaging_locks'"))[0]!.Engine).toBe("InnoDB");
      mark("ASSERT later list/snapshot/private poll and opposite actor deny; revoked grant persisted");
      console.log("SQL_ORDER_DIAG " + JSON.stringify({ delayPostCommit, callbackOrder, readConnection: readConnection.threadId, writerConnection: writerConnection.threadId, trace }));
    } finally {
      releaseWork.resolve(); releaseCommit.resolve(); writerCallback.resolve();
      await Promise.allSettled([read, ...(writer ? [writer] : [])]);
      // The transaction releases its connection only if the reserved writer was started.
      if (!writer) writerConnection.release();
      acquire.mockRestore(); query.mockRestore(); commit.mockRestore();
    }
  });
  it("read submitted DURING an uncommitted winning revoke blocks, then denies using a new snapshot", async () => {
    const f = await fixture();
    await transaction(s => createNote(s, 3, { ...f, body: "MUST NOT LEAK", idempotencyKey: "note-winning-revoke" }));
    const release = signal();
    let revoked = false, readEntered = false;
    const writer = transaction(async s => {
      await setGrant(s, 1, { ...f.grant, active: false, expectedVersion: 1, idempotencyKey: "revoke-winning" });
      revoked = true;
      await release.promise;
    }, "write");
    await until(() => revoked);
    const read = transaction(async s => {
      readEntered = true;
      return listNotes(s, 3, { ...f, limit: 10 });
    });
    const outcome = read.then(value => ({ value }), error => ({ error }));
    try { await sleep(60); expect(readEntered).toBe(false); }
    finally { release.resolve(); await writer; }
    expect(await outcome).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
  it("opposite actor acquisition orders use compatible S locks, never deadlock or restart", async () => {
    await transaction(async () => {}, "write"); // bootstrap before the barrier
    const release = signal(); let first = 0; const modes: boolean[] = [];
    const reads = [[1, 2], [2, 1]].map(ids => transaction(async s => {
      modes.push(!!s.readOnly);
      await actor(s, ids[0]!);
      first++;
      await release.promise;
      await actor(s, ids[1]!);
    }));
    try { await until(() => first === 2); }
    finally { release.resolve(); await Promise.all(reads); }
    expect(modes).toEqual([true, true]);
  });
  it("loss between preflight and private operation persists ONLY suspension before denying; re-upgrade does not restore grants", async () => {
    const f = await fixture();
    await transaction(s => createNote(s, 3, { ...f, body: "LOSS PRIVATE", idempotencyKey: "note-loss-race" }));
    await transaction(s => assignmentSet(s, 1, { ...f, assigneeMemberId: f.memberId, expectedVersion: 1, idempotencyKey: "assign-loss" }));
    await transaction(s => refreshActorWorkspaces(s, 3));
    // Disposable fixture only: simulate a committed billing loss after preflight.
    await run("UPDATE user_subscriptions SET tier='professional' WHERE userId=1");
    await expect(transaction(s => listNotes(s, 3, { ...f, limit: 10 }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await rows("SELECT status,revision FROM messaging_members WHERE id=?", [f.memberId]))[0]).toMatchObject({ status: "suspended", revision: 2 });
    expect((await rows("SELECT active,version FROM messaging_grants WHERE memberId=?", [f.memberId]))[0]).toMatchObject({ active: 0, version: 2 });
    expect((await rows("SELECT assigneeMemberId FROM messaging_scopes WHERE id=?", [f.scopeId]))[0]!.assigneeMemberId).toBeNull();
    expect((await rows("SELECT COUNT(*) n FROM messaging_audit WHERE action='workspace.delegation_frozen'"))[0]!.n).toBe(1);
    await run("UPDATE user_subscriptions SET tier='enterprise' WHERE userId=1");
    await expect(authorized(3, s => snapshot(s, 3, f))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await rows("SELECT COUNT(*) n FROM messaging_audit WHERE action='workspace.delegation_frozen'"))[0]!.n).toBe(1);
  });
  it("canonical verification/entitlement writer waits for shared auth read; next request sees its committed loss", async () => {
    const f = await fixture();
    const release = signal(); let entered = false, changed = false;
    const read = transaction(async s => {
      await snapshot(s, 3, f); await actor(s, 3, true);
      entered = true; await release.promise;
    });
    await until(() => entered);
    const writer = (async () => {
      const c = await isolated.pool!.getConnection();
      try {
        await c.beginTransaction();
        await c.query("SELECT id FROM users WHERE id=1 FOR UPDATE");
        await c.query("UPDATE user_subscriptions SET tier='professional' WHERE userId=1");
        await c.commit(); changed = true;
      } finally { c.release(); }
    })();
    try { await sleep(60); expect(changed).toBe(false); }
    finally { release.resolve(); await Promise.all([read, writer]); }
    await expect(authorized(3, s => snapshot(s, 3, f))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await run("UPDATE users SET emailVerified=0 WHERE id=3");
    await expect(transaction(s => actor(s, 3, true))).rejects.toMatchObject({ code: "FORBIDDEN", message: "VERIFY_EMAIL_REQUIRED" });
  });
  async function sourceWrite(userId: number, work: (connection: mysql.PoolConnection) => Promise<void>) {
    const c = await isolated.pool!.getConnection();
    try {
      await c.beginTransaction();
      await c.execute("SELECT id FROM users WHERE id=? FOR UPDATE", [userId]);
      await reconcileContinuity(c, userId);
      await work(c);
      await reconcileContinuity(c, userId, true);
      await c.commit();
    } catch (error) { await c.rollback(); throw error; }
    finally { c.release(); }
  }
  it("actual complimentary repository records loss/regrant atomically; later paid cannot restore staff", async () => {
    const operator = { id: 5, openId: "fixture-5", email: "fixture5@example.test", emailVerified: true } as any;
    const oldOwner = process.env.OWNER_OPEN_ID;
    process.env.OWNER_OPEN_ID = "fixture-5";
    try {
      await run("DELETE FROM user_subscriptions WHERE userId=1");
      await grantComplimentaryAccess(operator, { userId: 1, tier: "enterprise", expiresAt: null, reason: "Isolated SQL evidence only", expectedRevision: 0, billingAcknowledged: true });
      const f = await fixture();
      const first = await transaction(s => entitlement(s, 1));
      await revokeComplimentaryAccess(operator, { userId: 1, expectedRevision: 1, reason: "Isolated SQL revocation only" });
      await grantComplimentaryAccess(operator, { userId: 1, tier: "enterprise", expiresAt: null, reason: "Isolated SQL regrant only", expectedRevision: 2, billingAcknowledged: true });
      await sourceWrite(1, async c => { await c.execute("INSERT INTO user_subscriptions (userId,tier,status,stripeSubscriptionId) VALUES (1,'enterprise','active','sub_paid_after_loss')"); });
      expect((await transaction(s => entitlement(s, 1))).key).not.toBe(first.key);
      await expect(authorized(3, s => snapshot(s, 3, f))).rejects.toMatchObject({ code: "NOT_FOUND" });
      expect((await rows("SELECT active FROM messaging_grants WHERE memberId=?", [f.memberId]))[0]!.active).toBe(0);
      expect((await rows("SELECT COUNT(*) n FROM complimentary_access_events WHERE userId=1"))[0]!.n).toBe(3);
    } finally { if (oldOwner === undefined) delete process.env.OWNER_OPEN_ID; else process.env.OWNER_OPEN_ID = oldOwner; }
  });
  it("continuity bootstrap races persist exactly one epoch; stable reads remain shared", async () => {
    await transaction(async () => {}, "write");
    const results = await Promise.all(Array.from({ length: 6 }, () => transaction(s => entitlement(s, 1))));
    expect(new Set(results.map(r => r.key)).size).toBe(1);
    expect((await rows("SELECT COUNT(*) n FROM messaging_entitlement_continuity WHERE userId=1"))[0]!.n).toBe(1);
    await transaction(async s => { expect(s.readOnly).toBe(true); expect((await entitlement(s, 1)).key).toBe(results[0]!.key); });
  });
  it("paid irrelevant canonical revoke and renewal preserve actual delegated reads", async () => {
    const f = await fixture();
    await sourceWrite(1, async c => { await c.execute("UPDATE user_subscriptions SET stripeSubscriptionId='sub_paid_fixture' WHERE userId=1"); });
    await run("INSERT INTO complimentary_access_grants (userId,tier,status,expiresAt,reason,grantedByUserId,revision) VALUES (1,'enterprise','active',NULL,'SQL fixture only',5,1)");
    const first = await transaction(s => entitlement(s, 1));
    await sourceWrite(1, async c => {
      await c.execute("UPDATE complimentary_access_grants SET status='revoked',revision=2 WHERE userId=1");
      await c.execute("INSERT INTO complimentary_access_events (userId,actorUserId,action,tier,reason,revision) VALUES (1,5,'revoke','enterprise','SQL fixture only',2)");
    });
    await sourceWrite(1, async c => { await c.execute("UPDATE user_subscriptions SET currentPeriodStart=NOW(),currentPeriodEnd=DATE_ADD(NOW(),INTERVAL 1 MONTH) WHERE userId=1"); });
    expect((await transaction(s => entitlement(s, 1))).key).toBe(first.key);
    await expect(authorized(3, s => snapshot(s, 3, f))).resolves.toBeDefined();
    expect((await rows("SELECT status FROM messaging_members WHERE id=?", [f.memberId]))[0]!.status).toBe("active");
  });
  it("canonical paid pause/resume with no messaging in between freezes actual old delegation", async () => {
    const f = await fixture();
    const first = await transaction(s => entitlement(s, 1));
    await sourceWrite(1, async c => { await c.execute("UPDATE user_subscriptions SET status='paused' WHERE userId=1"); });
    await sourceWrite(1, async c => { await c.execute("UPDATE user_subscriptions SET status='active' WHERE userId=1"); });
    expect((await transaction(s => entitlement(s, 1))).key).not.toBe(first.key);
    await expect(authorized(3, s => snapshot(s, 3, f))).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect((await rows("SELECT active FROM messaging_grants WHERE memberId=?", [f.memberId]))[0]!.active).toBe(0);
  });
  it("durable finite grant expiry before paid switch cannot be erased without an intervening read", async () => {
    await run("DELETE FROM user_subscriptions WHERE userId=1");
    await run("INSERT INTO complimentary_access_grants (userId,tier,status,expiresAt,reason,grantedByUserId,revision) VALUES (1,'enterprise','active',DATE_ADD(NOW(),INTERVAL 2 SECOND),'SQL fixture only',5,1)");
    const first = await transaction(s => entitlement(s, 1));
    const [stored] = await rows("SELECT evidence FROM messaging_entitlement_continuity WHERE userId=1");
    const deadline = JSON.parse(stored!.evidence).until;
    await sleep(Math.max(0, deadline - Date.now()) + 30);
    await sourceWrite(1, async c => { await c.execute("INSERT INTO user_subscriptions (userId,tier,status) VALUES (1,'enterprise','active')"); });
    expect((await transaction(s => entitlement(s, 1))).key).not.toBe(first.key);
  });
  it("source writer holds canonical user lock through continuity; later S reader uses committed current evidence", async () => {
    const f = await fixture(); const release = signal(); let saved = false, readDone = false;
    const writer = sourceWrite(1, async c => {
      await c.execute("UPDATE user_subscriptions SET status='paused' WHERE userId=1"); saved = true; await release.promise;
    });
    await until(() => saved);
    const read = authorized(3, s => snapshot(s, 3, f)).then(value => ({ value }), error => ({ error })).finally(() => { readDone = true; });
    try { await sleep(60); expect(readDone).toBe(false); }
    finally { release.resolve(); await writer; }
    expect(await read).toMatchObject({ error: { code: "NOT_FOUND" } });
  });
  it("earlier S reader commits before canonical continuity writer, without gate inversion", async () => {
    const f = await fixture(); const release = signal(); let readEntered = false, writeEntered = false;
    const read = transaction(async s => { await snapshot(s, 3, f); readEntered = true; await release.promise; });
    await until(() => readEntered);
    const writer = sourceWrite(1, async c => { writeEntered = true; await c.execute("UPDATE user_subscriptions SET status='paused' WHERE userId=1"); });
    try { await sleep(60); expect(writeEntered).toBe(false); }
    finally { release.resolve(); await Promise.all([read, writer]); }
    await expect(authorized(3, s => snapshot(s, 3, f))).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("reports bounded read/poll latency; exclusive mutations still block reads until commit", async () => {
    const f = await fixture();
    const input = {
      workspaceId: f.workspaceId,
      scopeId: f.scopeId,
      threadId: f.threadId,
      sideId: f.sideId,
      channel: "private" as const,
      limit: 10,
    };
    const cursor = (await transaction(s => eventPoll(s, 3, input))).cursor;
    const latencies: number[] = [];
    for (let batch = 0; batch < 4; batch++) {
      const results = await Promise.allSettled(
        Array.from({ length: 4 }, async () => {
          const start = performance.now();
          await transaction(s => eventPoll(s, 3, { ...input, cursor }));
          await transaction(s => messagesList(s, 3, { ...input, limit: 10 }));
          latencies.push(performance.now() - start);
        })
      );
      for (const result of results)
        if (result.status === "rejected") throw result.reason;
    }
    let entered!: () => void;
    const barrier = new Promise<void>(r => {
      entered = r;
    });
    const holder = transaction(async () => {
      entered();
      await sleep(100);
    }, "write");
    await barrier;
    const blockedStart = performance.now();
    await transaction(s => eventPoll(s, 3, { ...input, cursor }));
    const blockedMs = performance.now() - blockedStart;
    await holder;
    expect(blockedMs).toBeGreaterThanOrEqual(70);
    latencies.sort((a, b) => a - b);
    console.log(
      "ISOLATED_SQL_LATENCY " +
        JSON.stringify({
          samples: 16,
          concurrency: 4,
          operationsPerSample: "private poll + message read",
          p50Ms: +latencies[7]!.toFixed(2),
          p95Ms: +latencies[15]!.toFixed(2),
          maxMs: +latencies[15]!.toFixed(2),
          blockedBy100msExclusiveWriterMs: +blockedMs.toFixed(2),
          conclusion:
            "stable reads overlap; exclusive writers retain commit ordering; local observation, NOT a managed-engine throughput promise",
        })
    );
  });
});
