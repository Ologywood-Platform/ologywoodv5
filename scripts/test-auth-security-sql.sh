#!/usr/bin/env bash
# Finite local integration run. Never sources .env or uses DATABASE_URL.
set -euo pipefail
cd "$(dirname "$0")/.."
for tool in mariadbd mariadb-install-db mariadb; do command -v "$tool" >/dev/null || { echo "Missing $tool (install mariadb-server-core mariadb-client-core)"; exit 1; }; done
base=$(mktemp -d /tmp/ologywood-auth-sql.XXXXXX)
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf "$base"
  echo 'Temporary MariaDB stopped; disposable schema/user/data directory removed.'
}
trap cleanup EXIT INT TERM
mariadb-install-db --no-defaults --datadir="$base/data" --auth-root-authentication-method=normal --skip-test-db >"$base/bootstrap.log" 2>&1
port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
mariadbd --no-defaults --datadir="$base/data" --socket="$base/mysql.sock" --pid-file="$base/mysql.pid" --bind-address=127.0.0.1 --port="$port" --skip-log-bin --log-error="$base/server.log" &
pid=$!
ready=0
for i in $(seq 1 100); do
  if mariadb --no-defaults --socket="$base/mysql.sock" -uroot -e 'SELECT 1' >/dev/null 2>&1; then ready=1; break; fi
  kill -0 "$pid" 2>/dev/null || { cat "$base/server.log"; exit 1; }
  sleep 0.1
done
[[ "$ready" == 1 ]] || { cat "$base/server.log"; exit 1; }
schema="ologywood_auth_test_${RANDOM}_$$"
password=$(node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')
mariadb --no-defaults --socket="$base/mysql.sock" -uroot <<SQL
CREATE DATABASE \`$schema\` CHARACTER SET utf8mb4;
CREATE USER 'auth_test'@'127.0.0.1' IDENTIFIED BY '$password';
GRANT ALL PRIVILEGES ON \`$schema\`.* TO 'auth_test'@'127.0.0.1';
SQL
printf 'Isolated MariaDB ready on loopback; guarded disposable schema: %s\n' "$schema"
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test CONTROLLED_TEST_NO_EXTERNAL=1 VITE_APP_ID=auth-test-app JWT_SECRET=auth-test-signing-secret-not-production OAUTH_SERVER_URL=http://127.0.0.1:1 SENDGRID_API_KEY=fixture-key-not-real SENDGRID_FROM_EMAIL=noreply@example.test AUTH_SQL_TEST_OPT_IN=1 AUTH_SQL_TEST_URL="mysql://auth_test:$password@127.0.0.1:$port/$schema" pnpm exec vitest run server/authLifecycleSecurity.sql.test.ts --maxWorkers=1 --minWorkers=1
