<h1 align="center">artifacts</h1>

<p align="center">
  <strong>Self-hosted, Claude-style artifact publishing</strong>
</p>

<p align="center">
  POST HTML, a React component, Markdown, a PDF, a picture, a zipped static site, or an Android, iOS or desktop build. Get back an unguessable URL on your own domain.
</p>

<p align="center">
  <a href="https://github.com/anvilnine/artifacts/actions/workflows/ci.yml"><img src="https://github.com/anvilnine/artifacts/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue.svg" alt="License: MIT"></a>
  <a href="package.json"><img src="https://img.shields.io/badge/node-%E2%89%A522-brightgreen.svg" alt="Node >= 22"></a>
  <a href="#quick-start"><img src="https://img.shields.io/badge/docker-compose-2496ED.svg?logo=docker&logoColor=white" alt="Docker Compose"></a>
  <a href="docs/mcp.md"><img src="https://img.shields.io/badge/MCP-built%20in-E2552D.svg" alt="Built-in MCP server"></a>
</p>

<p align="center">
  <a href="#features">Features</a> •
  <a href="#quick-start">Quick start</a> •
  <a href="#documentation">Docs</a> •
  <a href="docs/deploy.md">Deploy</a> •
  <a href="docs/api.md">API</a> •
  <a href="docs/cli.md">CLI</a> •
  <a href="docs/mcp.md">MCP</a> •
  <a href="#faq">FAQ</a> •
  <a href="#security">Security</a>
</p>

<p align="center">
  <img src="docs/screenshot-framed.png" alt="The dashboard: a desk of file cards with preview images, a rail with nested projects" width="880"><br>
  <sub>The dashboard: drop files to publish, file them in nested projects, copy a link.</sub>
</p>

---

## About

