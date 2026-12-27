# Auth & API keys

Two credential types, split by who is calling. ([← back to README](../README.md))

- **Admin session** — a human logs into the dashboard with a username + password. Backed by a signed, HttpOnly session cookie. One admin account per instance.
- **Managed API keys** — scoped bearer tokens for machines (CLI, MCP, scripts). Named, revocable, optionally expiring, with last-used tracking.

The original `ARTIFACTS_API_KEY` still works: it is the all-scope **bootstrap admin bearer** — a break-glass token that authenticates writes, the MCP endpoint, and key management. It is required at boot. Prefer minting scoped managed keys for daily use.

Everything is stored under a reserved `auth.json` object through the same storage backend as your artifacts, so it is as durable as that backend, with no database migration. On `s3`, `git` and `postgres` it outlives the host. On `local` and `sqlite` it lives on the server's own disk: it survives a restart, but a new container without a mounted volume starts with no admin and no keys ([storage backends](deploy.md#storage-backends)). Passwords are scrypt-hashed; API keys are stored as sha256 hashes with only an `ah_xxxxxxxx…` prefix kept for display — the full token is shown once at creation and is not recoverable.

## First-run setup

On first boot no admin exists. Either:

- Open the dashboard — it shows a one-time **Create admin account** screen (username + password). Whoever creates it is the admin; no second account can be created afterward. If the instance already has managed keys but no admin, the screen refuses with a `409`, because the new admin would take over those keys. Seed the admin from env instead.
- Or seed it from env before boot:

```dotenv
ARTIFACTS_ADMIN_USERNAME=admin
ARTIFACTS_ADMIN_PASSWORD=<a strong password>
```

### Seeding the admin from env

Both routes enforce the same two rules:

- Username: 3 to 32 characters from `a-z`, `A-Z`, `0-9`, `.`, `_` and `-`.
- Password: at least 8 characters.

The setup screen answers 400 on a value that breaks either rule. The env seed refuses to start
and prints which rule failed:

```
ARTIFACTS_ADMIN_USERNAME / ARTIFACTS_ADMIN_PASSWORD rejected: password must be at least 8
characters. Refusing to start. ...
```

Nothing is written on that path, so fix the two variables and boot again. The seed only runs
when there is no admin yet, so a stale value in the environment cannot lock you out of an
instance that already has one.

## Sign-in from another service

If another service already knows who owns this dashboard, it can sign them in here without a second
password. Set two variables and restart:

| Env | What it is |
|---|---|
| `LOGIN_TICKET_PUBLIC_KEY` | The service's Ed25519 public key, in PEM form. In an env file, write line breaks as `\n`. |
| `LOGIN_TICKET_URL` | Optional, and recommended. Where the sign-in screen sends people, such as the service's account page. Tickets posted from a page on any other address are refused. |
| `LOGIN_TICKET_SUBJECT` | Optional. The one `sub` this server accepts. A ticket for anybody else is refused, also when it is signed correctly. Set it when the service signs tickets for more than one person. |

The service sends the owner's browser to `POST /api/auth/ticket` with one form field, `ticket`, and
if it likes a second, `theme`:

```
base64url(JSON) + "." + base64url(signature)
JSON: { "aud": "<this server's BASE_URL>", "sub": "<owner id>", "iat": 1800000000, "exp": 1800000060, "jti": "<random>" }
```

The signature covers the encoded JSON as it is sent. `iat` and `exp` are whole seconds, at most 60
apart. A good ticket sets the session cookie and redirects to `/`. A ticket that is expired, already used, for
another address, badly signed or issued before this server started answers 401.

`theme` is `dark` or `light`: the look the owner has at the service. The dashboard uses it until the
owner chooses a look, or **Match device**, in the dashboard. Without the field it follows the device.
Any other value counts as no field. Nothing else is read from the form.

With the key set:

