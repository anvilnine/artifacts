// The records behind ordinary lists: the library, its refresh every 30 seconds, Trash, projects, the
// first steps and MCP. Each of those read and parsed every meta.json again. This keeps the last list
// and hands it to the store as `previous`, so a record whose validator has not changed (a fingerprint
// on local disk, a strong ETag that the S3 listing and the read agree on) is not read again. The
// store checks every record on each new list. Background refreshes can share a recent list.
//
// Writes, the limits count and the hourly cleanup keep their own reads (limits.records and
// limits.forCleanup in lib/limits.js), so nothing here decides what is deleted or whether a file
// fits. The only part of the cleanup that reads through here is the note of the month this server
// started (settleMonth in server.js). On S3 the reader also keeps what a count read, for the next
// list; the count itself is unchanged.
//
// Memory: the last list's record bytes stay held for the life of the process, about the size of
// every meta.json together (50 to 60 MB at 50,000 files of 1 KB each).

const WRITES = ['put', 'move', 'copySlug', 'delete', 'deleteSlug', 'flush'];
// How old a list the dashboard's background refresh may share, from when that list began. See records().
const REFRESH_REUSE_MS = 5000;

// `width` says how many records a list may read at once, as for any other list on this server.
export function createLibraryReader(storage, { width = () => undefined } = {}) {
  // The SQL stores read every record in one query. Their validated path queries every key first,
  // which measured twice as slow as the plain read (94 against 49 ms at 50,000 files on SQLite).
  const validated = storage.kind !== 'sqlite' && storage.kind !== 'postgres';
  // What the newest finished list saw, by slug, for the store to check next time.
  let last = new Map();
  let lastStarted = 0;
  let started = 0;

  // Counted at the start and the end of every write of this server. A list that began before a write
  // is never shared with a request that came after it.
  let writes = 0;
  for (const name of WRITES) {
    const run = storage[name];
    if (!run) continue;
    storage[name] = async (...args) => {
      writes++;
      try {
        return await run.apply(storage, args);
      } finally {
        writes++;
      }
    };
  }

  // The limits count reads every changed record after each write. On S3 its rows with a strong ETag
  // are kept for the next list too, which still checks each against the listing: at worst one more
  // read, never an old record. Not on local disk: a count does not wait out the 2 second window.
  if (validated && storage.kind === 's3') {
    const list = storage.listMetas;
    storage.listMetas = async function (options = {}) {
      const rows = await list.call(this, options);
      if (options.strict) {
        // A count lists every record, so it replaces what was kept: a deleted file leaves with it.
        const kept = new Map();
        for (const row of rows) if (!row.changing && typeof row.stamp === 'string') kept.set(row.slug, { slug: row.slug, buffer: row.buffer, stamp: row.stamp });
        last = kept;
      }
      return rows;
    };
  }

  async function read() {
    const seq = ++started;
    const base = last;
    // A first list reads as before, so a start is no slower, unless a count already gave validators.
    // Local disk has no width. Later lists ask the store to check, even when nothing could be kept:
    // that list is what gives the validators.
    const wide = width();
    const rows = validated && (lastStarted || last.size)
      ? await storage.listMetas({ previous: base, width: wide }).catch(() => storage.listMetas({ width: wide }))
      : await storage.listMetas({ width: wide });
    // Two lists can finish out of order. Keep what the later one saw. A row the store could not pin
    // to one validator is read again next time, so it is not kept. Only the record and its validator
    // are needed to reuse a row: an S3 row also carries the size of every object of its file.
    if (validated && seq > lastStarted) {
      lastStarted = seq;
      last = new Map();
      for (const row of rows) {
        if (row.changing || typeof row.stamp !== 'string') continue;
        // A row the store handed back from the last list is already this small.
        last.set(row.slug, base.get(row.slug) === row ? row : { slug: row.slug, buffer: row.buffer, stamp: row.stamp });
      }
    }
    return rows;
  }

  // Requests that arrive together, as the dashboard's do when it opens, share one list. `since` is
  // when the request arrived. A list that began after that reads after anything the client wrote
  // first, through this server or another one, so the request may share it, unless this server has
  // started or finished a write since it began. A request that arrived after the running list began
  // gets a list that starts on the next turn of the event loop, shared by every request that comes
  // before then. Waiting for the running list to end instead measured slower on S3. Without `since` a
  // list starts at once.
  //
  // Only background refreshes may reuse a running or finished list that started less than
  // 5 seconds ago. Any write on this server invalidates it at both the start and end of the write.
  let pending;
  let next;
  let done;
  let expiry;
  // Drop both references on idle. The timer never calls storage.
  function forgetList() {
    done = undefined;
    expiry = undefined;
  }
  const reusable = (entry) => entry?.writes === writes && performance.now() - entry.began < REFRESH_REUSE_MS;
  function start() {
    const entry = { writes, began: performance.now(), read: read() };
    pending = entry;
    entry.read.then(() => {
      if (pending !== entry) return;
      pending = undefined;
      const remaining = REFRESH_REUSE_MS - (performance.now() - entry.began);
      if (remaining <= 0 || entry.writes !== writes) return;
      clearTimeout(expiry);
      done = entry;
      expiry = setTimeout(forgetList, Math.ceil(remaining)).unref();
    }, () => {
      if (pending === entry) pending = undefined;
    });
    return entry.read;
  }
  function records(since, { refresh = false } = {}) {
    if (refresh && reusable(pending)) return pending.read;
    if (refresh && reusable(done)) return done.read;
    if (since === undefined || !pending) return start();
    if (!refresh && pending.began >= since && pending.writes === writes) return pending.read;
    next ??= new Promise((resolve) => setImmediate(() => {
      next = undefined;
      resolve(start());
    }));
    return next;
  }

  // A number for the content of a list: the same number means the same records, byte for byte.
  // Worked out only when asked, against the last list that has one, so a list nobody asks about
  // costs nothing more. Stores list in a stable order, so rows are compared in place; another order
  // only costs a new number.
  // Only the slugs and record bytes are kept for that, not the rows: an S3 row holds every object's size.
  let versions = 0;
  let numbered = { slugs: [], buffers: [], version: 0 };
  const versionOf = new WeakMap();
  function version(rows, { conditional = true } = {}) {
    let number = versionOf.get(rows);
    if (number !== undefined) return number;
    // An unconditional request only needs to share the answer with readers of this exact list.
    // Give it a number without keeping a second copy of every record alive after the list expires.
    if (!conditional) {
      versionOf.set(rows, ++versions);
      return versions;
    }
    const { slugs, buffers } = numbered;
    let same = rows.length === slugs.length;
    for (let i = 0; same && i < rows.length; i++) {
      const [row, known] = [rows[i], buffers[i]];
      same = !row.changing && known !== null && slugs[i] === row.slug && (known === row.buffer || known.equals(row.buffer));
    }
    number = same ? numbered.version : ++versions;
    versionOf.set(rows, number);
    numbered = { slugs: rows.map((row) => row.slug), buffers: rows.map((row) => (row.changing ? null : row.buffer)), version: number };
    return number;
  }

  return { records, version };
}
