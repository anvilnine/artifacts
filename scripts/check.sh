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
run=$(mktemp -d .tmp/check-run-XXXXXX)
log=.tmp/check-last.log
pass=.tmp/check-pass-$MODE
green=.tmp/check-green-$MODE.log
lock=.tmp/check-$$.lock
trap 'rm -rf "$run"; rmdir "$lock" 2>/dev/null || true' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# Register before looking for peers. Two simultaneous arrivals can both run uncached.
# A dead process cannot block the next run, even after a hard kill.
mkdir -p "$lock"
cache=yes
for other in .tmp/check-*.lock; do
  [ "$other" != "$lock" ] || continue
  pid=${other#.tmp/check-}
  if kill -0 "${pid%.lock}" 2>/dev/null; then
    cache=no
  else
    rmdir "$other" 2>/dev/null || true
  fi
done

# CHECK_FORCE controls this script only. Keep it out of the tests and their key.
force=${CHECK_FORCE:-}
unset CHECK_FORCE
snapshot() {
  git ls-files -z --cached --others --exclude-standard | node -e '
    const fs = require("node:fs");
    const hash = () => require("node:crypto").createHash("sha256");
    const tree = hash().update(process.version);
    const changes = hash();
    const ignore = new Set(["PWD", "OLDPWD", "SHLVL", "_", "CODEX_TOOL_CALL_ID", "XPC_SERVICE_NAME"]);
    for (const name of Object.keys(process.env).sort()) {
      if (!ignore.has(name)) tree.update(name + "=" + process.env[name] + "\0");
    }
    const paths = fs.readFileSync(0, "latin1").split("\0");
    paths.pop();
    paths.push("node_modules/.package-lock.json");
    for (const name of paths.sort()) {
      const path = Buffer.from(name, "latin1");
      const stat = fs.lstatSync(path, { throwIfNoEntry: false, bigint: true });
      if (!stat || stat.isDirectory()) continue;
      const link = stat.isSymbolicLink();
      const data = link ? fs.readlinkSync(path, "buffer") : fs.readFileSync(path);
      tree.update(String(stat.mode)).update("\0").update(path).update("\0");
      tree.update(hash().update(data).digest());
      // Compare change times during a run only, including an edit followed by a restore.
      changes.update(String(stat.ctimeNs) + "\0");
    }
    console.log(changes.digest("hex"));
    for (const mode of ["all", "unit", "smoke"]) {
      console.log(mode, tree.copy().update(mode).digest("hex"));
    }
  '
}

cleanup() {
  if [ -n "$PID" ]; then kill "$PID" 2>/dev/null || true; wait "$PID" 2>/dev/null || true; fi
  rm -rf "$DATA"
}

# Keep errexit inside the test process and collect the pipeline status here.
set +e
(
  set -e
  if [ ! -d node_modules ]; then npm ci --no-audit --no-fund; fi
  if [ "$cache" = no ]; then
    echo "check: another check is running. Running without cache."
  elif ! snapshot >"$run/start" 2>/dev/null; then
    rm -f "$run/start"
    echo "check: could not hash inputs. Running without cache."
  else
    if [ "$force" != 1 ] && [ -f "$pass" ] && [ -f "$green" ] &&
       read -r saved when <"$pass" && grep -Fxq "$MODE $saved" "$run/start"; then
      touch "$run/skipped"
      echo "check: unchanged since $when ($MODE). Skipped. CHECK_FORCE=1 npm run check runs it again. Log: $green"
      tail -1 "$green"
      exit 0
    fi
    rm -f .tmp/check-pass-all
    for mode in $modes; do rm -f ".tmp/check-pass-$mode"; done
  fi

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
) 2>&1 | tee "$run/log"
status=$?
set -e

[ ! -f "$run/skipped" ] || exit 0
if [ "$status" -ne 0 ]; then
  if [ "$cache" = yes ]; then rm -f .tmp/check-pass-all "$pass"; fi
  echo "check failed. Full log: $log" | tee -a "$run/log"
  mv "$run/log" "$log"
  exit "$status"
fi

if [ -f "$run/start" ]; then
  if ! snapshot >"$run/end" 2>/dev/null; then
    echo "check: could not hash inputs. Result not cached." | tee -a "$run/log"
  elif ! cmp -s "$run/start" "$run/end"; then
    echo "check: inputs changed during the run. Result not cached." | tee -a "$run/log"
  else
    for mode in $modes; do
      key=$(awk -v mode="$mode" '$1 == mode {print $2}' "$run/start")
      echo "$key $(date '+%F %T')" >"$run/pass"
      ln "$run/log" "$run/green"
      mv "$run/green" ".tmp/check-green-$mode.log"
      mv "$run/pass" ".tmp/check-pass-$mode"
    done
  fi
fi
mv "$run/log" "$log"
