import { beforeEach, describe, expect, it, vi } from "vitest";
import { TRPCError } from "@trpc/server";
const state = vi.hoisted(() => ({ getConnection: vi.fn() }));
vi.mock("../db", () => ({
  getDb: vi.fn(async () => ({})),
  getPool: () => ({ getConnection: state.getConnection }),
}));
import { transaction } from "./store";
function connection(options: { deadlock?: boolean; missingGate?: boolean } = {}) {
  const log: string[] = [];
  return {
    log,
    beginTransaction: vi.fn(async () => { log.push("BEGIN"); }),
    commit: vi.fn(async () => { log.push("COMMIT"); }),
    rollback: vi.fn(async () => { log.push("ROLLBACK"); }),
    release: vi.fn(() => log.push("RELEASE")),
    query: vi.fn(async (q: string) => {
      log.push(q);
      if (options.deadlock && q.includes("messaging_locks"))
        throw Object.assign(new Error("secret SQL/body"), { code: "ER_LOCK_DEADLOCK" });
      if (q.includes("UNIX_TIMESTAMP")) return [[{ now: 123456 }], []];
      if (q.includes("messaging_locks") && q.startsWith("SELECT"))
        return [options.missingGate ? [] : [{ principal: "security-v1" }], []];
      if (q.startsWith("SELECT")) return [[], []];
      return [{ insertId: 1, affectedRows: 1 }, []];
    }),
  };
}
beforeEach(() => { vi.clearAllMocks(); });
describe("transaction gate contract (mock driver, actual concurrency tested in SQL suite)", () => {
  it("stable reads take only S gate before DB time/work and hold it through commit", async () => {
    const c = connection(); state.getConnection.mockResolvedValue(c);
    expect(await transaction(async s => {
      expect(s.readOnly).toBe(true); expect(s.now).toBe(123456);
      await s.rows("SELECT SERVICE_READ"); return "read";
    })).toBe("read");
    expect(c.log[0]).toBe("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
    expect(c.log.findIndex(q => q.includes("LOCK IN SHARE MODE"))).toBeLessThan(c.log.findIndex(q => q.includes("UNIX_TIMESTAMP")));
    expect(c.log.some(q => /INSERT|FOR UPDATE/.test(q))).toBe(false);
    expect(c.log.slice(-2)).toEqual(["COMMIT", "RELEASE"]);
  });
  it("rolls back/release ALL shared locks before restarting a conditional write under X", async () => {
    const a = connection(), b = connection();
    state.getConnection.mockResolvedValueOnce(a).mockImplementation(async () => {
      expect(a.log.slice(-2)).toEqual(["ROLLBACK", "RELEASE"]); return b;
    });
    const modes: (boolean | undefined)[] = [];
    expect(await transaction(async s => {
      modes.push(s.readOnly); await s.rows("SELECT FRESH_AUTH");
      await s.run("SERVICE_WRITE"); return "saved";
    })).toBe("saved");
    expect(modes).toEqual([true, false]);
    expect(a.log).not.toContain("SERVICE_WRITE");
    expect(a.log).not.toContain("COMMIT");
    expect(b.log.some(q => q.includes("ON DUPLICATE KEY UPDATE"))).toBe(true);
    expect(b.log.findIndex(q => q.includes("FOR UPDATE"))).toBeLessThan(b.log.indexOf("SELECT FRESH_AUTH"));
    expect(b.log.slice(-2)).toEqual(["COMMIT", "RELEASE"]);
  });
  it.each(["UPDATE users SET emailVerified=0", "SELECT id FROM users FOR UPDATE", "SELECT id INTO @unsafe FROM users"])(
    "rows cannot bypass exclusive restart: %s", async query => {
      const a = connection(), b = connection();
      state.getConnection.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
      await transaction(s => s.rows(query));
      expect(a.log).not.toContain(query); expect(b.log).toContain(query);
    });
  it("cannot swallow promotion and accidentally commit an incomplete speculative operation", async () => {
    const a = connection(), b = connection();
    state.getConnection.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    await transaction(async s => { try { await s.run("SERVICE_WRITE"); } catch {} return "done"; });
    expect(a.commit).not.toHaveBeenCalled(); expect(b.log).toContain("SERVICE_WRITE");
  });
  it("bootstraps a missing singleton only after releasing the missing-key shared lock", async () => {
    const a = connection({ missingGate: true }), b = connection();
    state.getConnection.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    const work = vi.fn(async () => true);
    expect(await transaction(work)).toBe(true);
    expect(work).toHaveBeenCalledOnce(); expect(a.log.some(q => q.startsWith("INSERT"))).toBe(false);
    expect(a.log.slice(-2)).toEqual(["ROLLBACK", "RELEASE"]);
  });
  it("explicit write mode takes X first without a speculative callback", async () => {
    const c = connection(); state.getConnection.mockResolvedValue(c);
    const work = vi.fn(async s => { expect(s.readOnly).toBe(false); return true; });
    expect(await transaction(work, "write")).toBe(true);
    expect(work).toHaveBeenCalledOnce(); expect(c.log.some(q => q.includes("LOCK IN SHARE MODE"))).toBe(false);
  });
  it("rolls back and redacts SQL/body-bearing exceptions", async () => {
    const c = connection(); state.getConnection.mockResolvedValue(c);
    await expect(transaction(async () => { throw new Error("PRIVATE NOTE BODY + SQL"); })).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR", message: expect.not.stringContaining("PRIVATE"),
    });
    expect(c.rollback).toHaveBeenCalledOnce(); expect(c.commit).not.toHaveBeenCalled(); expect(c.release).toHaveBeenCalledOnce();
  });
  it("retries deadlocks and releases the failed connection", async () => {
    const a = connection({ deadlock: true }), b = connection();
    state.getConnection.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    const work = vi.fn(async () => true);
    expect(await transaction(work)).toBe(true); expect(work).toHaveBeenCalledOnce();
    expect(a.rollback).toHaveBeenCalledOnce(); expect(a.release).toHaveBeenCalledOnce(); expect(b.commit).toHaveBeenCalledOnce();
  });
  it("rolls back denied action and commits only separately refreshed suspension before returning denial", async () => {
    const a = connection(), b = connection();
    state.getConnection.mockResolvedValueOnce(a).mockImplementation(async () => {
      expect(a.log.slice(-2)).toEqual(["ROLLBACK", "RELEASE"]); return b;
    });
    await expect(transaction(async s => {
      s.onDenied!(fresh => fresh.run("ONLY_FRESH_SUSPENSION").then(() => {}));
      await s.run("DENIED_ACTION"); throw new TRPCError({ code: "NOT_FOUND" });
    }, "write")).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(a.commit).not.toHaveBeenCalled(); expect(b.log).not.toContain("DENIED_ACTION");
    expect(b.log).toContain("ONLY_FRESH_SUSPENSION"); expect(b.commit).toHaveBeenCalledOnce();
  });
  it("denied cleanup cannot register another cleanup or recurse", async () => {
    const a = connection(), b = connection();
    state.getConnection.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    const recursive = vi.fn(async () => {});
    await expect(transaction(async s => {
      s.onDenied!(async fresh => {
        fresh.onDenied!(recursive);
        throw new TRPCError({ code: "FORBIDDEN" });
      });
      throw new TRPCError({ code: "NOT_FOUND" });
    }, "write")).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(recursive).not.toHaveBeenCalled();
    expect(state.getConnection).toHaveBeenCalledTimes(2);
    expect(a.commit).not.toHaveBeenCalled(); expect(b.commit).not.toHaveBeenCalled();
  });
  it("rebuilds local arrays per retry, rejects old adapters, and discards failed attempt return values", async () => {
    const a = connection(), b = connection();
    state.getConnection.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    let prior: import("./store").Sql | undefined;
    const result = await transaction(async s => {
      const events: string[] = [];
      if (prior) await expect(prior.rows("SELECT MUST_NOT_RUN")).rejects.toThrow("transaction ended");
      prior = s;
      events.push(s.readOnly ? "discard speculative" : "committed only");
      await s.run("EVENT_INSERT");
      return events;
    });
    expect(result).toEqual(["committed only"]);
    expect(a.log).not.toContain("EVENT_INSERT"); expect(a.log).not.toContain("SELECT MUST_NOT_RUN");
    expect(b.log.filter(q => q === "EVENT_INSERT")).toHaveLength(1);
  });
});
