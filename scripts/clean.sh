#!/usr/bin/env bash
# Put this checkout back the way it was after agent work: none of its servers left, no temp data.
#
#   npm run clean            # this checkout only
#   npm run clean -- -n      # dry run: print what would go
#   npm run clean -- --all   # every checkout of this repo on the machine
#
# --all also stops the servers of every other checkout, deletes what test runs left in the system tmp, and
# removes the worktrees and local branches of merged work. Others may be at work in those, so it is for a
# person, or for when nobody else is working. It never touches a worktree with uncommitted changes or a branch
# that has not merged into origin/main (directly or squashed). `git worktree remove` without --force refuses a
# dirty tree.
set -uo pipefail

ROOT=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
MAIN=$(git -C "$ROOT" worktree list --porcelain | awk 'NR==1 {print $2}')
COMMON=$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)
DRY= ALL=
for arg in "$@"; do
  case "$arg" in
    -n) DRY=-n ;;
    --all) ALL=1 ;;
    *) echo "unknown option $arg" >&2; exit 2 ;;
  esac
done
run() { if [ "$DRY" = -n ]; then echo "would: $*"; else echo "+ $*"; "$@"; fi; }

# 1. servers started from this checkout, or with --all from any (npm run dev, check.sh, a test helper)
for pid in $(pgrep -f "node.*server\.js" 2>/dev/null); do
  if [ -e "/proc/$pid/cwd" ]; then cwd=$(readlink "/proc/$pid/cwd")
  else cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'); fi
  [ -n "$cwd" ] || continue
  # Asked of git, because a worktree can lie inside the main checkout.
  if [ "$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)" = "$ROOT" ]; then run kill "$pid"
  elif [ -n "$ALL" ] && [ "$(git -C "$cwd" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" = "$COMMON" ]; then run kill "$pid"; fi
done

# 2. temp data of this checkout
run rm -rf "$ROOT/.tmp"

if [ -z "$ALL" ]; then
  echo "Other checkouts, their servers and merged branches were left alone. --all cleans those too."
  exit 0
fi

# What test runs of any checkout left in the system tmp.
TMP=${TMPDIR:-/tmp}
for d in "$TMP"/artifacts-* "$TMP"/dropkiln-*; do
  [ -e "$d" ] && run rm -rf "$d"
done

# merged = an ancestor of origin/main, or squash-merged: merging it into origin/main changes nothing
merged() {
  git -C "$ROOT" merge-base --is-ancestor "$1" origin/main 2>/dev/null && return 0
  local t; t=$(git -C "$ROOT" merge-tree --write-tree origin/main "$1" 2>/dev/null) || return 1
  [ "$t" = "$(git -C "$ROOT" rev-parse 'origin/main^{tree}')" ]
}

# 3. worktrees whose branch is merged into origin/main
git -C "$ROOT" fetch -q origin main 2>/dev/null || echo "warn: could not fetch origin/main; using the local copy"
git -C "$ROOT" worktree prune
git -C "$ROOT" worktree list --porcelain | awk '/^worktree /{w=$2} /^branch /{sub("refs/heads/","",$2); print w, $2}' |
while read -r wt br; do
  [ "$wt" = "$MAIN" ] && continue
  if merged "$br"; then
    run git -C "$ROOT" worktree remove "$wt" || echo "kept $wt (uncommitted changes)"
  else
    echo "kept $wt ($br not merged)"
  fi
done

# 4. local branches already in origin/main
CUR=$(git -C "$ROOT" branch --show-current)
for br in $(git -C "$ROOT" branch --format='%(refname:short)'); do
  case "$br" in main|master|"$CUR") continue ;; esac
  git -C "$ROOT" worktree list | grep -q "\[$br\]" && continue
  merged "$br" && run git -C "$ROOT" branch -D "$br"
done
