import { createHash, X509Certificate } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createSecureContext } from "node:tls";
import { build } from "esbuild";
import mysql, { type SslOptions } from "mysql2/promise";
import { describe, expect, it } from "vitest";
import {
  createDatabasePoolConfig,
  safeDatabaseErrorCode,
} from "./dbConnectionConfig";

const RDS_HOST = "fixture.abc123.us-east-1.rds.amazonaws.com";
const PEM_SHA256 =
  "90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b";
const urlFor = (host: string) => `mysql://fixture:fixture@${host}/fixture`;

function tlsFor(host: string): SslOptions {
  const ssl = createDatabasePoolConfig(urlFor(host)).ssl;
  expect(ssl).toBeTypeOf("object");
  return ssl as SslOptions;
}

describe("database verified TLS configuration (no database connections)", () => {
  it("enables certificate-chain and hostname checks for the exact RDS suffix", () => {
    const ssl = tlsFor(RDS_HOST);
    expect(ssl).toMatchObject({
      rejectUnauthorized: true,
      verifyIdentity: true,
      minVersion: "TLSv1.2",
    });
    expect(ssl.ca).toBeTypeOf("string");
    expect(
      createDatabasePoolConfig(urlFor(RDS_HOST.toUpperCase() + ".")).host
    ).toBe(RDS_HOST);
    expect(tlsFor(RDS_HOST.toUpperCase() + ".").ca).toBe(ssl.ca);
  });

  it("loads the byte-for-byte official CA asset into Node's TLS context", () => {
    const pem = tlsFor(RDS_HOST).ca as string;
    expect(createHash("sha256").update(pem).digest("hex")).toBe(PEM_SHA256);
    const certificates = pem.match(
      /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g
    )!;
    expect(certificates).toHaveLength(114);
    expect(certificates.every(cert => new X509Certificate(cert).ca)).toBe(true);
    expect(() =>
      createSecureContext({ ca: pem, minVersion: "TLSv1.2" })
    ).not.toThrow();
  });

  it.each([
    "gateway01.us-east-1.prod.aws.tidbcloud.com",
    "GATEWAY01.TIDBCLOUD.COM.",
    "other.example.net",
    "192.0.2.10",
    "[2001:db8::1]",
  ])("uses verified default/system trust for non-local host %s", host => {
    expect(tlsFor(host)).toEqual({
      rejectUnauthorized: true,
      verifyIdentity: true,
      minVersion: "TLSv1.2",
    });
  });

  it.each([
    "rds.amazonaws.com.evil.example",
    "fixture.rds.amazonaws.com.evil.example",
    "notrds.amazonaws.com",
    "rds.amazonaws.com",
    "fixture.rds.amazonaws.com.localhost.evil.example",
    "fixture.tidbcloud.com.evil.example",
    "nottidbcloud.com",
    "tidbcloud.com",
    "localhost.evil.example",
    "127.0.0.1.evil.example",
  ])("does not grant AWS trust or plaintext to lookalike %s", host => {
    expect(tlsFor(host).ca).toBeUndefined();
    expect(tlsFor(host).rejectUnauthorized).toBe(true);
    expect(tlsFor(host).verifyIdentity).toBe(true);
  });

  it.each([
    "localhost",
    "LOCALHOST.",
    "127.0.0.1",
    "[::1]",
    "db",
    "mysql",
    "db.localhost",
  ])("permits disposable local host %s without TLS", host => {
    expect(createDatabasePoolConfig(urlFor(host)).ssl).toBeUndefined();
  });

  it.each([
    "not a url",
    "postgres://fixture:fixture@localhost/fixture",
    "mysql://fixture:fixture@/fixture",
    "mysql://fixture:fixture@bad_host.example/fixture",
    "mysql://fixture:fixture@bad..example/fixture",
    "mysql://fixture:fixture@%72ds.amazonaws.com/fixture",
    "mysql://fixture:fixture@localhost:0/fixture",
    "mysql://fixture:fixture@localhost:65536/fixture",
    "mysql://fixture:fixture@localhost:3x/fixture",
    "mysql://fixture:fixture@localhost/fixture#fragment",
    "mysql://fixture:fixture@localhost/",
    "mysql://fixture:fixture@localhost/fixture/other",
    "mysql://fixture:fixture@localhost/fixture%00",
    "mysql://fixture:bad%ZZ@localhost/fixture",
  ])("rejects invalid URL without reflecting its content: %s", value => {
    expect(() => createDatabasePoolConfig(value)).toThrow(
      "Invalid database connection configuration"
    );
    try {
      createDatabasePoolConfig(value);
    } catch (error) {
      expect(safeDatabaseErrorCode(error)).toBe("DB_CONFIG_INVALID_URL");
      expect(String(error)).not.toContain(value);
    }
  });

  it("decodes URL credentials exactly once and preserves pool limits", () => {
    const config = createDatabasePoolConfig(
      "mysql://user%40mail:p%40ss%3A%2F%25%2521%2B@localhost:3307/fixture%20db"
    );
    expect(config).toMatchObject({
      host: "localhost",
      user: "user@mail",
      password: "p@ss:/%%21+",
      database: "fixture db",
      port: 3307,
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      enableKeepAlive: true,
    });
    expect(createDatabasePoolConfig(urlFor("localhost")).port).toBe(3306);
    expect(createDatabasePoolConfig(urlFor("[::1]")).host).toBe("::1");
  });

  it("cannot weaken TLS through URL query parameters or another config instance", () => {
    const config = createDatabasePoolConfig(
      urlFor(RDS_HOST) +
        "?ssl=false&rejectUnauthorized=false&verifyIdentity=false&socketPath=/tmp/db"
    );
    expect(config.ssl).toMatchObject({
      rejectUnauthorized: true,
      verifyIdentity: true,
    });
    expect(config.socketPath).toBeUndefined();
    (config.ssl as SslOptions).rejectUnauthorized = false;
    expect(tlsFor(RDS_HOST).rejectUnauthorized).toBe(true);
  });

  it("passes both verification flags through installed mysql2's real option normalization", async () => {
    // createPool is lazy: inspecting normalized options opens no TCP connection.
    const pool = mysql.createPool(createDatabasePoolConfig(urlFor(RDS_HOST)));
    try {
      const normalized = (
        pool as unknown as {
          pool: {
            config: { connectionConfig: { host: string; ssl: SslOptions } };
          };
        }
      ).pool.config.connectionConfig;
      expect(normalized.host).toBe(RDS_HOST);
      expect(normalized.ssl).toMatchObject({
        rejectUnauthorized: true,
        verifyIdentity: true,
      });
      expect(normalized.ssl.ca).toBe(tlsFor(RDS_HOST).ca);
    } finally {
      await pool.end();
    }
  });

  it("loads the CA from an isolated dist-only esbuild artifact with no source/PEM path", async () => {
    const runtimeDirectory = await mkdtemp(
      join(tmpdir(), "ologywood-db-tls-package-")
    );
    try {
      const bundlePath = join(runtimeDirectory, "dbConnectionConfig.mjs");
      await build({
        entryPoints: [
          fileURLToPath(new URL("./dbConnectionConfig.ts", import.meta.url)),
        ],
        outfile: bundlePath,
        bundle: true,
        platform: "node",
        packages: "external",
        format: "esm",
        logLevel: "silent",
      });
      const output = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "--eval",
          `
        import { createHash } from 'node:crypto';
        import { createSecureContext } from 'node:tls';
        import { createDatabasePoolConfig } from './dbConnectionConfig.mjs';
        const config = createDatabasePoolConfig('${urlFor(RDS_HOST)}');
        createSecureContext({ ca: config.ssl.ca });
        console.log(JSON.stringify({
          hash: createHash('sha256').update(config.ssl.ca).digest('hex'),
          rejectUnauthorized: config.ssl.rejectUnauthorized,
          verifyIdentity: config.ssl.verifyIdentity
        }));
      `,
        ],
        {
          cwd: runtimeDirectory,
          env: { NODE_ENV: "test" },
          encoding: "utf8",
        }
      );
      expect(JSON.parse(output)).toEqual({
        hash: PEM_SHA256,
        rejectUnauthorized: true,
        verifyIdentity: true,
      });
    } finally {
      await rm(runtimeDirectory, { recursive: true, force: true });
    }
  });

  it("logs only whitelisted codes and never driver-provided connection details", async () => {
    const sensitive = {
      message: "password SQL host",
      host: "private.example",
      sql: "SELECT secret",
    };
    expect(
      safeDatabaseErrorCode({ ...sensitive, code: "ER_ACCESS_DENIED_ERROR" })
    ).toBe("ER_ACCESS_DENIED_ERROR");
    expect(
      safeDatabaseErrorCode({
        ...sensitive,
        code: "ERR_TLS_CERT_ALTNAME_INVALID",
      })
    ).toBe("ERR_TLS_CERT_ALTNAME_INVALID");
    expect(
      safeDatabaseErrorCode({
        ...sensitive,
        code: "ER_arbitrary_user_supplied_secret",
      })
    ).toBe("DB_CONNECTION_FAILED");
    for (const value of [sensitive, null, undefined, "secret", { code: 123 }]) {
      expect(safeDatabaseErrorCode(value)).toBe("DB_CONNECTION_FAILED");
    }
    // Static scope guard only; no import of db.ts/app and no initializer execution.
    const source = await readFile(new URL("./db.ts", import.meta.url), "utf8");
    const connectionRegion = source
      .split("export async function getDb() {")[1]
      .split("// ============= HELPER FUNCTIONS")[0];
    expect(connectionRegion).toContain(
      "createDatabasePoolConfig(process.env.DATABASE_URL)"
    );
    expect(connectionRegion).toContain("code: safeDatabaseErrorCode(error)");
    expect(connectionRegion).not.toMatch(
      /\b(?:error|testError)\.(?:message|host|port|sql|errno|sqlState)/
    );
    expect(connectionRegion).not.toContain("ssl = false");
  });
});
