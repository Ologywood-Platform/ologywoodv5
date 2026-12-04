/** Test harness only: never fall back to the application's DATABASE_URL. */
export function messagingSqlTestConfig(
  env: Record<string, string | undefined>
) {
  if (env.MESSAGING_SQL_TEST_OPT_IN !== "1")
    throw new Error("Explicit SQL test opt-in required");
  if (env.DATABASE_URL)
    throw new Error("DATABASE_URL must be unset for isolated SQL tests");
  if (!env.MESSAGING_SQL_TEST_URL)
    throw new Error("MESSAGING_SQL_TEST_URL required");
  const url = new URL(env.MESSAGING_SQL_TEST_URL);
  if (
    url.protocol !== "mysql:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname) ||
    url.search ||
    url.hash
  )
    throw new Error("Only loopback MySQL URLs without options are permitted");
  const database = decodeURIComponent(url.pathname.slice(1));
  if (!/^ologywood_messaging_test_[a-zA-Z0-9_]+$/.test(database))
    throw new Error("Disposable schema prefix required");
  const user = decodeURIComponent(url.username);
  if (!user || user === "root")
    throw new Error("Dedicated disposable database user required");
  return {
    host: url.hostname.replace(/^\[|\]$/g, ""),
    port: Number(url.port || 3306),
    database,
    user,
    password: decodeURIComponent(url.password),
    connectionLimit: 8,
    multipleStatements: false,
  };
}