- Password sign-in, setup and password change answer 403, so nobody can claim a new server first.
- Anyone who holds the private key can sign in as the owner. Keep it on the service only.
- API keys and `ARTIFACTS_API_KEY` work as before.
- The service must share a parent domain with this server, such as `account.example.com` and
  `files.example.com`. The session cookie is `SameSite=Strict`, so a browser that comes from another
  site does not send it on the redirect.
- The page that posts the ticket needs a `Referrer-Policy` that names its origin, such as
  `strict-origin`. With `no-referrer` or `same-origin` the browser hides it, and the ticket is refused.
- Used tickets are remembered in memory, so run one process. For about a second after a restart every
  ticket is refused.

## Scopes

| Scope | Grants |
|---|---|
| `read` | list artifacts, read config, mint a share link, fetch an artifact's QR code, MCP `list_artifacts` |
| `publish` | create / replace / patch artifacts, pin the current file, read [answers](api.md#answers), MCP publishing tools (implies `read`) |
| `full` | delete, write config, pin an earlier version, list or manage [pins](api.md#private-pins), delete answers, MCP `delete_artifact` (implies `publish`) |

A key carries one or more scopes; its effective level is the highest. Minting, listing, and revoking keys is **not** a scope, and neither is turning [usage reports](deploy.md#usage-reports) on or off. Both require the admin session or the bootstrap key. A managed key, even a `full` one, cannot manage keys.

## Managing keys

**Dashboard:** Press **Cmd+K** (**Ctrl+K** on Windows or Linux), type `key`, and select **New key** to create a key without leaving the current view. You can also open **Connect** in the sidebar.

In **Connect**, pick your tool, name the key and select **Make a key**. A key can add and change files unless you choose another scope, and it has no end date unless you set one. The dashboard shows it only once, inside the command to paste. You can turn off or remove keys in **Connect**.

[Watch the 16-second recording of API key creation](command-palette.webp)

**CLI** (needs the bootstrap admin key):

```bash
artifacts keys create laptop-cli --scopes publish
artifacts keys create ci --scopes read,publish --expires YYYY-MM-DD
artifacts keys list
```

To revoke a key, set `KEY_ID` to its ID from the list.

```bash
artifacts keys revoke "${KEY_ID:?Set KEY_ID to the ID to revoke}"
```

**REST** (admin session cookie or bootstrap bearer):

| Method | Path | Body / result |
|---|---|---|
| `GET` | `/api/keys` | list (no secrets), each row with a `redirects` count |
| `POST` | `/api/keys` | `{ name, scopes?, expiresAt? }` → key shown once in `key` |
| `PATCH` | `/api/keys/:id` | `{ disabled: true\|false }` |
| `DELETE` | `/api/keys/:id` | revoke |

### Connect a terminal

`artifacts connect https://artifacts.example.com` gets a key without anyone copying one:

1. The terminal shows a code and a computer name made of two random words.
2. Open `/connect` on your dashboard, signed in, and type the code. Small letters work, with or without the dash, and you can paste the whole line from the terminal. A full code goes on by itself.
3. Check that the page shows the same name and code, then select **Allow publishing**. **Deny** has the focus, and neither answer counts in the first moment after the page changes, so a double click cannot approve.
4. The terminal collects the key. It is an ordinary managed key, listed under **Connect** by that computer name and marked **Made by artifacts connect**, and you can turn it off or remove it there.

For Claude Code, Codex and OpenCode, **Connect** shows the whole command with your server's address in it. **Do it by hand** has the steps with a key. When another service signs you in, it can send you back to `/#connect/code`, which opens `/connect`.

Only approve a code from a command you ran yourself just now. If someone sends you a code or a link, stop.

The key can read your private files and what reviewers wrote, publish and replace files, rename them, change who can open a file, end links, take files offline and sort files into projects. It cannot delete files, change settings or manage keys. That is the `publish` scope, and a connected key never gets another one. It has no end date unless the command asked for one, and then the page shows the exact date. It works only at the `BASE_URL` it was approved for: after you change `BASE_URL`, run the command again.

A request lasts five minutes, and a review on the page 90 seconds. A code works once. Signing out (here or everywhere) or changing the password ends an approval that no terminal has collected yet. Keys that were already collected keep working until you remove them. An older backup of `auth.json` brings removed keys back, so check the list under **Connect** after you restore one.

What the server needs:

- **https**, or `localhost`, `127.0.0.1` or `[::1]` in `BASE_URL`, which also works with Docker on your computer. The server checks `BASE_URL` and not where a call comes from. If others can reach its port, one of them can ask for a key too, and it travels over plain http once you allow it. For a server that only your computer uses, publish the port as `127.0.0.1:3000:3000`.
- **The address in `BASE_URL`.** A proxy in front must pass on the `Host` header.
- **One running process.** Waiting requests are kept in memory, so a restart loses them and the command has to be run again. The server cannot tell that you run several replicas. If a request lands on another replica, that replica does not know the code and no key is made.
- **`SERVICE_MODE=active`**, or not set. A paused or closed server refuses new connections. A connected key can still look at itself and remove itself.
- **A current browser.** The page needs the `Sec-Fetch-*` headers, which browsers send since 2023 or earlier.

A page you published on the dashboard's own address cannot read `/connect`, put it in a frame or approve anything. [`CONTENT_URL`](deploy.md#a-separate-address-for-artifacts) is still the rule for content you do not trust.

All answers are JSON. Errors have a `code` from [the list](api.md#errors).

| Method | Path | Who | Purpose |
|---|---|---|---|
| `POST` | `/api/auth/connect/start` | terminal | ask for a key, get a `user_code` and a secret `device_code` |
| `POST` | `/api/auth/connect/lookup` | signed-in page | see what a code asks for |
| `POST` | `/api/auth/connect/decide` | signed-in page | allow or deny |
| `POST` | `/api/auth/connect/exchange` | terminal | collect the key, once. Until then the `code` is `authorization_pending`, `slow_down`, `access_denied`, `expired_token` or `invalid_grant` |
| `GET` | `/api/auth/connect/self` | connected key | its id, name, address, scope and end date, whether uploads are open, and whether a limit of room is reached (`full`: `false`, `files` or `storage`) |
| `DELETE` | `/api/auth/connect/self` | connected key | remove itself, at once |

Limits: 5 requests per address and 60 per server in five minutes, 5 wrong codes per session and 10 per address in five minutes, and 60 collection tries per address in a minute. After that the answer is `429` with `Retry-After`.

### Sign-in for MCP clients

Off by default. Set `MCP_OAUTH=1` and restart, and an MCP client that supports OAuth needs only the address of your server. You sign in on your own dashboard and allow it there. No other service takes part, and the server calls nobody.

In **Connect**, pick your tool and choose **Sign in without a key** if the terminal setup is shown first.

| Client | What to do |
|---|---|
| Claude Code | `claude mcp add --transport http --scope user dropkiln https://artifacts.example.com/mcp`, then `claude mcp login dropkiln` |
| Codex | `codex mcp add dropkiln --url https://artifacts.example.com/mcp`, then `codex mcp login dropkiln` |
| Hermes Agent | `hermes mcp add dropkiln --url https://artifacts.example.com/mcp --auth oauth` |
| T3 Code | Add the HTTP server in **Settings**, **Tools**, with `t3-code` as the ID of the **OAuth client** and no secret. Start a new thread and choose **Sign in** when asked |

Claude Code 2.1.358 and Codex CLI 0.180.0 were tested: sign-in, renewals and publishing. Hermes Agent and T3 Code were not tested, their steps come from their own guides. Any other client uses a key.

The page names the client and the address on your computer that gets the answer. The name is not proof: any program on that computer can use it. **Only allow what you started yourself just now.** If a page or a person asks you to copy an address out of your browser, and it is not the app you started, stop. The page says when a web page or a link opened it, and not an app on your computer.

What the client gets:

- **Up to 90 days.** You allow it once. The client renews its access each hour by itself. It ends 90 days after you allowed it, or when the client has not renewed it for 30 days, and then you sign in again.
- **The `publish` scope**, and never another one. It can do what a [connected terminal](#connect-a-terminal) can.
- **`/mcp` only.** The API, the keys and your session do not accept it.

It is listed under **Connect** with the name of the client. One sign-in is one row, however often the client renews it. **Remove** or **Turn off** there ends access and renewal with the next request. Links it made before keep working until you [make them new](api.md#visibility). `claude mcp logout dropkiln` ends it too. `codex mcp logout` only makes Codex forget it. Signing out or changing the password ends an approval that the client has not collected yet. It does not end access that a client already has, as with the keys of `artifacts connect`, so remove those rows too when you think somebody got in. A new `BASE_URL` ends all of it. `SERVICE_MODE` stops new sign-ins, and access that exists goes on as a key does. Keys and `artifacts connect` work as before, with this on or off.

What the server needs: `BASE_URL` as an `https` address or `localhost`, with no path after the host, or it does not start. A proxy in front must pass on the `Host` header and send `/.well-known/` and `/oauth/` to this server. Waiting sign-ins are kept in memory, so run one process. The proxy should not log the query of `/oauth/authorize`.

| Method | Path | Who | Purpose |
|---|---|---|---|
| `GET` | `/.well-known/oauth-protected-resource/mcp` | client | where to sign in for `/mcp` |
| `GET` | `/.well-known/oauth-authorization-server` | client | the addresses below and what they accept |
| `GET` | `/oauth/authorize` | you, in a browser | the page where you allow or deny |
| `POST` | `/api/auth/oauth/decide` | signed-in page | your answer |
| `POST` | `/oauth/token` | client | trade the code for access, once, within a minute. PKCE with `S256` and `resource` are required. With `grant_type=refresh_token`, renew it |
| `POST` | `/oauth/revoke` | client | end its own access |

A code that is used twice ends the access it gave. Each renewal gives the client a new renewal token and ends the old one. An old one that comes back means that two programs hold the same access, so all of it ends and you sign in again. The log then says `renewal token used twice, access ended`. There is one exception, for a client that lost the answer: for one minute, and only while nobody has used the new access, it can ask again with the old token, and what was sent the first time ends. `auth.json` keeps only hashes. An older backup of it knows only old tokens, so after you restore one, clients may have to sign in again.

After 30 refused calls in a minute from one address, `/oauth/token` and `/oauth/revoke` answer `429` with `Retry-After`. A refused call to `/mcp` has a `WWW-Authenticate` header that says where to sign in. A row of `GET /api/keys` for such access has `signedInApp`.

### Redirect counts and broken keys

`redirects` is how many stored [redirect artifacts](formats.md#redirects) that key has published,
which is the number to look at if a key leaks and you want to know whether it started hosting
phishing hops. Stored, not serving: a disabled or expired redirect still counts, because the
record is still there. Redirects published with the bootstrap `ARTIFACTS_API_KEY` or from a
dashboard session are in nobody's count, and a `PUT` from either one leaves the original key's
name on the record rather than clearing it, so repointing a leaked key's hop does not erase the
count that showed you the leak. Nothing is capped. The key screen and `artifacts keys list` print
the count on the key's line, and leave it off a key that has published none.

A key that answers `401` for no obvious reason may have a broken record in `auth.json`, which a
hand edit or a crash mid-write can leave behind. The server skips a record with no hash or no
scopes and names it at boot:

```
auth.json: ignoring 1 key record(s) with no hash or no scopes ("k_7fa2c1"). Revoke them on the key screen and mint new ones.
```

An `expiresAt` the server cannot read is the second way a record dies quietly. Anything that is
not an ISO date string counts, including a number, an object and a value in the wrong format.
The key answers `401` from that point on, and the key screen shows it as broken with Revoke as
the only action:

```
auth.json: 1 key record(s) carry an expiresAt nothing can read ("k_7fa2c1"). They return 401 from here on.
```

An expiry that has simply passed is not this. It reads back, the key screen prints the date, and
the key stops working for the reason it says.

## A corrupt auth.json

A single broken record is skipped. A file that does not parse at all is different: the server
refuses to start and prints one line.

```
auth.json failed to load: not valid JSON (Unexpected end of JSON input). Refusing to start. ...
```

It stops because the alternative is worse. Loading a blank record on a parse failure would drop
the admin account, both signing secrets and every managed key, and the next write would overwrite
the file for good. `POST /api/auth/setup` is unauthenticated and allowed whenever no admin exists,
so a blank record also lets the next visitor claim the instance. A truncated file is exactly what
a crash partway through a write leaves behind, so this is a real state, not a hypothetical.

The server does not touch the file, so the bytes on disk are whatever the failed write left.
To recover, pick one:

- **Restore from backup.** `auth.json` sits next to your artifacts on whichever backend you run
  (`DATA_DIR/auth.json` on local, the same prefix on S3, a row on Postgres/SQLite, a committed
  file on git). The git backend keeps history, so `git log` on the data repo has the last good
  copy.
- **Start over.** Move the file aside, then boot. You get the first-run setup screen again, and
  you re-mint every API key. Every capability share link already handed out stops working, since
  the secret that signed them is gone.

Either way, do it on a stopped instance. A running server answers from the copy of the record
it read at boot, so it would keep using the old admin and the old keys until it restarts.

## Auth endpoints (dashboard)

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/api/auth/session` | `{ authenticated, needsSetup }` |
| `POST` | `/api/auth/setup` | create the admin account (only while no admin and no managed keys exist) |
| `POST` | `/api/auth/login` | `{ username, password }` → sets session cookie |
| `POST` | `/api/auth/logout` | clears the cookie and refuses every session token issued so far. With `{"here": true}` it only clears this browser's cookie ("Sign out here") |
| `POST` | `/api/auth/password` | `{ currentPassword, newPassword }` (logged in) |

`POST /api/auth/login` is rate-limited to 10 failures per 15 minutes per client IP (a `429` with `Retry-After` after that); a successful login never consumes budget. Client-IP resolution honors `TRUST_PROXY` — see [rate limiting and the edge](deploy.md#rate-limiting-and-the-edge). Credential routes cap the request body at 16 kB.

A session cookie lasts 30 days from the login that issued it. The expiry is carried in the cookie
itself, so a cookie that does not name one, or names one the server cannot read as a number, is
refused rather than treated as a session with no end. The same rule covers capability links and
unlock cookies.

"Sign out everywhere" signs out every admin session on the instance that served it, not only the browser that
asked. The cookie is a signed payload and the server keeps no record of it. Clearing it in one
browser leaves every other copy live for the rest of its 30 days: a copy taken off a shared machine,
a backup or a proxy log. So logout rotates the secret that signs admin sessions, and that refuses
all of them at once. This account is single-admin, so that is the whole set.

"Sign out here" only clears the cookie in the browser that asked, so other devices stay signed in.
The token in that cookie is not revoked. After a lost device or a shared computer, sign out
everywhere.

Three things that rotation does not do. A logout sent without a live session answers `200` and
changes nothing, so a caller who does not already carry the operator's cookie cannot trigger it.
Managed API keys and the bootstrap key are unaffected. Capability links and unlock cookies are
signed with a separate secret and keep working, the same way they survive a password change.

The cookie is `SameSite=Strict`, so another site cannot borrow it. Artifact content is served from
the same origin as the API, so script inside an artifact you published can, the same way it can
reach every other route the cookie opens. Publish only content you trust, or run artifacts on a
separate hostname with
[`CONTENT_URL`](deploy.md#a-separate-address-for-artifacts).

On more than one replica a logout revokes nothing on its own: the other replicas keep honoring the
old secret until something writes on them, so a captured cookie stays a live admin credential
there. See [running multiple replicas](deploy.md#running-multiple-replicas).

Changing the password signs out every other admin session on the instance that served the change. The browser making the change gets a fresh cookie and stays signed in, so use it if you think a session cookie leaked. On more than one replica it revokes nothing on its own, and the same goes for revoking a key: see [running multiple replicas](deploy.md#running-multiple-replicas). Capability links for private and password artifacts are signed with a separate secret and keep working; revoke those per artifact with `PATCH {"rotateToken": true}`.

## Using a key

Same as before — send it as a bearer token:

```bash
curl -H "Authorization: Bearer $KEY" https://artifacts.example.com/api/artifacts
```

Give CLI and MCP their own least-privilege keys (e.g. `publish`) so a leaked token can't delete or reconfigure, and revoke them individually without disturbing anything else.

The `/api/artifacts*` and `/api/config` routes accept the **admin session cookie as well as** a bearer key — that is how the dashboard calls them without carrying a token in the browser. `/mcp` stays bearer-only.

API calls made with the session cookie must also send the session's CSRF token in an
`X-Artifacts-Csrf` header. `POST /api/auth/login`, `POST /api/auth/setup` and
`POST /api/auth/password` return it as `csrf`, and the dashboard page carries it in a
`<meta name="artifacts-csrf">` tag when a signed-in browser opens it. A call with the cookie and
no token is treated as unauthenticated. The token exists for installs that serve artifacts from
the dashboard's own origin: a published page there gets the cookie attached to its requests, but
it cannot read the token, so it cannot call the API as the admin. Serving artifacts from their own
origin is still the rule. The one exception is `GET /api/artifacts/:slug/qr`, which an `<img>` loads
without script. Bearer callers send no token.

## Artifact visibility (a third, per-artifact credential)

Separate from admin/keys, each artifact can be `public`, `private` (the **default**), or `password`. See [Visibility](api.md#visibility). A valid dashboard session opens private and password views on the same host, including raw, framed, source, ZIP and install routes. The cookie remains host-only, `HttpOnly`, `Path=/`, `SameSite=Strict` and `Secure` on HTTPS. A separate artifact hostname still needs its own unlock. A bearer key alone grants no access to gated `/a/` views.

- **`private`** is viewed through a **capability link**: the artifact's write returns a `?k=<token>` URL. Opening it sets a signed, HttpOnly unlock cookie scoped to `Path=/a/<slug>` and `302`s to a clean URL. No password is involved, so there is no admin-credential prompt on the artifact origin to phish. The token is an HMAC grant (`typ:'cap'`, bound to the slug and a per-artifact epoch), so no per-artifact secret is stored.
- **`password`** validates the artifact's own shared password at `POST /a/:slug/unlock`, which sets the same kind of unlock cookie. Rate-limited to 10 failures per hour per client IP + slug. Writes return the plain address, which asks for the password. A link that skips the password is given only on request, as `url_without_password` from [`GET /api/artifacts/:slug/link`](api.md#visibility).

Both the capability token and the unlock cookie bind the artifact's epoch, so `PATCH {"rotateToken": true}` (bump the epoch) revokes every issued link **and** every live cookie for that slug on the next request. Links default to 30 days. Unlock cookies last at most seven days and never outlive the link. See [link lifetimes and shared projects](api.md#visibility).

A token has to carry an expiry to be accepted. Instances that ran with a non-numeric `CAP_TOKEN_TTL_DAYS` minted links with no usable expiry, and those links used to work forever; they are refused now. Re-share the artifact to hand out a fresh link.
