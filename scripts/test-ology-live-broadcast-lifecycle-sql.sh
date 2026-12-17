#!/usr/bin/env bash
# Fictional local SQL test only. Never sources .env or uses shared DATABASE_URL.
set -euo pipefail
cd "$(dirname "$0")/.."
for tool in mariadbd mariadb-install-db mariadb; do
  command -v "$tool" >/dev/null || { echo "Missing local test utility: $tool"; exit 1; }
done
base=$(mktemp -d /tmp/ologywood-broadcast-lifecycle-sql.XXXXXX)
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -rf "$base"
  echo 'Temporary MariaDB stopped; disposable broadcast schema/user/data directory removed.'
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
schema="ologywood_broadcast_lifecycle_test_${RANDOM}_$$"
password=$(node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')
mariadb --no-defaults --socket="$base/mysql.sock" -uroot <<SQL
CREATE DATABASE \`$schema\` CHARACTER SET utf8mb4;
CREATE USER 'broadcast_lifecycle_test'@'127.0.0.1' IDENTIFIED BY '$password';
GRANT ALL PRIVILEGES ON \`$schema\`.* TO 'broadcast_lifecycle_test'@'127.0.0.1';
SQL
printf 'Isolated MariaDB ready on loopback; guarded disposable broadcast schema: %s\n' "$schema"
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test CONTROLLED_TEST_NO_EXTERNAL=1 OLOGY_LIVE_BROADCAST_SQL_TEST_OPT_IN=1 OLOGY_LIVE_BROADCAST_SQL_TEST_URL="mysql://broadcast_lifecycle_test:$password@127.0.0.1:$port/$schema" pnpm exec vitest run server/ologyLiveBroadcastLifecycle.test.ts --maxWorkers=1 --minWorkers=1
