#!/usr/bin/env bash
# Finite local integration run; never sources .env or uses DATABASE_URL.
set -euo pipefail
cd "$(dirname "$0")/.."
for tool in mariadbd mariadb-install-db mariadb; do command -v "$tool" >/dev/null || { echo "Missing local MariaDB tooling: $tool"; exit 1; }; done
config="$PWD/.issue-11-resource-sql.json"
[[ ! -e "$config" ]] || { echo 'Refusing existing issue-11 SQL config.'; exit 1; }
base=$(mktemp -d "$PWD/.issue-11-resource-sql.XXXXXX")
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  rm -f "$config"
  rm -rf "$base"
  echo 'Issue 11 disposable MariaDB stopped; local fixture credentials/schema/data removed.'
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
schema="ologywood_resource_test_${RANDOM}_$$"
password=$(node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')
mariadb --no-defaults --socket="$base/mysql.sock" -uroot <<SQL
CREATE DATABASE \`$schema\` CHARACTER SET utf8mb4;
CREATE USER 'resource_test'@'127.0.0.1' IDENTIFIED BY '$password';
GRANT ALL PRIVILEGES ON \`$schema\`.* TO 'resource_test'@'127.0.0.1';
SQL
umask 077
printf '{"host":"127.0.0.1","port":%s,"user":"resource_test","password":"%s","database":"%s"}\n' "$port" "$password" "$schema" >"$config"
printf 'Isolated issue-11 MariaDB ready; guarded disposable schema: %s\n' "$schema"
if (( $# == 0 )); then set -- server/profileEvidenceResourceSecurity.sql.test.ts; fi
bash scripts/test-controlled.sh "$@"
