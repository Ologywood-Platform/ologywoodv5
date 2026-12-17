#!/usr/bin/env bash
# Fictional disposable SQL only: no .env, managed database, providers, or browser.
set -euo pipefail
# Strip ambient database/provider variables before even starting the local engine.
if [[ "${PRODUCER_ROLES_RUNNER_CLEAN:-}" != 1 ]]; then
  exec env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test PRODUCER_ROLES_RUNNER_CLEAN=1 bash "$0" "$@"
fi
[[ $# == 0 ]] || { echo 'This runner accepts no target URL or arguments.'; exit 1; }
cd "$(dirname "$0")/.."
for tool in mariadbd mariadb-install-db mariadb node pnpm; do
  command -v "$tool" >/dev/null || { echo "Missing local test utility: $tool"; exit 1; }
done
log_dir=/home/ubuntu/ologywood-producer-roles-20261217
mkdir -p "$log_dir"
base=$(mktemp -d /tmp/ologywood-producer-roles-sql.XXXXXX)
chmod 700 "$base"
pid=''
cleanup() {
  local status=$?
  trap - EXIT INT TERM
  if [[ -n "$pid" ]]; then kill "$pid" 2>/dev/null || true; wait "$pid" 2>/dev/null || true; fi
  # Engine/bootstrap logs contain no target DSN or row contents.
  for file in bootstrap.log server.log; do
    if [[ -f "$base/$file" ]]; then cp "$base/$file" "$log_dir/mariadb-$file"; fi
  done
  rm -rf "$base"
  echo 'Temporary MariaDB stopped; disposable producer-roles schema/user/data directory removed.'
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
mariadb-install-db --no-defaults --datadir="$base/data" --auth-root-authentication-method=normal --skip-test-db >"$base/bootstrap.log" 2>&1
port=$(node -e 'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{console.log(s.address().port);s.close()})')
mariadbd --no-defaults --datadir="$base/data" --socket="$base/mysql.sock" --pid-file="$base/mysql.pid" --bind-address=127.0.0.1 --port="$port" --skip-log-bin --skip-name-resolve --log-error="$base/server.log" &
pid=$!
ready=0
for i in $(seq 1 100); do
  if mariadb --no-defaults --socket="$base/mysql.sock" -uroot -e 'SELECT 1' >/dev/null 2>&1; then ready=1; break; fi
  kill -0 "$pid" 2>/dev/null || { echo 'Disposable MariaDB failed to start; inspect saved engine log.'; exit 1; }
  sleep 0.1
done
[[ "$ready" == 1 ]] || { echo 'Disposable MariaDB startup timed out; inspect saved engine log.'; exit 1; }
schema="ologywood_producer_roles_test_${RANDOM}_$$"
password=$(node -e 'console.log(require("crypto").randomBytes(24).toString("hex"))')
mariadb --no-defaults --socket="$base/mysql.sock" -uroot <<SQL
CREATE DATABASE \`$schema\` CHARACTER SET utf8mb4;
CREATE USER 'producer_roles_test'@'127.0.0.1' IDENTIFIED BY '$password';
GRANT ALL PRIVILEGES ON \`$schema\`.* TO 'producer_roles_test'@'127.0.0.1';
SQL
printf 'Isolated MariaDB ready on loopback; guarded disposable producer-roles schema: %s\n' "$schema"
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test CONTROLLED_TEST_NO_EXTERNAL=1 PRODUCER_ROLES_SQL_TEST_OPT_IN=1 PRODUCER_ROLES_SQL_TEST_URL="mysql://producer_roles_test:$password@127.0.0.1:$port/$schema" pnpm exec vitest run server/producerRolesSql.test.ts --maxWorkers=1 --minWorkers=1 2>&1 | tee "$log_dir/sql-tests.log"
# Reset only this runner-created local schema before exercising the real repository.
mariadb --no-defaults --socket="$base/mysql.sock" -uroot -e "DROP DATABASE \`$schema\`; CREATE DATABASE \`$schema\` CHARACTER SET utf8mb4;"
env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test CONTROLLED_TEST_NO_EXTERNAL=1 PRODUCER_ROLES_SQL_TEST_OPT_IN=1 PRODUCER_ROLES_SQL_TEST_URL="mysql://producer_roles_test:$password@127.0.0.1:$port/$schema" pnpm exec vitest run server/producerRolesPersistenceSql.test.ts --maxWorkers=1 --minWorkers=1 2>&1 | tee "$log_dir/sql-persistence-tests.log"
