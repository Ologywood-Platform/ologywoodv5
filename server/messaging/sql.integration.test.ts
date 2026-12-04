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
import { transaction } from "./store";
import {
  createWorkspace,
  invite,
  shareThread,
  setGrant,
  assignmentSet,
  grantsGet,
} from "./workspaces";
import { ensureMailbox } from "./auth";
import { newThread, messagesList } from "./threads";
import { decide } from "./requests";
import { createNote, changeNote, listNotes } from "./notes";
import { eventPoll } from "./events";
import { durableBillingStore } from "../services/billingStore";
import { durableBillingInbox } from "../services/billingWebhookInbox";

const enabled = process.env.MESSAGING_SQL_TEST_OPT_IN === "1";
const suite = enabled ? describe : describe.skip;
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));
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
      "CREATE TABLE users (id INT PRIMARY KEY,email VARCHAR(320),emailVerified BOOLEAN,name VARCHAR(100),openId VARCHAR(64),createdAt DATETIME)",
      "CREATE TABLE user_subscriptions (id INT AUTO_INCREMENT PRIMARY KEY,userId INT UNIQUE,tier VARCHAR(20),status VARCHAR(20),trialEndsAt DATETIME NULL)",
      "CREATE TABLE complimentary_access_grants (id INT PRIMARY KEY,userId INT UNIQUE,tier VARCHAR(20),expiresAt DATETIME NULL)",
      "CREATE TABLE complimentary_access_events (id INT PRIMARY KEY,userId INT,action VARCHAR(30),tier VARCHAR(20),expiresAt DATETIME NULL,createdAt DATETIME)",
      "CREATE TABLE artist_profiles (id INT PRIMARY KEY,userId INT)",
      "CREATE TABLE nil_athlete_compliance_profiles (id INT PRIMARY KEY,athleteUserId INT NOT NULL UNIQUE,isMinor BOOLEAN NOT NULL DEFAULT FALSE)",
    ])
      await run(ddl);
    for (const file of [
      "drizzle/manual/20261204_messaging_foundation.sql",
      "drizzle/manual/20261204_enterprise_billing.sql",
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
        message: "Billing change already processing; refresh its status",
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
  it("reports bounded read/poll latency and demonstrates global authorization mutex contention", async () => {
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
    });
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
          blockedBy100msGlobalMutexMs: +blockedMs.toFixed(2),
          conclusion:
            "global mutex serializes reads/polls; local bounded observation, NOT a throughput promise",
        })
    );
  });
});
