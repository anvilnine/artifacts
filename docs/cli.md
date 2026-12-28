# CLI

Everything the API does, from your terminal. ([← back to README](../README.md))

Ships with the repo (`cli.js`, no extra dependencies). Run it via `node cli.js`, or without cloning:

```bash
npx github:anvilnine/artifacts --help
```

## Connect your agents

```bash
npm i -g github:anvilnine/artifacts && artifacts connect https://artifacts.example.com
```

The command shows a code and opens your server's `/connect` page. Sign in, type the code and allow it. Your agents on this computer can then publish, and you never see or copy a key.

- Your agents can also publish a file, a folder or an app build from your project without the command line. See [Publish from disk](mcp.md#publish-from-disk).
- **Claude Code**, **Codex** and **OpenCode** are set up for you. **T3 Code** and **Cursor** get the lines to add by hand. Start a new session afterwards.
- It works on macOS and Linux. On Windows, make a key on the **Connect** page.
- Over SSH it prints the address and the code. Open the address on any device.
- The address must be the `BASE_URL` of the server: https, or plain http for localhost only. `localhost:3000` without `http://` works too.
- An entry called `dropkiln` that something else made is reported and left alone.
- Run it again to repair a missing entry. It keeps the same key.
- It needs an installed command, because your agents start it. `npx` is refused. The install needs Node 22, Git and a global npm folder you may write to.
- Without a supported agent it connects only this command, so `artifacts publish` works.
- An entry you turned off or gave options of your own keeps them.

| Flag | What it does |
|---|---|
| `--only codex` | Sets up one agent. Names: `claude-code`, `codex`, `opencode`, `t3-code`, `cursor`, or several with commas |
| `--expires 30d` | Asks for a key that ends after 1 to 365 days. Without it the key works until you remove it |
| `--no-browser` | Prints the address and opens nothing |
| `--dry-run` | Shows what would change |

To undo it:

```bash
artifacts disconnect https://artifacts.example.com
```

This removes the entries it added and the key on the server. Only the server itself can confirm that the key has ended. Until it does, `disconnect` says that the key still works and keeps it for the next try, and no other command uses it. Run it again later, or remove the key on the **Connect** page first. `--local-only` cleans up this computer and leaves the key on the server.

**Where the key is.** It is in one file that only you can read, under `~/Library/Application Support/Dropkiln/` on macOS and `~/.config/dropkiln/` on Linux. Programs that run as you can read it. The agents' own settings hold only a command, `artifacts mcp-stdio <id>`, which adds the key itself. The key can read your private files and what reviewers wrote, publish and replace files, change who can open a file, end links and take files offline. It cannot delete files, change settings or manage keys.

The other commands on this page use this connection too, so `artifacts publish page.html` works right after. A key from `--key` or `ARTIFACTS_API_KEY` comes first. With more than one connection, add `--url`. Deleting files and managing keys need a key with more rights, set as below.

If your server has a certificate from your own authority, `connect` may not work: your agents do not get `NODE_EXTRA_CA_CERTS`. If Node does not trust your authority by itself, `connect` says that this is the reason and undoes everything. Set `NODE_EXTRA_CA_CERTS` and use a key, set as in [Configuration](#configuration).

## When something does not work

```bash
artifacts doctor https://artifacts.example.com
```

It checks from your computer and prints one line for each check, with what to do for each fault. Leave the address out when you are connected to one server.

It looks at:

- the address and its certificate, and whether the server answers
- whether the server knows itself by the address you use (`BASE_URL`)
- the saved connection or your key, and whether it may publish
- whether agents can use the server (the address `/mcp`)
- whether uploads are open, which types it takes, and whether there is room
- where links open, when that is another address
- the `dropkiln` entries that `connect` added. It starts each one as the agent would, asks for its tools and stops it
- other programs named `artifacts` in `PATH`, and your Node version

It stops after 30 seconds and says what it was waiting for.

- It changes nothing. To learn whether a key of your own may publish, it asks to change a file that does not exist. The server notes when a key was last used, as for any request.
- It never prints a key. A saved key goes only to the server it was made for. `ARTIFACTS_API_KEY` goes only to `ARTIFACTS_URL`. No key goes over plain http, except to localhost.
- A server may say anything. What it says never becomes part of a command or an instruction. An address it names stands on a line of its own that starts "The server says".
- The exit code is `0` when nothing needs doing and `1` when something does. A line marked `note` is worth reading and does not change it. With such a line the last line says "Nothing wrong found", not "Every check passed".
- `--json` prints `{ok, address, checks: [{check, name, status, detail, fix}]}`. `status` is `ok`, `note`, `skip`, `says` or `fail`.

It does not check:

- how large an upload a proxy in front of the server lets through
- whether the server can write to its data folder
- whether a link opens, beyond whether the name of its address exists
- how much room is left for your own `publish` key. A connected key is told whether a limit is reached
- entries in T3 Code and Cursor, which you add by hand
- on Windows, the saved connection, the entries and `PATH`

## Configuration

In **Connect**, create a **Publish** key. While the key is visible, **Copy** under
**Publish with the CLI** includes it in the commands for `report.html`.
**Copy as environment variables** copies just the two exports. After **I saved it**,
the CLI commands use the key set in your shell.

To set the key by hand, press **Copy** next to the key, then paste it at the prompt.

```bash
export ARTIFACTS_URL=https://artifacts.example.com
printf 'Publish key: '; read -rs ARTIFACTS_API_KEY; echo; export ARTIFACTS_API_KEY
```

`--url` and `--key` flags override the env vars per invocation. `--key` accepts a scoped [managed key](auth.md) or the bootstrap `ARTIFACTS_API_KEY`; the `keys` subcommands below require the bootstrap admin key.

## Commands

Run `artifacts --help` for usage or `artifacts --version` for the installed version.
The CLI sends errors to stderr and exits with status `1`. When the server says what to do next, that follows
on a second line that starts with `next:`.

```
artifacts connect <address> [--only agent] [--expires 30d] [--no-browser] [--dry-run]
artifacts disconnect <address> [--local-only] [--dry-run]
artifacts publish <file> [--slug s] [--ttl days|never] [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--expires ISO] [--alt words] [--type html|jsx|tsx|md|bpmn|pdf|image|redirect|apk|aab|ipa|dmg|pkg|msix|deb] [--frame on|off] [--visibility public|private|password] [--password pw] [--preview image] [--notes text] [--require-installable] [--include-hidden]
artifacts deploy <dir|zip> [--slug s] [--ttl days|never] [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--expires ISO] [--visibility public|private|password] [--password pw] [--include-hidden]
artifacts deploy <dir|zip> --slug s --replace [--ttl days|never]
artifacts deploy <dir|zip> --slug s --upsert [create options]
artifacts update <slug> <file> [--expected-revision revision] [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--alt words] [--type html|jsx|tsx|md|bpmn|pdf|image|redirect|apk|aab|ipa|dmg|pkg|msix|deb] [--notes text] [--require-installable]
artifacts list [--tag t] [--project p [--descendants]] [--query text] [--limit n]
artifacts rename <slug> <new-slug>
artifacts disable <slug> | enable <slug>
artifacts frame <slug> <on|off|default>
artifacts pdf <slug> <standard|presentation|minimal|download-on|download-off|default>
artifacts visibility <slug> <public|private|password> [--password pw]
artifacts rotate <slug> [--ttl days|never]  # invalidate every share link already handed out
artifacts expire <slug> <ISO-date|never>
artifacts tag <slug> <a,b,c|none>
artifacts project <slug> <name|none>
artifacts project-access <name> shared|separate
artifacts preview <slug> [image|--clear] [--description <d|none>] [--og-image <url|none>]
artifacts delete <slug>
artifacts source <slug> [-o file]
artifacts qr <slug> [--png] [--scale n] [--margin n] [-o file]
artifacts config [--frame-enabled true|false] [--frame-default true|false]
                 [--brand-name <text|none>] [--brand-logo <path|data-uri|none>]
                 [--brand-favicon <path|data-uri|none>] [--brand-accent <color|none>]
                 [--brand-footer <text|none>]
artifacts keys list
artifacts keys create <name> [--scopes read,publish,full] [--expires ISO]
artifacts keys revoke <id>
artifacts sweep [--apply]        # host-side cleanup, see Sweep below
```

Type is inferred from the file extension (`.html`, `.jsx`, `.tsx`, `.md`, `.bpmn`, `.pdf`, and `.png`, `.jpg`, `.jpeg`, `.webp` or `.gif` for a [picture](formats.md#pictures)); pass `--type` to override. `update` always sends a type, so the file you hand it decides what the artifact becomes: pointing it at a `.html` file rewrites an md artifact as an html page and deletes the markdown source. The type on the way in has to match the type you want on the way out, and `--type` says it when the extension does not. An extension the CLI cannot place is an error before anything is sent, so a `.txt` never converts an artifact by accident. The `source` command writes bytes for pictures and PDFs, so `artifacts source q3-report -o copy.pdf` gives back the file that went up. A redirect has no extension to infer from, so it needs `--type redirect` and a file holding the target URL: `artifacts publish target.txt --type redirect --slug pricing`. Repoint one the same way with `update`: `artifacts update pricing new-target.txt --type redirect`, which keeps the title and everything else. The target cannot carry a username or password, and cannot point back at the slug it is published under. `keys list` prints how many redirects each key has minted, on keys that have minted any. `deploy` zips a directory for you and posts it to the zip endpoint, [without hidden and secret files](#what-deploy-leaves-out). `tag` replaces an artifact's tags (`none` clears them); `list --tag` shows only artifacts carrying that tag.

If `publish` finds another file of the same type with the same title or an address matching the file name, it prints the `artifacts update` command for the most recent match. The server sends just the rows needed for this hint. Older servers send the full list. Use `--slug` or `--json` to skip the hint.

### Pictures and PDFs

```bash
artifacts publish map.png --slug trail --alt "The trail crosses the river north of town"
artifacts update trail map.jpg --alt "The bridge is closed. Follow the east bank."
```

Use `--alt` only for a [picture](formats.md#pictures). It takes up to 300 characters. Leave it out on
update to keep the words, or pass `--alt ""` to clear them. The CLI prints a note on stderr when the
server removes location data or keeps the old words. With `--json`, look for `note`.

The CLI sends pictures and PDFs as bytes when the server lists that type in `X-Takes-Bytes`.
Otherwise it sends base64 in JSON. If you give `--alt` and the server does not announce picture
uploads as bytes, the CLI stops before uploading because it cannot tell whether the words will be saved.

Picture and PDF passwords travel in a header or in the JSON body. For websites and app builds,
the CLI uses a header when the server advertises `X-Password-Header`. Older servers require the
password in the address, where a proxy may log it.

### What deploy leaves out

From a folder, `deploy` leaves out:

- hidden files and folders, except `.well-known`
- env and key files, such as `.env`, `server.pem` or `id_ed25519`
- links that lead out of the folder

It names each on stderr, and `--json` lists them in `leftOut`. Everything else goes as it is. When another file looks
like a secret, by its name or by a key or token inside, `deploy` sends it and prints a warning.

`--include-hidden` sends every file of the folder and follows every link, as versions before 1.11.0 did. A ZIP you made
yourself goes as it is.

`publish` and `update` send the file you name. They print a warning on stderr when it looks like a secret, and
`publish --include-hidden` leaves the warning out.

Mobile builds (`.apk`, `.aab`, `.ipa`) and [desktop packages](formats.md#desktop-packages) publish an install or download page. The file goes up raw to `POST /api/artifacts/app`, and the CLI prints the link on stdout and the name or slug, type and any available version on stderr, so `url=$(artifacts publish Kiln.ipa)` captures only the link. `update` with a build swaps it under the same slug and keeps the link, which is what a CI step that ships every build to one tester link wants:

```bash
artifacts update kiln-beta build/ios/ipa/Kiln.ipa
```

For single files, `source`, `publish` and `update` print `revision: <value>` on stderr.
The source bytes, output path or share URL stay on stdout. Keep the revision you read
and pass it back when saving. For example, after `artifacts source plan -o plan.md`,
edit the file and run `artifacts update plan plan.md --expected-revision "$revision"`
with `revision` set to that value.

A stale update exits with an error and shows HTTP 409 and `currentRevision`. Keep your edits,
read the latest source into a separate file and reapply your changes before retrying.
A successful update prints the next revision. Omit the flag to overwrite unconditionally.
A server from 1.9.2 or before cannot check revisions. The CLI then stops before it writes.
ZIP sites and app builds do not support [revision checks](api.md#editing-a-single-file).

With a key set, `source` reads through the API, so private files work and a zip site comes back as a ZIP. Public files other than sites work without a key.

`--notes` adds [release notes](formats.md#release-notes) to the build. An `update` without it clears the old ones.

`--require-installable` on `publish` or `update` refuses an IPA or AAB that the server knows cannot
install from its page, such as an IPA with an expired profile. The current build stays up. The
command exits 1, and `--json` gives `code: build_not_installable`:

```bash
artifacts update kiln-beta build/ios/ipa/Kiln.ipa --require-installable
```

An APK or desktop package has no such check, so it uploads with a warning. If the server is too old
for this check, it refuses the upload and the current build stays. See
[what the server checks](formats.md#refuse-a-build-that-cannot-install).

`source` on an app artifact writes the build file. See [App builds](formats.md#app-builds-apk-aab-ipa).

`pdf` sets a PDF artifact's viewer controls, one setting per call: a mode (`standard`, `presentation`, `minimal`), `download-on` / `download-off`, or `default` to reset both. Turning downloads off only removes the viewer's buttons; the file's URL still answers with the bytes. See [PDF](formats.md#pdf).

`qr` prints an SVG of the artifact's permanent URL to stdout, so it pipes into a file or a viewer:
`artifacts qr pricing > pricing.svg`. `-o out.png` writes a PNG (the extension picks the format,
the same way `publish` infers a type), and `--png` says so explicitly; either way a PNG needs
`-o <file>`, because a PNG on a terminal is noise. `--scale` sets pixels per module (1 to 16,
default 8) and `--margin` the quiet zone in modules (0 to 8, default 4).

## Sweep

`artifacts sweep` removes content files no artifact serves any more. A type change used to
write the new type's files and leave the old type's behind, so an install that has been
converting artifacts since before that was fixed still has them on disk: an `index.html` and a
`source.html` under a slug whose `meta.type` is now `md`, and so on. Nothing serves them, they
are copied into every duplicate, and on the git backend they are in every commit.

It is the one verb that does not talk to a running server. It opens the same store the server
uses, so run it on the host with the server's environment.

Preview what the sweep would remove.

```bash
DATA_DIR=/data node cli.js sweep
```

Remove those files.

```bash
DATA_DIR=/data node cli.js sweep --apply
```

To lower the age floor to one hour, use this instead.

```bash
DATA_DIR=/data node cli.js sweep --apply --older-than 1
```

Run the sweep in the container with the default age limit.

```bash
docker compose exec artifacts node cli.js sweep --apply
```

Set `STORAGE_BACKEND` and that backend's variables the same way if you are not on the default
local store. Run it once; it is safe to run again, and a second run finds nothing. It reads
each `meta.json` and never writes one, and it only removes keys the artifact's own type does
not own, so a zip site and a record it cannot parse are left alone.

**Publishing while it runs is safe.** The sweep reads every record up front, so a `PUT` that
converts an artifact after that read used to have it delete the files the new type had just
written, leaving a listed artifact with a `meta.json` and no body. Two things stop that now. A
file is only removed once it is older than 24 hours, which the orphans this verb exists for
always are and a file a conversion just wrote never is; and the record is read again immediately
before each delete, so a conversion that landed mid-run is seen. Anything held back is listed
with the reason, so `--apply` says what it kept as well as what it removed.

`--older-than <hours>` moves that floor, and `--older-than 0` turns it off. Two reasons to reach
for it. One: the orphans are known-old and you want them gone now, on a host nobody is publishing
to. Two: the `sqlite` and `postgres` stores keep no timestamp, so the sweep cannot tell how old a
file is there and keeps everything by default; `--older-than 0` is the only way to sweep those,
and on those two the mid-run re-read is the only guard left, so run it when nothing is publishing.

## API keys

Mint scoped bearer tokens for CLI/MCP clients instead of sharing the bootstrap key. `keys create` prints the full token once (store it) — the server keeps only a hash. `--scopes` defaults to `publish`. See [Auth & API keys](auth.md).

## Link previews

`--description` and `--og-image` set what a chat app or a social card shows when someone pastes the
link. Both take a value on `publish`, `deploy` and `update`, and `artifacts preview <slug>` sets
either one on an artifact that is already up:

```bash
artifacts preview hello --description "Q3 numbers, one page"
artifacts preview hello --og-image https://cdn.example.com/card.png
artifacts preview hello --og-image none
```

Either flag on its own leaves the other field alone. `none` clears a field, the same word `tag` and
`project` take. The image has to be an absolute `http://` or `https://` URL, and a description is
capped at 300 characters after whitespace collapses. `artifacts list` marks a row `preview` when
either field is set.

Setting a preview that nothing will render prints a warning to stderr:

```bash
artifacts preview hello --description "Q3 numbers, one page"
```

```text
hello description: Q3 numbers, one page
warning: The frame is off for this artifact, so it serves its file untouched and the preview tags have nowhere to go. Turn the frame on to make the preview show.
```

The value is stored either way, and `artifacts list` still marks the row. The warning says the tags
will not reach a reader until the frame is on for that artifact (`artifacts frame hello on`). An md
or pdf artifact never gets the warning, because the server renders those pages itself and puts the
tags in the head it builds. A redirect gets a different line: it answers `301` with no page, so a
preview never shows for one. Which pages carry the tags is in [formats](formats.md#link-previews).

## Preview images

The picture the dashboard shows on an artifact's card. Upload one with the same `preview` verb,
or at publish time with `--preview`:

```bash
artifacts preview hello shot.png
artifacts preview hello --clear
artifacts publish index.html --slug hello --preview shot.png
```

The file has to be a PNG, JPEG or WebP of 2 MB or less; the CLI checks the bytes before it sends
anything. An image and `--description` or `--og-image` can go in one call. When the server takes
automatic previews (`PREVIEW_CHROMIUM`, see [deploying](deploy.md#automatic-preview-images)), an
uploaded image wins over the automatic one. A render that was already queued can still store an
automatic preview right after `--clear`. See [preview images](api.md#preview-images).

## Projects

A **project** groups artifacts built for the same thing (one project per artifact, distinct from tags). Set it with `publish --project acme-redesign`, change it with `artifacts project <slug> <name>` (`none` clears it), and list a project with `artifacts list --project acme-redesign`. A project can be nested as a path, `--project "Acme/Website/Q4"` (up to 4 levels); `list --project` matches the exact path unless you add `--descendants`. The web UI groups the published list into collapsible sections per project, with a search box across project / title / slug / tags.

```bash
artifacts list --project Acme --descendants --query "launch plan" --limit 5
```

This searches Acme and projects under it, including Acme/Web and excluding Acme2.
Every word must match the title, slug, project path or tags. Exact titles, slugs and file names rank first, then words found in the title, the slug and the project.
A search returns up to 20 rows by default. Use `--limit` with a positive integer to change that
or to cap a list without a query. The last line tells you if more match.

## Viewer frame

Artifacts can render inside a slim top **frame** (sender, title, Download, Copy link and Hide toolbar). It's controlled at three levels:

- **Globally** — `artifacts config --frame-enabled true|false` (master switch) and `--frame-default true|false` (default for items with no setting). Run `artifacts config` with no flags to print the current config.

The same verb carries the five branding flags. A flag you leave out is not sent, so one run can set one field without disturbing the rest, and `none` clears a field. A logo or favicon has to be a path on the server or a `data:` image URI: remote URLs are refused, because the viewer pages only load images from their own origin and a hotlinked logo would be a third-party request from every page someone opens. Full field rules in [the API reference](api.md#branding).
- **Per item** — `artifacts frame <slug> on|off|default` (`default` clears the override so the item inherits the global default). `publish --frame on|off` sets it at creation time.

Add `?raw=1` to an artifact URL to view it without the frame (this is the URL the frame's iframe loads). If the link already has `?k=…`, add `&raw=1` instead.

## Scripts and CI

Add `--json` to `deploy`, `publish`, `update` or `delete` for one JSON object on
stdout. A successful upload returns the server result with `slug`, `url` and
`visibility`. ZIP sites include `files`. Single files include `revision`. App
builds include `type` and `app`. `disabled` or `expired` means that the upload is
stored and its link does not open. A delete returns `deleted`. Keep the result private. The URL can contain an
access token.

Errors include `error` and the HTTP `status` (`null` for local or network
failures). An error from the server also has its [`code`](api.md#errors) and, where they apply, `next_step`,
`docs_url`, `retry_after` and `currentRevision`. If the file was
stored and a later step failed, such as the notes or the preview image, the error
has `stored: true` with the `slug` and `url`. Do not upload it again as a new file.

```json
{"error":"slug \"pr-42\" not found","status":404,"code":"artifact_not_found","next_step":"Look for the file in the list. If it is not there, ask the person before you publish it again, because it may be in Trash."}
```

Exit 0 means success. Exit 3 means the server confirmed the artifact was
missing. Plain `update`, `delete` and `deploy --replace` use the same exit codes.
Other failures exit 1, including a file in Trash, a damaged record and a 404 from a
proxy or an older server that gives no code.

```sh
result=$(artifacts deploy dist --slug pr-42 --upsert --visibility private --json)
```

`--upsert` requires a slug. It replaces a ZIP site, then tries one create
only if the replacement returned 404 with `code: artifact_not_found`.
The create uses the requested visibility and other settings. Replacement
keeps the current settings. Only `--ttl` applies to both returned links.
A site in Trash returns 409 (`artifact_in_trash`). Restore it or choose
another slug. See the [pull request workflow](ci-preview.md).

## Visibility

```sh
artifacts deploy ./dist --slug gallery --project Gallery --ttl 90
artifacts deploy ./dist --slug gallery --replace
artifacts rotate gallery --ttl never
artifacts project-access Gallery shared
artifacts project-access Gallery separate
```

Create the site once. On later uploads, `--replace` sends a directory or ZIP to
`PUT /api/artifacts/:slug/zip`. Use `--slug` and optional `--ttl` and `--json` with
`--replace`. The server keeps the settings, old links and cookies. A failed
upload leaves the old files live. For gated sites, `deploy` prints just the URL
so scripts can use it as a link. Public deploys still print the file count too.

`--ttl` sets the lifetime of the returned link. Use a positive whole number of days
or `never` for the server maximum. The default is 30 days and the maximum is 365
unless the operator changes them. Only `CAP_TOKEN_MAX_TTL_DAYS=never` permits
a link with no time limit. `--expires` sets the artifact's own deadline.

Use a `full` key for `project-access`. Projects start with separate access.
In shared mode, open one member's link or enter its password to visit the rest
by their bare URLs. Only the exact project path shares access. [Revocation and
cookie scope](api.md#visibility) apply to existing projects too.

Each artifact is `private` (the **default**, viewed through a capability `?k=` link, no password), `public` (bare link is access), or `password` (a shared password you hand out). Publish/visibility/deploy print the `url` to share: a tokened capability link for `private`, the plain link for `public` and `password`. The link of a password file asks for the password, so send the password separately. Set the level at creation with `publish --visibility public` / `--visibility password --password <pw>`, or change it later with `artifacts visibility <slug> <level> [--password pw]`. `artifacts rotate <slug>` bumps the artifact's epoch, invalidating every link and unlocked browser, and prints the link to hand out now. See [visibility](api.md#visibility) for how the gate, capability link, and unlock cookie work.

For a password file, `--without-password` on `publish`, `deploy`, `update`, `rename`, `visibility` or `rotate` prints a link that opens the file without the password. Give it only to someone who may skip the password. A script that used the printed link of a password file needs this option. With `--json` the link is `url_without_password` and `url` stays plain. On `publish`, `deploy` and `rotate`, `--ttl` sets how long it works.

## Examples

```bash
artifacts publish page.html --slug hello
```

```text
https://artifacts.example.com/a/hello?k=…
```

```bash
artifacts deploy ./my-site --slug my-site
```

```text
https://artifacts.example.com/a/my-site/?k=…
```

An expired artifact returns HTTP 410. Use `never` to clear the expiry.

```bash
artifacts expire hello 2026-12-31T00:00:00Z
artifacts expire hello never

artifacts tag hello demo,report
artifacts list --tag demo

artifacts project hello acme-redesign
artifacts list --project acme-redesign

artifacts preview hello --description "Q3 numbers, one page"
artifacts preview hello --og-image none

artifacts config --frame-enabled true --frame-default true
artifacts config --brand-name Dropkiln --brand-accent '#0055ff'
artifacts config --brand-logo /a/brand-kit/logo.png
artifacts config --brand-footer none
artifacts frame hello off
artifacts frame hello default
```
