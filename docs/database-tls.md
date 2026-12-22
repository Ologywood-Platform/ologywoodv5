# Verified database TLS

`server/dbConnectionConfig.ts` is the connection-options factory used by `getDb()`. It reads no environment variables and opens no connections. `getDb()` supplies `DATABASE_URL` and logs only a whitelisted error code on failure.

## Connection policy

| Destination                                                                                                        | Transport and trust                                                                                          |
| ------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------ |
| A DNS subdomain ending exactly in `.rds.amazonaws.com`                                                             | TLS with the embedded official AWS RDS global CA bundle; certificate-chain and hostname verification enabled |
| A DNS subdomain ending exactly in `.tidbcloud.com`                                                                 | TLS with Node's default trusted CAs; certificate-chain and hostname verification enabled                     |
| Other remote DNS names or non-loopback IP addresses                                                                | TLS with Node's default trusted CAs; certificate-chain and hostname verification enabled                     |
| `localhost`, subdomains of `.localhost`, `127.0.0.1`, `::1`, or single-label disposable service names such as `db` | Plaintext remains available for local development                                                            |

TLS options explicitly set `rejectUnauthorized: true`, `verifyIdentity: true`, and `minVersion: "TLSv1.2"`. mysql2 requires `verifyIdentity` separately to verify the hostname. No connection failure triggers a plaintext or unverified retry. The original pool limits remain unchanged.

DNS names are normalized to lowercase, and a single trailing root dot is removed. Invalid host syntax and malformed MySQL URLs fail without reflecting their contents. Domain substring lookalikes never receive AWS-specific trust or a plaintext exception. Use the actual RDS endpoint for hostname verification, not an unrelated alias or endpoint IP.

URL usernames, passwords, and database names are percent-decoded exactly once. URL query parameters are not merged into driver options and cannot disable verification. A literal `+` in a credential remains `+`.

## CA asset and Docker integration

`server/certs/awsRdsGlobalCaBundle.ts` contains the exact public PEM bytes downloaded from [AWS's official truststore](https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem), as linked by the [RDS TLS documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html). The download was verified over authenticated HTTPS on 2026-12-22 and matched the previously supplied diagnostic bundle byte for byte.

The PEM contains 114 CA certificates. Its SHA-256 is:

```text
90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b
```

The PEM is embedded as a server-only TypeScript constant rather than read from an external file. The existing esbuild command bundles it into `dist/index.js`. It therefore works when only `dist` and runtime dependencies are copied into a container, with any working directory and without access to source files. No evidence directory, temporary download, absolute CA path, environment override, or runtime network fetch is used.

Both existing Docker source-copy build stages include the asset automatically. No Dockerfile change or additional PEM `COPY` instruction is required. Keep this module out of `client` and `shared` imports. Any future packaging change must preserve the server-side helper/asset import and rerun the detached-bundle test. Runtime dependencies must still include mysql2. Existing Docker entrypoint differences are outside this change; the current package build/start output is `dist/index.js`.

Review future CA updates against AWS's official documentation and HTTPS truststore. Replace the embedded PEM verbatim and update the pinned hash/count in the regression tests and these notes. Do not change `rejectUnauthorized` or `verifyIdentity` to work around a trust or deployment failure.

## Offline validation

From the repository root, run only the focused tests with the process environment stripped; Vitest is configured not to load local `.env` files:

```sh
env -i PATH="$PATH" HOME=/home/ubuntu NODE_ENV=test CONTROLLED_TEST_NO_EXTERNAL=1 \
  ./node_modules/.bin/vitest run server/dbConnectionConfig.test.ts \
  --pool=forks --maxWorkers=1 --minWorkers=1

env -i PATH="$PATH" HOME=/home/ubuntu NODE_ENV=test \
  ./node_modules/.bin/tsc --noEmit --strict --skipLibCheck \
  --target ES2015 --module ESNext --moduleResolution bundler --types node \
  server/dbConnectionConfig.ts server/certs/awsRdsGlobalCaBundle.ts
```

The regression tests exercise the actual factory, not a copied implementation. They verify endpoint matching, malformed hosts/URLs, local exceptions, TiDB/system trust, credential decoding, unchanged pool settings, resistant query-option handling, CA byte integrity and TLS-context loading, mysql2 option normalization, isolated esbuild artifact execution, and safe diagnostic code filtering. They never import the application or `getDb()`, and never acquire a database connection.

A production read-only diagnostic must be separately authorized. Keep credentials and endpoints out of output. Do not import application startup or `getDb()` for a TLS check, since application imports can initialize unrelated services.
