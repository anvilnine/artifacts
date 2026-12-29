# Changelog

## Unreleased

### Changed

- After a large upload, the dashboard draws the sharing summary once for the batch. It updates the summary when a link or review date changes.
- Back returns to the Library faster after you scroll through many preview images.
- Sorting a large library by title is faster in List and Cards.
- Repeat visits to large public Markdown pages load faster when the server still has the compressed page in memory.
- Repeat previews of public image links on S3 can load faster. When the original has the same strong ETag and size, the viewer frame skips downloading it again.
- Dashboard QR codes can load faster on slow connections. The server compresses SVG images of 1 KiB or more when the browser accepts gzip.
- The library refreshes faster when answers arrive for many files at once, especially when you use the keyboard in List view.
- The command palette shows results faster when a short `project:` filter matches many projects in a large library.
- Trash opens faster and Find in Trash responds sooner in large libraries.
- Returning to the dashboard is faster when many files have left a large library since you last viewed it.
- Large BPMN diagrams switch between light and dark faster when nothing is selected and the diagram has one view. Changing the theme while a diagram opens no longer restarts the import.
- Searching a large library in Cards is faster after a short scroll. When the top of the grid is in view, the dashboard skips distant matches unless Tab needs to return to one.
- HTML review links can load faster on slow connections. The server can compress pinned HTML pages of 1 KiB or more when the browser accepts gzip.
- When your library reaches its file limit during a batch upload, the dashboard stops sending new files. You can still update existing files and retry the rest after making room.
- Large Markdown files publish faster and use less memory when the server can take the title from a short heading on the first line.
- When you return to the Library tab, the dashboard checks for changes without downloading the file list again if it is unchanged.
- Open dashboards share a file list when they refresh in the background every 30 seconds. A refresh can reuse a running or finished list that started less than 5 seconds ago, so it may miss a recent change made on disk or through another server. Changes made through this server show on the next refresh.
- On SQLite, the dashboard refreshes faster when nothing has changed. It checks for writes instead of reading every file record twice.
- `artifacts publish` checks for a file with the same name without downloading the whole library. This speeds up publishing over slow connections.
- **React pages open faster, mostly on phones.** A JSX or TSX publish now builds the page's Tailwind stylesheet once, and the viewer sends it with the page. Readers' browsers no longer download and run Tailwind for classes written in the file, and React's files load at the same time. On a phone-speed processor the page is styled 2 to 3 times sooner. Pages whose code names `tailwind` or puts class names together while it runs, such as `` `bg-${color}-500` ``, and pages published before this release, use Tailwind in the browser as before. An element with a class the file does not spell out stays hidden until Tailwind has styled it, for at most 3 seconds. A publish takes about 45 ms longer. See [JSX/TSX artifacts](docs/formats.md#jsxtsx-artifacts).
- Download everything reads several files at once, so large libraries download faster on S3. If you cancel, the server stops asking storage for files.
- Sending an answer is faster when the owner has many unread answers on the same file.
- **See it** skips downloading the current file when the comparison is incomplete, even for versions under 1.5 MiB.
- **See it on a large older version opens much sooner on a slow link.** When the dashboard cannot rebuild the whole version, it no longer downloads the current file first. It shows the same first 4 KB as before. A large HTML file's miniature no longer downloads a source over 1.5 MiB that it cannot draw. The dashboard asks the source download with `?preview=1` and gets an empty 204 answer above that size. Downloads without the flag, one-time download links, Trash and visitors get the file as before. If the file changes while See it is loading, it shows the first 4 KB instead of mixing in the new text.
- Waiting in **Connect** for a tool's first file, and waiting for an automatic preview after a publish, no longer download your whole library every few seconds. Most checks read only the newest few files. On a slow line with a big library, the dashboard stays usable while it waits.
- Dropping the same files again is faster. The dashboard can check several names without reloading the whole library for each file.
- The dashboard uses less memory after repeated searches in a large library. Unfinished title edits stay in place when you change the search.
- **Large libraries open faster.** The library, Trash, folders and first steps read a file's record again only when it changed, also when another server or process changed it. A refresh with nothing new is answered before the list is built. On S3 this needs a store whose listing and reads send the same strong ETag for a record. A store that sends none, or weak ones, reads every record on each list, as before.
- Repeat visits to large HTML pages in the viewer load faster on local, git and S3 storage. The server can confirm that the browser has the current page without reading the whole file again.
- Publishing several JSX or TSX revisions in a row is faster. The server reuses the React compiler for up to 200 pages and stops it after 30 seconds of inactivity. A new JSX or TSX publish whose syntax tree is nested more than 256 levels deep, parentheses included, returns a `react_compiler_limit` error, whatever pages the compiler handled before. Real pages stay far below that. Pages already stored, and their pins, open as before.
- Switching between projects is faster when the sidebar lists thousands of projects.
- In Chromium, **New file** opens faster when you paste or resume a draft with thousands of lines and no notifications are showing.
- In List, pressing End reaches the last matching file faster in large libraries. The dashboard draws skipped rows as you scroll to them.
- Typing in the Projects picker is faster when the next letter leaves the same projects in the same order.

### Fixed

- After you close a file preview and switch projects, the dashboard releases the old file grid so your browser can reclaim its memory.
- You can now tap a large picture to zoom in while it loads. Previously, the viewer could ignore the tap until the download finished.
- With automatic previews on, **Draw one** and **Draw again** give your picture priority during a large upload. Requested pictures take turns with background previews. In a test with 200 HTML uploads, the last file's picture took under a second instead of about a minute.
- Opening a large S3 library or checking Trash uses less memory. Each list now limits how many records it reads at once.
- Typing in the Library search box no longer freezes the page in a big library. With 10,000 files one letter could take about 6 seconds.
- Returning to the dashboard's tab is faster in a big library. When no file changed, the server answers that the list is the same instead of sending it again: with 10,000 files that saves about 400 KB. A file's versions, links and answers now arrive gzipped.
- A big library opens, refreshes and searches without freezing the page. The Library draws the first 240 files and more as you scroll, so with 30,000 files the page no longer stops for about 9 seconds every 30 seconds. Your browser's find in page sees only the files drawn so far: use the Library search box for the rest.

