---
name: ship
description: Finish a change in this repo end to end, from green tests to a merge-ready PR to a clean machine. Use when you think you are done with a feature or fix, before you report back, and whenever the person says "ship it", "wrap up", "finish", "open a PR" or "clean up".
---

# Ship

Work through every step in order. Stop and report only when a step cannot pass and you cannot
fix it yourself; say which step and paste the error.

## 1. Verify

```bash
git status --short          # know exactly what you changed
npm run check               # unit + smoke on a throwaway server
```

An unchanged tree skips a repeat check. Use `CHECK_FORCE=1 npm run check` to force a full run.

If the check fails, read the log at the path it printed. `.tmp/check-last.log` holds only the
most recent run, so another check can replace it. Fix the cause and run
`npm run check`. Do not skip, loosen or delete a test to get green unless the test is wrong.
If you change a faulty test, say so in the report.

Check your diff against the test policy in `AGENTS.md`. Delete any test you added that only checks
a default, a type, copy, or a case another test covers.

## 2. Docs

User-visible change: update the one README section or `docs/` page it touches, and add a line to
`CHANGELOG.md` under Unreleased. README touched: `grep -n "—\|–" README.md` prints nothing.

## 3. Commit and push

```bash
git add -A && git status --short   # nothing here you did not mean to commit
git commit -m "<type>: <what>" -m "<why>"
git fetch origin main && git merge --no-edit origin/main   # or rebase, if the branch is yours alone
npm run check                       # again, if the merge brought anything in
git push -u origin HEAD
```

## 4. PR and CI (when the person asked for a PR)

Open the PR with a body that says what changed and why, and the last line of `npm run check`.
Wait for CI. If a job fails, read that step's log, fix it, push. Do not hand back a red PR.
Merge only if the person asked you to.

## 5. Clean up

```bash
npm run clean -- -n   # look first
npm run clean         # stop this checkout's servers, delete its .tmp/
```

Never add `--all` unless the person asked for it: it stops the servers of every other checkout on the machine and
removes their merged worktrees and branches while others may be at work there.

If you worked in a worktree that is not merged yet, leave it, and say where it is in the report.

## 6. Report

Three to six lines: what changed, the `npm run check` result, the PR link (or branch name),
and anything not done. No file dumps.
