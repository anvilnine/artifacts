# Preview deploys from CI (GitHub Actions)

Use an artifacts instance as a **dev / preview server**: every push (or pull request) builds a
static site and publishes it to a URL on your own host, so reviewers open a real, running page
instead of reading a diff. ([← back to README](../README.md))

Use a scoped API key, the `deploy` command and a build base path with any CI service.
The examples use GitHub Actions.

## How it maps

1. CI builds your static output (`dist/`, `build/`, `out/`, `public/`…).
2. The `artifacts` CLI zips that directory and sends it to the host.
3. The host serves it as a zip site at `BASE_URL/a/<slug>/`, or under `CONTENT_URL` if you set it.

Create a site once with `deploy`. A second create returns `409`. Use
`deploy dist --slug my-site --replace` to swap the files and keep the links.
If the upload fails, readers still see the previous build.

## 1. Give CI its own key

`ARTIFACTS_API_KEY` (the value you set at boot) is the **all-scope bootstrap admin** key. Do not
put it in CI. Instead an admin mints a scoped [managed key](auth.md) once and you store that as a
CI secret. A leaked CI key is then revocable on its own and can be expiry-bound.

Which scope depends on how you redeploy:

| Redeploy style | What CI runs | Scope needed |
|---|---|---|
| **Stable slug, static site** (one preview URL, overwrite each push) | `deploy --replace` after the first upload | `publish` |
| **One slug per pull request** | `deploy --upsert`, then `delete` when it closes | `publish`, and `full` for the delete |
| **One Playwright report per pull request** | `deploy --upsert`, then `expire` | `publish` |
| **New slug per change** (a fresh URL per commit) | `deploy` only, unique slug | `publish` |
| **Single file** (one HTML/JSX/TSX/MD page, not a zip site) | `update` replaces it in place | `publish` |

Run once as an admin with the bootstrap key in the environment. Set `EXPIRES` to the day the keys should stop working.

```bash
EXPIRES=YYYY-MM-DD
artifacts keys create ci-preview --scopes publish --expires "$EXPIRES"
# Only for Pattern B, which deletes a preview when its pull request closes:
artifacts keys create ci-cleanup --scopes full --expires "$EXPIRES"
```

Each token prints once. Store them as repository secrets. `gh` asks for each value:

```bash
gh secret set ARTIFACTS_KEY --repo you/your-site
gh secret set ARTIFACTS_CLEANUP_KEY --repo you/your-site
```

The host origin (`ARTIFACTS_URL` / `BASE_URL`) is public. Set it as a plain workflow `env`.

## 2. Decide the preview's visibility

New artifacts take `DEFAULT_VISIBILITY`, which **ships `private`**. That changes what URL CI hands
back, so choose deliberately with `--visibility`:

- **`public`**. Anyone can open the URL (`/a/<slug>/`). Simplest for an internal preview server
  where anyone with the link may look. The URL is stable across redeploys of the same slug.
