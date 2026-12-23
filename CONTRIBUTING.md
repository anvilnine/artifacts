# Contributing

Thanks for your interest! This is a small, dependency-light project — contributions that keep it that way are the most welcome.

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
`server.json` and stages it, so package.json, package-lock.json and server.json land in one commit.
`server.js` reads its version out of package.json at boot, so nothing else needs an edit. The
identity checks at the end of `smoke.sh` fail if the two files ever disagree.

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
The script pulls each tag with an empty Docker config, waits for `/healthz`, publishes a file
and reads it back after a restart. It removes its containers and volumes and leaves images
in the local cache. If a pull returns `unauthorized`, check package visibility before recommending the image.

## Pull requests

- Keep PRs focused — one change per PR.
- Match the existing style (plain ESM, no framework, no build tooling).
- New runtime dependencies need a good reason; the small footprint is a feature.
- Explain the "why" in the PR description, especially for security-touching changes (anything under `/a/:slug` serving, zip extraction, or auth).
