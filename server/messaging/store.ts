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
function adapter(connection: PoolConnection, now: number): Sql {
  return {
    now,
    async rows<T>(query: string, values: unknown[] = []) {
      const [rows] = await connection.query<RowDataPacket[]>(query, values);
      return rows as T[];
    },
    async run(query, values = []) {
      const [result] = await connection.query<ResultSetHeader>(query, values);
      return { insertId: result.insertId, affectedRows: result.affectedRows };
    },
  };
}
/** Conservative launch boundary: serialize messaging authorization + writes across nodes.
 * This is a durable DB mutex, NOT an in-memory quota. Replace with ordered per-principal
 * locks only after real concurrent MySQL/TiDB tests. No external IO inside this lock. */
export async function transaction<T>(work: (s: Sql) => Promise<T>): Promise<T> {
  await getDb();
  const pool = getPool();
  if (!pool)
    throw new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "Messaging temporarily unavailable",
    });
  for (let attempt = 0; attempt < 3; attempt++) {
    const connection = await pool.getConnection().catch(() => {
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: "Messaging temporarily unavailable",
      });
    });
    try {
      await connection.beginTransaction();
      const s = adapter(connection, 0);
      await s.run(
        // Duplicate INSERT IGNORE obtains a shared lock, then concurrent callers
        // deadlock upgrading it at SELECT FOR UPDATE. An upsert acquires the same
        // single global mutex exclusively up front (proven by isolated SQL races).
        "INSERT INTO messaging_locks (principal) VALUES ('security-v1') ON DUPLICATE KEY UPDATE principal=VALUES(principal)"
      );
      await s.rows(
        "SELECT principal FROM messaging_locks WHERE principal='security-v1' FOR UPDATE"
      );
      s.now = Number(
        found(
          await one<{ now: number }>(
            s,
            "SELECT FLOOR(UNIX_TIMESTAMP(CURRENT_TIMESTAMP(3))*1000) AS now"
          )
        ).now
      );
      const result = await work(s);
      await connection.commit();
      return result;
    } catch (error) {
      await connection.rollback().catch(() => {});
      const code = (error as { code?: string }).code;
      if (
        (code === "ER_LOCK_DEADLOCK" || code === "ER_LOCK_WAIT_TIMEOUT") &&
        attempt < 2
      )
        continue;
      if (error instanceof TRPCError) throw error;
      // Never surface SQL, email, token, body or driver values through global tRPC logging.
      throw new TRPCError({
        code: "INTERNAL_SERVER_ERROR",
        message: `Messaging temporarily unavailable (${randomUUID()})`,
      });
    } finally {
      connection.release();
    }
  }
  throw new TRPCError({
    code: "INTERNAL_SERVER_ERROR",
    message: "Messaging temporarily unavailable",
  });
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
