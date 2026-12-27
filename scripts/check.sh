#!/usr/bin/env bash
# The one command to run before you commit: unit tests, then smoke.sh against a fresh server.
#
#   npm run check          # unit + smoke (about 50s on a 24 core Mac, 100s when busy)
#   npm run check -- unit  # unit tests only (about 20s there, 45s when busy)
#   npm run check -- smoke # smoke only
#
# Unchanged inputs reuse a green run. CHECK_FORCE=1 bypasses the cache.
# The server gets a free port and a data dir under .tmp/, and both are torn down on exit,
# pass or fail, so nothing is left listening or filling /tmp. Safe to run from several
# worktrees at once.
set -euo pipefail

ROOT=$(cd "$(dirname "$0")/.." && pwd)
cd "$ROOT"
MODE=${1:-all}

case "$MODE" in
  all) modes="all unit smoke"; affected=$modes ;;
  unit|smoke) modes=$MODE; affected="all $MODE" ;;
  *) echo "usage: npm run check -- [all|unit|smoke]" >&2; exit 2 ;;
esac

mkdir -p .tmp
log=.tmp/check-last.log
pass=.tmp/check-pass-$MODE
green=.tmp/check-green-$MODE.log
stamp=.tmp/check-failed-$MODE
# Compare unique failure IDs as well as times, even on filesystems with coarse clocks.
previous=$(cat "$stamp" 2>/dev/null || true)
run=$(mktemp -d ".tmp/check-run-$$-XXXXXX")
trap 'rm -rf "$run"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM HUP

# Each run directory doubles as its lock. Simultaneous arrivals can both run uncached.
cache=yes
for other in .tmp/check-run-*-*; do
  [ "$other" != "$run" ] || continue
  pid=${other#.tmp/check-run-}
  pid=${pid%%-*}
  [[ "$pid" =~ ^[0-9]+$ ]] || continue
  if kill -0 "$pid" 2>/dev/null; then
    cache=no
  else
    rm -rf "$other"
  fi
done

clear_passes() {
  for mode in $affected; do rm -f ".tmp/check-pass-$mode"; done
}

overlapping_failure() {
  [ "$previous" != "$(cat "$stamp" 2>/dev/null || true)" ]
}

save_log() {
  ln "$run/log" "$run/copy" 2>/dev/null || cp "$run/log" "$run/copy"
  mv "$run/copy" "$1"
}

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
    paths.sort();
    changes.update(JSON.stringify(paths));
    const excluded = new Set([".git", ".tmp", ".worktrees", "node_modules", "data"]);
    function directories(dir) {
      changes.update(dir + "\0" + fs.statSync(dir, { bigint: true }).mtimeNs + "\0");
      for (const name of fs.readdirSync(dir).sort()) {
        if (excluded.has(name)) continue;
        const child = dir + "/" + name;
        if (fs.lstatSync(child).isDirectory()) directories(child);
      }
    }
    directories(".");
    paths.push("node_modules/.package-lock.json");
    for (const name of paths) {
      const path = Buffer.from(name, "latin1");
      const stat = fs.lstatSync(path, { throwIfNoEntry: false, bigint: true });
      if (!stat || stat.isDirectory()) continue;
      const link = stat.isSymbolicLink();
      if (link && !fs.realpathSync(path).startsWith(process.cwd() + "/")) process.exit(1);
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
  if [ "${CI:-0}" != 0 ]; then
    echo "check: cache is off in CI."
  elif [ "$cache" = no ]; then
    echo "check: another check is running. Running without cache."
  elif ! snapshot >"$run/start" 2>/dev/null; then
    rm -f "$run/start"
    echo "check: could not hash inputs. Running without cache."
  else
    if [ "${force:-0}" = 0 ] && [ -f "$pass" ] && [ -f "$green" ] &&
       read -r saved when <"$pass" && grep -Fxq "$MODE $saved" "$run/start"; then
      touch "$run/skipped"
      echo "check: unchanged since $when ($MODE). Skipped. CHECK_FORCE=1 npm run check runs it again. Log: $green"
      if [ "$MODE" != smoke ]; then
        grep -E "^(ℹ|#) (tests|pass|fail) [0-9]+" "$green" || tail -1 "$green"
      fi
      if [ "$MODE" != unit ]; then tail -1 "$green"; fi
      exit 0
    fi
    clear_passes
  fi

  if [ "$MODE" = all ] || [ "$MODE" = unit ]; then
    ARTIFACTS_ADMIN_USERNAME='' ARTIFACTS_ADMIN_PASSWORD='' npm test --silent
  fi
  [ "$MODE" = unit ] && exit 0

  DATA="$ROOT/$run/server"
  mkdir "$DATA"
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
  for mode in $affected; do
    echo "$MODE $(date +%s) $run" >"$run/stamp"
    mv "$run/stamp" ".tmp/check-failed-$mode"
  done
  if [ "${CI:-0}" = 0 ]; then clear_passes; fi
  failure=.tmp/check-failure-${run##*check-run-}.log
  echo "check failed. Full log: $failure" | tee -a "$run/log"
  save_log "$failure"
  node -e '
    const fs = require("node:fs");
    const logs = process.argv.slice(1).map(path => ({ path, time: fs.statSync(path, { throwIfNoEntry: false })?.mtimeMs || 0 }));
    for (const { path } of logs.sort((a, b) => b.time - a.time).slice(5)) fs.rmSync(path, { force: true });
  ' .tmp/check-failure-*.log || true
  mv "$run/log" "$log"
  exit "$status"
fi

if [ -f "$run/start" ]; then
  if ! snapshot >"$run/end" 2>/dev/null; then
    echo "check: could not hash inputs. Result not cached." | tee -a "$run/log"
  elif ! cmp -s "$run/start" "$run/end"; then
    echo "check: inputs changed during the run. Result not cached." | tee -a "$run/log"
  elif overlapping_failure; then
    echo "check: an overlapping check failed. Result not cached." | tee -a "$run/log"
  else
    for mode in $modes; do
      key=$(awk -v mode="$mode" '$1 == mode {print $2}' "$run/start")
      echo "$key $(date '+%F %T')" >"$run/pass"
      save_log ".tmp/check-green-$mode.log"
      mv "$run/pass" ".tmp/check-pass-$mode"
    done
    # A peer can fail between the first stamp check and the last rename.
    if overlapping_failure; then clear_passes; fi
  fi
fi
mv "$run/log" "$log"