AI assistants produce a lot of shareable output: dashboards, prototypes, reports, small apps. Claude's hosted artifacts work well, but the URLs live on someone else's infrastructure. This is the self-hosted version. You POST content, it serves the rendered result at an unguessable URL on a domain you control. The full app is free under the MIT license, and you run the server. Dropkiln Cloud hosts it for you: [dropkiln.com/cloud](https://dropkiln.com/cloud/).

It runs as one container with a single admin account and, by default, no database. Each artifact is a directory of plain files under `/data`, so with this default storage, backing up that directory backs up everything. On hosts that wipe local disk on restart, point it at durable external storage instead (an S3-compatible bucket, a git remote, or Postgres) by setting `STORAGE_BACKEND`. See [deploying](docs/deploy.md#storage-backends).

## Features

- **Content types.** HTML, JSX/TSX (a single React component, no build step), Markdown, BPMN 2.0 process maps, PDF, PNG, JPEG, WebP and GIF pictures, zipped static sites, APK, AAB and IPA app builds, and DMG, PKG, MSIX and DEB desktop packages.
- **Agent-native, human-friendly.** A built-in MCP server lets Claude Code, Codex, or any MCP client publish with one tool call. Humans get a drag-and-drop web UI at `/` (behind an admin login) and a [CLI](docs/cli.md).
- **Two-tier auth.** An admin logs into the dashboard with a password; CLI and MCP carry scoped, revocable [API keys](docs/auth.md) (`read` / `publish` / `full`) with optional expiry, so you never share one master secret.
- **Private by default, with per-artifact visibility.** A new artifact is `private`, shared through a signed capability link (`?k=…`) you can rotate to revoke. Switch any artifact to `public` (anyone with the bare link) or password-protected. Nothing is discoverable by default: unguessable slugs, `noindex` everywhere. See [visibility](docs/api.md#visibility).
- **Optional viewer frame.** One slim row with your name and logo and the title. Download and Copy link sit in its menu, and a PDF keeps Download in view. It works on a phone. Toggle it globally in Settings or per artifact; `?raw=1` serves the bare content. If the draft changed while a tab was open, a reader who returns to that tab gets a button to load the newer one. Redirects and app install pages are never framed.
- **Markdown render settings.** Pick the reading font, content width, base font size, and starting theme for every Markdown artifact in Settings. Markdown renders from its source on each view, so a change shows on existing artifacts too. Framed Markdown gets a light and dark button in the toolbar. A fenced `mermaid` code block is drawn as a diagram that follows the theme. See [docs/formats.md](docs/formats.md#markdown-render-settings).
- **BPMN process maps.** Publish a BPMN 2.0 file and it gets a diagram viewer with pan, zoom, and SVG or `.bpmn` download. The XML is checked on publish, and a file with no diagram layout gets one drawn for it, pools and lanes included, so an agent can write the process and leave the coordinates to the server. See [docs/formats.md](docs/formats.md#bpmn-process-maps).
- **PDF hosting.** Publish a PDF and it gets a viewer page plus a direct-download link. Three per-artifact viewer modes (standard, presentation, minimal) and a download toggle that removes the viewer's buttons. The toggle is a convenience, not protection: the file's URL still answers with the bytes. See [docs/formats.md](docs/formats.md#pdf).
- **Picture hosting.** Publish a PNG, JPEG, WebP or GIF and it gets a page that shows the whole picture, full size on a tap. Where a photo was taken is removed at upload. See [docs/formats.md](docs/formats.md#pictures).
- **Over-the-air app installs.** Drop an `.apk`, `.aab` or `.ipa` and it gets an install page. An iPhone or iPad gets an Install button, an Android phone gets the download and the steps after it, and a computer gets a QR code to move the tester to their phone. An `.aab` gets an APK and a QR code only when [conversion is enabled](docs/deploy.md#universal-apk-conversion). The page shows the version, build number, bundle or package id, minimum OS and SHA-256, all read from the build at upload. For an IPA it also reads the provisioning profile: Ad Hoc or Development with its device count, Enterprise, or App Store. A build that cannot install from a link (signed for the App Store, an expired profile, or a server on plain HTTP) says why instead of showing a button that fails. Upload a new build to the same slug and testers keep one link. Release notes tell them what changed, and the page points out a new build to anyone who downloaded an earlier one in the same browser. See [docs/formats.md](docs/formats.md#app-builds-apk-aab-ipa).
- **Redirects.** `type: "redirect"` turns a slug into a short link that answers an HTTP 301 at the server, where other hosts fall back to a JavaScript bounce. The target must be an absolute http(s) URL and cannot carry credentials, and the response is uncacheable, so repointing the slug takes effect on the next visit. Repoint one from its page in the dashboard, or with a `PUT`. Read the cost of running an open redirector on your domain first: [docs/formats.md](docs/formats.md#redirects).
- **Embeddable.** A public artifact drops into any page as one `<iframe>`. The row menu writes the tag for you, pointing at `?raw=1` so the frame holds the artifact and not a second toolbar. Private and password-protected artifacts stay unembeddable on purpose, and the unlock prompt refuses to be framed at all. See [docs/embedding.md](docs/embedding.md).
- **QR code per artifact.** Every artifact has a QR of its permanent URL, from the file's page in the dashboard, `GET /api/artifacts/:slug/qr`, or `artifacts qr <slug>`. SVG or PNG, generated in-process: no QR library, no third-party image service, nothing about your artifacts leaves the box. See [the API reference](docs/api.md).
- **Preview images.** Give each artifact a picture for its dashboard card: upload a PNG, JPEG or WebP, or set `PREVIEW_CHROMIUM` and the server screenshots html, jsx, tsx, md, bpmn and zip artifacts itself after each publish, private ones included. When you return to the Library, cards show cached pictures as you scroll near them. See [preview images](docs/api.md#preview-images).
- **Organize by project.** Browse nested projects in the sidebar or use **+** to search by path. Projects and views you open share one tab; **+** or **Open in a new tab** keeps one more, each with its own search and filters. Drag tabs to reorder them within the pinned or unpinned group. **All files** stays open and first. Closing a tab leaves the project and its files intact. On desktop, press Cmd+B or Ctrl+B to toggle the sidebar. The sidebar remembers when you collapse it.
- **Find a draft.** Search puts exact titles and file names first, then words found in the title, the file name and the project. A big library draws its first 240 files and more as you scroll, so your browser's find in page sees only the files drawn so far: use the Library search box for the rest. From the terminal, use `artifacts list --query "launch plan" --project Acme --descendants` or pass `query` to `list_artifacts` over MCP.
- **Library views.** Recent lists the last 50 files you opened or previewed in this browser. Use the file menu to star a file. The sidebar shows Recent, Starred, No project, Ends soon (30 days), Turned off and Trash once they hold something. The Projects picker lists them all. **Answers** stands under Library while a client's answer is unread. Ends soon also shows a private link you sent that is in its last week.
- **One page per file.** The link comes first, with Copy live link, Copy review link, who can open it and until when, and the page itself drawn small. Drop a file on that page, or press New version, to replace the content at the same address. The page of an HTML or Markdown file is drawn in a sandboxed frame that runs no scripts and loads nothing.
- **[Review links](docs/api.md#private-pins).** The live link shows the latest version and takes no answers. **Copy review link** pins the current version and copies a link that takes answers for a week, in one press. A password file asks first, because that link opens without the password. Your client can say "Looks good" or "Needs changes" and write a few words, with no account. Each link has a name only you see, its own end date, and you can end it. A client can copy their answer after sending it. A new version or trimmed history leaves it in place. Read the [answers](docs/api.md#answers) on the file's page or over MCP. A new answer is marked until you open it.
- **Version history.** The file's page lists earlier versions: see one, compare it line by line with the current one, or bring it back at the same address. The [API](docs/api.md#comparing-a-version) does the same. Who can open it, the end date and revoked links stay as they are. Each file keeps up to 10 versions including the current one. Lowering the limit deletes older copies immediately. Duplicates start fresh. ZIP replacements keep no version history.
- **Replace a ZIP site.** Run `artifacts deploy ./dist --slug gallery --replace` to update the files through `PUT /api/artifacts/:slug/zip`. Existing links, cookies and settings survive. A failed upload leaves the old files live.
- **Trash.** Move a file to Trash to stop sharing it and reserve its address for 30 days. Undo within ten minutes brings everything back, the links you sent and the pinned copies too. A later restore keeps its access settings, and old private links stay dead. After 30 days, the server deletes the file for good. **Delete for good** skips Trash.
- **Change many files.** Select cards or rows to copy their links, move, tag, turn off, trash or change who can open them. In List, Home and End jump to the first and last match. Shift-click an unchecked box to select the range from the last file you picked. If some files do not change, the dashboard names each one, how it is now and why.
- **Command palette.** Press Cmd+K or Ctrl+K to search with filters or a plain sentence, preview a file, and change files, projects and keys without leaving the keyboard. See [the command palette](docs/command-palette.md). With a file focused in the library, press C to copy its link or F2 to edit its title. Use the tab menu to pin a tab or move it left or right. This browser remembers open tabs, their order and pins.
- **Quick preview.** Press the eye on a card, choose Preview in the file menu, or press Space on a file title. Use the arrow keys to browse filtered files and Escape to close. The inspector shows a preview image, source excerpt or file summary without running the file. Choose Small in the View control to fit more cards.
- **Open a file.** In Cards or List, select the Open icon next to the copy button to open the published file in a new tab. On a phone, Open is in the file menu. Select the title for details. In Cards, use the arrow keys to move between files. If the file you left still matches your search, Tab takes you back to it when you enter the grid.
- **Lifecycle controls.** Custom slugs, rename, tags, disable without deleting, auto-expire, delete.
- **Take your files with you.** `GET /api/export` sends one zip with the original of every file, turned off, expired and trashed ones included. The server reads a few files ahead as it sends the zip. If you cancel, it stops requesting files. See [docs/api.md](docs/api.md#getting-your-files-back).
- **Abuse-resistant.** Login and unlock endpoints are rate-limited per client IP (failures only), and password hashing runs off the event loop, so a burst of guesses slows those two routes instead of stalling the server. Set `TRUST_PROXY` for the real client IP behind Cloudflare or a reverse proxy. See [deploying](docs/deploy.md#rate-limiting-and-the-edge).

## Ways to publish

| From | How | Credential |
|---|---|---|
| A browser | Drop files on the dashboard at `/`, or paste into **New** | Admin login |
| The terminal | `artifacts publish page.html`, `artifacts publish app.ipa` or `artifacts deploy ./dist` ([CLI](docs/cli.md)) | Scoped API key |
| Any HTTP client | `POST /api/artifacts`, or `POST /api/artifacts/app` with a build file ([REST API](docs/api.md)) | Scoped API key |
| An agent | `publish_artifact` over the built-in [MCP server](docs/mcp.md) | Scoped API key |

## Screenshots

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshot-view-framed.png" alt="A published artifact served with the viewer topbar"><br>
      <sub>A published artifact with the optional viewer frame.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshot-redirect-compose.png" alt="The New file dialog on its Shortlink tab"><br>
      <sub>The <b>New</b> dialog: upload, paste or a shortlink, with access, slug and project in one place.</sub>
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="docs/screenshot-app-install-phone.png" alt="An install page for an iOS build on an iPhone, with an Install button and the steps after it"><br>
      <sub>An IPA's install page on an iPhone: one tap, then what to do next for this build's profile.</sub>
    </td>
    <td width="50%" valign="top">
      <img src="docs/screenshot-app-install-desktop.png" alt="An install page for an Android build on a computer, with a QR code and the build details"><br>
      <sub>The same kind of page on a computer: a QR code for the phone, and what was read from the build.</sub>
    </td>
  </tr>
  <tr>
    <td colspan="2">
      <img src="docs/screenshot-redirect-rows.png" alt="Two redirect cards on the dashboard desk, each showing its target URL"><br>
      <sub>Redirects on the desk show where they point.</sub>
    </td>
  </tr>
</table>

## Quick start

To look around first, try the [local demo](examples/local-demo/README.md). One command starts a throwaway
server with sample files on your computer, and another removes it.

### 1. Run it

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

To start again, run
`docker compose up -d --build` inside `artifacts` to reuse your saved key in `.env`.
If the very first run stopped before it saved a key, rename the new `artifacts` folder and paste the commands again.
If port 3000 is taken, [use another one](docs/deploy.md#port-3000-is-taken).

For a public host, set `BASE_URL` in `.env` to its HTTPS address and run `docker compose up -d` again.

For the [prebuilt image](docs/deploy.md#prebuilt-image), first [check that Docker can pull the tag while signed out](CONTRIBUTING.md#check-the-docker-image).

### 2. Create your account

Open [http://localhost:3000](http://localhost:3000) and create the admin account.

### 3. Publish something

Save a sample file.

```bash
printf '<h1>Hello</h1>\n' > hello.html
```

Click **Choose a file** in the dashboard, select `hello.html`, and click **Publish**. Open the link shown after the upload. Share that whole link. The browser drops `?k=…` from the address bar, and the short address opens only for you. The link works for 30 days unless you [choose another lifetime](docs/api.md#visibility).

If you drop several files and reach your file limit, the dashboard shows which files it did not upload. Choose **Make room** to move a file to Trash in another tab. Return to the upload list and choose **Try again** beside the file you want to publish.

A `localhost` link opens only on this computer. To share with other people, set `BASE_URL` to an address they can reach. See [Deploying](docs/deploy.md).

If you edit several files and drop them again, the dashboard asks which ones to update at the same link and which to publish as separate copies.

To get a newer version later, follow [Update](docs/deploy.md#update).

To publish from your terminal, open **Connect**, make a key and copy it. Run this command, then paste the key and press Enter. Nothing appears while you paste.

```bash
printf 'Publish key: '; read -rs PUBLISH_KEY; echo
```

Publish a page from the same shell:

```bash
curl -sS -X POST http://localhost:3000/api/artifacts \
  -H "Authorization: Bearer $PUBLISH_KEY" \
  -H "Content-Type: application/json" \
  -d '{"content": "<h1>hello</h1>", "type": "html", "slug": "hello", "tags": ["demo"]}'
```

```json
{"slug":"hello","url":"http://localhost:3000/a/hello?k=…","visibility":"private","revision":"…","updatedAt":"…"}
```

If the response says `unauthorized`, [check the key](docs/deploy.md#unauthorized). The [CLI](docs/cli.md) does the same with one command.

For Markdown, use `"type": "md"`. If you omit `title`, a short first line like `# Report` lets the server name the page without parsing the rest of the file.

### 4. Let an agent publish

On macOS and Linux, one command sets up Claude Code, Codex and OpenCode:

```bash
npm i -g github:anvilnine/artifacts && artifacts connect http://localhost:3000
```

It shows a code. Type it on your dashboard and press **Allow publishing**. You never copy a key. `artifacts disconnect http://localhost:3000` undoes it. See [Connect your agents](docs/cli.md#connect-your-agents).

For any other tool, **Connect** in the dashboard has a finished command. To add the MCP server to Claude Code by hand, use the same shell. Codex and other clients are in [docs/mcp.md](docs/mcp.md).

```bash
claude mcp add --transport http dropkiln http://localhost:3000/mcp \
  --header "Authorization: Bearer ${PUBLISH_KEY:?Set PUBLISH_KEY first}" --scope user
```

Claude Code saves the key in `~/.claude.json`. A Publish key creates and updates files. It cannot delete them.
To change the key later, [remove the server first](docs/deploy.md#replace-the-key-in-claude-code).

## Documentation

| I want to… | Read |
|---|---|
| Deploy it (Docker, compose, Coolify, bare node, env vars) | [docs/deploy.md](docs/deploy.md) |
| Keep artifacts in a private GitHub repo | [docs/storage-github.md](docs/storage-github.md) |
| Keep artifacts in a Forgejo or Gitea repo | [docs/storage-forgejo.md](docs/storage-forgejo.md) |
| Run on Coolify with MinIO as durable storage | [docs/coolify-minio.md](docs/coolify-minio.md) |
| Publish preview deploys from GitHub Actions | [docs/ci-preview.md](docs/ci-preview.md) |
| Publish Playwright reports from pull requests | [docs/ci-preview.md](docs/ci-preview.md#pattern-c-playwright-report-per-pull-request) |
| Use the REST API (incl. zip sites and tags) | [docs/api.md](docs/api.md) |
| Publish from the terminal | [docs/cli.md](docs/cli.md) |
| Hook up Claude Code / Codex / any agent | [docs/mcp.md](docs/mcp.md) |
| Set up login + scoped API keys | [docs/auth.md](docs/auth.md) |
| Understand JSX/TSX rendering + zip validation | [docs/formats.md](docs/formats.md) |
| Put an artifact inside another page | [docs/embedding.md](docs/embedding.md) |
| Hand testers an APK or IPA to install from a link | [docs/formats.md](docs/formats.md#app-builds-apk-aab-ipa) |

## Storage

One container, a single admin account, and no database by default. Pick a backend with `STORAGE_BACKEND`:

| Backend | Where artifacts live | Guide |
|---|---|---|
| `local` (default) | Plain files under `DATA_DIR` (`/data`) | [Deploying](docs/deploy.md#storage-backends) |
| `s3` | Any S3-compatible bucket: R2, B2, MinIO, Spaces, Wasabi, GCS interop | [S3](docs/deploy.md#s3-and-s3-compatible-r2-b2-minio-spaces-wasabi-gcs-interop), [Coolify + MinIO](docs/coolify-minio.md) |
| `git` | A git remote, one commit per change | [GitHub](docs/storage-github.md), [Forgejo](docs/storage-forgejo.md) |
| `postgres` | A Postgres table | [Postgres](docs/deploy.md#postgres) |
| `sqlite` | One SQLite file, through Node's built-in `node:sqlite` | [SQLite](docs/deploy.md#sqlite) |

The optional backends load their dependency only when selected.

On SQLite, an unchanged dashboard refresh skips reading file records. The server keeps the project list and checks for writes from any connection before reusing it.

For framed HTML on local, git and S3 storage, each server remembers revisions and ETags for up to 512 pages. It checks access and the file fingerprint or S3 ETag before reusing them. The cache keeps no page content.

## FAQ

<details>
<summary><b>How do I back it up?</b></summary>
<br>
On the default <code>local</code> backend every artifact is a directory of plain files under <code>/data</code>. Back up that directory and you have backed up everything. On the other backends, back up the bucket, repo or database.
</details>

<details>
<summary><b>My host wipes local disk on restart. Will I lose artifacts?</b></summary>
<br>
On the <code>local</code> backend, yes. Fly Machines without a volume, Cloud Run and Heroku dynos all start fresh. Set <code>STORAGE_BACKEND</code> to <code>s3</code>, <code>git</code> or <code>postgres</code> and the container holds no state. See <a href="docs/deploy.md#storage-backends">storage backends</a>.
</details>

<details>
<summary><b>Who can see a new artifact?</b></summary>
<br>
New artifacts are private unless you set <code>DEFAULT_VISIBILITY=public</code>. The signed-in admin can open them on the dashboard host. Share the <code>?k=</code> link with readers. Links last 30 days by default (<code>CAP_TOKEN_TTL_DAYS</code>). Use <code>--ttl 90</code> with <code>publish</code>, <code>deploy</code> or <code>rotate</code> to choose a lifetime up to <code>CAP_TOKEN_MAX_TTL_DAYS</code> (365 by default). <code>--ttl never</code> requests that maximum. To let one link open a whole project, run <code>artifacts project-access Gallery shared</code>. See <a href="docs/api.md#visibility">visibility</a>.
</details>

<details>
<summary><b>Can I embed an artifact in another site?</b></summary>
<br>
A <code>public</code> one, yes, as an <code>&lt;iframe&gt;</code> pointing at <code>/a/&lt;slug&gt;?raw=1</code>. A private artifact shows as an empty frame and the password prompt refuses to be framed. See <a href="docs/embedding.md">embedding</a>.
</details>

<details>
<summary><b>Can CI publish a preview of every pull request?</b></summary>
<br>
Yes. Give CI its own scoped key, build the site for its subpath, and run <code>artifacts deploy</code>. The patterns (one stable preview, one per pull request, or a Playwright report per pull request) are in <a href="docs/ci-preview.md">docs/ci-preview.md</a>.
</details>

<details>
<summary><b>Can testers install my iOS or Android build from the link?</b></summary>
<br>
Yes, for an <code>.apk</code>, and for an <code>.ipa</code> signed with an Ad Hoc, Development or Enterprise profile. iOS only installs from a link served over HTTPS, and an Ad Hoc or Development build only installs on the devices listed in its profile. App Store builds install through the App Store or TestFlight. An <code>.aab</code> can provide a universal APK with <a href="docs/deploy.md#universal-apk-conversion">conversion enabled</a>. Builds up to 200 MB by default (<code>APP_MAX_MB</code>). See <a href="docs/formats.md#app-builds-apk-aab-ipa">app builds</a>.
</details>

<details>
<summary><b>It sits behind Cloudflare. Does rate limiting still see the real client IP?</b></summary>
<br>
Set <code>TRUST_PROXY=cloudflare</code> to read <code>CF-Connecting-IP</code>, or <code>TRUST_PROXY=xff</code> behind another reverse proxy. See <a href="docs/deploy.md#rate-limiting-and-the-edge">rate limiting and the edge</a>.
</details>

## Development

No build step. Use Node ≥ 22 and OpenSSL. The first run saves a bootstrap key in `.env`.

```bash
npm install
unset ARTIFACTS_API_KEY
if [ ! -f .env ]; then
  (umask 077; sed "s/^ARTIFACTS_API_KEY=$/&$(openssl rand -hex 32)/" .env.example > .env)
fi
npm run dev
```

Open http://localhost:3000. Use a second terminal in the same directory for the tests.

Run the whole suite, unit tests plus the end-to-end smoke script against a throwaway server:

```bash
npm run check
```

To run the smoke script against the development server above, use its saved key.

```bash
bash .github/workflows/smoke.sh http://localhost:3000 "$(sed -n 's/^ARTIFACTS_API_KEY=//p' .env)"
```

A few cases cannot be reached over HTTP, such as a hand-edited `auth.json`. Those run as unit
tests on node's built-in runner (`npm test`), no server needed.

That covers the dashboard too. `dashboard-check.mjs` fetches `/`, parses the scripts it names in
`public/dashboard/`, and checks that every element they grab by id is still in the markup.
It runs no browser, so it catches a syntax error or a deleted element but not a runtime error.

To work on the design, `node scripts/preview.mjs` starts a throwaway server full of made-up files
and prints how to sign in. `--state empty`, `one` or `many` sets how many. `--shots <folder>`
saves screenshots of the dashboard and the visitor pages, at phone and desktop size, light and
dark. The screenshots need Chrome, or the browser from `npx playwright-core install chromium`.

PRs welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Self-hosted or Cloud

To self-host, follow the [quick start](#quick-start). You get the full app and run the server yourself, with no software fee.

Dropkiln Cloud hosts it for you: [dropkiln.com/cloud](https://dropkiln.com/cloud/).

## Security

Uploaded HTML runs in the browser. That is the whole point, so the model is built to contain it:

- **Serve artifacts from their own origin.** Point artifact URLs at a domain that hosts nothing else, because scripts on the dashboard origin can read private artifacts while you are signed in.
- **Writes need a scoped API key.** Publishing carries a bearer key; the admin dashboard uses a separate HttpOnly, SameSite=Strict session cookie.
- **Reads rely on unguessable slugs.** Public artifacts are reachable by anyone with the link and carry `noindex`, but there is no listing to browse. Don't publish secrets.
- **Credential routes are throttled.** Login and unlock rate-limit per client IP and hash passwords off the event loop. A caller below `publish` scope gets a 256 kB body parser instead of the 10 MB one, and a cap of 20 large bodies a minute per client IP, both checked before the body is parsed. Put a CDN or edge limiter in front for volumetric attacks.

Full threat model in [SECURITY.md](SECURITY.md).

## Acknowledgements

This project stands on other people's open source. All of the following are MIT licensed.

**Runtime**
- [express](https://github.com/expressjs/express) for the HTTP server
- [marked](https://github.com/markedjs/marked) for Markdown rendering
- [bpmn-moddle](https://github.com/bpmn-io/bpmn-moddle) for reading and checking BPMN 2.0 files
- [nanoid](https://github.com/ai/nanoid) for unguessable slug generation
- [adm-zip](https://github.com/cthackers/adm-zip) for zip site extraction
- [zod](https://github.com/colinhacks/zod) for request validation
- [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) for the built-in MCP server

**Optional storage backends** (loaded only when selected)
- [aws4fetch](https://github.com/mhart/aws4fetch) for S3-compatible signing
- [isomorphic-git](https://github.com/isomorphic-git/isomorphic-git) for the git backend
- [pg](https://github.com/brianc/node-postgres) for the Postgres backend

The SQLite backend uses Node's built-in `node:sqlite` (no dependency).

**Web UI**
- [Tabler Icons](https://tabler.io/icons) for the app-bar icons (search, new, settings, lock), inlined as SVG

## License

[MIT](LICENSE) © 2026 Zonily Jame

<p align="center">
  <sub>One container. Plain files by default; pluggable S3 / git / Postgres / SQLite storage.</sub>
</p>
