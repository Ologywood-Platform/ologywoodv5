#!/usr/bin/env bash
# Finite local integration run. Never sources .env or uses DATABASE_URL.
set -euo pipefail
cd "$(dirname "$0")/.."
for tool in mariadbd mariadb-install-db mariadb; do command -v "$tool" >/dev/null || { echo "Missing $tool"; exit 1; }; done
config="$PWD/.issue-06-budget-sql.json"
[[ ! -e "$config" ]] || { echo 'Refusing existing issue-06 SQL config.'; exit 1; }
base=$(mktemp -d /tmp/ologywood-budget-sql.XXXXXX)
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -f "$config"
  rm -rf "$base"
  echo 'Temporary MariaDB stopped; disposable budget schema/user/data directory removed.'
}
trap cleanup EXIT INT TERM
mariadb-install-db --no-defaults --datadir="$base/data" --auth-root-authentication-method=normal --skip-test-db >"$base/bootstrap.log" 2>&1
port=$(env -i PATH="$PATH" node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
mariadbd --no-defaults --datadir="$base/data" --socket="$base/mysql.sock" --pid-file="$base/mysql.pid" --bind-address=127.0.0.1 --port="$port" --skip-log-bin --log-error="$base/server.log" &
pid=$!
ready=0
for i in $(seq 1 100); do
  if mariadb --no-defaults --socket="$base/mysql.sock" -uroot -e 'SELECT 1' >/dev/null 2>&1; then ready=1; break; fi
  kill -0 "$pid" 2>/dev/null || { cat "$base/server.log"; exit 1; }
  sleep 0.1
done
[[ "$ready" == 1 ]] || { cat "$base/server.log"; exit 1; }
schema="ologywood_budget_test_${RANDOM}_$$"
password=$(env -i PATH="$PATH" node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')
mariadb --no-defaults --socket="$base/mysql.sock" -uroot <<SQL
CREATE DATABASE \`$schema\` CHARACTER SET utf8mb4;
CREATE USER 'budget_test'@'127.0.0.1' IDENTIFIED BY '$password';
GRANT ALL PRIVILEGES ON \`$schema\`.* TO 'budget_test'@'127.0.0.1';
SQL
printf 'Isolated MariaDB ready on loopback; guarded disposable schema: %s\n' "$schema"
umask 077
printf '{"url":"mysql://budget_test:%s@127.0.0.1:%s/%s"}\n' "$password" "$port" "$schema" >"$config"
bash scripts/test-controlled.sh server/securityOperationBudget.sql.test.ts
