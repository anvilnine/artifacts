// Pluggable storage layer.
//
// Artifacts are addressed by object *keys* of the shape `<slug>/<relpath>` — e.g.
// `my-slug/meta.json`, `my-slug/index.html`, `my-slug/site/assets/app.css`. Keys mirror
// the original on-disk layout so an existing local `/data` volume needs no migration.
//
// Backends implement the small interface below; business logic (validation, rendering,
// meta shape) stays in server.js and lib/. Selecting a backend loads only that backend's optional
// dependency — a plain `local` install pulls nothing extra.
//
//   interface Storage {
//     getBuffer(key)            -> Buffer | null                 // small reads (meta.json)
//     get(key, { range, ifMatch, buffered }) -> { stream or bytes, size, fingerprint } | { changed: true } | null
//     head(key, { fingerprint })  -> { size, mtime?, fingerprint? } | null
//     put(key, data, { contentType, onlyIf })                    // MUST await a durable, whole-object write
//     listMetas({strict, previous, unreadable}) -> [{ slug, buffer }] // every artifact's meta.json
//     listVersion?()            -> string                        // changes on writes from any connection
//     move?(oldSlug, newSlug, record?) -> true | undefined       // rename a whole namespace in one step. true: record is stored as its meta.json too
//     copySlug(srcSlug, dstSlug)                                 // copy a namespace's content objects (skip meta.json and versions/)
//     listKeys(folder)          -> [key]                         // every object under a slug or a folder in it
//     delete(key)                                                // remove ONE object (never a prefix); a key that is gone is not an error
//     deleteSlug(slug, { before })                               // remove a whole namespace
//     flush?()                  // optional: durably commit a completed write (git)
//   }
//
// A strict listing must throw if it cannot read every record. With `unreadable`, it calls that with
// the slug of a record it cannot read, and throws only when the list of slugs itself is incomplete.
// A store that reads all records in one query throws either way. `paged` on the result says that the
// listing took several calls, so a rename meanwhile can hide a file. `previous` maps slugs to the
// rows of an earlier listing: the last complete count with limits enabled, or the last ordinary list
// (storage/library.js). Return a row of it only while the store shows the same validator. Reusing a
// row also reuses its measured bytes. Only do that after checking the record and object sizes.
//
// A fingerprint identifies the whole object's bytes, even on a ranged read. If ifMatch is
// supplied, get returns { changed: true } instead of sending bytes from a different object.
// A buffered read can return bytes instead of a stream and time out while receiving the body.
// A streamed download waits for the viewer.
// When the store provides mtime, the sweep reads it as milliseconds since the epoch.
//
// A store that cannot rename a folder in one step (s3) has no move. The app then copies, and copySlug
// is also called for `<slug>/versions`. Such a store deletes in steps too, so its deleteSlug removes
// meta.json last. It calls `before` ahead of each step of a copy or a delete, which throws when the
// caller's time is up. A call that got no answer rejects with `unanswered` set: it may still land.
//
// onlyIf is for a store that several servers share: 'new' writes only if nothing is there, a fingerprint
// only if the object still has it. put answers false when it did not write, and the new fingerprint (or
// true) when the store itself has checked. With no answer the store cannot check, so the caller reads the
// object again. A guarded put that fails with `unanswered` may have been stored. Stores for one server
// ignore onlyIf.
//
// flush() is optional. The app calls `await storage.flush?.()` at the end of each logical
// write (publish / replace / patch / delete), so a backend that batches — the git backend
// coalesces a multi-file write into ONE commit+push — has a single "operation complete"
// signal. Backends that persist per-put (local, s3) don't implement it.
//
// A put replaces the object in one step: a concurrent reader sees either every old byte or
// every new one, never a mix. s3 and the SQL stores get that from a single PUT or upsert;
// local (and git, which reuses it) writes a temp file and renames it. Two writers to one key
// still settle last-writer-wins, so a caller that must not lose a field re-reads inside its
// own serialized write (server.js withMetaChain, which covers publish, replace, zip deploy,
// duplicate, patch and delete in one process, not two replicas sharing one store).
//
// This is about what a concurrent reader sees, not about surviving a power cut: local does not
// fsync the file or its directory before the rename.
//
// Write-ordering contract (crash-consistency without transactions): callers write all
// content objects first and `<slug>/meta.json` LAST as a commit marker, because readMeta
// and listMetas key off meta.json — a namespace with no meta is invisible (404), never
// half-served. deleteSlug removes meta first, or, in a store without move, last and after the app has
// stored a record that no route shows. See server.js for where this is applied.
//
// The same ordering decides where delete(key) goes: a replace that changes the type drops the
// old type's objects AFTER meta.json names the new one, so a crash mid-conversion leaves the
// old record whole rather than a listed artifact whose body is gone.

// How long one storage call gets to answer. Longer than a healthy call on any of the five
// backends, and shorter than the default client timeout in curl, most HTTP libraries and a
// browser fetch, so a caller waiting on a stalled backend hears a code from this server rather
// than watching its own client give up. The s3 backend puts it on every request it signs. One
// line to change.
//
// This is one call, not one handler. A handler that writes 2000 objects gets its own, much
// longer ceiling: WRITE_CEILING_MS in lib/write-queue.js. Passing this number there answered a
// large zip deploy 503 while the extraction kept running.
export const STORAGE_TIMEOUT_MS = 30_000;

