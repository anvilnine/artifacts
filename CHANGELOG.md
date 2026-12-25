# Changelog

## Unreleased

### Before you upgrade

- Update the server before the CLI and your scripts. The new CLI stops when an older server cannot do what an option asks.
- Some requests that used to succeed now return `409`: a change with an old `updatedAt`, `createdAt` or revision, a write to a file in Trash, and a delete of a file with a damaged record. The answer has a `reason` such as `artifact_in_trash`, `record_damaged` or `rename_unfinished`. A ZIP replacement in Trash used to return `404`. [All reasons](docs/api.md).
- `artifacts publish` and `artifacts update` print the revision of a single file on stderr. The link stays alone on stdout.
- Take a complete copy of your storage first. If you go back to 1.9.2, [only read there](docs/deploy.md#go-back-to-an-older-version).

### Added

- Try the server on your own computer with one command. The [local demo](examples/local-demo/README.md) has three sample files, a private link and a pinned draft. It leaves an existing install alone, and a second command removes everything it made.
- Try a [private handoff between two MCP clients](docs/mcp.md#hand-a-private-draft-to-another-agent) with a sample print queue. Keep both edits, check the original link and rotate it after review.
- When you open the dashboard over the network and shared links point to localhost, Connect and the sharing controls show [how to set `BASE_URL` or `CONTENT_URL`](docs/deploy.md#links-point-to-localhost). The message after a copy says so too, and Share asks first. Local use stays quiet.
- Keep a working tester link when a new build cannot install. Tick **Refuse a build that cannot install** when you replace a build with an IPA or AAB, pass `--require-installable` in the CLI, or send the build to the `/app/installable` routes. An expired, missing or App Store profile, a server on plain HTTP, or a bundle that gives no APK is refused, and the current build stays. APK and desktop files have no such check. [What the server checks](docs/formats.md#refuse-a-build-that-cannot-install).
- `artifacts deploy --upsert` creates a preview only when the server confirms the slug is free. Use `--json` with deploy, publish, update or delete in scripts. Exit code 3 means the server confirmed that the file does not exist, also without `--json`. The [PR workflow](docs/ci-preview.md) updates one comment and keeps private links out of logs and comments.
- Publish the Playwright HTML report of a pull request with a [ready-made GitHub Actions workflow](docs/ci-preview.md#pattern-c-playwright-report-per-pull-request). Each push updates the report at the same link, also when tests fail, and it closes 14 days after the last run. The workflow keeps traces, the author's email address and the diff out of it, unless your Playwright config turns Git capture on. A [sample project](examples/playwright-report/README.md) with one failing test lets you try it first.
- Search drafts by title, slug, project or tag in the command palette, REST API, MCP or CLI. Exact titles and slugs come first. The palette shows the project and slug for repeated titles. MCP and CLI searches return up to 20 matches by default and can include nested projects.
- Pin a current or earlier HTML, JSX, TSX, Markdown, BPMN or PDF version from Details. Each private link keeps that version until it expires or you revoke it. The REST API and `pin_artifact` MCP tool can create pins too.
- A pin can accept feedback. Reviewers send a note, "Looks good" or "Needs changes" from the pinned page, and it stays with that draft after you save the next one. Read and delete responses in Details, over REST, or read them with the `get_artifact_feedback` MCP tool. It is off until you turn it on for a pin. A response shows that somebody had the link, never who. The library shows how many responses a file has. Pins and feedback count toward a [storage limit](docs/deploy.md#limits). Pins, responses and versions saved from this release on name their draft, such as Draft 3f9c2a.
- Source reads now include a revision. Send it with an API, MCP or CLI update to catch edits made since you read the file. The dashboard checks it when you replace a file, repoint a redirect or restore a version over a single file, and offers to reload the file when its content changed somewhere else.
- When you return to an open draft, the page tells you if a newer one was saved and offers a button to load it. Your place and anything you typed stay until you choose to load it. It also says when you can no longer open the draft. This works in the viewer frame and on Markdown, BPMN and PDF pages.
- Restore now shows which lines will change in the current file before you confirm. If the file changes while you read the comparison, the restore is refused. The API has it at `GET /api/artifacts/:slug/versions/:id/compare`.
- Testers can copy a problem report from the install page. It adds the app name, version, build number, package or bundle ID, file type and the start of the SHA-256 to their own note. It leaves out the address and access keys, and nothing is sent. [What a report has](docs/formats.md#problem-reports).

### Changed

- Installing the CLI from GitHub now leaves docs, screenshots, tests, examples, scripts and CI files out of the installed package. Git still downloads the repository.
- The Docker quick start builds from source with Compose. After each image push, CI tests a signed-out pull and fails if the image is private.
- The quick start runs on localhost from start to finish. It uses a Publish key and shows the complete private link. The prebuilt image example also starts on localhost.
- `server.json`, the entry for the MCP registry, now carries the Dropkiln name and the image of its own release. It lists the port, storage volume and key header a client needs to start the server and connect. The server name stays `io.github.anvilnine/artifacts`. The README drops its registry badge until a lookup shows the entry. [What the entry starts](docs/mcp.md#start-from-the-registry-entry).
- The README compares free self-hosting with the planned paid Cloud pilot and links to the pilot plan. It no longer promises custom domains or managed backups. It also lists the desktop packages that 1.8.0 added.

### Fixed

- The Android bundle commands use the name your browser saves. When you replace or restore a [desktop package](docs/formats.md#desktop-packages), its automatic title and download name follow the file. Custom titles stay in place, and so do the titles of files published before this version. The new CLI needs a server of this version for automatic titles. A download link with an older version in its name now leads to the current build.
- The dashboard shows which files stayed public or missed another bulk change. Retry and Undo leave later edits alone. Undo covers confirmed moves and disables even if other files fail. A failed project rename names the files left behind. Trash now tries every selected file.
- Connect copies CLI and Claude Code commands without shell prompts or comments. Claude Code stops before registration if the shell has no key. The CLI uses the displayed key only if it can publish. Otherwise it requires a key in the shell.
- Connect clears the displayed key when you revoke it, leave the page or sign out. Manual copying preserves line breaks and returns focus to Copy. Codex accepts server URLs containing quotes.
- An install page that was open while you uploaded another build no longer downloads that build under the old details. It says the link has a different build, and its buttons wait for a reload. A download or install brings the build shown on the page or fails.
- Copy buttons inside dialogs work when the dashboard runs over plain HTTP on another host name. They used to report success and copy nothing.
- With Git storage, a write whose push failed now reaches the remote on the next try, also after a restart. The next try used to report success without pushing. A working copy that is behind the remote catches up when the server starts. If the two went separate ways, every write is refused until you [reconcile them](docs/storage-github.md#when-the-copies-disagree).
- A failed rename leaves the file at its old address. The exception is Git storage when only the push fails: the file is at the new address, and the next write sends the rename. Check both addresses before you retry. If the server stopped halfway, the next start finishes the rename or undoes it. If a restored backup brought the old address back meanwhile, a copy with newer text or feedback waits in Trash. With Git storage, a stop just before the commit can leave the file at both addresses.
- Replacing an app build from an old dashboard tab is refused when a different file has taken the address since.
- A file whose stored record is damaged can no longer be deleted by a request to its address. Storage and file limits now count it, and **Settings → Usage** says so.
- After you publish a private file, the dashboard shows the date its key ends. The date was missing.
- With `ALLOWED_TYPES` set, the empty dashboard names only the formats the server accepts.
- Details asks for a date when you enter only an expiry time.
- Trash shows which file you are about to restore or delete when two have the same title. The buttons carry the title and slug for screen readers, and the question and the message after it show both. Questions in Details and the library do the same. Pins, versions and feedback show their ID, draft or date, projects show their full path, and API keys that share a name show their prefix.
- The pull request comments in the [preview](docs/ci-preview.md) and Playwright workflows link to the artifact address when you use `CONTENT_URL`. Copy the workflow again to get this.
- Keyboard focus moves to a neighbouring file after you restore or delete one in Trash, or move one to Trash from the library. It returns to the button you used after you replace content, repoint a redirect or upload a build. The page used to lose it.
- Holding Enter presses a button once. Trash buttons are off while a request for that file runs.

## 1.9.2

This version fixes security and data-loss problems found in 1.9.0. Update if you use `CONTENT_URL`, keep zip sites on local storage or set a storage limit. Older versions have some of these problems too.

### Fixed

- **Private files, with `CONTENT_URL` on the dashboard's host name and another port.** The artifact address accepted your dashboard sign-in, so an uploaded page could read your private files when you opened it. It now accepts only the file's own key or password.
- **Private files, with `CONTENT_URL` and both names under one domain, or one host name with two ports.** In Chromium, an uploaded page could make the browser load a private file's dashboard link ahead of time, and read the file. The page had to know the file's name, and you had to be signed in. The server now refuses such early loads.
- **Private files, with `CONTENT_URL` over plain HTTP and both names under one domain.** An uploaded page could make your browser unlock a private file for it. The server gives no key any more when the browser does not say who asked. The dashboard asks for one itself. So over plain HTTP, a typed dashboard address may no longer open a private file. See [A separate address for artifacts](docs/deploy.md#a-separate-address-for-artifacts).
- **Zip sites on local storage.** The hourly clean-up could delete the live files of a site for good. That needed a copy of its folder, made by hand inside `artifacts/`, that named an older upload which was still on disk. The clean-up now skips a record that names another folder.
- **Files with a damaged record.** Publishing, copying or renaming to the address of such a file could overwrite it. The server now answers 409. If the record cannot be read, the answer names it. Replacing a page or an app build also stops when its record names another file, for example in a folder copied by hand.
- **Shared computers.** On a server with one address, opening a private or password file from the dashboard left that file open in the browser after you signed out. Your sign-in alone now opens it, if you use the dashboard at `BASE_URL`.
- With both names under one domain, an uploaded page could plant a false sign-in cookie and lock you out of the dashboard. The real one now counts.
- With `CONTENT_URL` set and `BASE_URL` on `127.0.0.1`, the dashboard's address served artifacts, so an uploaded page could read private files there. It now sends them to the artifact address.
- With `STORAGE_LIMIT_MB` set, uploads and copies could go over the limit. Empty files, the stored record and the second file of an HTML page were not counted in full, and a copy of a zip site took along replaced files and pictures that were still on disk. A server that is almost full may refuse an upload that 1.9.1 accepted.
- With `SERVICE_MODE=closed`, refreshing a preview replaced it with a picture of the "unavailable" page. A closed server now draws no previews.
- `artifacts source` saved a page as the download if a zip site had one at `/source`. With a read key you now get the ZIP. Without a key it saves nothing and says why.
- With `CONTENT_URL` set, **Open what it loads** and the link after an upload led you to the 404 page or the password form of your own file. They now open it.

## 1.9.1

### Fixed

- With `UPLOAD_MAX_MB` set, a file is measured by its own size. An HTML file with many quotes was refused below the limit, because the request around it was counted.

## 1.9.0

### Added

- Serve artifacts from a separate address with `CONTENT_URL`, so an uploaded page never runs on the dashboard's address. Links you already shared redirect to it. It is off by default. See [A separate address for artifacts](docs/deploy.md#a-separate-address-for-artifacts).
- Let another service sign the owner in with a one-time ticket instead of a password, with `LOGIN_TICKET_PUBLIC_KEY`. It is off by default. See [Sign-in from another service](docs/auth.md#sign-in-from-another-service).
- Limit total storage, live files, upload and zip sizes, and formats, or pause uploads and links, with new optional settings. The upload form offers only what the server accepts, and **Settings → Usage** shows what is left. See [Limits](docs/deploy.md#limits).
- Download any file from its details page or the file menu. A zipped site comes back as a zip, from the dashboard, `artifacts source` or `GET /api/artifacts/:slug/source`.
- See how many files this server holds, by format and size, under **Settings → Usage** or with `GET /api/usage`. Nothing leaves the server.
- Send Anvil Nine a daily usage report, if you choose to. It is off by default, needs `USAGE_REPORT_URL`, and Settings shows the exact report first. See [Usage reports](docs/deploy.md#usage-reports).
- Create an API key from anywhere in the dashboard. Press Cmd+K or Ctrl+K, type `token` and select **New API key**.

### Changed

- The dashboard and error pages now show the folded file and kiln. Browser tabs use
  the transparent file icon by default. Custom logos and favicons still take precedence.
- The wider command palette groups actions, pages, projects and files. Use the arrow keys to select a result while you type.

## 1.8.0

### Added

- T3 Code setup in Connect and inline MCP App cards for publishing, revising and
  browsing artifacts. Open an existing artifact with `get_artifact_card` to see
  its share link, a stored preview when available or a QR code for an app build.
  Copy link selects the URL for manual copying when the host blocks clipboard access.
- Publish macOS DMG and PKG files, Windows MSIX packages and Debian or Ubuntu DEB packages from the dashboard, CLI or app API.
- App download buttons show progress for files up to 200 MB in supported browsers. You can retry a failed download. Larger files and iOS downloads use the browser's download manager.
- On iPhone and iPad, tapping Install changes the button to "Install requested". After you confirm the prompt, check the Home Screen for progress.
- Add release notes to an app build so testers see what changed before they install. Write them in the dashboard, with `--notes` in the CLI or as `releaseNotes` in the API. A new build clears the old notes. Restoring an earlier build brings its notes back.
- Select files on the desk and press Copy links to copy all their links at once. Disabled and expired files are left out.
- Cancel an app download while its progress shows on the page.
- The install page marks a new build when this browser downloaded an earlier one from the same link.
- Copy a build's SHA-256 from the install page.
- Share from the install page, the viewer frame or the file menu in browsers with a share sheet.
- Expiry labels show the time left next to the date, such as "Expires in 3 days".

### Changed

- On a private build's install page, a visitor's QR code and Share link stop working when that visitor's own access ends. The QR code used to carry a fresh link with the server's default lifetime.

## 1.7.1

### Changed

- The setup screen no longer creates an admin on an instance that already has API keys.
  Set `ARTIFACTS_ADMIN_USERNAME` and `ARTIFACTS_ADMIN_PASSWORD` and restart instead.
- A refused setup attempt now writes a `setup` line with `"outcome":"fail"` to the server
  log.

## 1.7.0

### Added

- Replace a ZIP site with `artifacts deploy ./dist --slug gallery --replace` or
  `PUT /api/artifacts/:slug/zip`. Old links and settings survive the upload.
- Open gated views while signed in on the dashboard host. Use
  `artifacts project-access Gallery shared` to let readers unlock a project with one link.
- Choose a link lifetime with `--ttl` on publish, deploy and rotate. The default
  stays at 30 days. `CAP_TOKEN_MAX_TTL_DAYS` sets the maximum, 365 by default.
- Drag tabs to reorder them within the pinned or unpinned group. Press Cmd+B
  or Ctrl+B on desktop to collapse or expand the sidebar.
- Preview and restore earlier file contents from Details. Restore keeps the address,
  access settings and expiry. Choose how many versions to keep per file, from 1 to
  10 including the current version. The default is 10.
- Sharing now shows when the file expires and who can use the copied link.
- Recent and Starred keep track of files in this browser. Browse Unfiled, Expiring
  soon and Disabled from the sidebar or the Projects picker.
- Move files to Trash for up to 30 days. Links stop working immediately. Restore
  keeps the address and access settings. Old key links stay revoked. Permanent
  deletion still skips Trash.
- Search files, projects and actions with Cmd+K or Ctrl+K. The file menu, C and
  F2 let you copy links and rename titles from the desk.
- Pin and move project tabs from their menu. This browser remembers open tabs,
  pins and order across reloads.
- Preview a file from its thumbnail or List. Press Space on a title, use the arrow
  keys to browse your results and press Escape to close.
- Switch to compact cards, check where uploads go and remove active searches
  alongside other filters. Cards show public access and List shows expiry dates.

### Changed

- For private and password-protected ZIP sites, `deploy` now prints just the URL.
  Scripts can pass it straight to a browser without removing a file count.
- Upgrade all servers before uploading ZIPs. Older servers cannot read new ZIP
  directories. Existing sites need no migration.

- Desk cards now have the same Open button as List. If the browser blocks a new tab,
  the dashboard stays open and tells you how to retry.
- Browse the project tree in the sidebar or use **+** to search by path. Each project
  opens in its own tab and keeps its search, filters and scroll position. **All files**
  stays open. Closing a tab leaves the project and its files intact.
- The desktop sidebar remembers when you collapse it. Connect and Settings now sit
  above the account menu.

### Fixed

- Changing visibility revokes earlier links and unlocks, even after switching back.
- Project folders and bulk selection respond faster in large libraries.

## 1.6.3

### Fixed

- When Chromium stalls on an HTML or ZIP page, the preview renderer tries again at normal
  speed with a fresh access ticket. Both attempts share the 20 second limit.

## 1.6.2

### Fixed

- Project tabs stay in place when you open a folder. Inside a nested folder, the path above
  the title takes you back to its parents. When the tabs overflow, the three dots open the
  full project list.

## 1.6.1

### Fixed

- The sign-in and first-run forms fit narrow phones without scrolling sideways.

## 1.6.0

### Added

- Nested projects. A project can be a path such as `Acme/Website/Q4` (up to 4 levels, 200
  chars), and a name with no `/` is a top-level project exactly as before, so nothing needs
  migrating. `GET /api/artifacts?project=<path>&descendants=1` returns a whole subtree, and new
  `/api/projects` routes list, create, rename (moving everything under it) and delete projects,
  so a folder can exist while it is still empty. A rename moves artifacts published into the old
  path while it runs, and `"merge": true` moves into a project that already exists, which is also
  how a rename that stopped part way is finished. Paths are stored in Unicode NFC, so two
  spellings of `Café` are one folder. See [docs/api.md](docs/api.md).
- Preview images: each artifact can carry a PNG, JPEG or WebP picture for its dashboard card.
  `PUT`, `GET` and `DELETE /api/artifacts/:slug/preview`, a `preview` object on list rows, and
  `artifacts preview <slug> <image>`, `--clear` and `publish --preview`. A rename keeps it, a
  duplicate copies it. Fetching one with the dashboard session needs the `X-Artifacts-Csrf`
  header like any other cookie read (a page on the same origin could otherwise draw a private
  preview onto a canvas), and a private or password artifact's preview is sent `no-store`. See
  [preview images](docs/api.md#preview-images).
- Automatic previews: set `PREVIEW_CHROMIUM` to a Chromium binary (or `auto`) and the server
  screenshots html, jsx, tsx, md, bpmn and zip artifacts after each publish, private ones
  included, without minting a share link. `POST /api/artifacts/:slug/preview/refresh` takes one
  again, and `GET /api/config` reports `previews.auto`. The Docker `previews` target installs
  Chromium. The browser's network is locked to the server's own loopback port plus an allowlist
  of CDN hosts (`PREVIEW_ALLOW_HOSTS`), so an artifact cannot screenshot an internal service or
  the cloud metadata endpoint, and Chromium's own calls home are off. A render that fails, is
  skipped, or draws nothing (one flat colour, or a shell that reports its viewer did not load)
  stores nothing and drops the picture of the old content. A slug rename, duplicate, re-enable or
  expiry extension renders an artifact that has no current picture. The browser is killed when
  the server exits, and stale render directories are swept at boot. See
  [deploying](docs/deploy.md#automatic-preview-images).

### Changed

- **A new dashboard.** The console is rebuilt on the Dropkiln paper look, light first with a full
  dark theme (a toggle, or the system setting), and self-hosts its fonts, so it makes no third-party
  request. A sidebar holds the library, a collapsible tree of nested projects, Connect and Settings;
  tablets get an icon rail and phones a bottom bar with an Upload button. The library is a desk of
  file cards that show the real preview image when there is one, with sort, exact filter chips
  (type, access, tag, project), a dense list view, multi-select with move, tag, access, disable and
  delete with Undo, and drag and drop onto folders. Each file has its own page (`#a/<slug>`) with
  its preview, link, QR, embed, every setting, replace, duplicate and a danger zone. Every way of
  publishing ends in the same result card, which copies only when you press Copy and says what
  kind of link it copied: a password file now shares its bare address instead of a link that
  skips the password. Settings and API keys are pages with an explicit save, a live accent contrast
  check, one-choice key scopes and expiry presets. Dropping a file whose name is already on the desk
  offers to update it in place. Closed panels no longer leave invisible tab stops, dialogs trap and
  return focus, and the Embed dialog works again. With no product name set, the dashboard's title
  and wordmark now read "Dropkiln" instead of "artifacts"; the viewer shells are unchanged.
  Cards and list rows show tags (click one to filter by it), an exact time on hover, where a
  shortlink goes and which app build it is. The New dialog takes a new project path, made on
  publish, and an optional time of day for expiry, as does the file page; Duplicate sets the copy's
  tags and frame. A shortlink starts Public, since a private one's key lapses in 30 days, and a
  password zip site or app build never puts its password in the upload URL. Updating a file
  already on the desk applies the access, project and title chosen in the form. Undo rows stack
  and stay while the pointer or focus is on them, `Ctrl+Z` takes the newest, and a bulk delete
  moves focus to Undo. On the desk, `B` jumps to the bulk bar and `Escape` clears the selection;
  bulk actions reach only files the filter shows. Leaving a file's page with unsaved edits asks
  first, and a redraw no longer drops them. Preview pictures load lazily with the session's CSRF
  header. Touch targets and 16px inputs apply to any touch screen, iPads included.

- **The branding accent has to read 4.5:1 on the light paper `#FAF9FA`**, up from 3:1 on
  `#0b0d0f` and white, because the console is going light first and draws links and white-label
  buttons in it. Mid-tone accents that used to be accepted, oranges such as `#f0502a` among them,
  are now refused. A stored accent that no longer passes is logged once at boot rather than
  breaking anything: if it passed the old rule the viewer pages keep painting it and only the
  dashboard falls back to its built-in accent, otherwise the built-in accent is used everywhere.
  The dark-theme accent is now the accent lightened until it reads 4.5:1 on `#201F37`, written as
  a hex value instead of a `color-mix()`. The dashboard's selected-state tint is computed so its
  accent text reads 4.5:1 on it in both themes.

- `npm run check` runs the unit tests and the smoke suite against a throwaway server in one
  command, and `npm run clean` removes stray servers, temp data and merged worktrees.
- The test suites are about a third smaller, and a random smoke failure caused by
  `curl | grep -q` under `pipefail` is fixed.

### Fixed

- On phones, list rows keep Copy and Open in view. Filter buttons and selected filters wrap
  below the project tabs. A failed library request leaves a retry button on screen.
- The project picker keeps children under their parent, even when two parents have similar
  names. You can collapse the current project in the sidebar. A merge that would move a file
  twice now stops before writing.
- If a single publish fails, the New file dialog keeps the draft so you can correct the slug
  or retry. Reopening a file retries a preview that failed to load.
- When you replace a public app build and choose Password, the dashboard uploads the new
  build as private first. If setting the password fails, the replacement stays private.

## 1.5.0

### Added

- A server with [AAB conversion enabled](docs/deploy.md#universal-apk-conversion)
  adds a signed universal APK to bundle uploads. The original bundle stays available.
