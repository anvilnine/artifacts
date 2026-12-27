# Contributing

Thanks for your interest! This is a small project with few dependencies. Contributions that keep it
that way are the most welcome.

## Before you start

- **A fix** goes straight to a pull request. A fix makes something work the way the docs or the
  screen already say it does.
- **A feature, or a new package** of any kind, needs an [issue](https://github.com/anvilnine/artifacts/issues/new/choose)
  first, so you do not build something we cannot take. The small footprint is a feature.
- **AI help** is fine if you can explain the change yourself: what it does, why, and how you checked
  it.
- **No contributor agreement** to sign. Your contribution is under the [MIT license](LICENSE) of this
  repository.

## When we answer

You get a reply to an issue or a pull request within 30 days. A reply is not yet a review
or a merge. Never report a security problem in public: [SECURITY.md](SECURITY.md) says where it goes
and how soon we answer.

## Adding things

- [A storage backend](docs/adding-a-storage-backend.md)
- [A file format](docs/adding-a-file-format.md)
- [A setup recipe for an agent](docs/adding-a-setup-recipe.md)

## Dev setup

No build step. Node ≥ 22.

```bash
npm install
ARTIFACTS_API_KEY=test node server.js
```

Open http://localhost:3000.

Or copy `.env.example` to `.env` and run `npm run dev`. Point `DATA_DIR` somewhere disposable if you don't want `./data` created.

## Tests

One command runs everything a PR needs: the unit tests, then the end-to-end smoke suite
(`.github/workflows/smoke.sh`) against a throwaway server on a free port, torn down afterwards:

```bash
npm run check
```

To run only the unit tests, use the `unit` argument.

```bash
npm run check -- unit
```

CI runs the same smoke suite against every storage backend and the Docker image.

A self-hosted server has to work with no Cloud account and no outside service. A unit test,
`test/offline.test.js`, refuses every outside connection and fails if the server tries one.

Add a test only when it would catch a bug a reviewer could miss: auth and access, escaping, size
limits, data loss, or a regression you just fixed. HTTP-visible behaviour goes in `smoke.sh`; a case
HTTP cannot reach, or pure logic in `lib/`, goes in `test/*.test.js` and should run in milliseconds.
No tests for defaults, types, copy, or library behaviour. The full policy is in
[AGENTS.md](AGENTS.md#test-policy).

## Releasing

Use npm to bump the version (`patch`, `minor` or `major`).

```bash
npm version patch
```

The `version` lifecycle script runs `scripts/sync-version.js`, which copies the new number into
`server.json`, as its version and its Docker image tag, and stages it. package.json,
package-lock.json and server.json land in one commit.
`server.js` reads its version out of package.json at boot, so nothing else needs an edit. The
identity checks at the end of `smoke.sh` compare package.json, the version and image tag in
`server.json`, and what the server reports. They do not read package-lock.json.

After bumping the version, run the full check before pushing the release.
`CHECK_FORCE=1` runs it even if the same files passed earlier.

```bash
CHECK_FORCE=1 npm run check
```

### Check the Docker image

1. The package owner must set the visibility of the `anvilnine/artifacts` package on GHCR to **Public**.
2. Merge the app changes. While the package is private, the `docker` job on main fails
   at the signed-out check after it pushes the image.
3. Once the app guide is on main, deploy the site that links to it.

After pushing the image, run the check with Docker running locally, Bash, curl and OpenSSL.
Replace `1.7.1` with the release version without the leading `v`.

```bash
scripts/check-image.sh ghcr.io/anvilnine/artifacts latest 1.7.1
```

CI checks `latest` after a push to main and both tags after a release tag push.
The script pulls each tag with an empty Docker config, waits for `/healthz`, publishes a file, lists
and publishes over MCP, and reads the file back after a restart. It removes its containers and
volumes and leaves images in the local cache. If a pull returns `unauthorized`, check package visibility before recommending the image.

### Publish to the MCP registry

Publish after the image, because the registry reads the image to check who owns the name. The
commands below were written without access to the registry. Compare them with `mcp-publisher --help`
and the [authentication guide](https://modelcontextprotocol.io/registry/authentication) the first time.
Replace `1.10.0` with the release version. Do not publish from `v1.9.2` or an earlier tag, because its
`server.json` still has the former title and lacks the settings a client needs.

1. Set the GHCR package to **Public**, as above.
2. Make the release from a clean, up to date `main`, then wait for the `docker` job of the tag. It
   pushes the `1.10.0` image that `server.json` names. Until then `main` names an image that does not
   exist yet, so do not publish from it.

   ```bash
   npm version minor
   git push origin main v1.10.0
   ```

3. Check the image signed out, over REST and MCP, then read its ownership label.

   ```bash
   scripts/check-image.sh ghcr.io/anvilnine/artifacts 1.10.0
   docker image inspect -f '{{index .Config.Labels "io.modelcontextprotocol.server.name"}}' \
     ghcr.io/anvilnine/artifacts:1.10.0
   ```

   The label must be `io.github.anvilnine/artifacts`.
4. Install `mcp-publisher` (the registry's guide, linked above, says how), then publish
   `server.json` from the tag. Sign in with a GitHub account whose membership of `anvilnine` is public.

   ```bash
   git switch --detach v1.10.0
   mcp-publisher validate
   mcp-publisher login github
   mcp-publisher publish
   git switch -
   ```

   Keep the answer of `mcp-publisher publish`. It says whether the entry was accepted.
   A published version cannot be changed. To fix an entry, make a new release.

5. Look it up by exact name, then by brand.

   ```bash
   curl -fsSG https://registry.modelcontextprotocol.io/v0.1/servers \
     --data-urlencode 'search=io.github.anvilnine/artifacts' -d version=latest
   curl -fsSG https://registry.modelcontextprotocol.io/v0.1/servers \
     -d search=dropkiln -d version=latest
   ```

   A lookup counts only if the command succeeds and prints a `servers` list. An error or an empty answer
   says nothing about the entry. One entry under `servers` must match the `server.json` you published:

   | Field | Value |
   |---|---|
   | `server.name` | `io.github.anvilnine/artifacts` |
   | `server.title` | `Dropkiln` |
   | `server.version` | `1.10.0` |
   | `server.packages[0].identifier` | `ghcr.io/anvilnine/artifacts:1.10.0` |
   | `_meta["io.modelcontextprotocol.registry/official"].status` | `active` |

6. When the exact lookup matches, put the registry badge in `README.md` after the MCP one.

   ```html
   <a href="https://registry.modelcontextprotocol.io/v0.1/servers?search=io.github.anvilnine/artifacts"><img src="https://img.shields.io/badge/MCP-registry-E2552D.svg" alt="Listed in the MCP registry"></a>
   ```

The badge is a fixed picture and never asks the registry. If it and the lookup disagree, trust the
lookup and remove the badge until these are fixed:

- **The lookup works and lists no entry.** Read what `mcp-publisher publish` answered. If it reported a
  success, wait and look again. If it reported an error, fix that and publish again. An ownership
  error means the image is private, its tag is missing or its label differs. A permission error means the account cannot publish for `anvilnine`.
- **An older version.** The new release was not published. Repeat steps 2 to 5 for it.
- **Right version, wrong details.** Release a new patch version and publish that. Do not reuse a version number.
- **The release is bad.** Publish a fixed patch release first. Then mark the bad version as deprecated.
  `mcp-publisher --help` shows whether your version has a command for that. Keep the image of any version still
  listed, because clients pull it by its tag.
- **A lookup of `io.github.kuyazee/artifacts` lists an entry.** That is the project's name before it moved. Mark it as
  deprecated too, signed in with the account that owns that name.
- **The exact name works but `dropkiln` finds nothing.** The search may only read server names. Keep
  the name: a new one would need a new ownership label and leave existing installs on the old entry.

## Pull requests

- Keep PRs focused: one change per PR.
- Match the existing style (plain ESM, no framework, no build tooling).
- Explain the "why" in the PR description, especially for security-touching changes (anything under `/a/:slug` serving, zip extraction, or auth).