// A key/segment that fails validation, or one the local backend's realpath guard refuses on the
// way to a write. The serve path maps it to 404; the write path maps it to 409 in
// lib/errors.js, because a publish that lands on a symlinked slug directory is an operator
// problem naming one slug, not an internal failure. `key` is set where the thrower knows it.
export class UnsafeKeyError extends Error {
  constructor(message, key) {
    super(message);
    this.key = key;
  }
}

// What a store says when it is full or may not be written to: the file system, SQLite (by number),
// Postgres and an S3 status. None of these wrote the object they were about.
const REFUSALS = new Set([
  'ENOSPC', 'EDQUOT', 'EROFS', 'EACCES', 'EPERM',
  'SQLITE_8', 'SQLITE_13',
  '53100', '25006', '42501',
  'S3_403', 'S3_507',
]);
const refusalCode = (err) => (err?.code === 'ERR_SQLITE_ERROR' ? `SQLITE_${err.errcode}` : err?.code);

// Marks such an error, so that lib/errors.js can tell the caller. Only calls that change the store: a
// refused read is a fault of its own.
export function markRefusals(storage) {
  for (const name of ['put', 'move', 'copySlug', 'delete', 'deleteSlug', 'flush']) {
    const run = storage[name];
    if (!run) continue;
    storage[name] = async (...args) => {
      try {
        return await run.apply(storage, args);
      } catch (err) {
        if (REFUSALS.has(refusalCode(err))) err.storageRefused = true;
        throw err;
      }
    };
  }
  return storage;
}

// NUL, other C0 control chars, and DEL — never legitimate in an artifact key.
const CONTROL_RE = /[\x00-\x1f\x7f]/;

// The single choke-point guard, applied by every backend method on the raw key before it
// is joined to any root. Defense in depth on top of SLUG_RE (server.js) and the zip-ingest
// guards. Segment-based, so `..` can never be smuggled through normalization.
export function assertSafeKey(key) {
  if (typeof key !== 'string' || key.length === 0) {
    throw new UnsafeKeyError('empty key');
  }
  if (CONTROL_RE.test(key)) throw new UnsafeKeyError('control character in key');
  if (key.includes('\\')) throw new UnsafeKeyError('backslash in key');
  if (key.startsWith('/')) throw new UnsafeKeyError('absolute key');
  for (const segment of key.split('/')) {
    // Rejects leading/trailing slash and `//` (empty segment) plus `.` / `..`.
    if (segment === '') throw new UnsafeKeyError('empty path segment');
    if (segment === '.' || segment === '..') throw new UnsafeKeyError('relative path segment');
  }
  return key;
}

const BACKENDS = {
  local: () => import('./local.js'),
  s3: () => import('./s3.js'),
  git: () => import('./git.js'),
  postgres: () => import('./postgres.js'),
  sqlite: () => import('./sqlite.js'),
};

// Every method the app calls on a store. A backend that is missing one fails the boot rather
// than the request that first needs it: the type-change cleanup swallows a failed delete on
// purpose (a write that already landed must not 500), so a backend with no delete would warn
// once per conversion forever and never fail a test. flush is left out because it is optional.
const REQUIRED = [
  'getBuffer',
  'get',
  'head',
  'put',
  'listMetas',
  'listKeys',
  'copySlug',
  'delete',
  'deleteSlug',
];

export function assertComplete(name, storage) {
  const missing = REQUIRED.filter((method) => typeof storage?.[method] !== 'function');
  if (missing.length) {
    throw new Error(`storage backend "${name}" is missing: ${missing.join(', ')}`);
  }
  return storage;
}

// A hosted server with local storage finishes the scan before listen, as before.
// Starting it alongside the first list slowed that answer. Other local stores can wait.
export function scheduleScratchSweep(storage, hosted, schedule = setTimeout) {
  if (!storage.sweepScratch) return;
  const sweep = () => storage.sweepScratch().catch(err => console.error('storage: could not sweep scratch files', err));
  if (hosted) return sweep();
  schedule(sweep, 30_000).unref();
}

// Instantiate the configured backend and run its boot check (fail-fast, like the
// ARTIFACTS_API_KEY check) so a misconfigured store crashes at startup, not first request.
export async function createStorage() {
  const name = process.env.STORAGE_BACKEND || 'local';
  const loader = BACKENDS[name];
  if (!loader) {
    const known = Object.keys(BACKENDS).join(', ');
    throw new Error(`unknown STORAGE_BACKEND "${name}" (available: ${known})`);
  }
  let mod;
  try {
    mod = await loader();
  } catch (err) {
    throw new Error(
      `storage backend "${name}" could not be loaded — is its dependency installed? (${err.message})`,
    );
  }
  const storage = markRefusals(assertComplete(name, await mod.create()));
  await storage.init?.();
  return storage;
}
