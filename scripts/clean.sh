#!/usr/bin/env bash
# Put the machine back the way it was after agent work: no stray servers, no temp data,
# no worktrees or local branches for work that already merged.
#
#   npm run clean          # do it
#   npm run clean -- -n    # dry run: print what would go
#
# Never touches a worktree with uncommitted changes or a branch that has not merged into
# origin/main (directly or squashed). `git worktree remove` without --force refuses a dirty tree.
set -uo pipefail

ROOT=$(git -C "$(dirname "$0")/.." rev-parse --show-toplevel)
MAIN=$(git -C "$ROOT" worktree list --porcelain | awk 'NR==1 {print $2}')
DRY=${1:-}
run() { if [ "$DRY" = -n ]; then echo "would: $*"; else echo "+ $*"; "$@"; fi; }

# 1. servers started from any checkout of this repo (npm run dev, check.sh, a test helper)
for pid in $(pgrep -f "node.*server\.js" 2>/dev/null); do
  if [ -e "/proc/$pid/cwd" ]; then cwd=$(readlink "/proc/$pid/cwd")
  else cwd=$(lsof -a -p "$pid" -d cwd -Fn 2>/dev/null | sed -n 's/^n//p'); fi
  case "$cwd" in "$MAIN"*|*/.worktrees/*|*/worktrees/*) run kill "$pid" ;; esac
done

# 2. temp data: ours under .tmp/, and anything the old test suite leaked into the system tmp
run rm -rf "$ROOT/.tmp"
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
