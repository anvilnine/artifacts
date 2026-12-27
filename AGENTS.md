# artifacts (Dropkiln)

Self-hosted artifact publishing. POST HTML / a React component / Markdown / a zipped site, get back an
unguessable URL. One Node >= 22 process, no build step, plain ESM. Storage under `/data` by default,
with optional S3 / git / Postgres / SQLite backends. Being renamed to Dropkiln: before anything
DNS- or domain-shaped, read `docs/dropkiln-domains.md`.

This file is the rulebook for every coding agent (Claude Code, Codex, Antigravity, others).
`CLAUDE.md` and `GEMINI.md` point here. Keep it short: every line is read on every session.

## Map

| Path | What |
| --- | --- |
| `server.js` | every route (3,100 lines). Grep for the route, never read it whole. |
| `lib/*.js` | pure helpers, one per feature (auth, qr, pdf, branding, ...) |
| `storage/*.js` | backends; all implement the contract in `storage/index.js` |
| `shells/*.html` | viewer shells |
| `public/index.html` | the dashboard's markup |
| `public/dashboard/*.css`, `*.js` | its styles and scripts, one file per screen. Plain scripts sharing one scope, loaded in the order `index.html` lists them: nothing may use a later file while it loads |
| `cli.js` | the `artifacts` CLI |
| `test/*.test.js` | unit tests, `node:test`, run by `npm test` |
| `.github/workflows/smoke.sh` | the end-to-end suite (2,000 lines, curl against a live server). Grep it. |
| `.github/workflows/ci.yml` | runs smoke.sh against each backend and the Docker image |
| `docs/*.md` | user docs; open only the one your change touches |

## Commands

```bash
npm ci                 # once per checkout
npm run check          # unit tests + smoke.sh on a throwaway server, ~50s. The gate.
# CI disables the cache when set to any nonempty value except 0.
# Repeats skip if tracked and non-ignored untracked files (including executable bits),
# Node version, installed lockfile, mode and environment match the last pass.
# The key excludes CHECK_FORCE, PWD, OLDPWD, SHLVL, _, CODEX_TOOL_CALL_ID and XPC_SERVICE_NAME.
# Run CHECK_FORCE=1 npm run check after changing node_modules or linked dependencies by hand.
# After a failure, read .tmp/check-last.log or the printed failure log instead of running again.
npm run check -- unit  # unit only, ~20s, for the inner loop
npm run test:changed   # inner loop for affected unit tests. npm run check is still the gate.
node --test --test-name-pattern="<name>" test/<file>.test.js   # one test
node scripts/preview.mjs               # throwaway server with made-up files, for design work
node scripts/preview.mjs --shots .tmp/shots   # screenshots every screen and lists overflows and console errors. Add --only <text> to filter by name.
node scripts/design-check.mjs   # dashboard values outside the system at the top of base.css
npm run clean          # stop this checkout's servers and delete its .tmp/
npm run clean -- -n    # dry run
npm run clean -- --all # every checkout on the machine, also merged worktrees/branches. Never while others work.
```

Do not start `node server.js` by hand to test. `npm run check` picks a free port, uses `.tmp/`, and
always tears the server down. If you do run one (to screenshot, say), kill it before you stop.

## Definition of done

A task is done when all of these hold. Not before. "I made the change" is not done.

1. **Branch.** Work on a branch, never on `main`. Running in parallel with other agents? Use a worktree
   under `.worktrees/<branch>` (gitignored).
2. **Change + the right tests.** See the test policy below. Usually that means one smoke check or
   one unit test, or none.
3. **`npm run check` passes**, run after your last edit. A red test you did not cause is still yours
   to report, with its output. Never skip, `.skip`, loosen or delete a test to get green unless the
   test itself is the bug and you say so.
4. **Docs follow behaviour.** User-visible change: update `README.md` or the one `docs/` page, and
   `CHANGELOG.md` under Unreleased. README change: `grep -n "—\|–" README.md` must print nothing.
5. **Committed and pushed.** Conventional subject (`feat:`, `fix:`, `docs:`, `test:`, `chore:`), body
   says why. `git status` is clean: no stray scratch files, no `.tmp/`.
6. **Merge-ready.** Rebased on (or merged with) current `origin/main`, no conflicts, CI green. If CI
   fails, read the failing step's log and fix it; do not hand back a red PR. Open the PR and merge
   only when the person asked for that.
7. **Cleaned up.** `npm run clean`. No server of yours left listening, no temp data. Remove your own worktree and
   branch once they are merged, and nobody else's. Never add `--all` unless the person asked for it.
8. **Reported.** Say what changed, paste the last line of `npm run check`, link the PR, and list
   anything you did not do. Leftover work goes in the report, not in a `TODO` comment.

The `ship` skill (`.agents/skills/ship/SKILL.md`) walks through these steps in order.

## Test policy

Tests exist to catch real regressions. Each one costs time on every run, seven times in CI, and
fails for reasons that need a person to read. Add one only if it would catch a bug a reviewer
could miss.

Write a test for:
- auth, sessions, CSRF, key scopes, private or gated access, unlock and password flows
- input that reaches HTML, a path, or a size limit: escaping, traversal, zip bombs, caps
- data loss: storage backends, concurrent writes, replicas
- a real bug you just fixed, when nothing else would catch it coming back

Do not write a test that:
- checks a default, a constant, a field's type or presence, or that an object round-trips
- tests Node, Express, zod, marked, a regex engine, or JSON rather than our code
- pins copy: UI wording, HTML or CSS snippets, log lines, whole-page snapshots
- repeats a case smoke.sh or another test already covers (grep first)
- lists every bad input: keep one or two representatives of each kind of refusal
- sleeps, races timers, or depends on wall-clock time
- spawns a server for something a pure function in `lib/` can show

Where it goes: behaviour visible over HTTP goes in `smoke.sh` (it already runs against every
backend). A case HTTP cannot reach, or pure logic in `lib/`, goes in `test/*.test.js` and should run
in milliseconds with no server. Temp dirs come from `test/helpers/tmp.js`, which deletes them on
exit; servers from `test/helpers/server.js`, stopped with `t.after(() => srv.stop())`.
Keep comments in tests to one line saying what would break. No essays.

In `smoke.sh`, pipe into `grepq`, never into `grep -q`. The script runs under `pipefail`; `grep -q`
exits on the first match, curl dies of SIGPIPE, and the check fails at random. Create, use and
delete your own slugs in the block that needs them, so a later edit can remove the block safely.

## Saving context

- Grep before you read. `server.js`, `smoke.sh`, `ci.yml` and `README.md` are long; read the slice
  you need with a line range.
- Run `npm run check -- unit` while iterating; run the full check once at the end.
- When a test fails, read its own output first. Re-run only the failing file:
  `node --test test/<file>.test.js`.
- Do not paste whole files or full test logs into the conversation or a PR body. Quote the failing
  assertion.

## Writing docs (README, docs/, PR bodies, comments)

Follow the org-wide prose rules in the parent `anvilnine/CLAUDE.md`. Before committing a README
change, run `grep -n "—\|–" README.md` and confirm it returns nothing.