## 1.11.1

A small one. Nothing to do before you upgrade from 1.11.0.

### Added

- **Connect shows how to sign in without a key.** With `MCP_OAUTH=1`, it has the steps for Claude Code, Codex, T3 Code and Hermes Agent. The page says when the tool has signed in. See [Sign-in for MCP clients](docs/auth.md#sign-in-for-mcp-clients).

### Changed

- **Codex with a key by hand.** The command in **Connect** writes the server into `~/.codex/config.toml` itself. `codex mcp add` opened a sign-in first on a server with `MCP_OAUTH=1`.

### Fixed

- Pressing **New version** as soon as you open a file no longer warns that someone else changed it when nobody did. On a slow line the button now says that it is opening.

## 1.11.0

Pictures are a format of their own, agents publish from disk, and a client's yes comes first. Read "Before you upgrade" first.

### Before you upgrade

- **Check websites you replaced from New file.** In 1.10.0, choosing **Private** in **New file** while replacing a public website of the same name left it public. Look at who can open such websites.
- `artifacts deploy <folder>` now leaves out hidden files, env and key files, and links that lead out of the folder. It names them on stderr. A script that needs those files adds `--include-hidden`. See [What deploy leaves out](docs/cli.md#what-deploy-leaves-out).

### Added

- **Publish a picture.** PNG, JPEG, WebP and GIF are a format of their own, `image`, up to 7 MB: drop, choose or paste one, or send it through the API, CLI and MCP. A visitor sees the whole picture, and one tap shows it at full size. It has review links with answers, versions, and a field for what it shows. SVG is not taken. A server with `ALLOWED_TYPES` set takes pictures only once `image` is in the list. [Pictures](docs/formats.md#pictures).
- **A photo published on its own does not tell where it was taken.** The location in a JPEG, PNG or WebP is removed at upload, with the camera maker's notes, without encoding the picture again, and the answer says so.
- After publishing a picture, one field asks **What does the picture show?**, for a client who cannot see it. It is offered once and goes away when you go on. Until it is filled in, the client hears "Picture without a description" and the title, not the title alone. `alt` sent with a new picture through the API is kept, not dropped.
- Describe a picture with `--alt` in the CLI or `alt` in the four MCP publish and update tools. The answer tells you when location data was removed or the previous description stayed.
- **Agents publish from disk.** An agent set up with `artifacts connect` has `publish_path` and `update_from_path`: a page or document, a folder or ZIP as a website, or an app build, without the command line. They read only the folder the agent was started in, leave secrets out and list them. A new file is private, and they add to what others can open only when the call says so. See [Publish from disk](docs/mcp.md#publish-from-disk).
- **Sign-in for MCP clients, off by default.** With `MCP_OAUTH=1`, Claude Code, Codex, Hermes Agent and T3 Code can ask for access and you allow it once on your own dashboard, without a key. The client renews it by itself for up to 90 days. It can publish, works on `/mcp` only and is one row under **Connect**, where you can end it. See [Sign-in for MCP clients](docs/auth.md#sign-in-for-mcp-clients).
- **Hear about an answer.** Set `EVENTS_URL` and the server sends a `POST` there when a client answers, with no title, link, name or words in it. Off when unset. [How to set it up](docs/configuration.md#events). Opening `#answers` while one new answer waits now opens that file.
- **A yes stands first.** The page of the file opens with who said yes, their words and which version it was about, and **Delete** moved to the corner of each answer. The card says **Said yes**, or **Yes to Mar 3 version** when you have published a newer one. A yes stands while it is the newest answer and no request for changes to that version is open.
- **Your client's yes is there when you arrive.** Coming from the email, the flame and the sentence stay on the page of the file. They closed before anybody could read them.
- **A client keeps their answer.** After sending, **Copy my answer** copies the title, the date of the version, the decision and the note, with no address in it. The client is told who can read the answer and that it does not replace a signature, and the owner is told beside a yes to get one if they need it.
- **What you typed survives a session that ends.** Text in New file, in the paste box of Search or run, and in a new version is kept in that browser tab. After you sign in, the dashboard offers it again. It goes when it is published, when you discard it and when you sign out, and another account never sees it. A chosen file cannot be kept, so its name is. A text too large to keep says so and can be copied.
- **Two links, said clearly.** A file has **Copy live link** (was Copy link) and **Copy review link** (was Ask for an answer), also in the result of a publish, in a card's menu and in the command palette. The lines under the two buttons say what each gives: the latest version with no answers, or this version with answers until a date. A password file asks first, because a review link opens without the password.
- **The first link comes with its message.** After the first link a library copies, **Copy with a message** puts the title, the link and "no account needed" on the clipboard, once.
- **The client is asked what they think.** Beside the answer button: "What do you think?" and until which day, with the hour when the link ends before 6 PM where the client is. The version and the hour are behind the three dots. A link that takes no answers is called **Saved copy**.
- The answer sheet asks "Add a note (optional)" after **Looks good** and "What should change?" after **Needs changes**. The sheet that drops into the fire after a yes has a tick on it.
- **A public picture shows itself in a chat.** A link to a public picture shows the picture in Slack, WhatsApp or iMessage, unless you set a preview address of your own. A large one needs the small copy the dashboard draws, when you publish it there or open its page. A private, password, turned off or ended file shows what it did before.
- **A large picture on a slow line.** The page of a picture says "Opening the picture, 4.8 MB" over its lower edge while it comes down, and what has arrived stays in sight.
- **An iPhone photo goes up from Safari.** A HEIC photo that you give the dashboard in Safari is saved as a JPEG, without its location. Other browsers say what to do, as before.
- **Your first month.** On the first visit a month after the first file, the dashboard says once how many files and answers there were. A server that is already older than 60 days says nothing.
- **A page that shows nothing is named.** After publishing an HTML page with no words, script, style, picture or form, the dashboard says "This page looks empty. Open it before you share it." It is published all the same.
- `artifacts publish` and `deploy` warn when a file looks like a secret.
- `GET /api/config` names the largest upload of each kind in `limits.max`.
- ZIP and app uploads accept passwords in `X-Artifact-Password`. The artifact list advertises support, and older clients can still send a password in the query string.

### Faster

- **The library opens sooner.** The page asks for your files from its first lines, sends a third less before the first cards, and fetches Connect when you go there. At 400 kbit/s, 300 files show in 6 seconds instead of 9.5.
- **Search from the first moment.** A press on "Search or run", or Cmd or Ctrl+K, opens the box before the page has finished loading, and keeps what you type. The library's search field keeps it too.
- **Your file goes first.** Card previews are read two at a time and only for cards on the screen. Opening a file, searching or publishing goes before them, and they carry on when the line is quiet.
- **A lighter headline font.** The font of the headings is half the size, 42 KB, so pages arrive sooner on a slow line. The letters look the same.
- **Copy answers at once.** While a private link is being made, the button says "Copying…" and a second press does nothing. A link that does not come says "Not copied" there, and you can press again.
- **Pictures and PDFs upload faster.** The dashboard sends the file as it is, not as text a third larger. The API takes it so too, on `POST /api/artifacts` and `PUT /api/artifacts/:slug`, and JSON works as before.
- The CLI and the two tools that read from disk send pictures and PDFs as bytes when supported. Older servers still get base64. Website and app passwords move out of the address when the server accepts a password header.

### Changed

- **One name for each thing.** **Live link**, **Save a copy of this version** (was Pin this version), **New version** (was Publish a revision), **End of the link** (was Address, in New file and Rename link), **Connect your terminal**, **your agent**, **Download my files**, **letters, numbers and dashes**, and **Your account** in a hosted copy (was Plan and billing).
- **One name for the review link.** The section on a file's page is **Review links and saved copies**, and no screen says "pinned link". The API and the docs still say pin.
- **Each link says its own end.** **Share** is now **Share live link** and stands with the live link. Under each button: what the link gives and until when. A date less than 300 days away has no year. Several files published at once say what they share once, and each row only what differs.
- **Every copy button says what it copies.** In the list of links on a file's page: **Copy Round 1 link**, **Copy Round 2 link**, or **Copy this link** under a name of your own. **Copy review link** stays the button for the version there now.
- **One sheet at a time.** The sheet with your review link replaces the one that says your file is live, and **Copy with a message** stands with the link, above **Done**.
- **A second answer does not replace the first.** A client who has sent an answer reads beside **Send another** that both stay, and that something urgent is best told to the sender directly.
- **Closing a link promises less.** Changing, turning off, ending or deleting a link says that it stops opening, and that someone who already opened the file may still see it or have a copy. It no longer says that open browsers lose it at once.
- **A full storage says the numbers.** A file that does not fit says what it needs and what is free, and offers **Review storage** when something takes the room. Trash and earlier versions are named only when they hold something, also in the answer of the API.
- The list of next steps names a file by its title, not also by its file name.
- **Signing in from another service says where.** The card shows the kiln, names the place your account is, and its one button goes there.
- **A closed hosted copy says so in one name.** **Your Dropkiln is closed. Links you shared do not open.** Each card says how its file is set, and a file's page no longer says when links you copy today would end.
- **Room left** says "30 GB of storage left", and counts files as 1,500. **About** shows the kiln and says **Dropkiln, version** also where your own name stands elsewhere.
- **One blue in the dark.** The main button on a client's page, the password page and the other pages around a file is the dashboard's blue with white letters. An accent colour of your own looks as before.
- What a client or a tester reads shows dates as March 17, 2027.
- In a hosted copy, the words about keys no longer mention a password, and the link to help is called **Common questions**.
- A hosted copy opens light or dark as the service it came from did, until the owner chooses in the dashboard. See [sign-in from another service](docs/auth.md#sign-in-from-another-service).
- On a phone the title of the file stands below **Answers**, and the hint about a signature is said once.
- On a server that does not take pictures, a picture that is refused says what to do: save it as a PDF.

### Easier with a keyboard, a screen reader or large text

- **The good news leaves room.** At 400% zoom and on a phone on its side, the card that says your client said yes is part of the page instead of lying over it. It scrolls away, and one press closes it.
- Opening Trash is no longer read out from top to bottom by a screen reader.
- With several review links, a screen reader hears which link **Stop answers** and **End it** are for.
- At 400% zoom, the bars at the top and bottom no longer cover what has the focus.
- A screen reader hears "Copied." after **Copy link** and **Copy my answer** on a client's page.
- The words on the password page grow with the letter size a reader has set in their browser.
- A page opened from **Search or run** takes the focus to its title.
- After **Undo** the focus is on the file that came back, and after **Back** it is on the file that was open, at the same place in the list.
- Tab goes from the chosen file in the library to its menu button, and the first time somebody arrives by keyboard a line says that arrows move between files.
- At 300% and 400% zoom, and on a phone on its side, the answer sheet opens with the first choice in sight.
- In the forced colours of Windows, every button and field of the dashboard and of a visitor's pages has an edge, and what is chosen is filled with the system's highlight.

### Fixed

- **A newer website takes the settings you chose.** In 1.10.0, a website from **New file** that replaced a live one of the same name changed only its files and, if you chose one, its password. **Private**, **Public**, the title, project, tags and end date were not set, although the dialog said so. They are now, and a website that closes does so before its new files arrive. Passwords of websites and app builds go up in a header, not in a second request.
- **A lost reply is not called "not sent".** When a client's answer went out and no reply came back, the browser remembers that until it is confirmed. If the link ends in between, the page says that the answer may have arrived and offers to copy it. Sending it again still stores it once.
- **Signing out leaves nothing behind.** The dashboard starts again from nothing, so the next person at the computer sees and hears no file name or client name. A session that ends by itself clears the messages and puts the focus on the way back in.
- **A full or read-only storage says so.** When the storage refuses a change, the API, MCP and CLI answer `507` with the code `storage_refused` instead of "internal server error", and the log has the reason. An S3 store that answers `507` is not asked again for half a minute. [All codes](docs/api.md#errors).
- Publish and copy requests with a non-text title return `400 invalid_request`. Older files with such a title show their slug on the page and in the library.
- **Download everything** works on Node 22.0 and 22.1 too.

## 1.10.0

A new dashboard, answers from clients without an account, and agents that connect with one command. Read
"Before you upgrade" first.

### Before you upgrade

- Update the server before the CLI and your scripts. The new CLI stops when an older server cannot do what an option asks.
- A change with an old `updatedAt`, `createdAt` or revision used to succeed and now returns `409`. A ZIP replacement of a site in Trash and a request for a file with a damaged record returned `404` and now return `409`. The answer has a `code` such as `changed_elsewhere`, `content_changed`, `artifact_in_trash` or `record_damaged`. [All codes](docs/api.md#errors).
- `artifacts publish` and `artifacts update` print the revision of a single file on stderr. The link stays alone on stdout.
- **Password files:** the API, MCP and CLI now give the link without the key. A script that sends that link to people who do not have the password must ask for `url_without_password`.
- Browsers may now keep a copy of private files and ask the server before each use. Set `PRIVATE_NO_STORE=1` before the update to keep the old behaviour.
- A file with a damaged record now takes a place under `MAX_LIVE_FILES`. A full server can refuse uploads until you repair or remove it.
- **Docker Compose:** every setting in `.env` now reaches the server. Until now most of them, such as `CONTENT_URL`, `STORAGE_LIMIT_MB` and `STORAGE_BACKEND`, were dropped without a word. Look through your `.env` before you update: a storage backend you once wrote there now counts.
- `/llms.txt` and `/openapi.json` answer without a key. They show your address, formats and limits. Set `AGENT_DOCS=off` to turn them off.
- Stop the server and take a complete copy of your storage first. With SQLite copy `artifacts.db`, `artifacts.db-wal` and `artifacts.db-shm` together: the first one alone can be empty. [How to update](docs/deploy.md#update). If you go back to 1.9.2, [only read there](docs/deploy.md#go-back-to-an-older-version).

### Added

- **One press is one version.** A new version whose answer got lost is checked by its own id: "Your version is live." only when it is, "Compare versions" when somebody else wrote, and no second version on another try. Sending a file whose name is taken asks first, also when the file is new to this tab, and the same content says it is already in your library. Replacing a file with review links from the library says what they still show and copies a new one.
- **A revision reaches the client who asked for it.** "Publish a revision" under an answer shows what was asked, says what their pinned link still shows, and copies a new review link or the live one. Send stays in view on a small phone. Undo after making a private file public brings the sent links back.
- **Answers you cannot miss.** New answers from clients show in the sidebar, the tab title and the greeting, a "Looks good" arrives once with the flame, and a sent link that is about to end is named with a button that copies a new one.
- **The command palette.** Cmd+K or Ctrl+K now searches with filters and plain sentences, previews the file you point at, and offers its actions: share, rename, move, tag, access, end date, versions and Trash, for one file or several. It manages projects and keys, restores from Trash, makes short links, publishes what you paste or drop, and walks through connecting a tool. On a phone it is a sheet from the bottom. [What it can do](docs/command-palette.md).
- **Every server explains itself.** `/llms.txt` tells an agent how to connect and what the server accepts, and `/openapi.json` describes the routes a key can call. Both answer without a key and show only the address, the formats and the upload limits. `AGENT_DOCS=off` turns both off. `node scripts/agent-docs.mjs <folder>` writes the same answers as files, for something that answers in the server's place. `robots.txt` lets a reader fetch those two. See [what a server says about itself](docs/api.md#what-a-server-says-about-itself).
- **`artifacts doctor [address]`** says why publishing does not work from this computer, one line for each check with what to do: address and certificate, the server, `BASE_URL`, the key or saved connection, agent access, uploads and room, where links open, the agent entries (each one started as the agent would), another `artifacts` in `PATH` and Node. It changes nothing, stops after 30 seconds, `--json` prints the same as an object, and it exits `1` when something needs doing. What a server says never becomes part of a command or an instruction. See [When something does not work](docs/cli.md#when-something-does-not-work).
- **`artifacts connect <address>`** sets up Claude Code, Codex and OpenCode on macOS and Linux. You allow it once in the browser and never copy a key. `artifacts disconnect <address>` removes the entries and the key. See [Connect your agents](docs/cli.md#connect-your-agents).
- **A file's page is about its link.** Title you can edit in place, the link with Copy link, one sentence on who can open it and until when, and the page itself. Rare actions sit closed at the bottom.
- **The real page, not a drawing.** HTML and Markdown files show themselves on their page, on cards and after a publish, in a sandboxed frame that runs no scripts and loads nothing.
- **New version** from a button or by dropping a file on the file's page, zipped sites too. If the file changed elsewhere, what you chose is kept and you can look at the other version first.
- Compare any earlier version line by line, see it, or bring it back.
- **Ask for an answer** in one press, beside Copy link and in the result of a publish: a pinned copy of this version, its link already copied, saying which version, who can open it and until when. Read or delete the answers on the file's page.
- **Undo brings everything back.** Within ten minutes of a move to Trash, Undo restores the file, the links you sent and the pinned copies. Turning a file on again within ten minutes restores its pinned copies. A later restore keeps private links dead, says so first and offers a new one.
- Pinned copies can have a name, such as who it is for. Only you see it, and every question about a copy uses it.
- A private file with an end date gets links that last until that date. **File ends** and **Links you copy today end** are two things with two names.
- An address that only its own computer can open says **Copy for testing** on every screen.
- A pasted web address keeps who can open it and offers a short link. A dropped file with the name of a live one shows that file and asks which you mean. A paste never replaces an unfinished form on its own.
- App builds: the dashboard can keep the current build when a new one cannot be installed.
- Changes on a file's page save themselves. A change made somewhere else is reported instead of overwritten.
- The New file form keeps what you typed, says each mistake under its field and keeps Publish in view. Publishing a zipped site over the same name offers to update it.
- `GET /api/artifacts/:slug/page` gives the signed-in owner the finished page of a Markdown file.
- `node scripts/preview.mjs` starts a throwaway server with made-up files, for working on the design. It can also take screenshots of every screen.
- **Download everything.** `GET /api/export` sends one zip with the original of every file: projects and zipped sites as folders, Trash in its own folder, clients' answers and pinned copies beside their file, and `files.json` that lists what each path is. It works with every storage backend and on a `closed` server. One runs at a time, and a download you leave or lose does not block the next one. A file that cannot be read is named in `files.json`, and the download fails if the server cannot list the files. See [Getting your files back](docs/api.md#getting-your-files-back).
- `GET /api/trash/:slug/source` downloads a file that is in Trash.
- `?download=1` on `/a/:slug/source` sends the source as an attachment.
- `GET /api/usage` says how the used room divides: current files, earlier versions, previews, pinned copies with their feedback, and Trash. It still answers when the files cannot be counted.
- The owner dashboard can read server and help settings, remember visits and getting-started steps, and send feedback to a configured address.
- GitHub issue templates for bug reports and ideas.
- **Connect starts with one command** for Claude Code, Codex and OpenCode on macOS and Linux, with your server's address in it. The key steps stay behind **Do it by hand**, on Windows and for every other tool. OpenCode is new in the list.
- **The page that approves a terminal** shows the computer, the code and the warning right above **Deny** and **Allow publishing**, without scrolling on a phone or a desktop. A code goes on by itself, and a pasted terminal line works.
- The list of keys marks a key **Made by artifacts connect**, and **Connect** has a link to enter a code from your terminal.
- **Approve a terminal in the browser.** `artifacts connect` asks your server for a key, you enter its code at `/connect` and approve, and the terminal collects a `publish` key once. No key to copy. See [Connect a terminal](docs/auth.md#connect-a-terminal).
- **A first run that says what to do.** An empty library is one sheet: choose a file, paste text, or publish a sample page about private links. It lists only the formats your server takes.
- **The result shows your page.** After a publish you see it small, with Copy link, Ask for an answer, Open, who can open it, until when, and a way to change that.
- **Getting started.** Next steps sit above your first files, name the file they are about, and let you put your name on what clients see. Hide them with one press, or bring them back from Help.
- **Welcome back.** On a later day the library says what is new since your last visit and which links end this week.
- **Help and feedback** in the sidebar, the account menu and search: the guides, keyboard shortcuts and a short form. Unexpected errors offer "Report this".
- A hosted copy opens like a door the first time you arrive.
- **Settings in sections.** You, Room left, What people see, Your name and logo, Your files and About, each with its own address. On a phone they open one at a time from a list.
- **Room left** shows files and storage as two bars, what uses the storage and the largest files.
- **Upload your logo** from your computer or phone, and see the shared page, password page and broken link as a client does.
- **Download everything** has a button. Turned off and ended files and files in Trash have a Download button too.
- At your first share, one line says how a client sees who sent it, with a way to add your name and logo.
- Notices on every screen say when the account or server is closed, paused or nearly full.
- **Sign out here** ends one browser's sign-in and leaves the others.
- Try the server on your own computer with one command. The [local demo](examples/local-demo/README.md) has three sample files, a private link and a pinned draft. It leaves an existing install alone, and a second command removes everything it made.
- Try a [private handoff between two MCP clients](docs/mcp.md#hand-a-private-draft-to-another-agent) with a sample print queue. Keep both edits, check the original link and rotate it after review.
- Keep a working tester link when a new build cannot install. Pass `--require-installable` in the CLI, or send the build to the `/app/installable` routes. An expired, missing or App Store profile, a server on plain HTTP, or a bundle that gives no APK is refused, and the current build stays. APK and desktop files have no such check. [What the server checks](docs/formats.md#refuse-a-build-that-cannot-install).
- `artifacts deploy --upsert` creates a preview only when the server confirms the slug is free. Use `--json` with deploy, publish, update or delete in scripts. Exit code 3 means the server confirmed that the file does not exist, also without `--json`. The [PR workflow](docs/ci-preview.md) updates one comment and keeps private links out of logs and comments.
- Publish the Playwright HTML report of a pull request with a [ready-made GitHub Actions workflow](docs/ci-preview.md#pattern-c-playwright-report-per-pull-request). Each push updates the report at the same link, also when tests fail, and it closes 14 days after the last run. The workflow keeps traces, the author's email address and the diff out of it, unless your Playwright config turns Git capture on. A [sample project](examples/playwright-report/README.md) with one failing test lets you try it first.
- Search drafts by title, slug, project or tag over the REST API, MCP or CLI. Exact titles and slugs come first. MCP and CLI searches return up to 20 matches by default and can include nested projects.
- Pin a current or earlier HTML, JSX, TSX, Markdown, BPMN or PDF version with the REST API, or the current one with the `pin_artifact` MCP tool. Each private link keeps that version until it expires or you revoke it. See [Private pins](docs/api.md#private-pins).
- A pin can accept feedback. Reviewers press **Give your answer** on the pinned page and send a note, "Looks good" or "Needs changes", and it stays with that draft after you save the next one. Read and delete responses over REST, or read them with the `get_artifact_feedback` MCP tool. It is off until you turn it on for a pin. A response shows that somebody had the link, never who. Pins and feedback count toward a [storage limit](docs/deploy.md#limits).
- Source reads now include a revision. Send it with an API, MCP or CLI update to catch edits made since you read the file.
- **Every refusal says what it is and what to do next.** REST, MCP and the CLI give the same `code`, a `next_step` for an agent and, where they help, `docs_url` and `retry_after`. A missing, unknown or ended key and a missing scope each have their own code. [All codes](docs/api.md#errors).
- **Agents know how to use the server.** The MCP server sends short instructions when a client connects, and every tool has a title and labels that say if it only reads, can end something, is safe to repeat or can open a file to more people. [What an agent is told](docs/mcp.md#what-an-agent-is-told).
- `rotate_artifact_link`, an MCP tool that replaces the link of a private or password file.
- The MCP guide covers OpenCode, and Claude Code and Codex without saving the key in their settings. The [publishing skill](docs/mcp.md#publishing-skill) works in every client and says what to do when a key stops working.
- When you return to an open draft, one line says that a newer version exists and offers to show it. Your place and anything you typed stay until you choose to load it. It also says when you can no longer open the draft. This works in the viewer frame and on Markdown, BPMN and PDF pages.
- `GET /api/artifacts/:slug/versions/:id/compare` shows which lines a restore would change in the current file. Send its `revision` with the restore, and the server refuses it if the file changed meanwhile.

### Changed

- **The link of a password file now asks for the password.** Publish, update, rotate, rename, duplicate and every other answer of the API, MCP and the CLI give the plain address as `url`. Before, they gave a `?k=` link that opened the file without the password. Scripts that used that link must ask for it by name: call `GET /api/artifacts/:slug/link` and read `url_without_password`, pass `--without-password` to the CLI, or call `get_artifact_card` with `withoutPassword: true`. Private and public files do not change. See [visibility](docs/api.md#visibility).
- A bad address for a file, and a zip with no `index.html` at the top, say what to do in plain words. The status and the code do not change.
- React and BPMN pages load their viewers from Dropkiln. Dropkiln compiles JSX and TSX on publish and reports outside imports the reader still needs. React pages from before this version are compiled when somebody first opens them after a start, so that first view takes longer.
- **The work comes first on a shared page.** The toolbar is one slim row with your name and the title. Download for a page or a document moved into its menu.
- **A pinned copy says what it is** in plain words, with the day its version is from. It looks calm, and Download there never gives the live file.
- **Answering takes seconds.** The answer sheet sits beside the work on a computer and under it on a phone, keeps a note through errors and reloads, and hands it back if the link ends.
- A pinned HTML, React or Markdown copy now runs apart from the page around it. Its browser storage lasts until the page closes, and it cannot go full screen. [Private pins](docs/api.md#private-pins).
- **App install pages** say when the link got a different build, and have **Report a problem**, which copies the build details for a tester to send you.
- **Room left** counts pinned copies and notes, and says when a damaged record takes a place under the file limit.
- The usage report switch shows where reports would go before you turn it on, and says when no address is set.
- A new key leaves the screen when you leave Connect or sign out. Removing one of two keys with the same name asks first and says which.
- The library card an agent shows has the same look as the rest, and says when more files match.
- **A library you can read at a glance.** A card shows the picture, the title, the file name, who can open the file and when it changed. A mark appears only for a password, a file that is off, or one that ends.
- A file with no preview picture shows a drawing of its type, not a made-up chart.
- **The list has rows of one height** that fit from a tablet up, and a list of its own on a phone.
- **One View control:** Cards, Small or List. On a phone, sort, view and filters sit behind one button.
- **The list stays current** when you come back to the tab and while you look. A file that arrived waits behind "1 new file", and files new since your last visit are marked.
- **Move to Trash is immediate,** with Undo. Restore no longer asks. **Delete for good** names the file first. Links to private files stay off after a restore, unless it is the Undo of the move.
- **A change to many files says what happened.** It offers Undo where the change can be undone, or names each file that did not change, how it is now and why.
- Search puts the exact name first, in the library and in Search or run.
- "Disabled" is now "Turned off", and "Expiring soon" is now "Ends soon".
- **Calmer dashboard colours.** White paper in the light theme, clearer outlines and grey text in both, and a brighter primary button in the dark theme.
- **One look across the dashboard.** Buttons, fields, checkboxes, menus, messages and dialogs share one set of sizes and spacing. A dialog's buttons stay in view while it scrolls.
- **The sidebar shows what you have.** Recent, Starred and the other views appear once they hold something, and Help has its own entry. "Unfiled" is now "No project".
- **Buttons answer.** A working button says what it is doing, "Copied" shows in the button you pressed, messages move out of the way, and Undo shows how long it stays.
- **An update keeps the file's type.** Over the API and MCP, an update that leaves `type` out used to turn a Markdown, React, BPMN or redirect file into HTML and delete its source. Scripts that relied on that must now send `type: "html"`.
- The MCP tools that change access, expiry or the address of a file return the link that works now, also in `structuredContent`. `enable_artifact` does too.
- A refused MCP tool call has its fields in `structuredContent`. An internal failure there no longer shows its details to the client.
- An unknown `/api` path and a source that cannot be read answer with JSON instead of a page. A browser that opens a source link still gets the page.
- The CLI prints the reason of a refusal in words instead of the JSON the server sent.
- **Connect is three steps.** Pick your tool, make a key named after it, and paste one finished command or file with your address and key in it.
- Connect watches for the first page from the new key and says when it arrives.
- When uploads are paused or the account is closed, Connect says that a key works again once uploads do.
- Keys say what they may do and when they were last used. Removing one that was not used this week can be undone.
- A new key has no end date unless you give it one.
- Toolbar and Markdown settings save by themselves. Name and logo have one Save button that appears when something changed.
- A new inline logo or icon must really be that kind of picture, and may be up to 49152 characters (was 8192).
- **The dashboard loads far less on a repeat visit.** Its styles and scripts are separate files that your browser keeps until they change. The page itself is still fetched each time.
- The password, not-found, Markdown, PDF, BPMN, app install and toolbar pages use the fonts your server already serves. They no longer load anything from Google Fonts, so their lettering looks a little different. Pages you upload can still load Google Fonts.
- **The pages a recipient sees.** The password, not-found, expired and app install pages and the viewer toolbar share one new look, with your name and logo on them, on a phone too. With neither set they show a small Dropkiln mark. The headings use everyday words, and no page shows a status number.
- **Password page.** It has Show password, keeps what was typed after a mistake, and says what went wrong under the field.
- **Toolbar.** Download for HTML, Markdown and PDF files (not for a PDF with downloads off), Hide toolbar and Show toolbar in place of Hide and Frame, and a light and dark button in place of Auto. It never sits on top of the file.
- **Private links.** A browser that opened one before and returns without its key is told to reopen the original message.
- **Link previews.** PDF, diagram and app pages name the sender too. With a product name set, a file with no description gets "From" and the name.
- **App install pages.** They say who published the build, and warn that removing an app can delete its data.
- The built-in accent on these pages is now Dropkiln ink blue, as in the dashboard.
- Repeat visits to shared files and the dashboard file list can reuse an unchanged copy. Access is checked on every visit, and large text files are sent with gzip to browsers that accept it. Set `PRIVATE_NO_STORE=1` to keep browsers from storing private files.
- The signed-in owner and a `full` key can now download a file that is turned off or expired, with `GET /api/artifacts/:slug/source`. Visitors and `read` or `publish` keys see no change.
- A full library and a taken address are now different errors. The answer has a `code`: `no_room_files`, `no_room_storage` or `name_taken`. The status codes are the same as before.
- The server starts faster, so a sleeping copy answers sooner. The Docker image prepares Node's compiled code while it is built, and MCP and the zip, markdown and BPMN readers load on first use.
- Installing the CLI from GitHub now leaves docs, screenshots, tests, examples, scripts and CI files out of the installed package. Git still downloads the repository.
- The Docker quick start builds from source with Compose. After each image push, CI tests a signed-out pull and fails if the image is private.
- The quick start runs on localhost from start to finish. It uses a Publish key and shows the complete private link. The prebuilt image example also starts on localhost.
- `server.json`, the entry for the MCP registry, now carries the Dropkiln name and the image of its own release. It lists the port, storage volume and key header a client needs to start the server and connect. The server name stays `io.github.anvilnine/artifacts`. The README drops its registry badge until a lookup shows the entry. [What the entry starts](docs/mcp.md#start-from-the-registry-entry).
- The README compares free self-hosting with the planned paid Cloud pilot and links to the pilot plan. It no longer promises custom domains or managed backups. It also lists the desktop packages that 1.8.0 added.
- Project names can have `,` `&` `+` `(` `)` and apostrophes, as in "Smith & Sons" and "O'Brien".
- The CLI says more when something is wrong. A folder or ZIP given to `publish` names the `deploy` command, a file type that cannot be published says so, and a second publish of the same file names the first one with the command that replaces it. The `next:` line for agents shows only without a terminal.
- A refused address says what is wrong with it. A file that does not fit says when it is stored twice, as sent and as the finished page.
- With [sign-in from another service](docs/auth.md#sign-in-from-another-service), `LOGIN_TICKET_SUBJECT` names the one person whose tickets this server accepts.

### Fixed

- **Mermaid 11.17.2.** The diagrams in Markdown pages use the version with the published security fixes. Older phones get 10.9.8, which has them too.
- **Older phones can open and answer.** In Safari 15.4, Chrome 100 and Firefox 100 the menu stays shut until pressed, an answer is sent, a send that fails offers **Copy my answer**, and React pages and pinned copies draw.
- **A newer browser, said in words.** Before Safari 16.4 the dashboard says it needs a newer browser instead of staying grey, and signing in on Firefox 97 no longer reports a lost connection.
- **Small phone layout fixes.** A list row and the end date on a card are no longer cut, the Copy and result buttons stay on one line, lines in a text box no longer touch, a long dialog keeps its title and close button in view, the tab strip shows that it goes on, and the bpmn.io mark can be read in the dark.
- **A password says what it does not cover before you set it.** With pinned links on a file, the form says they keep opening without the password, and shows them.
- Times in the sentences about a reviewer's link are written like every other time on the page.
- A dashboard nobody has used for five minutes stops asking your server for the list, and catches up as soon as you return.
- Move, Turn off and Move to Trash from a file's menu leave the keyboard on that file, or the next one when it left the list.
- A client reads who can see their answer, and that it cannot be changed, above the choices. On a small phone the send button used to cover it.
- With large text, the labels at the bottom of a phone grow too and take two lines.
- With large text, the lines of a search result no longer run into each other.
- Connect, Settings and Trash show their heading at once on a slow line.
- A pinned link that ended keeps its line for 30 days, says when nobody answered, and makes a new one under the same name.
- The next review link for somebody keeps their link's name: "Acme, June, round 2".
- A card says "Needs changes" when the newest unread answer asks for them, instead of "1 new answer".
- On a file's page each change is said once: a typed end date and a change of who can open it no longer add "Saved" to their message, and the Undo of Turn off sits in the warning itself.
- Undo after "Now private" says that the file is public again.
- A file that is too big for the server says so and names the limit, instead of asking you to empty a Trash that holds nothing.
- **A link past its date says it ended.** A client who opens a private or pinned link after its end reads "This link has ended" instead of "This link does not work". Any other link answers as before.
- **The first file an agent publishes shows up.** An empty library that is open shows it as soon as it sees it and says it is there, instead of keeping it behind a button nobody could see.
- **A yes says who and to what.** The message, the page title and search name a file as its card does, so two files with one title stay apart, and they name the client when the client typed a name.
- **One press is one file, and you see whose file you copy.** An upload that gets no answer is never called nothing: "Check the library" says whether it is there, and a second try makes no second file. Files with the same title show their project on every screen, a React page called `App` takes its file name, and Trash can be emptied in one step.
- A private link that a rename had ended worked again when the file was renamed back. It stays ended now.
- With SQLite, a copy of `artifacts.db` alone could be empty, also after a clean stop. A clean stop of this version puts everything into that file.
- When storage did not answer while somebody opened a link, the whole server stopped. That request answers `500` now, and the server stays up.
- **Slow, broken or full, the dashboard now says so.** It draws at once on a slow line and never takes a lost answer for being signed out or for an empty library. A React page that cannot be shown is not called live, and answers carry `shows: false` with the reason. "Make room" frees a place at the file limit. A failed change says what did not happen, a replaced zipped site warns that the old one is not kept, a closed server hands out no links, and a client whose viewer does not load can try again or take the file.
- **The dashboard feels finished.** A shared project says who it lets in before a file moves into it, Back closes a dialog and messages stay off it, larger text works, search puts title matches first, and the library takes one Tab stop with arrows between files.
- `artifacts connect` and `disconnect` accept `localhost:3000` without `http://`. `connect` names a private certificate authority as the reason when that is why it cannot finish. `disconnect --local-only` finishes also when an agent is not installed any more.
- A PDF can no longer pass `UPLOAD_MAX_MB`. Such a server took a PDF up to about half again as large as the limit.
- The CLI no longer prints control characters from a server's answer, and replaces your key with `[key]` when a server or proxy repeats it. This includes `--json`. Files you write or pipe stay as they are.
- A `read` or `publish` key can no longer fetch the preview image of a turned off or expired file. It gets the answer `/source` gives it. The signed-in owner and a `full` key still see it.
- **Videos and sound can jump back and forth behind Cloudflare or another cache.** The cache dropped the part of the request that lets a player jump. In Chrome a video could not go back, and Safari did not play it. Files you already published work too, with no new upload.
- The server reuses unchanged records for [storage limits and usage reports](docs/deploy.md#limits). If a listing or record read fails, a limited upload answers `409` with `usage_unavailable`. A missing source counts as damaged and can still be replaced.
- Claude Code gets the link back after it publishes or updates a file. It reads only the structured part of a result, and that part had no link in it since 1.8.0.
- React files can use standard imports, named exports and TypeScript hook types. Failed pages show the missing import or source error, with a line number when available.
- On a full library the dashboard sent an upload twice and marked a free address as invalid.
- The dashboard showed no date for how long a private link works.
- Every upload shows real progress, not only zips and app builds.
- Closing the dialog during an upload no longer loses the result.
- A refused file says why and which formats work. A full library says what frees room.
- New uploads without a title use the page title, heading or file name. App builds use the name inside the build first. Empty and oversized uploads explain what to change.
- The CLI reports common errors in plain text and supports `--help` and `--version`. The quick start shows where to create an account and publish the first file.
- The Android bundle commands use the name your browser saves. When you replace or restore a [desktop package](docs/formats.md#desktop-packages), its automatic title and download name follow the file. Custom titles stay in place, and so do the titles of files published before this version. The new CLI needs a server of this version for automatic titles. A download link with an older version in its name now leads to the current build.
- An install page that was open while you uploaded another build no longer downloads that build under the old details. A download or install brings the build shown on the page or fails.
- With Git storage, a write whose push failed now reaches the remote on the next try, also after a restart. The next try used to report success without pushing. A working copy that is behind the remote catches up when the server starts. If the two went separate ways, every write is refused until you [reconcile them](docs/storage-github.md#when-the-copies-disagree).
- A failed rename leaves the file at its old address. The exception is Git storage when only the push fails: the file is at the new address, and the next write sends the rename. Check both addresses before you retry. If the server stopped halfway, the next start finishes the rename or undoes it. On S3 and Postgres that takes about four minutes, because another server could still be at it. If a restored backup brought the old address back meanwhile, a copy with newer text or feedback waits in Trash. With Git storage, a stop just before the commit can leave the file at both addresses.
- With several servers on one S3 or Postgres store, no server removes a file that another one is renaming, and no file moves to an address that another one is still clearing. A change to a file during its rename answers `409` with the code `rename_unfinished`. The same holds when a new container overlaps the old one. See [Renames and deletes on several servers](docs/deploy.md#renames-and-deletes-on-several-servers).
- On S3, the old address of a renamed file is closed from the moment the new one has its record. A rename that stopped halfway no longer leaves the old link open with its old access, and what is left there is always cleared.
- When S3 gives no answer to the last write of a ZIP upload or replacement, both sites stay until it is clear which one counts. A late answer used to leave a site that opens as `404`.
- A file that was deleted on 1.9.2 while a rename was unfinished does not come back online after an upgrade. If its copy is still there, it is in the library, turned off, and the log names it.
- On S3 and Postgres, a publish that answers `409` has not changed the file at that address, and a second delete no longer removes a file that was published there after the first. If a server stops during a publish, that address is free again after about four minutes. [What several servers can still do to each other](docs/deploy.md#two-writes-to-one-artifact-at-the-same-time).
- A file that a rename on 1.9.2 or older left unreachable, because the server stopped halfway, comes back after the upgrade. It is in the library, turned off, and the log names it.
- A download of everything only reads. It no longer finishes a rename that stopped.
- A rename to an address where a stopped upload or delete left files without a record works. On local disk, Git, SQLite and Postgres it answered `500`.
- A request to delete a file with a damaged record now says that the record is damaged. It used to say that there is no such file. Storage and file limits now count it, and `GET /api/usage` says how many there are.
- The pull request comments in the [preview](docs/ci-preview.md) and Playwright workflows link to the artifact address when you use `CONTENT_URL`. Copy the workflow again to get this.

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
