import { createHash, createHmac, randomUUID } from "node:crypto";
import type {
  PoolConnection,
  ResultSetHeader,
  RowDataPacket,
} from "mysql2/promise";
import { TRPCError } from "@trpc/server";
import { getDb, getPool } from "../db";

export type Sql = {
  rows<T>(query: string, values?: unknown[]): Promise<T[]>;
  run(
    query: string,
    values?: unknown[]
  ): Promise<{ insertId: number; affectedRows: number }>;
  now: number;
  /** A speculative read never writes or upgrades locks; it restarts exclusively. */
  readonly readOnly?: boolean;
  /** Only an authorization refresh, never the failed operation, may survive denial. */
  onDenied?: (refresh: (s: Sql) => Promise<void>) => void;
};
export function fail(
  code:
    | "NOT_FOUND"
    | "FORBIDDEN"
    | "CONFLICT"
    | "BAD_REQUEST"
    | "TOO_MANY_REQUESTS",
  message = "Resource unavailable"
): never {
  throw new TRPCError({ code, message });
}
export function found<T>(row: T | undefined): T {
  if (!row) fail("NOT_FOUND");
  return row;
}
export async function one<T>(
  s: Sql,
  query: string,
  values: unknown[] = []
): Promise<T | undefined> {
  return (await s.rows<T>(query, values))[0];
}
export async function count(s: Sql, query: string, values: unknown[] = []) {
  return Number((await one<{ n: number }>(s, query, values))?.n ?? 0);
}
export function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${stable(v)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "null";
}
export function hash(value: unknown) {
  return createHash("sha256").update(stable(value)).digest("hex");
}
export function secret() {
  const value = process.env.MESSAGING_MATCHING_SECRET || process.env.JWT_SECRET;
  if (!value)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Messaging temporarily unavailable",
    });
  return value;
}
export function seal(value: unknown) {
  return createHmac("sha256", secret()).update(stable(value)).digest("hex");
}
export function json<T>(value: T | string): T {
  return typeof value === "string" ? (JSON.parse(value) as T) : value;
}
class NeedsExclusive extends Error {}
type Attempt = {
  active: boolean;
  needsExclusive: boolean;
  allowDeniedRefresh: boolean;
  deniedRefreshes: ((s: Sql) => Promise<void>)[];
};
function adapter(connection: PoolConnection, readOnly: boolean, attempt: Attempt): Sql {
  function check(query?: string) {
    if (!attempt.active) throw new Error("Messaging transaction ended");
    // rows() is not an escape hatch for writes or exclusive locking reads.
    // All current service SELECTs are static SQL; reject anything else before IO.
    if (readOnly && (query === undefined || !/^\s*SELECT\b/i.test(query) ||
      /\bFOR\s+UPDATE\b|\bINTO\b|\bGET_LOCK\s*\(/i.test(query))) {
      attempt.needsExclusive = true;
      throw new NeedsExclusive();
    }
  }
  return {
    now: 0,
    readOnly,
    onDenied(refresh) {
      if (attempt.allowDeniedRefresh) attempt.deniedRefreshes.push(refresh);
    },
    async rows<T>(query: string, values: unknown[] = []) {
      check(query);
      const [rows] = await connection.query<RowDataPacket[]>(query, values);
      return rows as T[];
    },
    async run(query, values = []) {
      check();
      const [result] = await connection.query<ResultSetHeader>(query, values);
      return { insertId: result.insertId, affectedRows: result.affectedRows };
    },
  };
}
/**
 * Cross-node readers/writer gate on the EXISTING security-v1 row. Acquire it before
 * any service/user lock or consistent read, hold through COMMIT. Stable reads take
 * compatible S locks; every mutation still takes the old exclusive gate first.
 * No S->X upgrade: conditional writes roll back ALL reads and restart behind X.
 * Callback contract (also required by deadlock retries): SQL/local computation
 * only, no external IO or effects outside the transaction. Nothing returns before
 * commit. The old exclusive-only implementation can safely coexist during rollout.
 */
export async function transaction<T>(
  work: (s: Sql) => Promise<T>,
  mode: "auto" | "write" = "auto"
): Promise<T> {
  return executeTransaction(work, mode, true);
}
async function executeTransaction<T>(
  work: (s: Sql) => Promise<T>,
  mode: "auto" | "write",
  allowDeniedRefresh: boolean
): Promise<T> {
  await getDb();
  const pool = getPool();
  if (!pool)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Messaging temporarily unavailable",
    });
  let readOnly = mode === "auto";
  for (let retries = 0; retries < 3; ) {
    const connection = await pool.getConnection().catch(() => {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Messaging temporarily unavailable",
      });
    });
    const attempt: Attempt = { active: true, needsExclusive: false, allowDeniedRefresh, deniedRefreshes: [] };
    let failure: unknown;
    try {
      // Per-transaction, not session state; never inherit a pooled connection's
      // isolation. The first consistent service read is AFTER gate acquisition.
      await connection.query("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
      await connection.beginTransaction();
      if (readOnly) {
        const [gate] = await connection.query<RowDataPacket[]>(
          "SELECT principal FROM messaging_locks WHERE principal='security-v1' LOCK IN SHARE MODE"
        );
        if (!gate.length) {
          // Empty schema bootstrap: release the missing-key/gap lock first. Only
          // an exclusive attempt may insert the singleton (no cached bootstrap).
          attempt.needsExclusive = true;
          throw new NeedsExclusive();
        }
      } else {
        // Obtain X up front, NOT INSERT IGNORE(S) followed by an X upgrade.
        await connection.query(
          "INSERT INTO messaging_locks (principal) VALUES ('security-v1') ON DUPLICATE KEY UPDATE principal=VALUES(principal)"
        );
        await connection.query(
          "SELECT principal FROM messaging_locks WHERE principal='security-v1' FOR UPDATE"
        );
      }
      const s = adapter(connection, readOnly, attempt);
      s.now = Number(found(await one<{ now: number }>(s,
        "SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000) AS now")).now);
      const result = await work(s);
      // A service catch must never swallow a request for exclusive restart.
      if (attempt.needsExclusive) throw new NeedsExclusive();
      attempt.active = false;
      await connection.commit();
      return result;
    } catch (error) {
      attempt.active = false;
      await connection.rollback().catch(() => {});
      failure = error;
    } finally {
      connection.release();
    }
    if (attempt.needsExclusive) {
      readOnly = false;
      continue; // at most one read->write restart; not a deadlock retry
    }
    const code = (failure as { code?: string })?.code;
    if ((code === "ER_LOCK_DEADLOCK" || code === "ER_LOCK_WAIT_TIMEOUT") && ++retries < 3)
      continue;
    if (failure instanceof TRPCError) {
      // If entitlement loss landed between the RPC's preflight and its operation,
      // roll back the denied operation, then persist ONLY fresh suspension work.
      // Release the old connection/locks first; no nested lock or pool ordering.
      for (const refresh of attempt.deniedRefreshes)
        await executeTransaction(refresh, "write", false);
      throw failure;
    }
    // Never surface SQL, email, token, body or driver values through global tRPC logging.
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: `Messaging temporarily unavailable (${randomUUID()})`,
    });
  }
  throw new TRPCError({ code: "INTERNAL_SERVER_ERROR", message: "Messaging temporarily unavailable" });
}
export type Authorization = {
  mailboxId?: number;
  threadId?: number;
  sideId?: number;
  workspaceId?: number;
  scopeId?: number;
  capability?: "read" | "send" | "note" | "assign" | "owner" | "workspaceOwner";
  write?: boolean;
};
export type OperationRow = {
  operation: string;
  payloadHash: string;
  result: unknown;
  authorization: Authorization;
  createdAt: number;
};
export async function replay<T>(
  s: Sql,
  actor: number,
  operation: string,
  key: string,
  payload: unknown
): Promise<T | undefined> {
  const row = await one<OperationRow>(
    s,
    "SELECT * FROM messaging_operations WHERE actorUserId=? AND operation=? AND `key`=?",
    [actor, operation, key]
  );
  if (!row) return undefined;
  if (row.payloadHash !== hash(payload))
    fail("CONFLICT", "Idempotency key was already used");
  return json<T>(row.result as T | string);
}
export async function saveOperation<T>(
  s: Sql,
  actor: number,
  operation: string,
  key: string,
  payload: unknown,
  result: T,
  authorization: Authorization
): Promise<T> {
  const receipt = operation.startsWith("note.")
    ? {
        id: (result as { id: number }).id,
        scopeId: authorization.scopeId,
        version: (result as { version: number }).version,
      }
    : result;
  await s.run(
    "INSERT INTO messaging_operations (actorUserId,operation,`key`,payloadHash,result,authorization,createdAt) VALUES (?,?,?,?,?,?,?)",
    [
      actor,
      operation,
      key,
      hash(payload),
      JSON.stringify(receipt),
      JSON.stringify(authorization),
      s.now,
    ]
  );
  return result;
}
export async function audit(
  s: Sql,
  actor: number,
  action: string,
  entityId?: number,
  workspaceId?: number,
  scopeId?: number
) {
  await s.run(
    "INSERT INTO messaging_audit (actorUserId,action,entityId,workspaceId,scopeId,createdAt) VALUES (?,?,?,?,?,?)",
    [
      actor,
      action,
      entityId ?? null,
      workspaceId ?? null,
      scopeId ?? null,
      s.now,
    ]
  );
}
export async function publicEvent(
  s: Sql,
  threadId: number,
  kind: string,
  entityId: number,
  version: number
) {
  await s.run(
    "UPDATE messaging_threads SET publicRevision=publicRevision+1 WHERE id=?",
    [threadId]
  );
  const t = found(
    await one<{ publicRevision: number }>(
      s,
      "SELECT publicRevision FROM messaging_threads WHERE id=?",
      [threadId]
    )
  );
  await s.run(
    "INSERT INTO messaging_events (stream,streamSeq,kind,entityId,entityVersion,createdAt) VALUES (?,?,?,?,?,?)",
    [`public:${threadId}`, t.publicRevision, kind, entityId, version, s.now]
  );
}
export async function privateEvent(
  s: Sql,
  scopeId: number,
  kind: string,
  entityId: number,
  version: number
) {
  await s.run(
    "UPDATE messaging_scopes SET privateRevision=privateRevision+1 WHERE id=?",
    [scopeId]
  );
  const t = found(
    await one<{ privateRevision: number }>(
      s,
      "SELECT privateRevision FROM messaging_scopes WHERE id=?",
      [scopeId]
    )
  );
  await s.run(
    "INSERT INTO messaging_events (stream,streamSeq,kind,entityId,entityVersion,createdAt) VALUES (?,?,?,?,?,?)",
    [`private:${scopeId}`, t.privateRevision, kind, entityId, version, s.now]
  );
}
export const DAY = 86_400_000;
export function page<T>(rows: T[], limit: number, cursor: (row: T) => number) {
  const more = rows.length > limit;
  const items = rows.slice(0, limit);
  return { items, nextCursor: more ? cursor(items[items.length - 1]!) : null };
}
