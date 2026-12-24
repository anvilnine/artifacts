# Preview deploys from CI (GitHub Actions)

Use an artifacts instance as a **dev / preview server**: every push (or pull request) builds a
static site and publishes it to a URL on your own host, so reviewers open a real, running page
instead of reading a diff. ([← back to README](../README.md))

Use a scoped API key, the `deploy` command and a build base path with any CI service.
The examples use GitHub Actions.

## How it maps

1. CI builds your static output (`dist/`, `build/`, `out/`, `public/`…).
2. The `artifacts` CLI zips that directory and sends it to the host.
3. The host serves it as a zip site at `BASE_URL/a/<slug>/`.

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
| **New slug per change** (a fresh URL per commit / PR) | `deploy` only, unique slug | `publish` |
| **Single file** (one HTML/JSX/TSX/MD page, not a zip site) | `update` replaces it in place | `publish` |

Use a `publish` key unless the job also deletes previews on close.

Run once as an admin with the bootstrap key in the environment.

```bash
artifacts keys create ci-preview --scopes publish --expires 2027-01-01
```

The token prints once. Store it as a repository (or org) secret, e.g. `ARTIFACTS_KEY`:

```bash
printf '%s' "<the-token>" | gh secret set ARTIFACTS_KEY --repo you/your-site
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
this job for trusted branches in the same repository. Forks skip it entirely.
Keep the `pull_request` trigger. Never run a fork's build with secrets.

Set `VISIBILITY` to `private` or `public` before the first push. Later uploads
keep the site's current access. To make an existing public preview private,
change its visibility in the dashboard **before** pushing sensitive files.
The job discards the returned URL. For private previews, copy a link from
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
    if: github.event.pull_request.head.repo.full_name == github.repository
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
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      - uses: actions/checkout@v4
        if: github.event.action != 'closed'
        with:
          persist-credentials: false
      - name: Build
        if: github.event.action != 'closed'
        run: |
          npm ci
          npm run build
      - name: Check the current pull request
        id: current
        uses: actions/github-script@v7
        with:
          script: |
            const { data: pr } = await github.rest.pulls.get({
              ...context.repo, pull_number: context.issue.number
            })
            if (context.payload.action === 'closed') return pr.state === 'closed'
            return pr.state === 'open' && pr.head.sha === context.payload.pull_request.head.sha
      - name: Deploy preview
        if: steps.current.outputs.result == 'true' && github.event.action != 'closed'
        id: deploy
        env:
          ARTIFACTS_API_KEY: ${{ secrets.ARTIFACTS_KEY }}
        shell: bash
        run: |
          set -euo pipefail
          result=$(npx --yes github:anvilnine/artifacts deploy dist --slug "$SLUG" \
            --upsert --visibility "$VISIBILITY" --json) || {
            jq -r '"Preview upload failed (HTTP \(.status // "unavailable"))"' <<< "$result" >&2
            exit 1
          }
          visibility=$(jq -er --arg slug "$SLUG" '
            select(.slug == $slug) | .visibility |
            select(. == "public" or . == "private" or . == "password")
          ' <<< "$result")
          echo "visibility=$visibility" >> "$GITHUB_OUTPUT"
      - name: Update the preview comment
        if: steps.deploy.outcome == 'success'
        uses: actions/github-script@v7
        env:
          ACCESS: ${{ steps.deploy.outputs.visibility }}
        with:
          script: |
            const marker = '<!-- artifacts-pr-preview -->'
            const { ACCESS, VISIBILITY, ARTIFACTS_URL, SLUG } = process.env
            const message = ACCESS === 'public' && VISIBILITY === 'public'
              ? `Preview: ${ARTIFACTS_URL}/a/${SLUG}/`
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
        if: steps.current.outputs.result == 'true' && github.event.action == 'closed'
        env:
          ARTIFACTS_API_KEY: ${{ secrets.ARTIFACTS_CLEANUP_KEY }}
        shell: bash
        run: |
          set -euo pipefail
          result=$(npx --yes github:anvilnine/artifacts delete "$SLUG" --json) || {
            code=$?
            if [ "$code" -ne 3 ]; then exit "$code"; fi
            jq -e '.status == 404 and .reason == "artifact_not_found"' <<< "$result" > /dev/null
          }
```

The concurrency group serializes uploads, comments and cleanup for one PR.
The live check skips a stale push or rerun and prevents an old close event
from deleting a reopened preview. A rerun of the current push updates the
same bot comment.

`--upsert` tries a replacement first. Only a confirmed missing site triggers
one create, including after a permanent deletion by hand. Trash reserves the
address for 30 days. Restore the site to resume updates. A rejected upload
leaves the last build and comment in place. If another writer takes a free
slug before creation, the job fails with 409. Check ownership before retrying.

Upgrade the server and CLI together. An older server can replace a site,
but its unmarked 404 cannot authorize a create or count as successful cleanup.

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

Expect HTTP 200.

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
