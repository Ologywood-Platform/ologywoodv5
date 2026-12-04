import { beforeEach, describe, expect, it, vi } from "vitest";
const state = vi.hoisted(() => ({
  connections: [] as any[],
  getConnection: vi.fn(),
}));
vi.mock("../db", () => ({
  getDb: vi.fn(async () => ({})),
  getPool: () => ({ getConnection: state.getConnection }),
}));
import { transaction } from "./store";
function connection(deadlock = false) {
  const log: string[] = [];
  return {
    log,
    beginTransaction: vi.fn(async () => {
      log.push("BEGIN");
    }),
    commit: vi.fn(async () => {
      log.push("COMMIT");
    }),
    rollback: vi.fn(async () => {
      log.push("ROLLBACK");
    }),
    release: vi.fn(() => log.push("RELEASE")),
    query: vi.fn(async (q: string) => {
      log.push(q);
      if (deadlock && q.includes("FOR UPDATE"))
        throw Object.assign(new Error("secret SQL/body"), {
          code: "ER_LOCK_DEADLOCK",
        });
      if (q.includes("UNIX_TIMESTAMP")) return [[{ now: 123456 }], []];
      if (q.startsWith("SELECT")) return [[], []];
      return [{ insertId: 1, affectedRows: 1 }, []];
    }),
  };
}
beforeEach(() => {
  vi.clearAllMocks();
  state.connections = [];
});
describe("durable transaction boundary (mock driver only, NOT concurrency integration)", () => {
  it("acquires shared DB mutex before reading database time and service work", async () => {
    const c = connection();
    state.getConnection.mockResolvedValue(c);
    const result = await transaction(async s => {
      expect(s.now).toBe(123456);
      await s.run("SERVICE_WRITE");
      return "saved";
    });
    expect(result).toBe("saved");
    expect(c.log.some(q => q.includes("ON DUPLICATE KEY UPDATE principal=VALUES(principal)"))).toBe(true);
    expect(c.log.some(q => q.includes("INSERT IGNORE INTO messaging_locks"))).toBe(false);
    expect(c.log.findIndex(q => q.includes("FOR UPDATE"))).toBeLessThan(
      c.log.indexOf("SERVICE_WRITE")
    );
    expect(c.log.at(-2)).toBe("COMMIT");
    expect(c.log.at(-1)).toBe("RELEASE");
  });
  it("rolls back and redacts SQL/body-bearing driver exceptions", async () => {
    const c = connection();
    state.getConnection.mockResolvedValue(c);
    await expect(
      transaction(async () => {
        throw new Error("PRIVATE NOTE BODY + SQL");
      })
    ).rejects.toMatchObject({
      code: "INTERNAL_SERVER_ERROR",
      message: expect.not.stringContaining("PRIVATE"),
    });
    expect(c.rollback).toHaveBeenCalledOnce();
    expect(c.commit).not.toHaveBeenCalled();
    expect(c.release).toHaveBeenCalledOnce();
  });
  it("retries deadlocks under the mutex and releases both connections", async () => {
    const a = connection(true),
      b = connection();
    state.getConnection.mockResolvedValueOnce(a).mockResolvedValueOnce(b);
    const work = vi.fn(async () => true);
    expect(await transaction(work)).toBe(true);
    expect(work).toHaveBeenCalledOnce();
    expect(a.rollback).toHaveBeenCalledOnce();
    expect(a.release).toHaveBeenCalledOnce();
    expect(b.commit).toHaveBeenCalledOnce();
  });
});
