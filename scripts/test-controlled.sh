#!/usr/bin/env bash
# No dotenv, database, provider credentials, or external configuration opt-in flags.
set -euo pipefail
cd "$(dirname "$0")/.."
exec env -i PATH="$PATH" HOME="$HOME" NODE_ENV=test CONTROLLED_TEST_NO_EXTERNAL=1 pnpm test --maxWorkers=4 --minWorkers=1 "$@"
