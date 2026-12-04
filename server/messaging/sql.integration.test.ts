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
import { append, markRead, newThread, messagesList, threadList, send } from "./threads";
import { block, cancel, createRequest, decide, report, requestsList } from "./requests";
import { requestAlertUrl, threadAlertUrl } from "./notifications";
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
      "CREATE TABLE notification_preferences (id INT AUTO_INCREMENT PRIMARY KEY,userId INT NOT NULL UNIQUE,bookingNotifications BOOLEAN NOT NULL DEFAULT TRUE,messageNotifications BOOLEAN NOT NULL DEFAULT TRUE,reviewNotifications BOOLEAN NOT NULL DEFAULT TRUE,riderNotifications BOOLEAN NOT NULL DEFAULT TRUE,emailNotifications BOOLEAN NOT NULL DEFAULT TRUE,pushNotifications BOOLEAN NOT NULL DEFAULT TRUE,reminderNotifications BOOLEAN NOT NULL DEFAULT TRUE,createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP)",
      "CREATE TABLE notifications (id INT AUTO_INCREMENT PRIMARY KEY,userId INT NOT NULL,type ENUM('booking','message','payment','contract','review') NOT NULL,title VARCHAR(255) NOT NULL,message TEXT,actionUrl TEXT,isRead BOOLEAN NOT NULL DEFAULT FALSE,createdAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,updatedAt TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,INDEX idx_notifications_user(userId),INDEX idx_notifications_user_unread(userId,isRead))",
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
  it("owner bells follow request acceptance and fresh sends, coalesce, honor prefs and reject stale reads/replays/outsiders", async () => {
    const a = await transaction(s => ensureMailbox(s, 1));
    const b = await transaction(s => ensureMailbox(s, 2));
    const createInput = { senderMailboxId: a.id, recipient: { mailboxId: b.id }, purpose: "general" as const, intro: "PRIVATE REQUEST INTRO", idempotencyKey: "bell-request" };
    const created = await createRequest(1, createInput);
    const requestUrl = requestAlertUrl(created.requestId);
    expect(await rows("SELECT userId,title,message,actionUrl,isRead FROM notifications")).toEqual([{ userId: 2, title: "New message request", message: "You have a new message request. Review it in your requests inbox.", actionUrl: requestUrl, isRead: 0 }]);
    await run("UPDATE notifications SET isRead=1 WHERE userId=2 AND actionUrl=?", [requestUrl]);
    expect(await createRequest(1, createInput)).toEqual(created);
    expect((await rows("SELECT isRead FROM notifications WHERE actionUrl=?", [requestUrl]))[0]!.isRead).toBe(1);
    const accept = { requestId: created.requestId, action: "accept" as const, expectedVersion: 1, idempotencyKey: "bell-accept" };
    await run("UPDATE notifications SET isRead=0 WHERE userId=2 AND actionUrl=?", [requestUrl]);
    await expect(transaction(async s => { await decide(s, 2, accept); throw new Error("fixture acceptance rollback"); }, "write")).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    expect((await rows("SELECT isRead FROM notifications WHERE userId=2 AND actionUrl=?", [requestUrl]))[0]!.isRead).toBe(0);
    expect((await rows("SELECT state FROM messaging_requests WHERE id=?", [created.requestId]))[0]!.state).toBe("pending");
    expect(await rows("SELECT id FROM messaging_threads")).toEqual([]);
    expect(await rows("SELECT id FROM notifications WHERE userId=1")).toEqual([]);
    const accepted = await transaction(s => decide(s, 2, accept));
    expect((await rows("SELECT isRead FROM notifications WHERE userId=2 AND actionUrl=?", [requestUrl]))[0]!.isRead).toBe(1);
    const threadId = accepted.threadId!;
    const [from] = await rows("SELECT id FROM messaging_sides WHERE threadId=? AND mailboxId=?", [threadId, a.id]);
    const [to] = await rows("SELECT id FROM messaging_sides WHERE threadId=? AND mailboxId=?", [threadId, b.id]);
    const fromUrl = threadAlertUrl(threadId, from!.id), toUrl = threadAlertUrl(threadId, to!.id);
    expect((await rows("SELECT title,isRead FROM notifications WHERE userId=1 AND actionUrl=?", [fromUrl]))[0]).toMatchObject({ title: "Message request accepted", isRead: 0 });
    await run("UPDATE notifications SET isRead=1 WHERE userId=1 AND actionUrl=?", [fromUrl]);
    expect(await transaction(s => decide(s, 2, accept))).toEqual(accepted);
    expect((await rows("SELECT isRead FROM notifications WHERE userId=1 AND actionUrl=?", [fromUrl]))[0]!.isRead).toBe(1);
    const sendInput = { threadId, sideId: from!.id as number, text: "SECRET FIRST BODY", idempotencyKey: "bell-send-1" };
    const first = await transaction(s => send(s, 1, sendInput));
    const [bell] = await rows("SELECT id,isRead FROM notifications WHERE userId=2 AND actionUrl=?", [toUrl]);
    expect(bell!.isRead).toBe(0);
    const secondInput = { ...sendInput, text: "SECRET SECOND BODY", idempotencyKey: "bell-send-2" };
    const second = await transaction(s => send(s, 1, secondInput));
    expect(await rows("SELECT id,isRead FROM notifications WHERE userId=2 AND actionUrl=?", [toUrl])).toEqual([bell]);
    const read = (seq: number) => transaction(s => markRead(s, 2, { threadId, sideId: to!.id, throughPublicSeq: seq }));
    await read(second.publicSeq);
    expect(await transaction(s => send(s, 1, secondInput))).toEqual(second);
    expect((await rows("SELECT isRead FROM notifications WHERE id=?", [bell!.id]))[0]!.isRead).toBe(1);
    const third = await transaction(s => send(s, 1, { ...sendInput, text: "SECRET THIRD BODY", idempotencyKey: "bell-send-3" }));
    await read(first.publicSeq);
    await read(second.publicSeq);
    expect((await rows("SELECT isRead FROM notifications WHERE id=?", [bell!.id]))[0]!.isRead).toBe(0);
    await expect(transaction(s => markRead(s, 3, { threadId, sideId: to!.id, throughPublicSeq: third.publicSeq }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await expect(transaction(s => send(s, 3, { ...sendInput, idempotencyKey: "bell-outsider" }))).rejects.toMatchObject({ code: "NOT_FOUND" });
    await read(third.publicSeq);
    expect((await rows("SELECT id,isRead FROM notifications WHERE userId=2 AND actionUrl=?", [toUrl]))[0]).toEqual({ id: bell!.id, isRead: 1 });
    await run("INSERT INTO notification_preferences (userId,messageNotifications) VALUES (1,0)");
    const reply = { threadId, sideId: to!.id as number, text: "SECRET REPLY BODY", idempotencyKey: "bell-reply-muted" };
    await transaction(s => send(s, 2, reply));
    expect((await rows("SELECT isRead FROM notifications WHERE userId=1 AND actionUrl=?", [fromUrl]))[0]!.isRead).toBe(1);
    await run("DELETE FROM notification_preferences WHERE userId=1");
    await transaction(s => send(s, 2, { ...reply, idempotencyKey: "bell-reply-enabled" }));
    expect((await rows("SELECT isRead FROM notifications WHERE userId=1 AND actionUrl=?", [fromUrl]))[0]!.isRead).toBe(0);
    expect(await rows("SELECT DISTINCT userId FROM notifications ORDER BY userId")).toEqual([{ userId: 1 }, { userId: 2 }]);
    expect(JSON.stringify(await rows("SELECT title,message FROM notifications"))).not.toMatch(/SECRET|PRIVATE|Fixture/);
  }, 15000);

  it("hidden requests remain silent and hide/restore/spam/decline/cancel/expiry clear only corresponding owner alerts", async () => {
    const b = await transaction(s => ensureMailbox(s, 2));
    const create = async (userId: number) => {
      const a = await transaction(s => ensureMailbox(s, userId));
      return createRequest(userId, { senderMailboxId: a.id, recipient: { mailboxId: b.id }, purpose: "general", intro: `PRIVATE INTRO ${userId}`, idempotencyKey: `bell-transition-${userId}` });
    };
    await run("INSERT INTO messaging_actor_state (userId,verifiedObservedAt,confirmedEnforcementAt) VALUES (3,?,?)", [Date.now(), Date.now()]);
    const hidden = await create(3);
    expect((await rows("SELECT visibility FROM messaging_requests WHERE id=?", [hidden.requestId]))[0]!.visibility).toBe("hidden");
    expect(await rows("SELECT id FROM notifications WHERE actionUrl=?", [requestAlertUrl(hidden.requestId)])).toEqual([]);
    await transaction(s => decide(s, 2, { requestId: hidden.requestId, action: "block", expectedVersion: 1, idempotencyKey: "bell-block-hidden" }));
    const normal = await create(1), cancelled = await create(4), expired = await create(5);
    const decideInput = { requestId: normal.requestId, action: "hide" as const, expectedVersion: 1, idempotencyKey: "bell-hide" };
    await transaction(s => decide(s, 2, decideInput));
    expect((await rows("SELECT isRead FROM notifications WHERE actionUrl=?", [requestAlertUrl(normal.requestId)]))[0]!.isRead).toBe(1);
    await transaction(s => decide(s, 2, { ...decideInput, action: "restore", expectedVersion: 2, idempotencyKey: "bell-restore" }));
    expect((await rows("SELECT isRead FROM notifications WHERE actionUrl=?", [requestAlertUrl(normal.requestId)]))[0]!.isRead).toBe(1);
    // Disposable fixture simulates a still-unread old duplicate to verify spam cleanup.
    await run("UPDATE notifications SET isRead=0,message='OLD SENSITIVE PREVIEW' WHERE actionUrl=?", [requestAlertUrl(normal.requestId)]);
    await transaction(s => report(s, 2, { mailboxId: b.id, requestId: normal.requestId, reason: "spam", idempotencyKey: "bell-spam" }));
    expect((await rows("SELECT isRead,message FROM notifications WHERE actionUrl=?", [requestAlertUrl(normal.requestId)]))[0]).toMatchObject({ isRead: 1, message: "Review your message requests in your inbox." });
    await transaction(s => decide(s, 2, { ...decideInput, action: "decline", expectedVersion: 3, idempotencyKey: "bell-decline" }));
    await transaction(s => cancel(s, 4, { requestId: cancelled.requestId, expectedVersion: 1, idempotencyKey: "bell-cancel" }));
    await run("UPDATE messaging_requests SET expiresAt=? WHERE id=?", [Date.now() - 1000, expired.requestId]);
    await transaction(s => requestsList(s, 2, { mailboxId: b.id, direction: "incoming", visibility: "normal", state: "pending", limit: 10 }));
    expect((await rows("SELECT state FROM messaging_requests WHERE id=?", [expired.requestId]))[0]!.state).toBe("expired");
    expect(await rows("SELECT userId,isRead FROM notifications ORDER BY id")).toEqual([{ userId: 2, isRead: 1 }, { userId: 2, isRead: 1 }, { userId: 2, isRead: 1 }]);
    // Opt-out applies to new request events as well; another relationship avoids cooldown.
    const recipient = await transaction(s => ensureMailbox(s, 5));
    const sender = await transaction(s => ensureMailbox(s, 1));
    await run("INSERT INTO notification_preferences (userId,messageNotifications) VALUES (5,0)");
    const muted = await createRequest(1, { senderMailboxId: sender.id, recipient: { mailboxId: recipient.id }, purpose: "general", intro: "PRIVATE MUTED INTRO", idempotencyKey: "bell-muted-request" });
    expect(await rows("SELECT id FROM notifications WHERE actionUrl=?", [requestAlertUrl(muted.requestId)])).toEqual([]);
    expect(JSON.stringify(await rows("SELECT title,message FROM notifications"))).not.toMatch(/PRIVATE|SENSITIVE|Fixture/);
  }, 15000);

  it("notification failure and post-send failure roll back SQL together; concurrent idempotent retries commit one private-safe alert", async () => {
    const a = await transaction(s => ensureMailbox(s, 1)), b = await transaction(s => ensureMailbox(s, 2));
    const t = await transaction(s => newThread(s, a.id, b.id));
    const [side] = await rows("SELECT id FROM messaging_sides WHERE threadId=? AND mailboxId=?", [t.id, a.id]);
    const input = { threadId: t.id, sideId: side!.id as number, text: "SECRET ATOMIC BODY", idempotencyKey: "bell-atomic-send" };
    await expect(transaction(s => send({ ...s, run: async (query, values) => {
      if (query.startsWith("INSERT INTO notifications")) throw new Error("fixture notification failure");
      return s.run(query, values);
    } }, 1, input), "write")).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    await expect(transaction(async s => { await send(s, 1, input); throw new Error("fixture after-send rollback"); }, "write")).rejects.toMatchObject({ code: "INTERNAL_SERVER_ERROR" });
    for (const table of ["notifications", "messaging_messages", "messaging_operations", "messaging_admissions", "messaging_events"])
      expect((await rows(`SELECT COUNT(*) n FROM ${table}`))[0]!.n).toBe(0);
    expect((await rows("SELECT publicSeq FROM messaging_threads WHERE id=?", [t.id]))[0]!.publicSeq).toBe(0);
    const result = await Promise.all([transaction(s => send(s, 1, input)), transaction(s => send(s, 1, input))]);
    expect(result[0]).toEqual(result[1]);
    for (const table of ["notifications", "messaging_messages", "messaging_operations", "messaging_events"])
      expect((await rows(`SELECT COUNT(*) n FROM ${table}`))[0]!.n).toBe(1);
    await run("UPDATE notifications SET isRead=1 WHERE userId=2");
    expect(await transaction(s => send(s, 1, input))).toEqual(result[0]);
    expect((await rows("SELECT isRead FROM notifications WHERE userId=2"))[0]!.isRead).toBe(1);
    expect(JSON.stringify(await rows("SELECT title,message FROM notifications"))).not.toContain(input.text);
  }, 15000);

  it("delegated staff sends alert only the opposite owner; staff reads and private/legacy events are silent; actor blocks clean staff-author relationships", async () => {
    const f = await fixture();
    await transaction(s => createNote(s, 3, { ...f, body: "PRIVATE TEAM NOTE", idempotencyKey: "bell-private-note" }));
    await transaction(s => append(s, { threadId: f.threadId, sideId: f.sideId, actorId: 1, body: "PRIVATE LEGACY BODY", legacyMessageId: 777, createdAt: 1 }));
    expect(await rows("SELECT id FROM notifications")).toEqual([]);
    const input = { threadId: f.threadId, sideId: f.sideId, workspaceId: f.workspaceId, text: "SECRET STAFF BODY", idempotencyKey: "bell-staff-send" };
    const delivered = await authorized(3, s => send(s, 3, input));
    const ownerUrl = threadAlertUrl(f.threadId, f.oppositeId);
    expect(await rows("SELECT userId,actionUrl,isRead FROM notifications")).toEqual([{ userId: 2, actionUrl: ownerUrl, isRead: 0 }]);
    const reply = await transaction(s => send(s, 2, { threadId: f.threadId, sideId: f.oppositeId, text: "SECRET REPLY TO OWNER", idempotencyKey: "bell-staff-reply" }));
    await authorized(3, s => markRead(s, 3, { threadId: f.threadId, sideId: f.sideId, workspaceId: f.workspaceId, throughPublicSeq: reply.publicSeq }));
    expect((await rows("SELECT isRead FROM notifications WHERE userId=1"))[0]!.isRead).toBe(0);
    const [mb] = await rows("SELECT mailboxId FROM messaging_sides WHERE id=?", [f.oppositeId]);
    const blocking = { mailboxId: mb!.mailboxId as number, principalType: "actor" as const, principalId: 3, blocked: true, idempotencyKey: "bell-block-staff" };
    await run("INSERT INTO notifications (userId,type,title,message,actionUrl) VALUES (2,'message','New message','You have a new message in a conversation.','/messages/thread/999?sideId=999')");
    await transaction(s => block(s, 2, blocking));
    expect((await rows("SELECT isRead FROM notifications WHERE userId=2 AND actionUrl=?", [ownerUrl]))[0]!.isRead).toBe(1);
    expect((await rows("SELECT isRead FROM notifications WHERE userId=1"))[0]!.isRead).toBe(1);
    expect((await rows("SELECT isRead FROM notifications WHERE userId=2 AND actionUrl='/messages/thread/999?sideId=999'"))[0]!.isRead).toBe(0);
    await expect(authorized(3, s => send(s, 3, { ...input, idempotencyKey: "bell-blocked-send" }))).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await transaction(s => block(s, 2, blocking))).toEqual({ success: true });
    expect(await rows("SELECT DISTINCT userId FROM notifications ORDER BY userId")).toEqual([{ userId: 1 }, { userId: 2 }]);
    expect(JSON.stringify(await rows("SELECT title,message FROM notifications"))).not.toMatch(/SECRET|PRIVATE|Fixture/);
    expect(delivered.actorUserId).toBe(3);
  }, 15000);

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
