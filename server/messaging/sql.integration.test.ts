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
import { actor, ensureMailbox, refreshActorWorkspaces } from "./auth";
import { newThread, messagesList, threadList } from "./threads";
import { decide } from "./requests";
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
  it("writer waits for earlier private read COMMIT; later read cannot resurrect revoked content", async () => {
    const f = await fixture();
    await transaction(s => createNote(s, 3, { ...f, body: "PRIVATE PRIOR READ", idempotencyKey: "note-prior-read" }));
    const release = signal();
    let readEntered = false, writerEntered = false;
    const order: string[] = [];
    const read = transaction(async s => {
      const result = await listNotes(s, 3, { ...f, limit: 10 });
      readEntered = true;
      await release.promise;
      return result;
    }).then(result => { order.push("read committed"); return result; });
    await until(() => readEntered);
    const writer = transaction(async s => {
      writerEntered = true;
      order.push("writer entered");
      return setGrant(s, 1, { ...f.grant, active: false, expectedVersion: 1, idempotencyKey: "revoke-after-read" });
    }, "write");
    try {
      await sleep(60);
      expect(writerEntered).toBe(false);
    } finally { release.resolve(); await Promise.all([read, writer]); }
    expect((await read).items[0]!.body).toBe("PRIVATE PRIOR READ");
    expect(order).toEqual(["read committed", "writer entered"]);
    await expect(authorized(3, s => listNotes(s, 3, { ...f, limit: 10 }))).rejects.toMatchObject({ code: "NOT_FOUND" });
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
