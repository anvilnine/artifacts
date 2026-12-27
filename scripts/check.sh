#!/usr/bin/env bash
# The one command to run before you commit: unit tests, then smoke.sh against a fresh server.
#
#   npm run check          # unit + smoke (about 50s on a 24 core Mac, 100s when busy)
#   npm run check -- unit  # unit tests only (about 20s there, 45s when busy)
#   npm run check -- smoke # smoke only
#
# The server gets a free port and a data dir under .tmp/, and both are torn down on exit,
# pass or fail, so nothing is left listening or filling /tmp. Safe to run from several
# worktrees at once.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
MODE=${1:-all}

if [ ! -d node_modules ]; then npm ci --no-audit --no-fund >/dev/null; fi

if [ "$MODE" = all ] || [ "$MODE" = unit ]; then
  ARTIFACTS_ADMIN_USERNAME='' ARTIFACTS_ADMIN_PASSWORD='' npm test --silent
fi
[ "$MODE" = unit ] && exit 0

mkdir -p .tmp
DATA=$(mktemp -d "$ROOT/.tmp/check-XXXXXX")
PORT=$(node -e 'const s=require("net").createServer().listen(0,()=>{console.log(s.address().port);s.close()})')
PID=""
cleanup() {
  if [ -n "$PID" ]; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; fi
  rm -rf "$DATA"
}
trap cleanup EXIT INT TERM

# The fake browser lets smoke.sh run the automatic-preview block without Chromium.
DATA_DIR="$DATA" PORT="$PORT" STORAGE_BACKEND=local ARTIFACTS_API_KEY=check-key \
  ARTIFACTS_ADMIN_USERNAME=check-admin ARTIFACTS_ADMIN_PASSWORD=check-admin-password \
  PREVIEW_CHROMIUM="$ROOT/test/helpers/fake-chromium.js" \
  node server.js >"$DATA/server.log" 2>&1 &
PID=$!
for _ in $(seq 1 40); do
  curl -sf "http://localhost:$PORT/healthz" >/dev/null && break
  kill -0 "$PID" 2>/dev/null || { cat "$DATA/server.log"; exit 1; }
  sleep 0.25
done

ARTIFACTS_ADMIN_USERNAME=check-admin ARTIFACTS_ADMIN_PASSWORD=check-admin-password \
  TMPDIR="$DATA" bash .github/workflows/smoke.sh "http://localhost:$PORT" check-key \
  || { echo "--- server log ---"; tail -50 "$DATA/server.log"; exit 1; }
