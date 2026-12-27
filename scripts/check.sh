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

case "$MODE" in
  all) modes="all unit smoke" ;;
  unit|smoke) modes=$MODE ;;
  *) echo "usage: npm run check -- [all|unit|smoke]" >&2; exit 2 ;;
esac

mkdir -p .tmp
log=.tmp/check-last.log
pass=.tmp/check-pass-$MODE
failed() {
  rm -f .tmp/check-pass-all "$pass"
  echo "check failed. Full log: $log" | tee -a "$log"
}
trap failed ERR
tee_args=("$log")
if [ ! -d node_modules ]; then
  npm ci --no-audit --no-fund 2>&1 | tee "$log"
  tee_args=(-a "$log")
fi

# Snapshot before tests start so edits during the run need another check.
tree=$(git ls-files -z --cached --others --exclude-standard | node -e '
  const fs = require("node:fs");
  const { createHash } = require("node:crypto");
  const tree = createHash("sha256").update(process.version);
  const paths = fs.readFileSync(0, "latin1").split("\0");
  paths.pop();
  paths.push("node_modules/.package-lock.json");
  for (const name of paths.sort()) {
    const path = Buffer.from(name, "latin1");
    const stat = fs.lstatSync(path, { throwIfNoEntry: false });
    if (!stat || stat.isDirectory()) continue;
    const link = stat.isSymbolicLink();
    const data = link ? fs.readlinkSync(path, "buffer") : fs.readFileSync(path);
    tree.update(link ? "link" : "file").update(path).update("\0");
    tree.update(createHash("sha256").update(data).digest());
  }
  console.log(tree.digest("hex"));
')
key() { printf '%s %s\n' "$1" "$tree" | shasum -a 256 | cut -d ' ' -f1; }

if [ "${CHECK_FORCE:-}" != 1 ] && [ -f "$pass" ] && read -r saved when <"$pass" && [ "$saved" = "$(key "$MODE")" ]; then
  echo "check: nothing changed since the green run at $when ($MODE). Skipped. CHECK_FORCE=1 npm run check runs it again."
  exit 0
fi

cleanup() {
  if [ -n "$PID" ]; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; fi
  rm -rf "$DATA"
}

# Clear old passes before running so an interruption cannot leave one in effect.
rm -f .tmp/check-pass-all
for mode in $modes; do rm -f ".tmp/check-pass-$mode"; done
(
  set -e
  if [ "$MODE" = all ] || [ "$MODE" = unit ]; then
    ARTIFACTS_ADMIN_USERNAME='' ARTIFACTS_ADMIN_PASSWORD='' npm test --silent
  fi
  [ "$MODE" = unit ] && exit 0

  DATA=$(mktemp -d "$ROOT/.tmp/check-XXXXXX")
  PORT=$(node -e 'const s=require("net").createServer().listen(0,()=>{console.log(s.address().port);s.close()})')
  PID=""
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
) 2>&1 | tee "${tee_args[@]}"

for mode in $modes; do
  echo "$(key "$mode") $(date '+%F %T')" >".tmp/check-pass-$mode"
done