- **`private`** (default). The `deploy` command prints a **capability link** with a `?k=<token>`
  grant. Share that link only with intended readers. Existing links survive replacement.
  Use [`rotate`](auth.md#artifact-visibility-a-third-per-artifact-credential) to revoke old links.
- **`password`**. Pass `--visibility password --password <pw>`; viewers enter the shared password.

Treat stdout as a secret. The [JSON output](cli.md#scripts-and-ci) includes the same link.
Never print it in a workflow log or job summary.

## 3. Build for the subpath

The site is served under `/a/<slug>/`, not the domain root, so a build that assumes root-relative
asset paths will 404 its own CSS/JS. Set the framework's base path at build time to `/a/<slug>`:

| Tool | Where |
|---|---|
| Astro | `base: process.env.ARTIFACT_BASE \|\| '/'` in `astro.config.mjs` |
| Vite | `base: process.env.ARTIFACT_BASE \|\| '/'` in `vite.config.*` |
| Next (static export) | `basePath` + `assetPrefix` in `next.config.js` |
| Plain HTML | use relative asset paths (`./style.css`), no base needed |

Keep the base value and the `--slug` in sync.

## Pattern A. Stable preview, redeploy on push to main

Create the site once with `artifacts deploy dist --slug my-site --visibility public`.
Later pushes need only a `publish` key.

```yaml
name: Preview deploy

on:
  push:
    branches: [main]
  workflow_dispatch:

# One deploy at a time; a newer push cancels an in-flight run.
concurrency:
  group: artifacts-preview
  cancel-in-progress: true

jobs:
  deploy:
    runs-on: ubuntu-latest
    env:
      ARTIFACTS_URL: https://artifacts.example.com
      ARTIFACTS_API_KEY: ${{ secrets.ARTIFACTS_KEY }}
      ARTIFACT_BASE: /a/my-site
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - run: npm ci
      - run: npm run build
      - name: Deploy
        run: |
          npx --yes github:anvilnine/artifacts deploy dist --slug my-site --replace > /dev/null
```

## Pattern B. One preview per pull request

Use a dedicated preview host for this repository. Reserve the `pr-<number>` names
for this workflow. Give `ARTIFACTS_KEY` the `publish` scope. Store a separate
`full` key in `ARTIFACTS_CLEANUP_KEY` for permanent deletion on close. Only run
this job for trusted branches in the same repository. Forks and Dependabot skip it,
because GitHub gives their runs no secrets. Keep the `pull_request` trigger. Never
run a fork's build with secrets. A self-hosted runner needs `jq`.

Set `VISIBILITY` to `private` or `public` before the first push. Later uploads
keep the site's current access. To make an existing public preview private,
change its visibility in the dashboard **before** pushing sensitive files.
The comment uses the returned URL only when the preview is public. For private previews, copy a link from
the dashboard and send it to reviewers in a private channel. Keep it out of
comments, job summaries, outputs and logs.

```yaml
name: PR preview

on:
  pull_request:
    types: [opened, synchronize, reopened, closed]

permissions:
  contents: read
  pull-requests: write

jobs:
  preview:
    if: >-
      github.event.pull_request.head.repo.full_name == github.repository &&
      github.event.pull_request.user.login != 'dependabot[bot]'
    runs-on: ubuntu-latest
    concurrency:
      group: artifacts-preview-${{ github.event.number }}
      cancel-in-progress: false
    env:
      ARTIFACTS_URL: https://artifacts.example.com
      VISIBILITY: private
      SLUG: pr-${{ github.event.number }}
      ARTIFACT_BASE: /a/pr-${{ github.event.number }}
    steps:
      # Act on the pull request as it is now, whichever event started this run.
      - name: Read the pull request
        id: head
        uses: actions/github-script@v7
        with:
          result-encoding: string
          script: |
            const { data: pr } = await github.rest.pulls.get({
              ...context.repo, pull_number: context.issue.number
            })
            return pr.state === 'open' ? pr.head.sha : 'closed'
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: actions/checkout@v4
        if: steps.head.outputs.result != 'closed'
        with:
          ref: ${{ steps.head.outputs.result }}
          persist-credentials: false
      - name: Build
        if: steps.head.outputs.result != 'closed'
        run: |
          npm ci
          npm run build
      - name: Deploy preview
        if: steps.head.outputs.result != 'closed'
        id: deploy
        env:
          ARTIFACTS_API_KEY: ${{ secrets.ARTIFACTS_KEY }}
        shell: bash
        run: |
          set -euo pipefail
          jq --version > /dev/null
          result=$(npx --yes github:anvilnine/artifacts deploy dist --slug "$SLUG" \
            --upsert --visibility "$VISIBILITY" --json) || {
            jq -r '"Preview upload failed (HTTP \(.status // "none")): \(.error)"' <<< "$result" >&2
            exit 1
          }
          jq -er '"access=\(if .disabled or .expired then "hidden" else .visibility end)"' \
            <<< "$result" >> "$GITHUB_OUTPUT"
          # The comment gets the address of a public file only. A private address holds a key.
          jq -r 'select(env.VISIBILITY == "public" and .visibility == "public" and (.url | contains("?") | not)) | "url=\(.url)"' \
            <<< "$result" >> "$GITHUB_OUTPUT"
      - name: Update the preview comment
        if: steps.deploy.outcome == 'success'
        uses: actions/github-script@v7
        env:
          ACCESS: ${{ steps.deploy.outputs.access }}
          URL: ${{ steps.deploy.outputs.url }}
        with:
          script: |
            const marker = '<!-- artifacts-pr-preview -->'
            const { ACCESS, URL } = process.env
            const message = ACCESS === 'hidden'
              ? 'The preview is disabled or has expired. Its link does not open.'
              : ACCESS === 'public' && URL
                ? `Preview: ${URL}`
                : 'Preview updated. Ask the author for access in a private channel.'
            const body = `${marker}\n${message}`
            const issue_number = context.issue.number
            const { issues } = github.rest
            const comments = await github.paginate(issues.listComments, {
              ...context.repo, issue_number, per_page: 100
            })
            const previous = comments.find(c =>
              c.user?.login === 'github-actions[bot]' && c.body?.startsWith(marker))
            if (previous) {
              await issues.updateComment({ ...context.repo, comment_id: previous.id, body })
            } else {
              await issues.createComment({ ...context.repo, issue_number, body })
            }
      - name: Delete preview
        if: steps.head.outputs.result == 'closed'
        env:
          ARTIFACTS_API_KEY: ${{ secrets.ARTIFACTS_CLEANUP_KEY }}
        shell: bash
        run: |
          set -euo pipefail
          jq --version > /dev/null
          code=0
          result=$(npx --yes github:anvilnine/artifacts delete "$SLUG" --json) || code=$?
          # 3 means the server confirmed that the preview is already gone.
          if [ "$code" -ne 0 ] && [ "$code" -ne 3 ]; then
            jq -r '"Preview cleanup failed (HTTP \(.status // "none")): \(.error)"' <<< "$result" >&2
            exit 1
          fi
```

Jobs for one pull request run one at a time. GitHub keeps only one waiting job
in the group, so a rerun can replace a newer push that waits. Each job therefore
reads the current head and state first. Whichever job is left builds the newest
commit of the branch (without a merge into the base branch), or removes the preview of a closed
pull request. A rerun updates the same
bot comment. Leave the hidden first line of that comment in place, because the
job finds it by that line.

GitHub starts no `pull_request` workflow while the branch has a merge conflict,
so closing one of those can leave its preview online. Look for leftovers with
`artifacts list --query pr-`, or put an end date on new previews: add
`--expires "$(date -u -d '+30 days' +%F)"` to the deploy command. A preview that
has expired stays closed after later pushes until you change its expiry.

`--upsert` tries a replacement first. Only a confirmed missing site triggers
one create, including after a permanent deletion by hand. Trash reserves the
address for 30 days. Restore the site to resume updates. A rejected upload
leaves the last build and comment in place. If another writer takes a free
slug before creation, the job fails with 409. Check ownership before retrying.

Upgrade the server and CLI together. An older server can replace a site,
but its unmarked 404 cannot authorize a create or count as successful cleanup.

## Pattern C. Playwright report per pull request

[`playwright-report.yml`](../examples/playwright-report/.github/workflows/playwright-report.yml)
runs your Playwright tests and publishes the HTML report, also when tests fail. The job still ends
red. Each push updates the report at the same link. To see it work first, use the
[sample project](../examples/playwright-report/README.md).

**Use a server for this repository's previews and reports.** The `publish` key can read and change every
file on the server, and anyone who can push a branch can use it. A report can also hold an HTML file
that a test attached, which runs on the server's own address.

In a repository with Playwright tests and a `package-lock.json`:

1. Store a `publish` key as the secret `ARTIFACTS_KEY`.
2. Download the workflow:

   ```bash
   curl --create-dirs -fsSLo .github/workflows/playwright-report.yml \
     https://raw.githubusercontent.com/anvilnine/artifacts/main/examples/playwright-report/.github/workflows/playwright-report.yml
   ```

3. Set `ARTIFACTS_URL` in it. Keep names that start with `tests-pr-` for this workflow: it replaces
   any site that has the name, and the report then takes that site's access, also a public one. If another
   repository publishes reports to the same server, change `tests-pr-` in `SLUG`. For a second copy of the
   file in one repository, change `name` and `SLUG`.
4. Turn on `screenshot: 'only-on-failure'` under `use` in your Playwright config. It is off by default.

The access rules, the comment and the queue are those of Pattern B. A private link never appears in
the pull request. Copy it from the dashboard, where the report is listed as `tests-pr-<number>`.
Forks and Dependabot skip the job, so keep your normal test job for them.

**End date.** The report closes 14 days after the last run. Set `DAYS` for another period. Each push
or rerun sets the date again and replaces one you chose in the dashboard. Closing the pull request does not
delete the report, and the files stay on the server after the end date. To delete the report on close, add
`types: [opened, synchronize, reopened, closed]` to the trigger, the last step of Pattern B to the job,
and its `ARTIFACTS_CLEANUP_KEY`.

**What the report holds.** Use test accounts and made-up data, because a report holds:

- everything the tests type, also passwords that come from CI secrets
- the text of the page when a test fails
- screenshots, error messages, parts of your test code and everything the tests print

The workflow keeps these out:

- **Traces.** The tests run with `--trace off`, whatever your config says. A trace stores page
  content and network requests with their headers and cookies.
- **The author and the diff.** In GitHub Actions, Playwright adds the commit author's name and email address and the diff to the
  report. The workflow runs the tests without the `GITHUB_ACTIONS` variable to stop that. A
  `captureGitInfo` setting in your Playwright config still wins. Remove it, or set it to
  `{ commit: false, diff: false }`. In another CI service, set it to that yourself.

A test file that turns traces on with `test.use`, or attaches a ZIP file, stops the upload. The server
refuses files a static site cannot have.

**One job per report.** Shards that each publish would replace each other's report. Merge them first with
[`playwright merge-reports`](https://playwright.dev/docs/test-sharding#merging-reports-from-multiple-shards) and publish the result.

**An open report.** A push replaces its screenshots. Reload the page to see them.

**When the upload fails**, the last report and the comment stay. The log of **Publish the report** says why:

| Message | Cause |
|---|---|
| `API key required` | The secret is missing or has another name |
| `HTTP 401` | The key is wrong, expired or revoked |
| `HTTP 404` | `ARTIFACTS_URL` is not the address of your server, or the server is older than the CLI. Check the address first |
| `HTTP 409` | The name is taken, for example by a report in Trash. Restore or delete it there |
| `its end date did not change` | The new report is up with its former end date. Run the job again |
| `fetch failed` | The runner cannot reach `ARTIFACTS_URL` |
| `ENOENT ... 'playwright-report'` | Playwright stopped before it wrote a report. Read the test step |
| `unsupported files for static hosting` | A test attached a file type that is [not allowed](api.md#zip-sites-multi-file-static-projects), such as `.zip`, `.log` or a file without an extension. Playwright gives it a new name but keeps the extension. Attach text as `.txt` |
| `HTTP 413` or `too many files` | The report is over the [size or file limit](api.md#zip-sites-multi-file-static-projects). Videos are the usual cause |

## Runners: hosted or self-hosted

- **GitHub-hosted** (`ubuntu-latest`) reaches any host on a public `https://` origin. Nothing else
  to configure.
- **Self-hosted** runners work too, and are the answer when the artifacts host is only reachable on
  a private network. The runner just needs a network path to `ARTIFACTS_URL`. Attach a self-hosted
  runner to **private repos only**; a workflow runs arbitrary code as the runner's user.

## Verify a deploy

```bash
curl -sS -o /dev/null -w '%{http_code}\n' https://artifacts.example.com/a/my-site/
```

Expect HTTP 200. With [`CONTENT_URL`](deploy.md#a-separate-address-for-artifacts) set, that address answers
302. Use the link the deploy printed, or add `-L`.

For a `private` preview, hit the full `?k=…` URL the deploy printed. The bare path returns `404`
by design (a private artifact is indistinguishable from one that does not exist).

## Security checklist

- **Bootstrap key never touches CI.** CI carries a scoped, revocable managed key; rotate or revoke
  it without disturbing the admin login or other clients.
- **Expiry-bind the CI key** (`--expires`) so a leak has a deadline.
- Use `publish` to replace a stable preview. Reserve `full` for jobs that need to delete it.
- **Serve artifacts from a dedicated origin** that hosts nothing else. Uploaded pages execute on
  that origin. See the [deployment rule](deploy.md#deployment-rule-security) and [SECURITY.md](../SECURITY.md).
- **Don't publish secrets in a build.** Anyone who knows or guesses a public preview
  address can open it. PR numbers are easy to guess.
