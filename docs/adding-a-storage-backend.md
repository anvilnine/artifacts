# Adding a storage backend

A storage backend keeps every object of the server: the published files, their records, the keys and
the settings. A backend that loses or mixes a byte loses someone's work, so this is the most careful
kind of change. Open an [issue](../CONTRIBUTING.md#before-you-start) first.

The worked example is SQLite: [storage/sqlite.js](../storage/sqlite.js), a driver on top of
[storage/sqlstore.js](../storage/sqlstore.js).

## The contract

The top of [storage/index.js](../storage/index.js) is the contract. Read all of it. The short form:

- Objects have keys such as `my-slug/meta.json` or `my-slug/site/app.css`.
- Your module exports `create()`, which returns the store.
- The store must have `getBuffer`, `get`, `head`, `put`, `listMetas`, `listKeys`, `copySlug`,
  `delete` and `deleteSlug`. A store that lacks one stops the server at startup.
- `move`, `flush` and `init` are optional.
- Call `assertSafeKey` on every key and slug before you use it.
- `put` replaces a whole object in one step. A reader never sees half of each.
- `delete` removes one object, never everything under a prefix. A missing key is not an error.
- `get` and `head` answer a fingerprint for the whole object, also on a range read.

The server writes `meta.json` last, so an upload that stops halfway shows nothing. Keep that true:
do not reorder or delay writes, unless `flush` commits them together as `git` does.

## Steps

1. **Write the module** as `storage/<name>.js`.
   For a database with one table, do not write the store yourself. Write a driver and pass it to
   `makeSqlStore`. The comment above that function lists what a driver does.
   SQLite's driver keeps one row per object. It finds the records with an index, and uses range
   comparisons for prefixes, so a key is never read as a pattern.
2. **Read your settings in `create()`** and refuse to start without one you need, with a message that
   names it. [storage/postgres.js](../storage/postgres.js) does this for `DATABASE_URL`.
3. **Load a package inside `create()`**, with `await import(...)`, and list it under
   `optionalDependencies` in `package.json`. An install that does not use your backend must not need
   it. SQLite needs none, because `node:sqlite` is part of Node.
4. **Register it** in `BACKENDS` in `storage/index.js`.
5. **Set `kind`** to the name. `server.js` reads it in two places:
   - `sharedStore`: add your name if several servers can use one store at the same time, as `s3` and
     `postgres` can. Then `put` has to honour `onlyIf`, and a `put` that got no answer has to reject
     with `unanswered` set.
   - The sweep of left-over site folders runs for `local` only.
6. **Say whether you stream.** `local` and `s3` read a range without loading the whole object.
   A SQL store loads it all, which the upload limits keep bounded.

## Tests

- Add `test/storage-<name>.test.js`. Cover what can lose data: a key that looks like a pattern, a key
  that escapes, `deleteSlug` beside a slug with the same start, `copySlug` and `move`.
  [test/storage-sql.test.js](../test/storage-sql.test.js) does this for SQLite with no server.
- Run the end-to-end suite against your backend. `npm run check` uses `local` only, so start a server
  yourself. In one terminal:

  ```bash
  mkdir -p .tmp
  STORAGE_BACKEND=sqlite SQLITE_PATH=.tmp/try.db DATA_DIR=.tmp PORT=3000 \
  ARTIFACTS_API_KEY=try-key ARTIFACTS_ADMIN_USERNAME=try ARTIFACTS_ADMIN_PASSWORD=try-password \
  node server.js
  ```

  In another:

  ```bash
  SMOKE_SKIP_CLI=1 ARTIFACTS_ADMIN_USERNAME=try ARTIFACTS_ADMIN_PASSWORD=try-password \
  bash .github/workflows/smoke.sh http://localhost:3000 try-key
  ```

  Stop the server when the suite ends.
- Add a `smoke-<name>` job to [.github/workflows/ci.yml](../.github/workflows/ci.yml). Copy
  `smoke-sqlite`, which also restarts the server and checks that a file and a key are still there.
  Add the job to the `needs` list of the `docker` job.

## Documentation

- `.env.example`: each setting, commented out.
- [docs/deploy.md](deploy.md#storage-backends): the `STORAGE_BACKEND` row under Configuration and a
  section of its own. Say what survives a restart and whether several servers can share the store.
- `README.md`: the Storage table, and Acknowledgements for a new package.
- `CHANGELOG.md`, under Unreleased.
