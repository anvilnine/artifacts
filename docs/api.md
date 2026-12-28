# REST API

Full HTTP reference, including zip-site deploys. ([← back to README](../README.md))

The `/api/artifacts*` and `/api/config` routes accept **either** an `Authorization: Bearer <key>` (a scoped [managed key](auth.md) or the bootstrap `ARTIFACTS_API_KEY`) **or** a valid admin session cookie plus its `X-Artifacts-Csrf` token (how the dashboard calls them; see [auth](auth.md)). `/mcp` is bearer-only. Each write route enforces a minimum scope (below). Reads under `/a/` are public unless the artifact's [visibility](#visibility) is set.

## What a server says about itself

Two addresses answer anyone, without a key, so an agent that has only your address can set itself up:

- `GET /llms.txt` is a short Markdown page: how to connect, what an agent should and should not do, and what this server accepts.
- `GET /openapi.json` is an OpenAPI 3.1 description of the routes a key can call, with the scope of each, the [error codes](#errors) and this server's limits.

Both hold the address from `BASE_URL`, the accepted formats (`ALLOWED_TYPES`) and the upload limits, and nothing else about your server. They never show a user name, password, path or query of `BASE_URL`. With a path in it they name no address at all. With `BASE_URL` unset or on localhost, a reader on another computer is told that no public address is set. They name no file, project or account, no count, storage or version, and they do not change while uploads are paused. Admin, sign-in and dashboard routes are left out. With [`CONTENT_URL`](deploy.md#a-separate-address-for-artifacts) set they answer on the dashboard's address only. Set `AGENT_DOCS=off` to turn both off.

## Routes

```
POST   /api/artifacts        {ttl?, content, type: html|jsx|tsx|md|bpmn|pdf|image|redirect, slug?, title?, description?, ogImage?, tags?, project?, expiresAt?, frame?, pdf?, visibility?, password?} → 201 {slug, url, visibility, revision}   [publish]
POST   /api/artifacts/zip    raw zip body (?ttl=&slug=&title=&description=&ogImage=&tags=&project=&expiresAt=&visibility=) → 201 {slug, url, files, visibility}   [publish]
POST   /api/artifacts/app    raw .apk/.aab/.ipa/.dmg/.pkg/.msix/.deb body (?ttl=&type=&slug=&filename=&title=&description=&ogImage=&tags=&project=&expiresAt=&visibility=&releaseNotes=) → 201 {slug, url, type, visibility, app, installCheck?}   [publish]
PUT    /api/artifacts/:slug/zip  raw zip body (?ttl=&filename=) → 200 {slug, url, files, visibility}   [publish]
PUT    /api/artifacts/:slug/app  raw build body, same query fields except slug: swaps the build, keeps the link → {slug, url, type, visibility, app, installCheck?}   [publish]
POST   /api/artifacts/app/installable, PUT /api/artifacts/:slug/app/installable  the same, but an IPA or AAB that cannot install is a 422 and stores nothing   [publish]
PUT    /api/artifacts/:slug  {content, type, expectedRevision?, title?, description?, ogImage?, tags?, project?, expiresAt?, frame?, pdf?, visibility?, password?} → {slug, url, visibility, revision, updatedAt, previousUpdatedAt}   [publish]
PATCH  /api/artifacts/:slug  {slug?, title?, disabled?, expiresAt?, description?, ogImage?, tags?, project?, frame?, pdf?, alt?, releaseNotes?, visibility?, password?, rotateToken?, undo?, ttl?} → {slug, url, visibility, updatedAt, previousUpdatedAt, note?, linksRestored?}   [publish]
POST   /api/artifacts/:slug/duplicate  {slug?, title?, visibility?, password?, and the other publish fields} → 201 {slug, url, visibility}   [publish]
GET    /api/artifacts/:slug/versions                  → {limit, versions, type, updatedAt, revision?}   [full]
PATCH  /api/artifacts/:slug/versions {limit: 1..10}   → {limit, versions}   [full]
GET    /api/artifacts/:slug/versions/:id              → {id, type, updatedAt, size, excerpt}   [full]
GET    /api/artifacts/:slug/versions/:id/compare      → {id, type, updatedAt, size, live, revision?, identical?, hunks, cut}   [full]
POST   /api/artifacts/:slug/versions/:id/restore {visibility?, expectedRevision?, updatedAt?} → {slug, type, revision?}   [full]
GET    /api/trash                         [full]
GET    /api/trash/:slug/source            original of a file in Trash; a zip site comes back as a new zip   [full]
POST   /api/artifacts/:slug/trash         [full]
POST   /api/trash/:slug/restore           optional ?trashedAt=<ISO>, or ?undo=1&trashedAt=<ISO> to take a move back   [full]
DELETE /api/trash/:slug?trashedAt=<ISO>   [full]
DELETE /api/artifacts/:slug                                                  → {deleted}   [full]
GET    /api/uploads          did an upload arrive? (?slug=, ?of=version, header X-Upload-Id) → {state: published|newer|running|absent|unknown|trash, ...}   [publish]
GET    /api/artifacts        list (?tag=, project=, descendants=1, q=, limit=) → [...]   [read]
GET    /api/artifacts/:slug/link  optional ?ttl=90, mint a fresh share link, no mutation; ?open=1 for a key that ends in 5 minutes → {url, visibility}; a password file adds url_without_password   [read]
POST   /api/artifacts/:slug/link/copied  {until} → 204   [dashboard only]
GET    /api/artifacts/:slug/qr    QR code for the canonical URL (?format=svg|png&scale=&margin=) → image   [read]
PUT    /api/artifacts/:slug/preview  raw PNG/JPEG/WebP body, max 2 MB         → {slug, preview}   [publish]
DELETE /api/artifacts/:slug/preview                                          → {slug, preview: null}   [publish]
GET    /api/artifacts/:slug/preview  the preview image                       → image   [read, full when disabled or expired]
POST   /api/artifacts/:slug/preview/refresh  take the automatic preview again → {slug, preview}   [publish]
GET    /api/projects                                                         → [{path, count, descendants, updatedAt, access?}]   [read]
POST   /api/projects         {path}                                          → 201 {path}   [publish]
POST   /api/projects/rename  {from, to}                                      → {from, to, artifacts}   [publish]
PUT    /api/projects/access  {path, access: shared|separate} → {path, access}   [full]
DELETE /api/projects?path=<path>                                             → {deleted}   [publish]
GET    /api/config                                                           → {frame: {enabled, default}, md: {font, width, size, theme}, branding: {productName, logoUrl, faviconUrl, accentColor, footerText}, baseUrl, previews: {auto}, limits: {mode, types, uploadBytes, limited, max: {text, pdf, zip, zipFiles, zipUnpacked, app, preview, wholeRequest}}}   [read]
PUT    /api/config           {frame?: {enabled?, default?}, md?: {font?, width?, size?, theme?}, branding?: {productName?, logoUrl?, faviconUrl?, accentColor?, footerText?}} → updated config   [full]
GET    /api/usage            counts, the report setting and the room used   → {report, reporting: {available, enabled, url, lastSentAt, lastError}, limits}   [full]
PUT    /api/usage            {enabled: boolean} turns the daily report on or off      → same as GET, with report null if the files cannot be counted   [admin]
GET    /a/:slug              rendered artifact, framed when active (public unless private/password)
GET    /a/:slug?k=<token>    capability-link exchange: sets the unlock cookie, 302s to a clean URL (private/password)
GET    /a/:slug?raw=1        bare artifact without the frame
GET    /api/artifacts/:slug/source  original source with read scope; a zip site comes back as a new zip of its files. `?preview=1` answers 204 with no body for an HTML source over 1.5 MiB, which the dashboard cannot draw (not with `?ticket=`)
GET    /api/export           one zip with the original of every file, and files.json   [full]
POST   /api/downloads        {what: "everything" | "file" | "trash", slug?} → {url, expiresIn: 60}, a one-time address   [dashboard session]
GET    /a/:slug/source       original uploaded source, text/plain (for a redirect, the stored target; for a pdf, the file as an attachment). `?download=1` sends any single file as an attachment
GET    /a/:slug/file.pdf     a pdf artifact's file, application/pdf (?download=1 for an attachment; a falsy value renders inline)
GET    /a/:slug/file.<ext>   a picture's file, ext png, jpg, webp or gif, with its image type (?download=1 for an attachment)
GET    /a/:slug/<Name>-<version>.<ext>  an app build's file as an attachment; also at /a/:slug/app.<ext> (?t=<install token> on private/password builds)
GET    /a/:slug/manifest.plist  an ipa's install manifest for itms-services (?t=<install token> on private/password builds)
POST   /a/:slug/unlock       {password} → sets a per-slug unlock cookie (password mode only)
```

The `[read|publish|full]` tag on each route is the minimum key scope required (`full` implies `publish` implies `read`). `[admin]` needs the admin session or the bootstrap key. Admin session + managed-key endpoints (`/api/auth/*`, `/api/keys*`) are documented in [Auth & API keys](auth.md).

Semantics:

- Every refusal has a `code`. See [Errors](#errors).
- `limits` in `GET /api/usage` is `null` unless `STORAGE_LIMIT_MB` or `MAX_LIVE_FILES` is set. Otherwise it is `{bytes, parts: {current, versions, previews, pins, trash}, files, damaged, limitBytes, limitFiles}`. The parts add up to `bytes`. `pins` holds pinned copies and the feedback on them. A file in Trash counts under `trash` with all it keeps. `damaged` counts live files with a broken record or content the server could not measure. They still take a file slot. The server uses the best size it knows for each one. It also has `largest`, the five files that take the most room, and `history` and `picture`, the live file with the most earlier versions and the largest preview (or `null`). When the server cannot count the files just now, it still answers, with `report` or `limits` set to `null`.
- A new file without a title uses its HTML title or first heading when available, then the original file name in words. Pass `filename` in the publish body or query string. Use the query string for ZIPs and app builds, and to name an upload that exceeds the body limit before the server can read it. A replacement keeps its title when you omit `title`. A title must be a string. Other values answer `400` with `invalid_request`.
- Body limits by caller: a key with `publish` scope or better, and an admin session, can send up to 10 MB of JSON, 7 MB of raw picture or PDF data, or a 50 MB ZIP. The app route uses `APP_MAX_MB`, which defaults to 200 MB. Everyone else gets 256 kB, because no route here takes a bigger body below `publish` scope. The credential routes (`/api/auth/*`, `/a/:slug/unlock`) get 16 kB whoever is calling.
- Over whichever body limit applied is a `413` whose `error` is `body too large: the limit on this request is 256 kb`, naming the limit the request actually hit rather than every limit there is. A body the JSON parser refuses is a `400` whose `error` is `invalid JSON body: expected a JSON object`, which includes a bare `null`, `"x"`, `5` or `true`: the parser is in strict mode, so only an object or an array counts as a body. A body the parser refuses before it gets that far answers its own `4xx` carrying the parser's own message, and the full set is `invalid JSON body: expected a JSON object` (400), `unsupported charset "X"` (415), `unsupported content encoding "X"` (415), `content encoding unsupported` (415), `request aborted` (400) and `request size did not match content length` (400). Each one repeats only what the request itself carried. Everything else is a `500` with `{"error":"internal server error"}` and nothing else, apart from the one `503` in the write-queue bullet below, so a 5xx still never means your request was malformed.
- Large bodies from a caller below `publish` scope are capped: 20 a minute per client IP, counting any request that carries a body and declares 256 kB or more in `Content-Length`, whatever its method or route. A chunked body declares no length and never counts; the 256 kB parser below is what bounds it. Over the budget is a `429` with `Retry-After` and `{"error":"too many large publishes, try again later"}`. The check runs above the body parser, so a refused request is never buffered. A key that may publish and an admin session never count against it, and an ordinary write is a few kB and never touches it. See [rate limiting and the edge](deploy.md#rate-limiting-and-the-edge).
- Within one server process, writes to one slug run one at a time, so a `PUT`, `PATCH`, `DELETE` or duplicate waits for the write ahead of it. One write gets 3 minutes, which clears the longest publish this server can be asked to make (a zip deploy is one handler writing every file in the archive). A storage call that has not answered by then answers `503` with `{"error":"the storage backend did not answer in time; retry"}` and `Retry-After: 5`. The server is fine and that one call is not, which is why it is worth retrying. The slug is not handed on: the stalled call is still running and cannot be cancelled, so letting the next write land underneath it meant the stalled one put its own snapshot back on top and undid a visibility flip or a token rotation with a `200` on it. It may still land later, so a retry can find the change already made.
- Everyone queued behind that write hears the same `503` at the same moment, and their writes are dropped where they stand rather than run later. Otherwise the caller in front got its answer and the callers in line got nothing at all: their writes never started, so their clocks never ran, and nothing else here closes an idle socket. A failure that is not a storage timeout (a `404` on a missing slug, a `409` on a taken one) belongs to the caller that made it and does not travel down the queue.
- A `PUT` keeps the stored `type` when the body leaves it out, like every other optional field (`title`, `tags`, `project`, `description`, `ogImage`, `frame`, `visibility`, `pdf`). Send `type` only to convert the artifact, which deletes the files the old type owned, the source you uploaded among them. A pdf answers `400` without one (below), and a zip site refuses an inline `PUT` at all. `PATCH` never touches the body or the type.
- In JSON, `type: "pdf"` takes the file base64-encoded in `content` (a `data:application/pdf;base64,` prefix and wrapped lines are both fine). Max 7 MB measured on the decoded bytes. Two checks on the decoded body, both a `400`: it has to start with `%PDF-`, and it has to carry `%%EOF` in its last 1 KB, which is what a truncated upload fails. Nothing beyond those two is parsed. `GET /a/:slug` is a viewer page around the browser's own PDF viewer, `GET /a/:slug/file.pdf` is the file, and `?download=1` on it sends the same bytes as an attachment. Full behavior in [PDF](formats.md#pdf).
- `PUT` on a pdf must name `type`. Where any other artifact converts, a pdf would lose bytes the caller cannot rebuild from anything it holds, so it is a `400` instead. Pass `type: "pdf"` to send new bytes, or another type to convert the artifact and drop the file.
- PDF viewer controls: the `pdf` field takes `{mode, download}`. `mode` is `standard` (the default), `presentation` or `minimal`; `download` is a boolean, `true` by default. A patch naming one key keeps the other, `{"pdf": null}` restores both defaults, and an unknown key or value is a `400`. So is `pdf` on an artifact that is not a pdf, on any route that takes it. A `PUT` that omits `pdf` keeps the stored settings, the way it keeps `tags` and `project`; `{"pdf": null}` on a `PUT` resets them too. `POST /api/artifacts/:slug/duplicate` inherits the source's settings and takes a `pdf` override in the body, validated the same way. An artifact left on both defaults stores nothing and shows no `pdf` field in the list. `download: false` is viewer-level only: `/a/:slug/file.pdf` still answers with the bytes. See [What "disable download" actually does](formats.md#what-disable-download-actually-does).
- In JSON, `type: "image"` takes a PNG, JPEG, WebP or GIF base64-encoded in `content`, up to 7 MB. The bytes decide the kind, and the answer to the list holds it as `image: {kind, width, height, bytes}`. Where a photo was taken is removed, and then the answer carries `note`. A `PUT` on a picture must name `type`. `PATCH {"alt": "..."}` says what it shows. Full behavior in [Pictures](formats.md#pictures).
- App builds (`apk`, `aab`, `ipa` and [desktop packages](formats.md#desktop-packages)) go up as the raw file on `POST /api/artifacts/app`, with the other fields in the query string the way the zip endpoint takes them. Any `Content-Type` is accepted, because the server decides the type from what is inside the archive. `type` in the query is optional; a file that turns out to be a different kind of build is a `400` naming both, and so is a file that is not a build at all. For desktop packages, pass `filename=Tool-1.0.dmg` to use `Tool-1.0` as the title. The slug is the fallback. An explicit `title` takes precedence. The `app` field returns the size in bytes. For mobile builds, the title defaults to the app's name and `app` holds `name`, `id`, `version`, `build` and `size`, and `GET /api/artifacts` carries the full record read from the build (for an IPA, the provisioning profile's kind, team, expiry and device count, never the device ids). `type: "apk"` and the others on `POST /api/artifacts` are a `400` pointing at this endpoint. Full behavior, the install page and its tokens in [App builds](formats.md#app-builds-apk-aab-ipa).
- `PUT /api/artifacts/:slug/app` swaps the build under an existing app artifact and keeps its slug, link, visibility, tags, project and title. Only the [automatic title](formats.md#desktop-packages) of a desktop package changes: it follows the `filename` you send with each build. Send `title` to set a custom title. Send `createdAt` from the artifact you mean to update, and the answer is a `409` if a different file has the address now. It is a `404` on a missing slug and a `400` on a slug that holds anything other than an app build. A JSON `PUT` on an app artifact must name `type`, for the same reason a pdf must: the build cannot be rebuilt from the request. Naming another type converts the artifact and deletes the build.
- Release notes: `releaseNotes` is plain text of at most 4,000 characters, on app builds only. Send it in the query string with the build, or in a `PATCH` body, which suits long notes better. `null` or an empty string clears it. A new build without notes drops the old ones. The list returns them as `app.releaseNotes`, and each earlier build in `/versions` keeps its own.
- Install check: `POST /api/artifacts/app/installable` and `PUT /api/artifacts/:slug/app/installable` take the same body, query fields and password header as the app routes. They refuse an IPA or AAB that the server knows cannot install from its page. The answer is a `422` with the `code` `build_not_installable`, and nothing is stored. A conversion that fails or times out counts too. A `429` means another bundle is being converted: nothing changed, so retry. An accepted upload returns `installCheck`: `no_known_blocker` for an IPA or AAB, or `not_checked` for an APK or desktop package. Neither value says that a phone will accept the build. An older server answers `404` without a `code` and stores nothing, also during a rolling update. See [what it checks](formats.md#refuse-a-build-that-cannot-install).
- Install tokens: on a `private` or `password` build, the install page's file links carry `?t=<token>`, because iOS's install process and Android download managers fetch them without the unlock cookie. A token opens the build file and `manifest.plist` of its own slug and nothing else, lasts 6 hours, and dies on `rotateToken`.
- `type: "bpmn"` takes BPMN 2.0 XML in `content` and serves a diagram viewer. The XML is checked on the way in: a file that does not parse, uses an unknown element, repeats an id, references an id that does not exist, or carries a `<!DOCTYPE>` is a `400` naming the problem. A file with no diagram layout gets one, and the laid-out file is what is stored and what `/source` returns. Details in [BPMN process maps](formats.md#bpmn-process-maps).
- `type: "redirect"` publishes a short link instead of a page: `content` is the target, and `GET /a/:slug` answers `301` with `Location: <target>`, `Cache-Control: no-store` and `Referrer-Policy: no-referrer`. The target must be an absolute `http://` or `https://` URL, cannot carry a username or password, and cannot point back at the slug being published; anything else is a `400`. What gets stored is the normalized URL, capped at 2048 characters, in `meta.target` (which the 301 follows) and in the artifact body. Redirects are never framed and ignore `?raw=1`, and `GET /a/:slug/source` returns the stored target as `text/plain`. Full behavior, including what an open redirector costs you, in [Redirects](formats.md#redirects).
- For single files, `PUT` without `title` keeps the title already stored, the way it keeps `tags` and `project`. Send `"title": ""` to clear it back to the slug.
- A write that stores a redirect answers with `target`, the normalized URL it stored, which is not always the string that was sent.
- QR codes: `GET /api/artifacts/:slug/qr` returns an image of the artifact's canonical URL (`<base>/a/<slug>`, with the trailing slash for a zip site). `format` is `svg` (default) or `png`, `scale` is 1 to 16 pixels per module (default 8) and `margin` is 0 to 8 modules of quiet zone (default 4). Both take digits only: anything else, including a value out of range, is a `400` rather than a silent fallback. Rendering a PNG is the only synchronous CPU on a `read` route, which is what the scale ceiling is for. The code always carries the permanent link, never a capability link: a `?k=` token expires and can be revoked, and a printed code cannot be reissued. A scan of a password artifact lands on the unlock page; a private artifact answers `404` on its bare link, so make it public or password-protected before printing the code. A disabled or expired artifact still has a QR, the same way it still has a share link. Encoding is byte mode at error-correction level M, up to 666 bytes, generated in-process with no external service.
- Link previews: `description` and `ogImage` are what a chat app shows when someone pastes the link. `description` is one line, max 300 characters, with runs of whitespace collapsed to single spaces. `ogImage` must be an absolute `http://` or `https://` URL and cannot carry a username or password, capped at 2048 characters on the normalized URL; another artifact's URL works, a relative path does not, because the chat app fetches the image from its own base. Anything else is a `400`, not a silent drop. `PUT` keeps both when they are omitted, the way it keeps `tags` and `project`; `PATCH` with `""` clears one. Both ride `GET /api/artifacts`. The tags render in the viewer frame, in a markdown page and in the pdf viewer page, so an html, jsx, tsx or zip artifact carries them only while it is framed, and a redirect stores them and renders nothing. Both keep storing and both keep listing either way, so the dashboard dialogs and the CLI say when a preview will not show rather than letting it look set. Full rules in [Link previews](formats.md#link-previews).
- To avoid overwriting a later change, append `?updatedAt=<ISO>` to `PATCH /api/artifacts/:slug`, `DELETE /api/artifacts/:slug` or `POST /api/artifacts/:slug/trash`. Use the exact `updatedAt` from `GET /api/artifacts` or the last successful PATCH. Add `&createdAt=` from the same row to also refuse a different file that took over the address. The server checks both just before writing. A mismatch returns `409` and leaves the file alone. Omit the parameter to skip the check. Preview renders and project renames leave `updatedAt` alone.
- `POST` with an existing slug → `409` (use `PUT` to update).
- A `404` from `PUT` or `DELETE` on `/api/artifacts/:slug` and from its `/app` and `/zip` routes has the `code` `artifact_not_found` only if the address is free. `artifact_in_trash` and `record_damaged` mean that something is still stored there. A record that cannot be read answers `409` to a create or delete, so nothing overwrites it. So does a replace if the record names another file. `rename_unfinished` (`409`) means that a rename stopped halfway. The server settles it at its next start or within the hour, so try again later. The answer to an upload has `disabled` or `expired` set to `true` if its link does not open.
- Disabled artifacts return `404`; expired ones (`expiresAt` in the past, or holding a value that cannot be read as a date at all) return `410`. Both keep their content: re-enable or clear/extend the expiry to serve again.
- What those two statuses look like depends on who asked. A request whose `Accept` header names `text/html`, which is what a browser sends for a navigation, gets the branded page built from `shells/not-found.html`: "This link does not work" for a 404, or "This link has ended" for a 410. The page shows no status number. Anything else (curl, `fetch()`, an `<img>`, a range read) keeps the one-line `not found` / `artifact expired` body, so an asset request never gets an HTML page in place of the asset. `GET /a/:slug` itself always answers with the card, the way it always has for a miss. A browser that once opened a private link, and asks again without its key, gets "This private link needs its key" instead. The server reads that from a cookie on the visitor's own browser, so the answer is the same whether the file is there, turned off or gone. The JSON API routes are unaffected and keep their `{error}` bodies. A private or pinned link whose key is right and whose date has passed (the link's own or the file's) gets the `410` too. A wrong key, a changed link, a revoked pin, and a file that is turned off, in Trash or deleted keep the `404`.
- Tags: an array of strings, or one comma-separated string (the only form the zip endpoint's `?tags=` accepts). Each tag must match `[a-z0-9][a-z0-9-]{0,31}`; max 10 per artifact. Input is lowercased and deduplicated. `PATCH` replaces the whole list; an empty list clears it. `PUT` without `tags` keeps the existing ones. Artifacts published before tags existed list as `"tags": []`. In the web UI, tags render as chips — click one to filter the list.
- Search with `GET /api/artifacts?project=Acme&descendants=1&q=launch+plan&limit=10`. Every word must occur in the title, slug, project path or tags. Search ignores case and normalizes Unicode to NFC. It skips file contents, redirect targets and access settings. An exact title, slug or file name comes first. Then files with more of the words at the start of a word in the title, then in the slug, then in the project or tags, then words found only inside another word. A title or slug that begins with the query wins the next tie, and the latest update the last one. Without `q`, rows stay in update order, newest first.
- `limit` takes a positive integer. The server filters and ranks before applying it. With `q` or `limit`, `X-More-Matches` says `true` if more rows match and `false` if not. An older server sends no such header and ignores both. The body stays a JSON array. Omit `limit` for all matches.
- Project: one grouping label per artifact, distinct from tags, which can be a nested path such as `Acme/Website/Q4`. Each segment takes Unicode letters/digits, spaces, apostrophes and `-` `_` `.` `,` `&` `+` `(` `)`, starts with a letter or digit, and is at most 64 chars; segments are joined by `/`, at most 4 deep and 200 chars in all. Whitespace around each `/` is trimmed and internal whitespace collapsed, so `Acme / Website` is stored as `Acme/Website`. Paths are stored in Unicode NFC, so `Café` typed with a precomposed `é` and with `e` plus a combining accent is one project, and the `?project=` filter normalizes the same way. More than 4 combining marks on one character is a `400`. An empty segment (`Acme//Q4`, a leading or trailing `/`) is a `400`. A value with no `/` is a top-level project, exactly as before nesting existed. Matching is **exact and case-sensitive**: `Acme` and `acme` are different projects. `PATCH` sets it; an empty string clears it. `PUT` without `project` keeps the existing one. `GET /api/artifacts?project=<path>` returns only the artifacts at exactly that path (an empty `?project=` is ignored, not a filter for "no project"); add `&descendants=1` to get everything at that path or under it (`Acme` and `Acme/...`, never a sibling such as `Acme2`). Duplicate, the zip and app routes, the CLI's `--project` and the MCP tools take the same paths.
- Projects as folders: `GET /api/projects` lists every project as `{path, count, descendants, updatedAt}`, sorted so a parent comes straight before its children. The list is every path an artifact uses, every path created with `POST /api/projects`, and every ancestor of either, so `Acme/Website` alone also lists `Acme`. `count` is the artifacts at exactly that path, `descendants` those at it or under it, and `updatedAt` the newest artifact `updatedAt` at it or under it (`null` for an empty folder). A [shared project](#visibility) also has `access: "shared"`.
  - `POST /api/projects {path}` creates an empty project (and its ancestors), so a folder can exist before anything is in it. `409` if the path is already listed.
  - `POST /api/projects/rename {from, to}` moves a project and everything under it: every artifact whose project is `from` or under it gets the prefix rewritten, and so does every created path. It answers with how many artifacts moved. Moving a project into itself or one of its own sub-projects is a `400`, so is a move that would make a path deeper than 4 levels or longer than 200 chars, or leave a moved path at or under `from`, and an unknown `from` a `404`. A `to` that already exists is a `409` unless the body says `"merge": true`, which moves everything into it. That is also how to finish a rename that stopped part way: a storage error mid-move leaves both paths in use, and running the same rename again with `merge` moves the rest. Each artifact is rewritten inside its own write chain, like a `PATCH`, but its `updatedAt` is left alone: the content did not change, and a folder rename should not reshuffle a list sorted by date. A publish is not held off while a rename runs, so the rename re-lists and moves again until a pass finds nothing left under `from` (up to five passes); if artifacts are still arriving after that, it answers `409` saying how many, and a second rename with `merge` finishes the job.
  - `DELETE /api/projects?path=<path>` removes an empty project and every created path under it. A `409` names how many artifacts are still at or under it; move or delete those first.
  - Created paths live in one reserved key next to `config.json` (`DATA_DIR/artifacts/projects.json` on the local backend). Nothing is written until the first project is created, and a hand-edited entry this build refuses is skipped.
  - Known limit: project writes are ordered within one process only. Two replicas creating, deleting or renaming projects at the same moment each read, change and write `projects.json`, and the last write wins, so an empty folder one of them created can disappear. Artifacts are not affected (their `project` lives on each artifact). `config.json` behaves the same way.

## Uploading a picture or PDF as bytes

Use `POST /api/artifacts` to publish or `PUT /api/artifacts/:slug` to replace a file. Send the
file as the request body with `Content-Type: application/octet-stream`. You can also use
its exact media type, such as `image/png` or `application/pdf`.

```bash
curl "https://artifacts.example.com/api/artifacts?type=image&slug=poster&visibility=password" \
  -H "Authorization: Bearer $ARTIFACTS_API_KEY" \
  -H "Content-Type: application/octet-stream" \
  -H "X-Artifact-Password: sample%20password" \
  --data-binary @poster.png
```

Set `type=image` for a picture or `type=pdf` for a PDF. Put the other fields from the JSON
request in the query string, except for `content` and `password`. Separate `tags` with commas.
Send `frame=true` or `frame=false`, and URL-encode JSON text for `pdf`. On a replacement,
`expectedRevision=null` matches a missing source, and an empty `expiresAt` clears the expiry.

### Passwords on binary uploads

Send the password in `X-Artifact-Password` after encoding it with `encodeURIComponent`.
ZIP and app uploads, including the `/installable` routes, still accept `password` in the
query string for older clients. Sending both gives `400` with `invalid_request`. For a
picture or PDF sent as bytes, a password in the query string always gives `400`.

Read `GET /api/artifacts` to check what a server accepts.

- `X-Takes-Bytes: image, pdf` lists the types the server accepts as bytes. Use JSON with base64
  for an allowed type missing from the header, or when an older server omits the header.
- `X-Password-Header: X-Artifact-Password` advertises password headers on ZIP and app uploads.
  Use the query string for passwords on those routes only if the server omits this header.

## Sending an upload again

A connection can drop after the server stored your upload and before you got the answer. To send it
again without making a second file or a second version, give each upload an id and repeat it on every
try:

```
X-Upload-Id: 9f1c2b7e4a5d4c0f8e3a6b1d2c4f5a90
```

The id is 32 to 64 letters, digits, dashes or underscores. Use a random one, one for each upload. It
works on a new file (`POST /api/artifacts`, `/api/artifacts/zip`, `/api/artifacts/app` and
`/app/installable`) and on a new version (`PUT` on the same routes under a `slug`).

- The second try answers as the first did, with `201` for a new file and `200` for a new version, and
  writes nothing, also when the server is full. It needs the same id, the same `slug` or none, and the
  same key.
- A second try of a new version does this also when its `expectedRevision` is old by then.
- If something newer is live by then, the answer has `newer: true` and the link, and nothing about the
  content. The newer content stays.
- The id of a new file never answers for a new version, and the other way round.
- Without a `slug` the server makes the address of a new file from the id, so both tries meet there.
- While the first try is still running, the second one waits, or gets `409` `upload_running`.
- If the file is in Trash by then, the answer is `409` `artifact_in_trash`.

`GET /api/uploads` with the same header asks without sending the file. For a new file add `?slug=` if
you named one. For a new version add `?of=version&slug=`. The answer has a `state`:

| `state` | What it says |
| --- | --- |
| `published` | What this upload sent is what the file holds. The fields of the first answer come with it. |
| `newer` | It arrived, and something newer is live now. |
| `running` | It is still being stored. |
| `absent` | No file of this key holds it. |
| `unknown` | The server cannot tell. This happens to a version after more than ten later ones with an id, or after a server stopped while it wrote one. |
| `trash` | It arrived, and the file is in Trash now. |

Ask this first when you do not know what happened. It also finds a file that was renamed since, and it
works while uploads are paused. A second try of a new file finds a renamed one only when its old
address is taken again.

An older server ignores the header: it stores a second file or a second version.

## Errors

A refusal is JSON with the HTTP status. MCP tools return the same fields in `structuredContent`, with the
`status` beside them, and the CLI prints them.

```json
{
  "error": "slug \"launch\" already exists",
  "code": "name_taken",
  "next_step": "If this is the one you meant, update it. Otherwise ask for or choose another name."
}
```

- `error` says what went wrong. The text can change, so do not match on it.
- `code` is a fixed name from the table below.
- `next_step` is one sentence for an agent: what to do now, or when to stop and ask. Left out when `error` says enough.
- `docs_url` links the guide for this refusal, when there is one.
- `retry_after` is the number of seconds in the `Retry-After` header.
- `currentRevision` comes with `content_changed`.

Pages under `/a/` answer visitors with a page or a line of text, and give the same answer for a file that is
missing, turned off or locked. `POST /api/feedback` sends `error` without a `code` when the feedback service refuses.

| `code` | Status | Meaning |
|---|---|---|
| `invalid_request` | 400, 415 | A field, the body or its encoding is wrong. `error` names it. |
| `wrong_type` | 400 | This type of file cannot be read, changed or pinned this way. |
| `password_required` | 400 | Password access needs a `password`. |
| `link_is_public` | 400 | A public file has no secret link to replace. |
| `key_missing` | 401 | The request has no key and no usable dashboard session. |
| `key_invalid` | 401 | The server does not know this key. It was mistyped or revoked. |
| `key_ended` | 401 | The key was right, but it has expired or was turned off. Only somebody who holds the whole key sees this. |
| `admin_required` | 401 | The key works, but only the signed-in admin or the bootstrap key may do this. |
| `sign_in_required` | 401 | Only the signed-in dashboard may do this. |
| `wrong_password` | 401 | The password or user name is wrong. A shared file that does not exist gets the same answer. |
| `link_ended` | 401 | A one-time download or sign-in link has expired or was used. |
| `scope_missing` | 403 | The key works, but not for this. `error` names the scope. |
| `not_allowed` | 403 | This server does not allow it. The text says why. |
| `uploads_paused` | 403 | This server takes no uploads now. |
| `type_not_accepted` | 403 | This server does not take this type. The text names the types it takes. |
| `wrong_origin` | 403 | A page on another address sent the request. |
| `reload_needed` | 403 | An answer came without the token of the open pin page. Reloading the page gives a new one. |
| `artifact_not_found` | 404 | No file has this address. After `PUT`, `PATCH`, `DELETE`, a copy, or a call on pins, feedback or versions, the address is also free. Other routes give the same code for a file in Trash. |
| `not_found` | 404 | A version, pin, key, project or preview does not exist, or the file is not in Trash. |
| `route_not_found` | 404 | The API has no such path or method. |
| `name_taken` | 409 | Another file, or one in Trash, has this address. Also a project path that exists. This is the only `409` that another name solves. |
| `upload_running` | 409 | The same upload is still being stored. Send it again with the same `X-Upload-Id`, not under another name. |
| `changed_elsewhere` | 409 | The record changed since you read it: `updatedAt`, `createdAt` or `trashedAt` does not match. Also a file that changed while its preview was drawn. |
| `content_changed` | 409 | The content changed since you read it. The answer has `currentRevision`. |
| `access_changed` | 409 | Somebody changed who can open the file after you picked the version to restore. |
| `artifact_disabled` | 404, 409 | The file is turned off. |
| `artifact_expired` | 409, 410 | The file has expired. |
| `artifact_in_trash` | 404, 409 | The file is in Trash and keeps its address. |
| `record_damaged` | 404, 409 | Something is stored at the address, but its record cannot be read or names another file. |
| `rename_unfinished` | 409 | A rename of this file is under way or stopped halfway. Try again in five minutes. |
| `source_missing` | 404, 409 | The record is there, but the stored content cannot be read. |
| `storage_blocked` | 409 | The address leads outside the storage folder, usually through a symlink. |
| `expiry_passed` | 409 | The expiry of a pin passed while it was being saved. |
| `pin_limit` | 409 | The file has 10 pins, or its pins would take more than 32 MiB. |
| `preview_blocked` | 409 | Automatic previews are off, or an uploaded picture is in the way. |
| `project_not_empty` | 409 | The project still has files. |
| `setup_closed` | 409 | The server already has an admin account or keys. |
| `setup_needed` | 409 | The server has no admin account yet. |
| `usage_unavailable` | 409 | The server could not count every stored file, so it took nothing. Try again when its storage answers. |
| `no_room_files` | 409 | The server holds as many files as it may. Move one to Trash. |
| `feedback_unavailable` | 409 | The answer was not saved. Try again in a minute. |
| `no_room_feedback` | 409 | A pin or the file cannot hold more answers. |
| `too_large` | 413 | The body or the file is over a limit. |
| `no_room_storage` | 413 | The upload does not fit in the storage limit. |
| `build_not_installable` | 422 | The upload asked for a build that can install, and this one cannot. |
| `react_compiler_limit` | 422 | The React page exceeded the server's compiler limits. Publish the built site as a zip. |
| `conversion_failed` | 422 | An Android App Bundle could not be turned into an APK. |
| `too_many_requests` | 429 | Too many calls or failed passwords, or the server is busy. |
| `export_running` | 429 | A download of everything is already running. |
| `server_error` | 500 | The server failed. Its log has the reason. |
| `preview_failed` | 502 | The browser on the server could not draw the preview. |
| `storage_timeout` | 503 | The storage did not answer in time. The change may still have been saved. |
| `storage_refused` | 507 | The storage is full, or the server may not write to it. The change was not finished. The log has the reason. |

These come only from [`artifacts connect`](auth.md#connect-a-terminal), its page and its routes under `/api/auth/connect`. The page for [MCP clients](auth.md#sign-in-for-mcp-clients) uses `unavailable` and `review_expired` too:

| `code` | Status | Meaning |
|---|---|---|
| `wrong_address` | 403 | The request did not use the address in `BASE_URL`. |
| `https_required` | 403 | `BASE_URL` is plain http and not localhost. |
| `browser_refused` | 403 | A browser called a route that is only for the command. |
| `not_connected` | 403 | The key works, but `artifacts connect` did not make it. |
| `unavailable` | 403 | The server takes no uploads now, so it takes no new connection. |
| `code_not_found` | 404 | No waiting request has this code. |
| `review_expired` | 409 | The review ended, or somebody else decided first. |
| `rate_limited` | 429 | Too many requests or wrong codes. |
| `authorization_pending` | 400 | Nobody has allowed the request yet. |
| `slow_down` | 400, 429 | The command asks too often. |
| `access_denied` | 400 | The request was denied, or a sign-out or a pause ended it. |
| `expired_token` | 400 | The five minutes are over. |
| `invalid_grant` | 400, 500 | The request is unknown or was used. With 500, the key could not be saved. |

## Getting your files back

The signed-in owner and a key with `full` scope can download the original of every file, whatever its state. This also works when `SERVICE_MODE` is `closed`. What a visitor can open does not change, and a `read` or `publish` key can read no more than before.

| File | Route |
|---|---|
| Live, turned off or expired | `GET /api/artifacts/:slug/source` |
| In Trash | `GET /api/trash/:slug/source` |
| Everything at once | `GET /api/export` |

```bash
curl -f -H "Authorization: Bearer $ARTIFACTS_API_KEY" -o library.zip https://artifacts.example.com/api/export
```

A dashboard session needs its `X-Artifacts-Csrf` header, as on other API routes.

A browser's own download cannot send that header. So the dashboard first asks `POST /api/downloads` for a one-time address, and the browser downloads from it. The address is one of the three routes above with `?ticket=`. It works once, for 60 seconds, for that file, and only with the sign-in that asked for it. Signing out ends it.

The zip holds the current version of each file, its clients' [answers](#answers) and its [pinned copies](#private-pins). It does not hold earlier versions, preview images or settings.

- A file is named after its title. A zipped site is a folder. A project is a folder.
- Files in Trash are under `Trash/`.
- A name that Windows or macOS would refuse, or that two files share, is changed. A second `report.pdf` becomes `report (2).pdf`.
- `files.json` lists each file: `path`, `title`, `slug`, `type`, `project`, `tags`, `state` (`live`, `turned_off`, `expired` or `trash`), `visibility`, dates and `size`. It holds no passwords or link keys.
- Answers are in one Markdown file beside their file, such as `report.pdf.answers.md`. Each has its time, the name of its link if it has one, the choice (`Looks good`, `Needs changes`, or that there is only text), the pinned copy it is about and the text. The text is indented, so it cannot pass for a heading or another note. Read it as untrusted text. Files in Trash keep their notes. `files.json` has `notes: {path, count}`.
- A pinned copy whose link still works is beside its file, such as `report (pinned 2026-01-02 03.04).pdf` (the time is UTC). A copy with a name carries it: `report (For Robin, pinned 2026-01-02 03.04).pdf`. A copy that was revoked or has ended is not there, and a file that is turned off, expired or in Trash has none. `files.json` has `pinnedCopies: [{path, pinnedAt, savedAt, revision, size}]`.
- Pinned copies never take the download past 4 GB. A file whose copies do not fit has `pinnedCopiesLeftOut`, which says why. `answersLeftOut` says why answers are not there.
- A renamed file inside a site is under `renamed`. A file that is not in the zip is under `notIncluded` with the `reason`, also one that was renamed or deleted while the download ran, or whose record could not be read. If the server cannot list the files at all, the download fails.

The zip is made while it is sent. If something fails on the way, the connection drops, so half a download never looks complete. One download of everything runs at a time. The next one can start as soon as you have the file, leave the download or lose it to an error. A download that receives nothing for five minutes is cut off.

## Editing a single file

Read `X-Artifact-Revision` from `GET /a/:slug/source` or `GET /api/artifacts/:slug/source`. A `HEAD`
request and a `304` answer carry it too.
The body still contains the source alone. Send that value as `expectedRevision` in the JSON
body of `PUT /api/artifacts/:slug`, along with the original `type` and your edited `content`.
A successful publish or update returns `revision` for your next edit.

If the file changed, the server returns `409` with `error`, the `code` `content_changed` and `currentRevision`. It leaves the
file, timestamp, history and preview alone. Read the source again and reapply your edit.
Omitting `expectedRevision` allows an unconditional write.

The revision covers the type and stored bytes, including any layout added to BPMN, the
normalized redirect target or the decoded PDF. Restoring identical bytes and type returns
the same revision. Changes to tags, title, project, access, expiry or the link leave it valid.
To guard a change to the whole record, tag edits included, add `?updatedAt=` with the value you last read
to `PATCH`, `DELETE` or the Trash route. The server answers `409` if the record changed since. The dashboard
sends neither check, so its last save wins.

`GET /api/artifacts/:slug/versions` includes the live file's `type`, `updatedAt` and `revision`. Pass that
revision as `expectedRevision` when restoring a version to guard the file you replace. A `null` revision
means the stored source is missing. Sending `null` back repairs the file only while it is still missing. ZIP sites and
app builds have no revision. Their raw upload routes reject `?expectedRevision=` with `400`.

### Comparing a version

`GET /api/artifacts/:slug/versions/:id/compare` shows what restoring that version would change in
the live file. It writes nothing. Send the returned `revision` as `expectedRevision` when you
restore, and the server answers `409` if the live file changed after the comparison. Comparing and
previewing work for turned off and ended files too: they are still the owner's.

`hunks` is a list of `{line, lines}`. `line` is the line number in the live file. Each entry in
`lines` starts with `-` (restoring removes it), `+` (restoring adds it) or a space (unchanged).
A long line is shortened to the part that differs, with `…` at the cut. `␍` marks a carriage return.

`cut` is `true` when a limit left changes out. After the shared start and end of the two files, the
comparison reads up to 1 MiB and 20,000 lines from each side and follows up to 1,000 changed lines.
It returns up to 400 lines, and up to about 400 characters of each.

`hunks` is `null` when the type changes and for PDFs, pictures and app builds. `type` and `size` describe the
version, and `live` holds the same two fields for the live file. `identical` is present when both
have the same type and are not app builds. A live app build has no `revision`. Send the returned
`live.updatedAt` as `updatedAt` with the restore instead, and a build uploaded since gives `409`.

One server process checks the revision inside its write queue. Two processes sharing
storage can still accept competing edits. Route writes through one process for this check.

## Trash and turning off

Moving a file to Trash, or turning it off, closes every address of it at once. Nothing opens it: not
the link, not a pinned copy, not a browser that opened it before, not an app build's files.

Both can be taken back within ten minutes, everything included:

- **Trash.** `POST /api/trash/:slug/restore?undo=1&trashedAt=<ISO>` with the `trashedAt` of the move
  brings back the file, the private links that were sent, the browsers that had opened them and the
  pinned copies. `linksRestored` in the answer says whether it did.
- **Off.** Turning the file on again within ten minutes brings its pinned copies back.

A restore without `undo=1`, or one after ten minutes, keeps private links dead and ends the pinned
copies for good. Ask for a new link with `GET /api/artifacts/:slug/link`. A new link, a new address or
a file expiry also ends what was held, straight away.

The answers of these routes say what can still come back:

| Call | Fields |
|---|---|
| Move to Trash, `GET /api/trash` | `visibility`, and while an Undo is open `undoUntil` and `pinsHeld` |
| Restore | `visibility`, `linksRestored`, `pinsRestored` |
| `PATCH` with `disabled: true` | `pinsHeld` and `undoUntil`, when there were pinned copies |
| `PATCH` with `disabled: false` | `pinsRestored`, when copies came back |

A server older than this reads the same record and keeps everything closed. If it writes the file
in between, what was held is dropped.

## Private pins

The dashboard calls a pin that takes answers a **review link**. The API and MCP tools call it a pin with `feedback: true`.

Press **Copy review link** on a file in the dashboard, use the routes below or the `pin_artifact`
[MCP tool](mcp.md). The signed link opens a pinned copy that says which day's version it is and until
when it is open.

For HTML pins, the server can send the inner page with gzip when it is at least 1 KiB.
The frame around it, including the answer form, stays uncompressed.

A pinned HTML, JSX, TSX or Markdown copy runs apart from the page around it, in a sandbox. It cannot
reach the server with the reader's cookie, and its `localStorage` and `sessionStorage` last until the page is
closed. It cannot go full screen or move the window it is in. Links that open a new tab still work.
Even for a public or password file, possession of this link alone grants access to that copy.
It identifies no person. The address after the redirect only works in an unlocked browser or an admin session.

```
POST   /api/artifacts/:slug/pins      {expectedRevision, versionId?, expiresAt?, feedback?, name?} → 201   [publish, full for versionId]
GET    /api/artifacts/:slug/pins      → {pins, ended, defaultExpiry, latestExpiry, suggestedName}  [full]
PATCH  /api/artifacts/:slug/pins/:id  {expiresAt?, feedback?, name?} → same link, changed settings [full]
DELETE /api/artifacts/:slug/pins/:id  → {revoked}                                         [full]
```

Send the live `expectedRevision` from the source read, even when selecting an earlier `versionId`
from the version list. A save in between returns `409` with `currentRevision`. A missing version
returns `404`. The create and edit responses include `id`, `type`, `revision`, `size` in bytes,
`savedAt` for the draft it holds, `createdAt`, `expiresAt`, `feedback`, `url` and `name` when it has one. Listing returns
active pins with their signed URLs. `ended` holds the links whose date passed in the last 30 days, each
with `id`, `end`, `createdAt`, `name` when it had one and `feedback` when it took answers, and no URL.
Pin changes leave the file's `updatedAt` and content revision alone.

`name` is up to 40 characters for the owner to tell links apart, such as who it is for. The reader
never sees it. An empty string removes it. `latestExpiry` is the latest end this server allows, or
`null` for none.
A browser that opened a pin keeps access for seven days after its last visit, or until the pin ends.

- HTML, JSX, TSX, Markdown, BPMN, PDF and pictures only. ZIP sites, builds and redirects return `400`.
- Download in the toolbar of a pinned PDF or picture saves the pinned copy. The other types have no Download there.
- The page shows the title the file had when you made the pin, also on an earlier version. Versions do not keep their own title.
- Use a future ISO timestamp. Creation defaults to seven days or `CAP_TOKEN_MAX_TTL_DAYS` if shorter.
  An empty, past or over-limit date returns `400`. A pin always expires, even when the server allows permanent live links.
- A server at its [storage limit](deploy.md#limits) answers `413`, and one with uploads paused answers `403`.
- Each file can hold 10 active pins and 32 MiB of pinned source in total, counting each copy.
  Going over either limit returns `409`. Revoked and expired pins free their quota.
- Saves, visibility changes and history limits leave pins alone. A duplicate starts with none.
  Rename, link rotation, file expiry and deletion end all pins permanently, and extending an expiry
  that passed cannot bring them back. Turning the file off or moving it to Trash ends them too, unless
  it is [taken back within ten minutes](#trash-and-turning-off).
- A version from before pins ignores them. If you go back to one and rotate a file, or turn it off and on,
  or trash and restore it there, its pins open again after you upgrade. Revoke them again then.
- The page checks access when the reader comes back to it, when the link ends, and once a minute while somebody uses it. After five minutes without use it stops asking, so that a server can rest. A refusal removes the copy from the tab.
  Background tabs can delay checks. The server cannot recall downloads, screenshots or offline copies.
- The server stores each copy under `versions/pins/`. It clears expired and unfinished writes on startup,
  hourly and before creating another pin. The CLI sweep leaves these objects alone. Git history retains old bytes.

### Answers

A pin can take answers: a few words, a choice ("Looks good" or "Needs changes") or both. It is off
by default in the API. Send `feedback: true` or `false` when you create the pin or change it. Anyone who opens the pin link then sees **Give your answer**. It opens a sheet beside the copy, or under it on a phone.
Ordinary links and other pins stay read-only.

```
GET    /api/artifacts/:slug/feedback              → {notice, responses}   [publish]
POST   /api/artifacts/:slug/feedback/seen  {read?, cheered?} → {unread, yes, fresh}   [dashboard only]
DELETE /api/artifacts/:slug/feedback  {ids: [..]} → {deleted}             [full]
```

Each response has `id`, `pinId`, the pin's `revision`, `savedAt` and `pinnedAt`, its own `createdAt`, and
`decision` (`looks-good` or `needs-changes`), `note` or both, and `pinName` when the link has a name. It may
also have a `name`: what the sender typed in **Your name**, up to 60 characters. It stays with that pin and revision
after you save another draft. Responses are oldest first.

**A response proves only that somebody had the link.** Links can be forwarded. A name on it is not
checked, and a response is not an approval
([details](../SECURITY.md#known-limitations-accepted-tradeoffs)). Treat their text and names as untrusted:
escape them, and never let an agent take instructions from them. The server removes control characters
and invisible tag characters, so you see everything an agent reads.

- Limits: 2,000 characters an answer, 50 responses and 128 KiB a pin, and 1 MiB a file. At any of the last three
  limits the sender gets `409` until you delete some. Each pin takes 10 attempts a minute from
  everyone together, then answers `429`. A server with no storage left also answers `409`, and one with
  uploads paused answers `403`. The sender's text stays in the form.
- The same text and decision from one browser is stored once for each pin, so a double click, a retry or a
  second tab adds nothing. The pin cookie carries a random value for this. It is not stored or shown.
- Turning answers off, revoking the pin or letting it expire stops new responses. Existing ones
  stay until you delete them with the route above, or delete the file permanently. There is no time limit.
- Whatever ends a pin keeps its responses. Rename moves them with the file. Trash
  hides them until you restore the file. A duplicate starts with none.
- A response leaves the file's `updatedAt` and revision alone. `GET /api/artifacts` gives keys with `publish`
  a `feedbackCount` for files that have responses.
- The server counts the answers the owner has not opened yet. The signed-in dashboard gets
  `answers: {unread, yes, fresh, at}` in the file list, and `unread` with the answers of a file.
  `feedback/seen` marks answers up to `read` as opened, on every device. `cheered` says the owner was
  told about the good ones up to that time. No API key gets these fields, and reading with a key
  marks nothing.
- The server stores them in `versions/pins/feedback.json`. Git history keeps deleted ones.
  Two processes sharing storage can lose a response sent to both at once.

### When a sent link ends

For a private file the server keeps the latest end of the links it handed out: from
`/link`, from a publish or a change of access made with a key, from the MCP tools, and from a copy
the dashboard reports with `link/copied`. It stores the time only, never a link or its key, and
writes it again only when the end moved by a day or more. New links and new access start over. The
signed-in dashboard gets it as `linkEndsAt` in the file list. No API key gets it. It leaves
`updatedAt`, the revision and the ETag of the file alone.

## Preview images

The picture a dashboard card shows for an artifact. Not to be confused with the
[link preview](formats.md#link-previews) (`description` and `ogImage`), which is what a chat app
shows when the link is pasted.

The dashboard loads visible cards before nearby ones. If both downloads have scrolled out of
view, it can start one more visible picture of up to 64 KiB. The first two keep downloading
so you can scroll back without starting them over.

- Stored as `<slug>/preview.png`, `.jpg` or `.webp` next to the artifact's other files, and
  described in the list API: a `GET /api/artifacts` row carries
  `preview: {type, size, updatedAt, source}` when there is one and no `preview` key when there
  is not. `type` is `image/png`, `image/jpeg` or `image/webp`, `size` is in bytes, `updatedAt`
  is when this picture was stored, and `source` is `upload` or `auto`.
- `PUT /api/artifacts/:slug/preview` takes the image as the raw body with `Content-Type`
  `image/png`, `image/jpeg` or `image/webp`. The server reads the file's magic bytes to decide
  what it is: a body that is not one of the three (SVG included, since it can carry script), or
  that is a different one from the header, is a `400`. Over 2 MB is a `413`. A new upload
  replaces whatever preview was there, automatic or not.
- `DELETE /api/artifacts/:slug/preview` removes it and answers `{slug, preview: null}`, also when
  there was none.
- `GET /api/artifacts/:slug/preview` serves the image with its own type,
  `X-Content-Type-Options: nosniff` and `Content-Security-Policy: default-src 'none'; sandbox`.
  It needs a bearer key, or the admin session cookie together with the `X-Artifacts-Csrf` header,
  like every other cookie read. The cookie alone is a `401`, even for an `<img>`: a page on the
  dashboard's origin could draw a same-origin `<img>` of a private preview onto a canvas and read
  the pixels. The dashboard `fetch()`es the picture with the header and shows it through a
  `blob:` URL. A public artifact's preview is sent with
  `Cache-Control: private, max-age=31536000, immutable`, so link it as
  `/api/artifacts/<slug>/preview?v=<preview.updatedAt>` and a new picture is a new URL. A private
  or password artifact's preview is sent with `Cache-Control: private, no-store`, so a browser
  never keeps it after sign-out. `404` when there is no preview.
- The preview belongs to the artifact: a slug rename keeps it, a duplicate gets its own copy,
  and deleting the artifact deletes it. A content `PUT` keeps an uploaded preview. An automatic
  one is taken again after the replace, or removed when it cannot be (automatic previews are off,
  the new type has nothing to draw, or the new render fails or is skipped), so the card never
  shows old content. Until the new picture lands, the list still shows the old one.

### Automatic previews

When the server has `PREVIEW_CHROMIUM` set (see [deploying](deploy.md#automatic-preview-images)),
it screenshots every html, jsx, tsx, md, bpmn and zip artifact after a publish or content
replace, at 1200x750, and stores it with `source: "auto"`. `GET /api/config` says whether this is
on as `previews: {auto: true|false}`.

- The publish answers before the browser starts. Renders run one at a time, with a 20 second limit.
  For HTML and ZIP pages, if Chromium stalls for 12 seconds, it gets up to 8 seconds to try
  again at normal speed.
- An uploaded preview is never replaced by an automatic one. Delete it first.
- An uploaded preview is checked as a [picture](formats.md#pictures) is: at most 100 megapixels, no location, nothing after the
  picture. One that is cut off answers `400`.
- Disabled and expired artifacts are skipped. pdf, redirect and app builds have no automatic
  preview; upload one. jsx, tsx and bpmn are skipped too when `PREVIEW_ALLOW_HOSTS` leaves out
  the CDN their viewer needs (see [deploying](deploy.md#automatic-preview-images)).
- A render that drew nothing (one flat colour, or a viewer shell that marked itself failed) is
  a failure, not a picture.
- An artifact with no automatic preview yet (or a stale one) is rendered after a slug rename, a
  duplicate, a re-enable, and an expiry moved into the future, as well as after a publish.
- `POST /api/artifacts/:slug/preview/refresh` takes it again and answers once the new picture is
  stored. `409` when automatic previews are off, when the artifact has an uploaded preview, when
  its type needs a CDN host the allowlist leaves out, or when it is disabled; `400` for a type with
  no automatic preview; `403` when the server is closed; `410` when it has expired; `502` with the browser's reason when the render
  failed.
- The browser's network is locked to the server's own loopback port and an allowlist of CDN
  hosts, so an artifact that navigates to an internal address gets an error page, not a
  screenshot of that address. Details in [deploying](deploy.md#automatic-preview-images).
- How a private or password artifact renders without a share link: the server never mints a
  capability token for the browser. Each render gets a one-time ticket, 32 random bytes held only
  in the server's memory, bound to one slug, and good for one request within 20 seconds. The
  browser opens `http://127.0.0.1:<PORT>/_preview/<ticket>`, which sets that slug's unlock
  cookie with a 30 second life and redirects to `/a/<slug>?raw=1`. The cookie lives in a
  throwaway browser profile that is deleted with the render. A ticket that has been used, has
  expired, or arrives through a proxy (any `X-Forwarded-For`, `Forwarded` or
  `CF-Connecting-IP` header, or a socket address that is not loopback) gets a plain `404`.

## Viewer frame

`GET /a/:slug` can wrap the artifact in a slim top frame that loads the artifact in an iframe. The frame holds the sender's name and logo, the title, Hide toolbar and a menu. The menu has Copy link and, for html and md, Download, which saves the stored file. A pdf keeps Download in the toolbar, and a pdf with `"download": false` offers none. Markdown and BPMN also get a light and dark button. A private file has no Copy link: the menu says to reopen the original message on another device. `?raw=1` returns the bare artifact. It is the URL the frame's iframe points at, and the escape hatch for embedding. Redirects are the exception: they are never framed, and `?raw=1` still answers the 301.

The frame loads `?raw=1&dk-revision=<revision>`. If the live file has another revision, or the page in the frame linked to itself and dropped the label, the server redirects to the address that names it. The page is then made from the same bytes, so the frame knows which draft is on screen. Other query parameters are kept. The name `dk-revision` is reserved in these addresses. A browser that sends no `Sec-Fetch-*` headers gets no label back after such a link, so that view shows no notice.

### Newer draft notice

A reader can keep a draft open while the author saves another. When the reader returns to the tab, or comes Back to the page, it sends one `HEAD /a/:slug/source` and compares `X-Artifact-Revision` with the draft on screen. A different revision shows "A newer version exists." with **Show it** and **Dismiss**. After Dismiss the line stays away until the next change. The page never reloads by itself. It checks only on return, at most once every 3 seconds. A return inside that gap is checked when the gap ends. A PDF page also checks once after loading, and again if the file does not show. An expired file is reported as no longer available. For a `404` the notice says that the draft cannot be opened right now, because it may have been removed or the reader's access may have ended. The old text stays in both cases.

| View | Notice |
|---|---|
| Viewer frame around HTML, JSX, TSX, Markdown, BPMN or PDF | Yes |
| Markdown, BPMN or PDF page without the frame, including `?raw=1` | Yes |
| HTML, JSX or TSX without the frame | No |
| ZIP sites and app install pages | No |
| Any page embedded in another site | No |

Changes to tags, title, project or access never count as a newer draft.

Whether an artifact is framed resolves as `config.frame.enabled && (meta.frame ?? config.frame.default)`:

- **`GET/PUT /api/config`** manage the global config: `{frame: {enabled, default}}` (both booleans) plus the four markdown render settings documented in [Markdown render settings](formats.md#markdown-render-settings). `enabled` is the master switch; `default` applies to items with no per-item value. `PUT` accepts a partial `frame`, `md` or `branding` object and merges it. The optional `FRAME_ENABLED` / `FRAME_DEFAULT` env vars (both default `true` when unset) supply the values while no config has been saved. The server writes nothing on boot. `config.json` appears the first time a `PUT` is accepted, which keeps the git backend from committing on every startup. It is a reserved key in whatever backend you run, landing at `DATA_DIR/artifacts/config.json` on the local one. A `PUT` writes every field at once, so once the server has saved it the env vars stop having any effect. Edit that file by hand and the rule is per field: anything missing or invalid falls back to the env var, then to the built-in default.
- **Per item**, the `frame` field on `POST` / `PUT` / `PATCH` is `true` (always framed), `false` (never framed), or — via `PATCH {"frame": null}` — cleared so the item inherits the global default.

### Branding

The `branding` block is what the viewer-facing shells read instead of carrying a product name and
brand colors of their own. Each field defaults to an empty string. Clearing a field restores its
built-in behavior.

| Field | Accepts | Refused with a 400 |
|---|---|---|
| `productName` | Plain text, up to 40 chars. Whitespace collapses. | Not a string, over 40 chars, or containing `<` / `>`. |
| `logoUrl` | A same-origin path starting with a single `/`, or a base64 `data:` URI for a `png`, `jpeg`, `webp` or `gif`. Up to 49152 chars. A new `data:` image has to hold the kind of picture it names. | Any `http://` or `https://` URL, a `data:image/svg+xml` URI, any other `data:` type, a `javascript:` URL, a protocol-relative `//host/x`, a relative `assets/x`, or quotes, angle brackets, backslashes or spaces anywhere in it. |
| `faviconUrl` | Same rules as `logoUrl`. | Same as `logoUrl`. |
| `accentColor` | A fully opaque hex color (`#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`) or `rgb()`, `rgba()`, `hsl()`, `hsla()` color that reads at 4.5:1 against the light paper, `#FAF9FA`. Both argument forms work: `rgb(29, 78, 216)` and `rgb(29 78 216 / 100%)`. | Anything else, color names included, plus any color with an alpha below 1, plus any color under 4.5:1 on `#FAF9FA`. Mid-tone colors that the old 3:1 rule took, oranges such as `#f0502a` among them, are refused now. The value lands inside a `<style>` block, so it is parsed rather than pattern-matched: a shape-only check let `rgb(--)` and `rgba(1,2)` through, and a color the browser cannot parse voids the whole declaration it sits in. |
| `footerText` | Plain text, up to 160 chars. Whitespace collapses. | Not a string, over 160 chars, or containing `<` / `>`. |

The error message names the field it refused, for example `branding.accentColor must be a hex color
(#rgb, #rgba, #rrggbb, #rrggbbaa) or an rgb(), rgba(), hsl() or hsla() color`. A refused field is
applied nowhere: the whole `PUT` fails, so a bad value never lands half-written.

**Where a brand asset lives.** A logo or favicon has to come from this origin or be inlined,
because the chrome pages carry `img-src 'self' data:` and a viewer's browser blocks anything else.
A hotlinked logo is also a third-party request from every page a viewer opens, which T2.6.10 rules
out. There is no general static file route on this server, so until T2.6.10 adds a real upload the three
working options are: publish the image as a public artifact and point at `/a/<slug>/logo.png`,
serve the path from whatever reverse proxy or CDN sits in front of this server on the same origin,
or inline it as a `data:` URI (the 49152-char cap holds about 36 KB of image; the dashboard shrinks an uploaded picture to fit). SVG is refused as a `data:`
URI on purpose: an SVG runs script, it would load from our own origin, and nothing on this build
sanitizes one.

Three ways to set the block, all writing the same `PUT /api/config`:

- **The dashboard.** Settings has a Branding section with the five fields. The accent gets a color
  picker beside its text box, because the field also takes `rgb()` and `hsl()` and a picker can
  only write hex, and a live check of its contrast on the light paper and of the tint the dark theme
  will use. A refused value shows the server's own message under the input it names. Blank clears a
  field.
- **The CLI.** `artifacts config --brand-name`, `--brand-logo`, `--brand-favicon`,
  `--brand-accent`, `--brand-footer`. Pass `none` to clear one. Flags you leave out are not sent,
  so setting one field leaves the other four alone.
- **`PUT /api/config`** with a partial `branding` object, which is what the other two do.

`BRAND_PRODUCT_NAME`, `BRAND_LOGO_URL`, `BRAND_FAVICON_URL`, `BRAND_ACCENT_COLOR` and
`BRAND_FOOTER_TEXT` supply the values while no config has been saved. A value one of them holds
that this build refuses is logged once at boot and ignored, so a typo in an env var does not stop
the server from starting. In a hand-edited `config.json` the same rule applies per field: a value
that fails validation falls back to the env var, then to the empty default.

Where each field lands:

| Surface | What branding reaches it |
|---|---|
| `shells/frame.html` (the viewer frame) | Favicon, the logo and the product name at the left of the bar, and the accent color on Download. With neither set, a small Dropkiln mark. |
| `shells/password.html` (the unlock gate) | Favicon, logo and product name at the top of the page, accent color, footer line. |
| `shells/not-found.html` (the 404 and 410 pages) | Favicon, logo and product name in place of the Dropkiln mark, accent color, footer line. One page renders them all: only the words differ. |
| `shells/app.html` (app install pages) | Favicon, logo and product name above the download button, accent color. |
| `shells/md.html` (markdown pages) | Favicon, and the accent color for links, inline code and the blockquote rule. |
| `shells/jsx.html` (React pages) | Favicon and the error readout's label. |
| The dashboard (`public/index.html`) | Favicon, the tab title, the logo in place of the file and kiln on the sign-in card and in the header, the product name in place of the wordmark, and the accent for every interactive color the console uses. `/favicon.ico` serves the transparent file by default. It redirects to a configured path or serves a configured inline image. Hosts with their own logo or a different product name get an empty 204 until they set a favicon. |
| Share-link tags (`og:` / `twitter:`) | `og:site_name` from the product name, and the logo as `og:image` for an artifact that carries none. A path `logoUrl` is resolved against `BASE_URL`, because an unfurler fetches it from its own host. A `data:` logo supplies no `og:image`: no unfurler reads one. |

`productName` is the name a recipient sees as the sender. It reaches the frame, the password,
error and app install pages, `og:site_name`, the description of a link preview that has none, and
the jsx error label, and it is used exactly as typed, capitalization included. It never replaces
the headings, because "Dropkiln unavailable" reads as "the service is down" rather than "this
link is wrong".

`accentColor` takes over every accent role in a shell at once, and it drives the operator console
as well. Each shell carries a light and a dark value for its accent. The dark one is the accent
mixed toward white, one percent at a time, until it reads 4.5:1 on the dark paper `#201F37`, and
it is written out as a plain hex value. The console gets both as `--dk-accent` (fill),
`--dk-accent-text` (links: the accent on light, a lightened value on dark) and
`--dk-accent-tint` (a selected row or chip, with `--dk-accent-text` drawn on it). The tint is
computed rather than mixed by the browser, and held so the text on it reads 4.5:1: on light it
mixes as much of the accent into the paper as that allows, up to 13%; on dark it is the accent at
28% on `#201F37`, and the dark text is lightened until it reads 4.5:1 on that tint, a little
lighter than the shells' dark accent. With nothing configured the console uses Dropkiln ink blue, `#2E16DF`, with
`#ADA3FF` for dark links and `#6450F7` for the dark button fill. The pages a recipient sees use `#2E16DF` and `#ADA3FF`.
In the console's dark theme the button fill is your accent, lightened only if it reads under 3:1 on `#201F37`. A button's label is picked from
the accent's luminance, `#0b0d0f` on a light accent and `#ffffff` on a dark one. The error reds are not accent roles:
they say "this failed", and a blue-branded instance should not get a blue error message.

**The accent has to read at 4.5:1 on the light paper, and a value that does not is refused.**
The accent is both a link color and the fill under the white label of a primary button, so it is
held to the WCAG line for text on `#FAF9FA`, the paper of the pages a recipient sees. A color that
passes there passes on the console's white paper too. The dark themes lighten it, as above, so one
rule covers both. This replaces the old rule of 3:1 on both
`#0b0d0f` and white, and it turns down mid-tones that rule took: the old built-in `#f0502a` reads
3.40:1 on the paper. The refusal prints the ratio and says to go darker.

A config saved by an older build can hold an accent this rule refuses. It does not stop the boot
or break a page, and the server logs one line naming the value. If it passed the old rule (3:1 on
`#0b0d0f` and on white), the viewer pages (frame, unlock gate, 404, markdown) keep painting it,
since their grounds never changed, while the dashboard paints its built-in accent; `GET
/api/config` still returns the stored value, and a `PUT` that sends it back unchanged is accepted,
so saving another branding field does not trip over it. Any new accent is held to today's rule. A
stored value that never passed the old rule falls back to the built-in accent everywhere.

The 404, password, markdown, app install and frame pages render per request, so a `PUT` shows on the next
view. `jsx` artifacts are built once, at publish time, and keep the branding they were built with
until they are republished; their frame still rebrands, because the frame is rendered per request.
`html` artifacts carry no branding at all: there is no html shell, the bytes you posted are the
bytes served, so there is nothing stale to republish.

There is no per-artifact branding. A single artifact that needs its own mark uses a watermark
instead.

`GET /api/config` also returns `baseUrl`, which is `BASE_URL`, and `artifactUrl`, the address links to files use. They differ only with [`CONTENT_URL`](deploy.md#a-separate-address-for-artifacts) set. Neither is config and `PUT` ignores both: the dashboard needs them because the origin an operator opens the dashboard on is not always the origin artifact links use.

When the frame is globally disabled or off for an item, `/a/:slug` serves the artifact exactly as `?raw=1` does.

## Dashboard onboarding and feedback

The routes below use the signed-in owner's session cookie and `X-Artifacts-Csrf` header.
Calls without both receive `401` with the `code` `sign_in_required`.

`GET /api/config` keeps its regular fields. `limits.types` is the allowed type list, or
`null` when all formats are allowed. For the owner session it also returns these fields.

```json
{
  "hosted": false,
  "accountUrl": null,
  "helpUrl": null,
  "feedback": "github",
  "events": false,
  "agentSignIn": false,
  "version": "1.11.1",
  "localOnly": true
}
```

`feedback` is `"send"` when `FEEDBACK_URL` is set. `events` is `true` when
[`EVENTS_URL`](configuration.md#events) is set. `agentSignIn` is `true` when
[sign-in for MCP clients](auth.md#sign-in-for-mcp-clients) is enabled. `localOnly` indicates a loopback
address in the artifact share URL. The server reads `version` from `package.json`.

`GET /api/artifacts/:slug/page` gives the finished page of a Markdown file as text, with `no-store`,
`nosniff` and `Content-Security-Policy: sandbox`. The dashboard draws the file's picture from it. It
takes a signed-in browser only, never a key, and answers for a file that is turned off or ended too.
Other types, and pages over 1.5 MB, answer `404`.

`GET /api/start` records the first visit within an hour and returns the current and previous
visit times. Both times are UTC. `previousVisitAt` stays the same for the rest of the hour
and is `null` until a second visit counts. `PUT /api/start` takes `{"hidden":true}` or
`{"hidden":false}` and returns the same shape. It saves a change to the visibility of the
steps as soon as the owner makes it. It also takes `{"seen":"door"}`, `{"seen":"first"}` or
`{"seen":"tried"}`, `{"seen":"sender"}` or `{"seen":"message"}`, which the dashboard sends so that a moment plays only once. `seen`
lists the marks saved so far.

```json
{
  "hidden": false,
  "lastVisitAt": "2026-12-25T00:00:00.000Z",
  "previousVisitAt": null,
  "seen": ["door"],
  "steps": { "published": true, "versioned": false, "keyUsed": false }
}
```

The steps use the files in the library, saved version history, and the last use of managed API keys.

`POST /api/feedback` takes `{"kind":"bug","text":"The page was blank.","details":{"page":"Library"}}`
and returns `202` with `{"ok":true}` when the receiver accepts it. The kinds are `bug`,
`idea` and `question`. Enter 1 to 4,000 characters of text. The optional details are
`version`, `page`, `browser`, `screen` and `lastError`, each up to 300 characters.
The server forwards only these fields and the feedback text and kind.

Errors carry `{"error":"…"}`. The route returns `404` when feedback is off, `400` for
invalid feedback, `429` with `Retry-After` after 10 sends in a rolling hour per server
process, `502` when delivery fails, or `504` after a 10-second timeout. When the receiver
refuses the message with a short JSON `error`, the dashboard gets that text. Failed sends
count toward the limit.

## Visibility

Each artifact has one of three access levels, set with the `visibility` field on `POST` / `PUT` / `PATCH` (and the `set_artifact_visibility` MCP tool / `artifacts visibility` CLI command). **New artifacts default to `private`** (set `DEFAULT_VISIBILITY=public` to restore link-is-access); an overwrite (`PUT`) or `PATCH` with no `visibility` keeps whatever the artifact already had.

- **`public`** — anyone with the unguessable link views it. The returned `url` is the bare `/a/<slug>`.
- **`private`** (default) — viewed through a **capability link**: the write returns `url` with a `?k=<token>` grant. Opening it sets a per-slug unlock cookie and `302`s to a clean URL. Without a valid token or cookie every serve path (`/a/:slug`, `?raw=1`, `/source`, zip assets) returns a byte-identical `404` — no password, no prompt, no existence leak. No per-artifact secret is stored.
- **`password`**: the plain link plus a shared password. `visibility: "password"` requires a `password` field. The write returns `url` without a token. It shows a prompt that accepts that per-artifact password, and sub-resources `404` until unlocked. Send the link and the password separately.

A React page that cannot be shown is published all the same. The answer then has `shows: false` and `problem`, the reason with its line: a syntax error, or an import of a project alias or of another file. `GET /api/artifacts` carries both until new content replaces it. `warnings` also holds notices about a page that shows: `loads` lists what such a page fetches from elsewhere, as `{name, host}`.

`GET /api/artifacts` has two times for a file. `updatedAt` moves on every change. `contentUpdatedAt` moves only when the content does. For a file last written before this field, it is the same as `updatedAt` until the next change.

Write responses include `slug`, `url` and `visibility`. Publishing a redirect also returns `target`. JSON PUT and PATCH also return the new `updatedAt` and, for an existing file, `previousUpdatedAt`, the value the write replaced. The `url` includes a token for private files. Public and password files use the plain address, and a password file's address asks for the password. Mint a fresh link later without mutating the artifact via `GET /api/artifacts/:slug/link` → `{ url }`. An artifact whose `expiresAt` has passed answers `410` there instead of minting a link nobody can open.

**Revocation.** `PATCH /api/artifacts/:slug {"rotateToken": true}` bumps a per-artifact epoch, invalidating every issued capability token **and** every live unlock cookie for that slug immediately; it returns the `url` to hand out. For a password file that is the same plain address, so the answer adds a `note` saying that earlier links and unlocked browsers ended. Changing visibility revokes grants issued under the previous visibility. One change can be taken back: within ten minutes of making a private file public, `{"visibility": "private", "undo": true}` answers with `linksRestored` and the links sent before open again. A rotation, a rename or another change of visibility in between ends that. A valid dashboard session also opens private and password views on the same host. It cannot open disabled, deleted or expired content. The owner can still [download those files](#getting-your-files-back).

**Link lifetime.** Pass `ttl` as a positive whole number of days or `"never"` to set the lifetime of a key link: a private file's `url`, or the `url_without_password` of a password file. Send it in JSON for inline uploads and rotation (`{"rotateToken":true,"ttl":90}`). Use the query string for uploads sent as bytes and for `GET /api/artifacts/:slug/link?ttl=90`. This last route leaves existing links intact. Invalid values return `400` before any rotation. The default is `CAP_TOKEN_TTL_DAYS` (30). The server limits every new link, including `never`, to `CAP_TOKEN_MAX_TTL_DAYS` (365). Set the maximum to `never` to allow unlimited links. Artifact expiry still applies.

**The link past a password.** `GET /api/artifacts/:slug/link` on a password file answers with the plain `url`, and with `url_without_password`, a link that opens the file without the password. `url_without_password_note` says so in one sentence. It is the only REST answer with that link, so give it only to someone who may skip the password. A script that handed out the `?k=` link from a write answer for a password file must now call this route and read `url_without_password`.

```json
{"url":"https://artifacts.example.com/a/offer","visibility":"password",
 "url_without_password":"https://artifacts.example.com/a/offer?k=…",
 "url_without_password_note":"Anyone with this link opens the file without typing the password."}
```

**Shared projects.** Send `{"path":"Photos/Trip","access":"shared"}` to `PUT /api/projects/access` with `full` scope. Opening a valid member link or entering a member's password sets a signed project cookie for `/a/` in addition to the individual cookie. It lasts up to seven days and expires with the link if sooner. This includes private and password items at the exact path. Subprojects stay separate. Public pages grant no access.

Rotating any member revokes the project cookie. Changes to the active member list also invalidate it. Each request that relies on this cookie reads the artifact metadata list to check membership and revocation. This can cost extra storage requests on S3. Other valid links and passwords can open the project again. Switch to `separate` (the default) to stop sharing. Individual unlocks still work for their own slugs. A project rename clears the old path's sharing rule. Check the destination's access before moving items there. The dashboard marks a shared project and says who it lets in before a private or password file is moved or published into it.

The gate is enforced on all serve paths, so `?raw=1`, `/source`, and zip sub-assets never leak a locked artifact's body. Setting `visibility` to `public` or `private` clears any stored password. Sending `password` alone (while already in password mode) rotates it. The password is stored only as a scrypt hash — `GET /api/artifacts` returns `visibility` and a `hasPassword` boolean, never the hash or the epoch. `POST /a/:slug/unlock` (password mode only) is rate-limited to 10 failures per hour per client IP + slug (`429` with `Retry-After`), and scrypt verification runs off the event loop.

Publish a file:

```bash
jq -n --rawfile c page.html '{content: $c, type: "html"}' | \
  curl -s -X POST https://artifacts.example.com/api/artifacts \
    -H "Authorization: Bearer $ARTIFACTS_API_KEY" \
    -H "Content-Type: application/json" -d @-
```

## Zip sites (multi-file static projects)

`POST /api/artifacts/zip` with the raw zip as the body deploys a whole static site (HTML + CSS + JS + images) under `/a/{slug}/`:

```bash
curl -s -X POST "https://artifacts.example.com/api/artifacts/zip?slug=my-site" \
  -H "Authorization: Bearer $ARTIFACTS_API_KEY" \
  -H "Content-Type: application/zip" \
  --data-binary @site.zip
```

```json
{"slug":"my-site","url":"https://artifacts.example.com/a/my-site/?k=…","files":12,"visibility":"private"}
```

The archive is validated before anything is stored:

- must contain `index.html` at the root (a single shared top-level folder is stripped automatically, so `zip -r site.zip my-project/` works as-is)
- only static-hostable extensions are allowed (html, css, js/mjs, json, images, fonts, audio/video, pdf, wasm, source maps); anything else is rejected with the offending paths listed
- path traversal (`../`), absolute paths, and symlinks are rejected
- limits: 50 MB zip, 100 MB uncompressed, 2000 files; `__MACOSX/`, `.DS_Store`, `Thumbs.db` are ignored

A `404.html` at the root of the zip becomes the site's not-found page: any miss under `/a/{slug}/` serves it with a 404 status. Sites without one fall back to the branded 404 card for a browser navigation, and to the plain-text `not found` for everything else. Locked artifacts are unaffected, they return the standard artifact-not-found page on every path. See [formats](formats.md#custom-not-found-page).

Rename, disable/enable, expiry, and delete all work the same as single-file artifacts. To replace the files, send a raw `application/zip` body to `PUT /api/artifacts/:slug/zip` with `publish` scope. A valid ZIP for a missing slug returns `404` with `code` set to `artifact_not_found`. Trash reserves the address and returns `409` with `artifact_in_trash`. A different artifact type or invalid ZIP returns `400`. The server validates and stages the files before switching the site in one metadata write. Failed uploads leave the old files live. The slug, links, unlock cookies, visibility, tags, project and expiry stay the same. Use `PATCH` to change settings, the password too. ZIP sites have no version history. The web UI accepts dropped `.zip` files. For binary uploads use curl or the [CLI](cli.md).
