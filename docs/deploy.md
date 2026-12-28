# Deploying

How to run artifacts on your own infrastructure. ([← back to README](../README.md))

## Docker Compose (recommended)

Build from source with Docker Compose. You need Git and OpenSSL.
If your shell exports `ARTIFACTS_API_KEY`, run `unset ARTIFACTS_API_KEY` before any `docker compose` command.
Compose would use that value instead of the key in `.env`.

```bash
( set -eC
  git clone \
    https://github.com/anvilnine/artifacts
  cd artifacts
  umask 077
  key=$(openssl rand -hex 32)
  sed "s/^ARTIFACTS_API_KEY=$/&$key/" \
    .env.example > .env
  docker compose up -d --build
)
```

Open http://localhost:3000 and create the admin account. To start again, run
`docker compose up -d --build` inside `artifacts` to reuse your saved key in `.env`.
If the very first run stopped before it saved a key, rename the new `artifacts` folder and paste the commands again.

For a public host, set `BASE_URL` in `.env` to its HTTPS address and run `docker compose up -d` again.
Every other setting below works the same way, except `PORT`, the paths `DATA_DIR`, `SQLITE_PATH` and `GIT_WORK_DIR`,
and the ones that need more programs in the image.

Next, [create a Publish key and publish a page](../README.md#3-publish-something).

<a id="docker"></a>

## Prebuilt image

Use this option only after the [signed-out image check](../CONTRIBUTING.md#check-the-docker-image)
passes for your tag. For a new install, use Compose above if the pull fails.

**Already running the prebuilt image?** Build a replacement from source and keep your data, key and
address. Find the container's name with `docker ps`, then read its settings while it still exists:

```bash
docker inspect -f '{{range .Config.Env}}{{println .}}{{end}}' CONTAINER
docker inspect -f '{{range .Mounts}}{{or .Name .Source}}:{{.Destination}}{{println}}{{end}}' CONTAINER
```

The first command prints your API key, including one that `openssl` generated in the original
command. The second prints each volume name or host folder in the form `-v` takes. Build the image:

```bash
git clone https://github.com/anvilnine/artifacts artifacts-source
docker build -t artifacts-local artifacts-source
```

Stop the old container. Start `artifacts-local` with the same `-v` value, `ARTIFACTS_API_KEY`,
`BASE_URL` and any other settings you had. Remove the old container once your files open.

The example below is for a new installation. It generates a new key and uses `artifacts-data`.
A fresh Compose install in `artifacts` uses a different volume, `artifacts_artifacts-data`.

```bash
docker run -d -p 3000:3000 -v artifacts-data:/data \
  -e ARTIFACTS_API_KEY=$(openssl rand -hex 32) \
  -e BASE_URL=http://localhost:3000 \
  ghcr.io/anvilnine/artifacts:latest
```

Open http://localhost:3000 and create the admin account. Then
[create a Publish key and publish a page](../README.md#3-publish-something).

For a public host, set `BASE_URL` to its HTTPS address in the command above. If the container already
exists, run the two `docker inspect` commands above and save what they print. Remove it with
`docker rm -f CONTAINER`, then start it again with the same key, `-v` value and any other settings you
had, plus the new `BASE_URL`. If you see the setup screen, a setting is missing: stop the container and
check the list before you create an account.

## Quick start troubleshooting

### Links point to localhost

Keep the quick start settings if you only use this computer. On another device, `localhost`
points to that device. If you open the dashboard through a network address while the server
still uses localhost, the links you copy do not work there.

Set `BASE_URL` to the address people use to reach the server, including the scheme and any
port. For example, behind an HTTPS proxy, use `BASE_URL=https://artifacts.example.com`.
Leave off the path, query and fragment.

With Compose, edit `.env` and run `docker compose up -d` again. For a
[prebuilt image](#prebuilt-image), recreate the container with the new value.
For Node, restart the server with the updated environment.

Reload the dashboard, copy fresh links and replace any QR codes you shared. Update the
CLI and MCP addresses from **Connect**. Claude Code keeps an entry it already has, so
[remove the old one](#replace-the-key-in-claude-code) first. The CLI and MCP also return links
built from `BASE_URL`.

If you set [`CONTENT_URL`](#a-separate-address-for-artifacts), links to files use that address. Set it
to one other devices can reach too.

### Port 3000 is taken

Docker says `port is already allocated`, or http://localhost:3000 opens another app. To use port 3001
with Compose, save this as `docker-compose.override.yml` inside `artifacts`:

```yaml
services:
  artifacts:
    ports: !override
      - "3001:3000"
```

Set `BASE_URL=http://localhost:3001` in `.env` so new links use the same port. Leave `PORT` alone.
Then run `docker compose up -d`. This was tested with Docker Compose 2.40.

With the prebuilt image, change the command to `-p 3001:3000` and `BASE_URL=http://localhost:3001`.

Use `http://localhost:3001` in the rest of the quick start.

### `unauthorized`

The key is empty, wrong, expired, disabled or revoked. The `code` in the answer says which: `key_missing`,
`key_ended` for an expired or disabled one, or `key_invalid`. Run the `Publish key:` command again in the
shell you publish from and paste the key. If that fails, look at the key in **Connect**. Enable it if it
is disabled. Otherwise create a new one.

### Replace the key in Claude Code

Run `claude mcp get dropkiln` and look at what follows `Authorization: Bearer`. An entry from before 1.10.0
may be called `artifacts`.

If it shows `${ARTIFACTS_API_KEY}`, Claude Code has only the name of the variable. Set `ARTIFACTS_API_KEY`
to the new key in your shell and start Claude Code from there. Codex works the same way when its entry has
`bearer_token_env_var`.

Otherwise the key itself is in `~/.claude.json`, as it is after the command in **Connect** or
[step 4 of the README](../README.md#4-let-an-agent-publish). `claude mcp add` reports success even when the key
is wrong, and it does not replace a server that already exists. Remove the old entry first:

```bash
claude mcp remove dropkiln --scope user
```

Then make a new key in **Connect** and paste the command it shows. To keep the key out of that file, use
[the command with the variable](mcp.md#claude-code).

## bare node

```bash
npm ci
ARTIFACTS_API_KEY=$(openssl rand -hex 32) BASE_URL=https://artifacts.example.com node server.js
```

Or keep the configuration in a file: `cp .env.example .env`, edit it, then `npm run dev` (uses Node's built-in `--env-file`).

## Universal APK conversion

Install Java 17 or later on `PATH` and download the `bundletool-all` JAR from
[Google's bundletool releases](https://github.com/google/bundletool/releases).
For Docker, build the `android` target to include Java.

```bash
docker build --platform linux/amd64 --target android -t dropkiln-android .
```

Mount the JAR, keystore and password file read-only outside `/data` when running in Docker.
Set these variables in the server process or container.

| Env var | Value |
|---|---|
| `BUNDLETOOL_JAR` | Path to the release JAR. Set this to enable conversion. |
| `AAB_KEYSTORE` | Path to a dedicated testing keystore. |
| `AAB_KEY_ALIAS` | Alias of the signing key in the keystore. |
| `AAB_KEYSTORE_PASSWORD_FILE` | Path to a file containing the password. Use the same password for the keystore and the key. |

Keep the signing key across uploads so Android can update earlier copies signed with that key.
Upload or replace an `.aab` after setup to get a universal APK on its install page.

## Automatic preview images

The dashboard shows a picture of each artifact. Anyone with publish scope can upload one (see
[preview images](api.md#preview-images)). To have the server take one itself, point
`PREVIEW_CHROMIUM` at a Chromium or Chrome binary. After each publish or content replace of an
html, jsx, tsx, md, bpmn or zip artifact, the server opens it in headless Chromium at 1200x750
and stores the screenshot. The publish answers first; renders run one at a time in the
background, a render that takes over 20 seconds is killed, and a failure is one line in the log.

For Docker, build the `previews` target. It installs Debian's `chromium` and sets the variable.

```bash
docker build --target previews -t dropkiln-previews .
docker run --init --rm -p 3000:3000 -e ARTIFACTS_API_KEY -v artifacts-data:/data dropkiln-previews
```

| Env var | Value |
|---|---|
| `PREVIEW_CHROMIUM` | Path to the binary, a bare name to look up on `PATH`, or `auto` to use the first of `chromium`, `chromium-browser` or `google-chrome` on `PATH`. Unset (the default) turns automatic previews off. A value that finds nothing logs a warning at boot and leaves them off. |
| `PREVIEW_ALLOW_HOSTS` | Comma-separated hosts a render may reach besides the server itself. Unset means the CDNs the viewer shells and the artifact CSP use: `esm.sh`, `cdn.tailwindcss.com`, `cdn.jsdelivr.net`, `unpkg.com`, `cdnjs.cloudflare.com`, `fonts.googleapis.com`, `fonts.gstatic.com`. Empty means loopback only. Exact DNS names only: a wildcard, a port, an IP address or a single-label name such as `localhost` is ignored with a warning at boot. |

What to know before turning it on:

- The browser runs on the server and visits the artifact from `http://127.0.0.1:<PORT>`, so the
  server must accept connections on loopback at `PORT`.
- Its network is locked. The artifact is untrusted, and the browser sits where the server sits,
  so a page could navigate itself to a loopback service, a private address or the cloud metadata
  endpoint (`169.254.169.254`) and hand the publisher a screenshot of it. The artifact's Content
  Security Policy does not stop that: CSP limits what a page loads, not where it navigates. So
  every request the browser makes goes to a proxy that refuses everything, except requests to
  the server's own `127.0.0.1:<PORT>` and to the exact hosts in `PREVIEW_ALLOW_HOSTS`. Any other
  loopback port, `localhost`, private ranges and metadata addresses all fail. Names outside the
  list do not resolve either, and WebRTC is held to proxied UDP, which here means none.
- A host on the list is reached directly, not through any HTTP proxy the server itself uses.
  Behind an egress proxy, either allow those hosts through or set `PREVIEW_ALLOW_HOSTS=` (empty).
- React, BPMN and Markdown pages need no host on the list. A Mermaid diagram needs `cdn.jsdelivr.net`, and a
  React page that imports other packages needs `esm.sh`.
- A render that drew nothing is not stored: a screenshot of one flat colour, or a page whose
  viewer shell marked itself failed (the bpmn shell when bpmn-js did not load, the jsx shell on a
  script error), counts as a failed render. A failure on a CDN that is on the list but does not
  answer (an air-gapped host) is caught the same way only when it leaves one of those two signs;
  a page that half-draws without its CDN is stored as drawn.
- The browser does not phone home. Network time, sync, component updates, crash reports, pings and the
  other background requests Chromium makes on its own are off, and the browser's HOME and XDG
  directories point into the render's temp directory, so it writes nothing under the server's HOME.
- A render's browser runs in its own process group. The server kills every live one, and
  removes its temp directory, when it exits or gets SIGTERM or SIGINT. At boot it removes render
  directories (`$TMPDIR/dropkiln-preview-*`) that a process killed with SIGKILL left behind.
- When the server runs as root, as the Docker image does, Chromium is started with
  `--no-sandbox`, because it refuses to start its sandbox as root. Run the process as a
  non-root user to keep the sandbox.
- Private and password artifacts render too, without minting a share link. See
  [preview images](api.md#preview-images) for how.
- Each render takes a few hundred milliseconds of CPU and up to a few hundred MB of memory while
  it runs.

## Configuration

| Env var | Required | Default | Purpose |
|---|---|---|---|
| `ARTIFACTS_API_KEY` | yes | — | Bootstrap admin bearer — all-scope break-glass key; also mints [managed keys](auth.md) |
| `ARTIFACTS_ADMIN_USERNAME` | no | — | Seed the admin account on first boot (else use the dashboard setup screen) |
| `ARTIFACTS_ADMIN_PASSWORD` | no | — | Password for the seeded admin account |
| `LOGIN_TICKET_PUBLIC_KEY`, `LOGIN_TICKET_URL`, `LOGIN_TICKET_SUBJECT` | no | unset | Let another service sign the owner in with a one-time ticket, in place of the password. See [Sign-in from another service](auth.md#sign-in-from-another-service) |
| `HOSTED` | no | unset | Set to `1` if a service runs this server for the owner. |
| `ACCOUNT_URL` | no | unset | The owner's plan and billing link. Use a full HTTP or HTTPS address. |
| `HELP_URL` | no | unset | A link to help for the owner. Use a full HTTP or HTTPS address. |
| `AGENT_DOCS` | no | `on` | `/llms.txt` and `/openapi.json` tell anyone how to use this server: its address, formats and upload limits. Set to `off` to serve neither. See [what a server says about itself](api.md#what-a-server-says-about-itself). |
| `FEEDBACK_URL` | no | unset | Where to send feedback submitted by the owner. Use a full HTTP or HTTPS address without a username or password. With no address, the dashboard can direct feedback to GitHub. |
| `EVENTS_URL` | no | unset | Where to send a `POST` when a client answers. Use a full HTTP or HTTPS address without a username or password. See [events](configuration.md#events). |
| `BASE_URL` | recommended | `http://localhost:3000` | Public origin in returned URLs, with `http://` or `https://` in front; an `https://` value marks the session cookie `Secure` |
| `CONTENT_URL` | no | unset | Serve artifacts from an address of their own, such as `https://files.example.net`. See [A separate address for artifacts](#a-separate-address-for-artifacts) |
| `STORAGE_BACKEND` | no | `local` | Storage backend: `local`, `s3`, `git`, `postgres`, or `sqlite` |
| `DATA_DIR` | no | `/data` | `local` backend only — directory of plain files |
| `PORT` | no | `3000` | Listen port |
| `STORAGE_LIMIT_MB`, `MAX_LIVE_FILES`, `UPLOAD_MAX_MB`, `ZIP_MAX_FILES`, `ZIP_MAX_UNPACKED_MB`, `ALLOWED_TYPES`, `SERVICE_MODE` | no | unset | Limits for a server with a fixed amount of room. See [Limits](#limits) |
| `TRUST_PROXY` | no | `none` | Client-IP source for rate limiting: `none` (socket address), `cloudflare` (`CF-Connecting-IP`), or `xff` (last hop of `X-Forwarded-For`). See the security note below. |
| `MCP_OAUTH` | no | unset | Set to `1` to let Claude Code, Codex, Hermes Agent and T3 Code sign in on your dashboard in place of a key. `0` or unset is off. See [Sign-in for MCP clients](auth.md#sign-in-for-mcp-clients). |
| `DEFAULT_VISIBILITY` | no | `private` | Visibility for a new artifact when the caller gives none: `private` or `public`. Ships `private` (opt in to public). |
| `PRIVATE_NO_STORE` | no | unset | Set to `1` to keep browsers from storing private and password-protected artifacts. By default a browser can keep a copy and must check access with the server before using it again. |
| `APP_MAX_MB` | no | `200` | Largest app build (`.apk`, `.aab`, `.ipa`) the upload routes accept, in MB. The file is held in memory while it is checked. A value that is not a number from 1 to 4096 uses 200. See [app builds](formats.md#app-builds-apk-aab-ipa). |
| `USAGE_REPORT_URL` | no | none | Where the optional daily [usage report](#usage-reports) goes. An `https` address. Nothing is sent until an admin also turns reports on. |
| `CAP_TOKEN_TTL_DAYS` | no | `30` | Default lifetime of a capability share link (`?k=` token) for `private`/`password` artifacts. A value that is not a positive number (a typo, `0`, a negative) logs a warning and uses 30. |
| `CAP_TOKEN_MAX_TTL_DAYS` | no | `365` | Maximum days for new links, including the default and requests for `never`. Set to `never` to permit unlimited links. Invalid values fall back to 365. Artifact expiry still applies. |

Day-to-day, give CLI and MCP clients scoped [managed API keys](auth.md) rather than the bootstrap key. Auth state (the admin account, two HMAC secrets, and the managed keys) persists under a reserved `auth.json` object through the storage backend, so it survives a restart on any backend that is itself durable (see [storage backends](#storage-backends)) with no migration. Like the frame config, it is loaded at boot and cached in memory; every write reloads it, so the cache is also as fresh as the last write this process made.

The two secrets are separate on purpose, and neither is written at boot:

- `adminSecret` signs the admin session cookie. It is generated the first time a session is issued, which is the first login or completing the dashboard setup screen.
- `sessionSecret` signs capability links (`?k=`) and the slug and project unlock cookies. It is generated at whichever comes first: completing the dashboard setup screen, or the first `private` or `password` publish.

Keeping them apart is what lets a password change sign out every admin session without breaking share links that are already out there.

`auth.json` holds both secrets, the admin password hash and salt, and a sha256 of every managed key, so treat it as a secret file. On the `local` backend it is `${DATA_DIR}/artifacts/auth.json`, written mode `0644`; `chmod 600` it and give it to the user the server runs as. The server does not tighten the mode for you.

### Usage reports

**Settings → About** counts what this server holds: files by format, sizes and how many were added in
the last day. Pins, earlier versions and Trash are not counted. The counts stay on the server.

An admin can also have the server send reports to Anvil Nine, which helps decide what to support next.
Reports are off by default. Two things turn them on: `USAGE_REPORT_URL` on the server, and the switch in
**Settings → About**. Only the admin login or the bootstrap key can use the switch. The same page shows
the address and the exact report before you turn it on.

The first report goes out when you turn them on. After that the server sends one a minute after each start
and then every 24 hours. With several replicas, each one sends its own.

A report looks like this, and holds no other field:

```json
{
  "schema": 1,
  "installation": "0b8f6c1e-7a52-4c1d-9e0a-3f6d2b9c4e11",
  "version": "1.9.0",
  "storage": "local",
  "artifacts": 42,
  "publishedLast24h": 3,
  "types": { "html": 30, "md": 12 },
  "bytes": 1830400,
  "unmeasured": 0,
  "sizes": { "under100KB": 40, "under1MB": 2 },
  "failures": { "tooLarge": 1 }
}
```

- `installation` is a random ID made when you turn reports on. Turning them off deletes it.
- `failures` counts refused publishes in the last 24 hours by kind: `invalid`, `tooLarge`, `conflict`,
  `storage` or `server`. A restart sets it back to zero.
- `unmeasured` counts files with no known size. Zip sites published before this version have none
  until you replace them.
- A report never holds titles, slugs, links, project names, content, keys or names of people. The
  receiving server sees your server's IP address, as any web server does.

### Running multiple replicas

Only `s3` and `postgres` can back a fleet. `local` and `sqlite` are single-host, and the `git` backend is single-writer by design ([git](#git-commit-every-change-to-a-git-remote)).

Do two things before the replicas start: set `ARTIFACTS_ADMIN_USERNAME` and `ARTIFACTS_ADMIN_PASSWORD` on every one of them, and make sure both HMAC secrets already exist in `auth.json`. Skip either and the fleet breaks a different way.

The env seed closes the setup screen. An instance with no admin serves an unauthenticated one-time `POST /api/auth/setup` that hands whoever calls it a full-scope admin session. Whoever gets there first owns the fleet, so close it before the replicas are reachable. A second claim answers `409`, even on a replica that booted before the admin existed, because the claim is checked against the stored `auth.json`. That replica still shows the setup screen and refuses the admin's password until it writes to `auth.json` itself or restarts. Two claims sent to two replicas at the same moment can both pass, and the later write wins. Seeding from env avoids all of this: every replica boots with the admin already in place.

The secrets have to pre-exist because a replica reads `auth.json` once at boot and never sees a secret written after it started. Log in on replica A before replica B has ever seen `adminSecret`, and B answers `401` to that cookie until it restarts. The env seed does not help here: it writes the account with both secrets still `null`.

Two ways to get the secrets in place:

- Boot one instance, complete setup or log in once, and publish one private artifact. That writes both. Then start the rest.
- Write them yourself before the first boot. On the `local` backend:

```bash
mkdir -p "$DATA_DIR/artifacts"
printf '{"version":1,"admin":null,"sessionSecret":"%s","adminSecret":"%s","keys":[]}\n' \
  "$(openssl rand -hex 32)" "$(openssl rand -hex 32)" > "$DATA_DIR/artifacts/auth.json"
chmod 600 "$DATA_DIR/artifacts/auth.json"
```

Generate each secret with `openssl rand -hex 32`, as above. A literal placeholder pasted from a document is a published secret, and nothing validates the field: a 4-character value is accepted as an HMAC key.

That block writes a whole `auth.json`, so use it only on a deployment that has never booted. Where one already has an admin or managed keys, edit the two secret fields in place; the block would delete both. On s3 the same object is `${S3_PREFIX}auth.json` in the bucket. On `postgres` it is a row rather than a file, so use the boot-once route there.

Check it took. A JSON typo stops the boot with a message (see [a corrupt auth.json](auth.md#a-corrupt-authjson)), but a wrong path is silent: the instance comes up healthy on a fresh record with both secrets `null` again. Read the object back and confirm both fields are non-null before starting the fleet.

### Changing a password or a key on a fleet

The change itself is safe to make on a live fleet: it sticks. What it does not do is take effect on the other replicas until each of them writes to `auth.json` itself, or restarts.

Writes merge. Every write reloads `auth.json`, applies the one change to what the backend holds, and writes that back, so a replica that has been up since before your change no longer reverts it. Up to and including v1.3.1 it did: each replica held the whole record from boot and wrote all of it back on any change of its own, and an ordinary authenticated read was enough to trigger one, because a key's `lastUsedAt` goes through the same path. The reload and the write are still two steps and no backend here offers compare-and-set, so two replicas writing inside that window can still lose one of the changes. The window is now one request rather than the lifetime of a process.

Reads are still per-process, and that is the part to plan around. A replica serves from the copy it holds in memory, and it replaces that copy only when it writes to `auth.json` itself: every write reloads the stored record first, so the write pulls in whatever anyone else changed. A managed-key request counts, because refreshing that key's `lastUsedAt` is a write, though at most one per key every 5 minutes. The bootstrap key and an admin session cookie do not write, so a replica that only serves those never catches up on its own. Until it does:

- A managed key minted on one replica answers `401` everywhere else. A key you revoke or disable on one replica keeps working everywhere else.
- A password change rotates `adminSecret` only on the replica that served it. A stolen session cookie stays valid, with full admin scope, on every other replica for the rest of its 30-day life, and the old password still logs in there while the new one is refused. A password change on a live fleet revokes nothing by itself.
- A logout rotates `adminSecret` the same way and carries the same limit. The cookie the operator just signed out of stays valid, with full admin scope, on every other replica for the rest of its 30-day life.

So when you are responding to a suspected leak, restart every replica after the change rather than waiting for one to catch up. When you are doing routine key housekeeping, you can leave the fleet up and let the restart happen whenever you next deploy.

Capability links are unaffected by all of it. They are signed with `sessionSecret` and checked against per-artifact state that is read from storage on every request, so `PATCH {"rotateToken": true}` does take effect across a fleet immediately.

The global config behaves like the auth record, for the same reason. See [storage backends](#storage-backends).

### Two writes to one artifact at the same time

Artifact writes merge, the way auth writes do. A publish, replace, zip deploy, duplicate, patch or
delete reloads that slug's `meta.json` before it writes. One instance runs the writes to a single
slug one at a time, so two one-field `PATCH`es to one artifact both land.

**What several servers on one store can still do to each other:** if two of them change the same file at
the same moment, one change can be lost, or the text of one can end up under the title and settings of
the other. A call that S3 carries out long after the server gave up on it can still write over or remove
something newer. The server leaves room for half a minute. On an S3 store that ignores `If-None-Match` and `If-Match`, two
servers that take or clear one address within the same request can also cost you one of the two files.

A `put` replaces the whole object in one step on every backend, so no write leaves a `meta.json` that
does not parse. A new file takes its address before it writes anything there. The server that comes
second gets `409` and has changed nothing. AWS S3 and Cloudflare R2 document the check that makes this
certain, and so does MinIO AIStor. Postgres does it too. Google Cloud Storage ignores these headers and
Backblaze B2 refuses them. There the server only looks before and after it writes. Each start finds out
what the store can do with a small object under `_boot_probe/`, which it removes again.

### Renames and deletes on several servers

No server removes a file that another one is renaming. On S3 a rename copies the files first, then
stores the record at the new address, then removes the original. The file opens at the old address until
that record is stored, and only at the new one from then on. A stop at any point leaves it at one of the
two. What is left of the original is always cleared later, also when you change the file meanwhile.

While a rename runs, the other servers answer `409` with the code `rename_unfinished` to a change or a
delete of that file, and `409` to anything that wants the new address. If the server that renames has
stopped, they wait until its mark has not changed for four minutes. That is longer than any write may
take. Then they finish the rename or undo it by themselves. The file stays readable meanwhile. An address
where a publish or a permanent delete stopped halfway is free again after the same time. So is one where
S3 did not answer a rename or a delete, because that call could still land there.

Each server measures the four minutes by itself, so their clocks do not have to agree. They begin when a
server first sees the mark. After a restart that is two seconds after the start. If one of several servers
crashes and the others keep running, it is the next request for that address, or their hourly scan.

The same wait applies to one server that restarts on S3 or Postgres, because a new container can overlap
the old one. With `local`, `sqlite` and `git` there is no wait: the next start settles it.

Run the same version on every replica. An older one does not know these rules.

### A separate address for artifacts

An artifact can contain script. When it shares the dashboard's address, that script runs on the same
origin as the page you are signed in to. Set `CONTENT_URL` to give artifacts another address.

1. Point a second hostname at this server. Use a different domain from the dashboard, for example
   `artifacts.example.com` and `artifacts.example.net`. Two names under one domain still share cookies
   set for that domain, and a page can set so many that the dashboard stops answering (error 431) until
   you clear them.
2. Set `CONTENT_URL` to it and restart. Your proxy must pass the original `Host` header.

Artifacts share the new address with each other. A page you publish can still read another private
artifact that the same visitor has already unlocked, so do not publish pages you do not trust next to
private ones.

New links use that address. Links you already shared on the dashboard's address redirect to it and keep
their key. Pins, their feedback form and app installs use it too. The dashboard, the API and MCP stop
answering on the artifact address, and your sign-in counts for nothing there. Leave `CONTENT_URL` unset
to keep one address for everything.

Open private and password files from the dashboard, which asks for a key first. If you type a file's
dashboard address instead, you also get in over HTTPS. Over plain HTTP most browsers do not say who opened
the link, except on `localhost`. The server then gives no key: a private file answers 404 and a password
file asks for its password.

Signing out does not close files or pins you already opened in that browser. They can stay open there for up to
7 days. Rotate a file's link to end that sooner.

### The agent pages as files

Something that answers for a server while it sleeps needs `/llms.txt`, `/openapi.json` and `/robots.txt` as files. From a checkout or the Docker image, run `BASE_URL=https://desk.example.org node scripts/agent-docs.mjs <folder>`, with the same settings as the server (`ALLOWED_TYPES`, `UPLOAD_MAX_MB`, `ZIP_MAX_FILES`, `ZIP_MAX_UNPACKED_MB`, `APP_MAX_MB`, `AGENT_DOCS`). The files are what that server answers, byte for byte, when `BASE_URL` is not localhost. It starts no server and opens no storage. The address stands in the files only as you gave it, so one run with a stand-in address serves many servers if each request puts its own address in its place. Give `scheme://host` or `scheme://host:port` in lower case, without a path or a default port. Write the files again after an upgrade or a change of those settings.

### Limits

Every setting here is optional. Leave them all unset to keep the built-in limits.

| Env | What it does |
|---|---|
| `STORAGE_LIMIT_MB` | Refuses an upload that would take the total over this. Live files, old versions, [pins](api.md#private-pins), feedback, preview images and Trash all count. Each stored file counts 4 KB on top of its own size, because that is what a tiny one can take on disk. |
| `MAX_LIVE_FILES` | Refuses a new file at this count. Disabled and expired files count, and so does a file whose stored record is damaged. Files in Trash do not, and restoring one needs a free place. |
| `UPLOAD_MAX_MB` | Largest file. It can only lower the built-in limits: 10 MB for JSON, 50 MB for a zip, `APP_MAX_MB` for an app build. |
| `ZIP_MAX_FILES`, `ZIP_MAX_UNPACKED_MB` | Lower the zip limits of 2,000 files and 100 MB unpacked. |
| `ALLOWED_TYPES` | Formats this server accepts, separated by commas: `html`, `jsx`, `tsx`, `md`, `pdf`, `image`, `bpmn`, `redirect`, `zip`, `apk`, `aab`, `ipa`, `dmg`, `pkg`, `msix`, `deb`. |
| `SERVICE_MODE` | `active`, `no_uploads` (links stay up, uploads answer 403) or `closed` (links answer 404 too). A new pin, restoring an earlier version and a reader's answer count as uploads. Pins you already shared follow the links. Signing in, editing details, renaming, deleting, revoking a pin and restoring from Trash work in all three. The owner can [download every file](api.md#getting-your-files-back) in all three. |

A refused upload answers 403 for a format or a paused server, 409 at the file limit and 413 when it is
too big or does not fit. A full server answers with the `code` `no_room_files` or `no_room_storage`. A
value the server cannot read stops it at start. **Settings → Room left** shows what is used and what is left. With `STORAGE_LIMIT_MB` or `MAX_LIVE_FILES` set, uploads are written one
at a time. These limits cover one process, so replicas sharing a store can go over them together.

The server checks storage for changes before each limited upload. It keeps counts in memory and
rebuilds them after a restart or a failed count. If the server cannot list the files or read a record,
it refuses the upload with `409` and `usage_unavailable`. Other files still open.

If the record is there but the server cannot measure its content, the file still takes a place.
The server logs the affected key and uses the best size it knows. Other uploads can continue.
You can repair a missing source with [a replacement](api.md#editing-a-single-file), move the file to Trash
or delete it. On local disk, replacing a file keeps its permissions. If the server cannot read it,
check those permissions. During a long upload, the usage page shows the count from before the upload.

An upload may ask for a few KB more than it ends up using, and a replacement needs room for the new file
before the old one goes. Changes to details, such as a longer title or a move to Trash, count but are never
refused.

Automatic preview images count toward storage but are never refused. A `closed` server draws none.

Files that no record names, such as a site folder left by a crash, do not count. On local storage an hourly
clean-up removes such site folders once they are an hour old.

#### What you can take out

| | `active` | `no_uploads` | `closed` |
|---|---|---|---|
| Live files, zip sites and builds | yes | yes | yes |
| Disabled or expired files | yes | yes | yes |
| Files in Trash | yes | yes | yes |
| Answers from readers | yes | yes | yes |
| Earlier versions | restore one, then download it | first 4,096 bytes of a text file and the changed lines that [a comparison](api.md#comparing-a-version) shows, nothing of a PDF or build | same as `no_uploads` |
| Pinned copies | open the pin link | open the pin link | no |

The owner or a `full` key can also take [every file in one zip](api.md#getting-your-files-back). To get the
rest, set `SERVICE_MODE=active` and restart, or copy the storage.

## Storage backends

By default artifacts are plain files under `DATA_DIR` — back up that directory and you have
backed up everything. This works great when the disk is durable (a mounted Docker volume, a
persistent PaaS disk).

On hosts where a restart reprovisions a **fresh container or VM with no attached volume**
(Fly Machines without a volume, Cloud Run, Heroku dynos, some free PaaS tiers), local disk is
wiped and artifacts are lost. Set `STORAGE_BACKEND=s3` to store them in a durable, external
S3-compatible bucket instead; the app then holds no local state and artifacts survive any
restart.

The global config (`GET`/`PUT /api/config`), covering the viewer frame and the markdown render
settings, is stored through the same backend, so it is as durable as your artifacts. It is loaded
once at boot and cached in memory; a running process picks up its own `PUT /api/config`
immediately, but if you run **multiple replicas** against a shared backend, other replicas apply a
runtime config change only after they restart.

`FRAME_ENABLED`/`FRAME_DEFAULT` and the `MD_*` vars set a fleet-wide default only while no config
has been saved. The first accepted `PUT` writes all six fields to the backend, and every replica
then reads those on restart and ignores the env vars. To change a saved setting across a fleet,
`PUT` it rather than editing env.

### Recover an interrupted local write

Look under `DATA_DIR/artifacts/.scratch-trash/<time>-<uuid>/`. Each move keeps the
original path, for example `page/.meta.json.<uuid>.tmp`. Show hidden files to see it.
Copy the file outside the data folder before restarting. Check the copy for missing
or private data before you use it. A write paused for over an hour on a shared disk
can lose its scratch file to another server's scan. That PUT fails and needs a retry.

The local scan runs once per start, 30 seconds after the server starts listening.
With `HOSTED=1` it finishes before the port opens. It leaves recent writes in place.
Allow space for at least seven days of interrupted writes. The first scan more than
seven days after a move clears the verified file's contents. The empty file, folders
and `.move.json` stay in place. The scan keeps bytes it cannot verify, including
changed files and moves with missing or damaged records. Stop all writers before
you inspect or clean up those entries by hand. Git storage still removes scratch
files at startup before accepting writes.

### S3 (and S3-compatible: R2, B2, MinIO, Spaces, Wasabi, GCS interop)

```bash
STORAGE_BACKEND=s3 \
S3_ENDPOINT=https://s3.us-east-1.amazonaws.com \
S3_REGION=us-east-1 \
S3_BUCKET=my-artifacts \
S3_ACCESS_KEY_ID=... \
S3_SECRET_ACCESS_KEY=... \
ARTIFACTS_API_KEY=$(openssl rand -hex 32) \
node server.js
```

| Env var | Required | Default | Purpose |
|---|---|---|---|
| `S3_ENDPOINT` | yes | — | S3 API endpoint (e.g. `https://<accountid>.r2.cloudflarestorage.com` for R2) |
| `S3_BUCKET` | yes | — | Bucket name |
| `S3_ACCESS_KEY_ID` | yes | — | Access key |
| `S3_SECRET_ACCESS_KEY` | yes | — | Secret key |
| `S3_REGION` | no | `us-east-1` | Region (use `auto` for R2) |
| `S3_PREFIX` | no | — | Key prefix within the bucket, e.g. `artifacts/` |

The `aws4fetch` dependency is optional and only loaded when `STORAGE_BACKEND=s3`; a plain
`local` install never pulls it. The server runs a quick write/delete probe against the bucket
at startup and **refuses to boot** if it is unreachable or misconfigured, rather than coming
up empty.

Each S3 list reads up to 256 artifact records at once. This keeps a large library from opening
one connection per artifact. Separate lists can run at the same time.

> **Security — the bucket MUST be private.** Artifacts are always served *through* this app,
> so their hardening headers, `noindex`, and expiry/disable checks apply. A public bucket (or a
> browser-facing CDN/presigned URL) would bypass all of that and expose every artifact — see
> [SECURITY.md](../SECURITY.md). The bucket also holds `auth.json`, so a public one hands out
> both signing secrets and the admin password hash. Never make the bucket or its objects public.

### git (commit every change to a git remote)

Stores each artifact as files in a git repository and pushes every change to a remote
(GitHub, GitLab, Gitea, self-hosted). On boot the server clones/pulls the remote into a local
working copy, so a fresh container rehydrates from the remote. A nice side effect: full version
history of every artifact.

```bash
STORAGE_BACKEND=git \
GIT_REMOTE_URL=https://github.com/you/artifacts-store.git \
GIT_TOKEN=ghp_xxx \
GIT_BRANCH=main \
ARTIFACTS_API_KEY=$(openssl rand -hex 32) \
node server.js
```

| Env var | Required | Default | Purpose |
|---|---|---|---|
| `GIT_REMOTE_URL` | yes | — | `https://…` repo URL. **Must not contain credentials** (rejected at boot) |
| `GIT_TOKEN` | for private repos | — | Access token, sent only via the auth callback — never in the URL or logs |
| `GIT_USERNAME` / `GIT_PASSWORD` | alt. to token | — | Basic-auth alternative to `GIT_TOKEN` |
| `GIT_BRANCH` | no | `main` | Branch to read and write |
| `GIT_WORK_DIR` | no | `DATA_DIR` or `/data/git` | Local working-copy directory |
| `GIT_AUTHOR_NAME` / `GIT_AUTHOR_EMAIL` | no | `artifacts-host` / `artifacts@localhost` | Commit identity |

`isomorphic-git` is an optional dependency loaded only when `STORAGE_BACKEND=git` — it is pure
JavaScript (no `git` binary, no shell), so a slug or filename can never be run as a command.

> **Security & operational notes.**
> - **The remote MUST be private.** A public repo makes every artifact browsable and indexable
>   on the host, defeating unguessable slugs, `noindex`, and expiry/disable — see
>   [SECURITY.md](../SECURITY.md). `auth.json` is staged and pushed like any other object, so
>   the remote also carries both signing secrets, the admin password hash, and every managed
>   key's hash, and keeps them in history after a rotation.
> - **Single writer.** Run exactly one instance against a given branch. The git backend pushes
>   on every change; two concurrent writers would produce non-fast-forward rejections. A failed
>   push surfaces as a 5xx (the publish is not reported as durable).
> - Credentials come only from `GIT_TOKEN` / `GIT_USERNAME` / `GIT_PASSWORD` and are scrubbed
>   from error logs; a `GIT_REMOTE_URL` containing `user:pass@` is rejected at startup.
> - Binary assets in zip sites accumulate in git history; use a dedicated repo you can prune.

### Postgres

Stores each object as a row (blobs in a `bytea` column). Handy where you already run
Postgres — Railway, Render, Fly, Supabase, Neon all offer it in a click — and, being an
external server, it survives a fresh container with no local disk.

```bash
STORAGE_BACKEND=postgres \
DATABASE_URL=postgres://user:pass@host:5432/artifacts \
ARTIFACTS_API_KEY=$(openssl rand -hex 32) \
node server.js
```

| Env var | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | — | Postgres connection string |
| `PGSSLMODE` | no | (TLS on) | Set `disable` for a local/non-TLS server |
| `PG_POOL_MAX` | no | `8` | Max pooled connections |

The `pg` dependency is optional and loaded only when `STORAGE_BACKEND=postgres`. The table is
created automatically on first boot; a failed connection refuses to start.

### SQLite

Stores everything in a single SQLite file with transactional writes — a nice portable option.

```bash
STORAGE_BACKEND=sqlite SQLITE_PATH=/data/artifacts.db \
ARTIFACTS_API_KEY=$(openssl rand -hex 32) node server.js
```

| Env var | Required | Default | Purpose |
|---|---|---|---|
| `SQLITE_PATH` | no | `${DATA_DIR}/artifacts.db` | Database file |

Uses Node's built-in `node:sqlite` — **no extra dependency**. Note that, like `local`, an
SQLite file is only as durable as the disk it sits on: it does **not** by itself survive a host
that wipes local storage on restart (use s3 / git / postgres for that, or replicate the file
with e.g. [Litestream](https://litestream.io)).

### Migrating local → S3

Stop every server that writes to this folder and back it up before copying it. A recent
interrupted write can still sit beside a live file. Look for names of the form
`.<filename>.<uuid>.tmp` in `artifacts/`, each artifact folder and its `versions/pins/`.
Move confirmed scratch files outside the folder you plan to sync. Keep the files until
you have checked the migration. Leave ZIP site contents alone, even if a name matches.

S3 object keys mirror the on-disk layout. Exclude the root trash folder too.
Interrupted writes there may contain private data.

```bash
aws s3 sync ./data/artifacts s3://my-artifacts --exclude '.scratch-trash' --exclude '.scratch-trash/*' --no-follow-symlinks
```

For R2 or B2, use `rclone sync` with `--exclude '/.scratch-trash' --exclude '/.scratch-trash/**'`. Then set
`STORAGE_BACKEND=s3` and the `S3_*` variables and restart.

## Update

Read "Before you upgrade" in the [changelog](../CHANGELOG.md) first. Your files, links and keys stay.

With Docker Compose, in the folder with `docker-compose.yml`:

```bash
docker compose stop
# A copy of everything, as artifacts-backup.tgz in this folder
docker compose run --rm --no-deps -v "$PWD:/backup" artifacts tar czf /backup/artifacts-backup.tgz -C /data .
git pull
docker compose up -d --build
```

To put the copy back into an empty volume, stop the server and run this before you start it again:

```bash
docker compose run --rm --no-deps -v "$PWD:/backup" artifacts tar xzf /backup/artifacts-backup.tgz -C /data
```

With Node: stop the server and copy the whole storage folder. Then get the new version and start it with the same settings:

```bash
git pull
npm ci
node server.js
```

Without `npm ci` a version with new packages does not start. With SQLite, copy `artifacts.db`, `artifacts.db-wal`
and `artifacts.db-shm` together. The newest files can be in the second one only. For S3, Git and Postgres, copy the bucket,
the repository or the database with their own tools.

### Go back to an older version

Stop the server and keep a copy of the whole storage with `auth.json`. Then start the older version on it: follow the steps above
with, for example, `git checkout v1.10.0` in place of `git pull`.
Files, links, keys, Trash and earlier versions still work there. Use it only to read until you upgrade again. What does not work
there works again after you update, unless a line below says otherwise.

On **1.10.0 and older**:

- Pictures are not known there. A link to one opens an empty page, and so does a review link of one. `artifacts source` cannot
  download it, and **Download everything** leaves it out. An ended review link of a picture puts `Could not clean pins` in the log.
- Access from [sign-in for MCP clients](auth.md#sign-in-for-mcp-clients) is refused with `401`. It stays in the list of keys. On
  1.10.0 the log calls it a connected key for another address or scope. Leave it there if you will update again.

On **1.9.2 and older**, also:

- A ZIP site that an older version replaces counts as a file with no known size until you replace it again.
- A React page that you published or changed on a newer version stays on "Opening" there. Older pages open.
- Links to pinned copies answer 404 there, and you do not see the answers.
- An older version ignores pins and revision checks. A change that ends pins does not end them there.
  [Revoke them again](api.md#private-pins) after the upgrade.
- 1.9.0 to 1.9.2 do not count pins and feedback toward `STORAGE_LIMIT_MB`. Versions before them ignore the limits, the
  paused modes, `CONTENT_URL` and one-time sign-in.
- A replacement, a restore or a new history limit rewrites the list of earlier versions without their draft
  names and build file names. Restoring such a build then uses the title of the file.
- A logo or icon over 8,192 characters is not shown there. If you save any setting there, it is gone and you must upload it again.
- A key from `artifacts connect` works there like any other, also after you change `BASE_URL`. Remove it on the Connect page.

Do not run two versions on one storage at the same time.

## Any Dockerfile PaaS

Works on Coolify, CapRover, Dokploy, Railway, and similar: expose port `3000`, mount a volume at `/data`, set the two env vars. A health endpoint exists at `GET /healthz`.

Note for Coolify specifically: the `node:22-slim` image has no `curl`/`wget`, so leave Coolify's container healthcheck **disabled** — enabling it marks the container unhealthy and blocks routing. Use `/healthz` from an external monitor instead.

Servers before 1.7.0 cannot read ZIP sites uploaded with 1.7.0 or later. Keep the data directory and `auth.json` to preserve existing links.

## Deployment rule (security)

Uploaded HTML runs on the origin that serves it. Serve **artifacts** (`/a/…`) from a **dedicated origin that serves nothing else**. The dashboard/API sets an admin session cookie; keeping artifacts on a separate origin ensures uploaded pages can never ride that cookie to call `/api/*`. On the dashboard host, scripts in an uploaded page can read private files as the signed-in admin. Artifact responses set only [unlock cookies](api.md#visibility), scoped to a slug or, for shared projects, to `/a/`. See [SECURITY.md](../SECURITY.md) for the full model.

## Rate limiting and the edge

The app rate-limits its two unauthenticated credential routes (`POST /api/auth/login`,
`POST /a/:slug/unlock`) in memory: 10 failures per window per client IP, failures only.
This is defense-in-depth, not a substitute for an edge limiter — run one.

A third limit caps how many **large** bodies one client IP may send without publish authority:
20 a minute. What it looks at is the request itself, not the route or the method, because the
body parser does not look at those either. Three rules decide whether a request counts:

- It has to carry a body: a `Content-Length` or a `Transfer-Encoding` header.
- That `Content-Length` has to declare 256 kB or more. A chunked body declares no length and
  never counts; the parser is what bounds it, by stopping at 256 kB.
- The caller has to be below `publish` scope. No credential at all counts, and so does a `read`
  key. A key that may publish, and an admin session, never spend the budget, so one visitor
  behind cloudflared cannot lock the operator out of publishing.

Over the budget is a `429` with `Retry-After`. Every counting request counts, not only the ones
that go on to fail, because what the limit caps is the memory the body costs. It is checked
above the body parser, so a caller past the budget is refused before anything is buffered. An
ordinary write is a few kB and never touches it: the dashboard's one-field `PATCH`, a redirect,
a markdown page, a small HTML artifact. Raise or lower it with `publishLimiter` in `server.js`
if your CI publishes in bigger batches than that.

Alongside the budget, a caller below `publish` scope gets a 256 kB body parser instead of the
10 MB one, so a body it could never publish is refused at 256 kB rather than buffered whole.
Nothing legitimate needs more: every route that takes a big body wants `publish` or better, and
the credential routes have their own 16 kB parser.

**Behind cloudflared (recommended).** Every request reaches the origin from loopback, so
set `TRUST_PROXY=cloudflare` to key limits on `CF-Connecting-IP`. This is safe **only
because the tunnel is the sole ingress** — the origin has no open ports, so no client can
forge the header. If you ever expose the origin off-tunnel, this header becomes
attacker-controlled and per-IP limiting collapses; treat "cloudflared is the only path"
as a hard requirement. Add a Cloudflare WAF rate-limit rule on `/api/auth/login` and
`/a/*/unlock` as the primary layer.

**Behind a plain reverse proxy** (Traefik/Coolify without a CDN): set `TRUST_PROXY=xff`
only if the proxy strips inbound `X-Forwarded-For` and appends the real client — otherwise
leave it `none`.

**Threadpool.** Password hashing (scrypt) runs on the libuv threadpool, capped at 2
concurrent. The `local` and `sqlite` storage backends also use that pool for filesystem
work; if you see auth latency under load, raise `UV_THREADPOOL_SIZE` (e.g. `8`).
