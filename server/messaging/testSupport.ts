import type { Sql } from "./store";
/** Test-only SQL stub: handlers assert actual service SQL/parameters. Never used as application persistence. */
export function mockSql(
  handler: (query: string, values: unknown[]) => unknown[] = () => []
) {
  const writes: { query: string; values: unknown[] }[] = [];
  const reads: { query: string; values: unknown[] }[] = [];
  const s: Sql = {
    now: Date.UTC(2026, 11, 4),
    async rows<T>(query: string, values: unknown[] = []) {
      reads.push({ query, values });
      return handler(query, values) as T[];
    },
    async run(query, values = []) {
      writes.push({ query, values });
      return { insertId: writes.length, affectedRows: 1 };
    },
  };
  return { s, writes, reads };
}
