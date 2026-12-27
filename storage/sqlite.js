// SQLite backend, using Node's built-in node:sqlite (no external dependency; requires the
// Node >=22 the project already targets). Stores every object as a row in one table.
//
// Durability note: an SQLite file lives on local disk, so like the `local` backend it only
// survives a restart if that file is on durable storage (a mounted volume, or replicated with
// something like Litestream). For durability on hosts that wipe local disk, use s3, git, or
// postgres. SQLite's draw is a single portable file with transactional writes.

import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { makeSqlStore, slugFromMetaKey } from './sqlstore.js';

// The one predicate that picks out meta.json rows. The list query and the partial index below
// must spell it the same way, or SQLite stops matching the index to the query.
const META_KEYS = "key LIKE '%/meta.json'";

// The newest writes are in a second file, `-wal`, until the database is closed. Without this a copy of
// the database file alone, taken after a stop, can be empty.
const open = new Set();
function closeAtTheEnd(db) {
  if (!open.size) {
    process.on('exit', () => { for (const one of open) try { one.close(); } catch { /* closed already */ } });
    for (const [signal, code] of [['SIGTERM', 143], ['SIGINT', 130]]) process.once(signal, () => process.exit(code));
  }
  open.add(db);
}

export async function create() {
  const file =
    process.env.SQLITE_PATH || path.join(path.resolve(process.env.DATA_DIR || '/data'), 'artifacts.db');

  const db = new DatabaseSync(file);
  closeAtTheEnd(db);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(
    'CREATE TABLE IF NOT EXISTS artifacts (key TEXT PRIMARY KEY, data BLOB NOT NULL, content_type TEXT)',
  );
  // listMetas runs on every GET /api/artifacts, every MCP list_artifacts and every GET /api/keys,
  // and its suffix LIKE cannot use the primary key, so it walked every row of every zip site to
  // find one meta.json per artifact. A partial index holding only those keys turns the full
  // table scan into a scan of one entry per artifact. SQLite uses a partial index only when the
  // query repeats the index's WHERE term exactly, so META_KEYS is shared by both statements.
  // Measured on 13,240 rows (440 artifacts, 310 MB): 20 ms to 0.4 ms per list, on a driver that
  // blocks the event loop while it runs. Idempotent, so an existing file gains it on next boot.
  db.exec(`CREATE INDEX IF NOT EXISTS artifacts_meta_key ON artifacts (key) WHERE ${META_KEYS}`);

  const getStmt = db.prepare('SELECT data FROM artifacts WHERE key = ?');
  const sizeStmt = db.prepare('SELECT length(data) AS n FROM artifacts WHERE key = ?');
  const putStmt = db.prepare(
    'INSERT INTO artifacts (key, data, content_type) VALUES (?, ?, ?) ' +
      'ON CONFLICT(key) DO UPDATE SET data = excluded.data, content_type = excluded.content_type',
  );
  const listStmt = db.prepare(`SELECT key, data FROM artifacts WHERE ${META_KEYS}`);
  // Prefix range predicates instead of LIKE, so a key can never be read as a LIKE pattern:
  // all keys under `slug/` satisfy `slug/` <= key < `slug0` ('/' is 0x2F, just below '0').
  const moveStmt = db.prepare(
    'UPDATE artifacts SET key = ? || substr(key, ?) WHERE key >= ? AND key < ?',
  );
  const keysStmt = db.prepare('SELECT key FROM artifacts WHERE key >= ? AND key < ?');
  const deleteStmt = db.prepare('DELETE FROM artifacts WHERE key >= ? AND key < ?');
  const deleteKeyStmt = db.prepare('DELETE FROM artifacts WHERE key = ?');
  const copyStmt = db.prepare(
    'INSERT INTO artifacts (key, data, content_type) ' +
      'SELECT ? || substr(key, ?), data, content_type FROM artifacts ' +
      "WHERE key >= ? AND key < ? AND key <> ? AND substr(key, ?, 10) <> '/versions/' " +
      'ON CONFLICT(key) DO UPDATE SET data = excluded.data, content_type = excluded.content_type',
  );

  // data_version changes only for writes by *other* connections.
  const outside = db.prepare('PRAGMA data_version');
  const inventory = db.prepare("SELECT key, length(data) AS size FROM artifacts WHERE key NOT LIKE '%/site%/%'");
  const stamps = new Map();
  let version;

  const driver = {
    kind: 'sqlite',

    get(key) {
      const row = getStmt.get(key);
      return row ? Buffer.from(row.data) : null;
    },

    size(key) {
      const row = sizeStmt.get(key);
      return row ? Number(row.n) : null;
    },

    put(key, buf, contentType) {
      stamps.delete(key);
      putStmt.run(key, buf, contentType ?? null);
    },

    inventory() {
      const current = outside.get().data_version;
      if (current !== version) stamps.clear();
      version = current;
      const rows = inventory.all();
      for (const row of rows) {
        if (!slugFromMetaKey(row.key)) continue;
        if (!stamps.has(row.key)) stamps.set(row.key, {});
        row.stamp = stamps.get(row.key);
      }
      return rows;
    },

    listMetas(keys) {
      if (keys) return keys.flatMap(key => {
        const row = getStmt.get(key);
        return row ? [{ slug: slugFromMetaKey(key), buffer: Buffer.from(row.data) }] : [];
      });
      const out = [];
      for (const row of listStmt.all()) {
        const slug = slugFromMetaKey(row.key);
        if (slug) out.push({ slug, buffer: Buffer.from(row.data) });
      }
      return out;
    },

    listKeys(folder) {
      return keysStmt.all(`${folder}/`, `${folder}0`).map((row) => row.key);
    },

    move(oldSlug, newSlug) {
      stamps.delete(`${oldSlug}/meta.json`);
      stamps.delete(`${newSlug}/meta.json`);
      moveStmt.run(newSlug, oldSlug.length + 1, `${oldSlug}/`, `${oldSlug}0`);
    },

    copySlug(srcSlug, dstSlug) {
      copyStmt.run(dstSlug, srcSlug.length + 1, `${srcSlug}/`, `${srcSlug}0`, `${srcSlug}/meta.json`, srcSlug.length + 1);
    },

    delete(key) {
      // Equality, not a range: this drops one object, so a row that is not there is a no-op.
      stamps.delete(key);
      deleteKeyStmt.run(key);
    },

    deleteSlug(slug) {
      stamps.delete(`${slug}/meta.json`);
      deleteStmt.run(`${slug}/`, `${slug}0`);
    },

    init() {
      // Table already created above; a trivial query confirms the DB is usable.
      db.prepare('SELECT 1').get();
    },
  };

  // total_changes() counts writes on this connection. data_version catches commits on all others.
  // Compare these only within this process, never as a browser tag across restarts.
  // Look up the built-in in temp so a table named pragma_data_version in the file cannot hide it.
  let versionStmt;
  return {
    ...makeSqlStore(driver),
    listVersion() {
      versionStmt ??= db.prepare("SELECT total_changes() || ':' || data_version AS value FROM temp.pragma_data_version");
      return versionStmt.get().value;
    },
  };
}
