import { isIP } from "node:net";
import type { PoolOptions, SslOptions } from "mysql2";
import { AWS_RDS_GLOBAL_CA_BUNDLE } from "./certs/awsRdsGlobalCaBundle";

const VERIFIED_TLS: SslOptions = {
  rejectUnauthorized: true,
  // mysql2 does not enable hostname verification with rejectUnauthorized alone.
  verifyIdentity: true,
  minVersion: "TLSv1.2",
};

class DatabaseConfigError extends Error {
  readonly code = "DB_CONFIG_INVALID_URL";

  constructor() {
    // Never include the URL, credentials, hostname, or underlying parser error.
    super("Invalid database connection configuration");
    this.name = "DatabaseConfigError";
  }
}

function isSubdomainOf(host: string, domain: string): boolean {
  return host.endsWith(`.${domain}`);
}

function isLocalHost(host: string): boolean {
  return (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "::1" ||
    isSubdomainOf(host, "localhost") ||
    // Single-label names support disposable Docker services (e.g. db/mysql).
    (!host.includes(".") && isIP(host) === 0)
  );
}

/** Pure factory: no environment reads, network activity, or application imports. */
export function createDatabasePoolConfig(databaseUrl: string): PoolOptions {
  let url: URL;
  let host: string;
  let user: string;
  let password: string;
  let database: string;
  let port: number;
  try {
    url = new URL(databaseUrl);
    if (url.protocol !== "mysql:" || url.hash) throw new DatabaseConfigError();
    // MySQL URLs are non-special URLs: normalize case/absolute DNS spelling here.
    host = url.hostname.toLowerCase().replace(/\.$/, "");
    if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
    const validDnsName =
      host.length <= 253 &&
      host
        .split(".")
        .every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
    if (!host || (!isIP(host) && !validDnsName))
      throw new DatabaseConfigError();
    port = url.port ? Number(url.port) : 3306;
    if (!Number.isInteger(port) || port < 1 || port > 65535)
      throw new DatabaseConfigError();
    user = decodeURIComponent(url.username);
    password = decodeURIComponent(url.password);
    database = decodeURIComponent(url.pathname.slice(1));
    if (
      !database ||
      database.includes("/") ||
      /[\u0000-\u001f\u007f]/.test(database)
    ) {
      throw new DatabaseConfigError();
    }
  } catch {
    throw new DatabaseConfigError();
  }

  const config: PoolOptions = {
    host,
    port,
    user,
    password,
    database,
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    enableKeepAlive: true,
  };

  if (isSubdomainOf(host, "rds.amazonaws.com")) {
    // Embedded server-only asset survives esbuild and dist-only container copies.
    config.ssl = { ...VERIFIED_TLS, ca: AWS_RDS_GLOBAL_CA_BUNDLE };
  } else if (isSubdomainOf(host, "tidbcloud.com") || !isLocalHost(host)) {
    // TiDB and other remote/non-local endpoints use Node's trusted system CAs.
    // A substring lookalike never receives AWS trust or a plaintext exception.
    config.ssl = { ...VERIFIED_TLS };
  }
  // URL query parameters are not spread into mysql2 options: ssl=false and
  // rejectUnauthorized=false in DATABASE_URL cannot weaken this policy.
  // Local-only hosts retain mysql2's default plaintext; there is no TLS fallback.
  return config;
}

const SAFE_DATABASE_ERROR_CODES: ReadonlySet<string> = new Set([
  "DB_CONFIG_INVALID_URL",
  "ECONNREFUSED",
  "ECONNRESET",
  "ETIMEDOUT",
  "ENOTFOUND",
  "EAI_AGAIN",
  "ER_ACCESS_DENIED_ERROR",
  "ER_BAD_DB_ERROR",
  "ER_CON_COUNT_ERROR",
  "ER_SECURE_TRANSPORT_REQUIRED",
  "HANDSHAKE_NO_SSL_SUPPORT",
  "PROTOCOL_CONNECTION_LOST",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

/** Return only a known literal code, never raw driver text, SQL, or connection data. */
export function safeDatabaseErrorCode(error: unknown): string {
  if (error && typeof error === "object" && "code" in error) {
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && SAFE_DATABASE_ERROR_CODES.has(code))
      return code;
  }
  return "DB_CONNECTION_FAILED";
}
