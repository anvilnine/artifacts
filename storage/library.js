// The records behind ordinary lists: the library, its refresh every 30 seconds, Trash, projects, the
// first steps and MCP. Each of those read and parsed every meta.json again. This keeps the last list
// and hands it to the store as `previous`, so a record whose validator has not changed (a fingerprint
// on local disk, an ETag from the S3 listing) is not read again. The store still checks every record
// on every list, so a change made by another process or another server shows on the next one.
//
// Writes, the limits count and the hourly cleanup keep their own reads. Nothing here decides what is
// deleted or whether a file fits. The first limits count may start from these rows, and checks each
// one against the listing again before it uses it (lib/limits.js).

const WRITES = ['put', 'move', 'copySlug', 'delete', 'deleteSlug', 'flush'];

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

  async function read() {
    const seq = ++started;
    const base = last;
    // A first list reads as before, so a start is no slower. Local disk has no width.
    const wide = width();
    const rows = validated && base.size
      ? await storage.listMetas({ previous: base, width: wide }).catch(() => storage.listMetas({ width: wide }))
      : await storage.listMetas({ width: wide });
    // Two lists can finish out of order. Keep what the later one saw. A row the store could not pin
    // to one validator is read again next time.
    // An S3 row also carries the size of every object of its file. Only the record and its ETag are
    // needed to reuse it, so that is all that is kept.
    if (validated && seq > lastStarted) {
      lastStarted = seq;
      last = new Map(rows.filter((row) => !row.changing).map((row) => [row.slug, row.sites
        ? { slug: row.slug, buffer: row.buffer, stamp: row.stamp, sizes: new Map() }
        : row]));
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
  let pending;
  let next;
  function start() {
    const entry = { writes, began: performance.now(), read: read() };
    pending = entry;
    entry.read.catch(() => {}).finally(() => {
      if (pending === entry) pending = undefined;
    });
    return entry.read;
  }
  function records(since) {
    if (since === undefined || !pending) return start();
    if (pending.began >= since && pending.writes === writes) return pending.read;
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
  let versions = 0;
  let numbered = { rows: [], version: 0 };
  const versionOf = new WeakMap();
  function version(rows) {
    let number = versionOf.get(rows);
    if (number !== undefined) return number;
    const base = numbered.rows;
    let same = rows.length === base.length;
    for (let i = 0; same && i < rows.length; i++) {
      const [row, known] = [rows[i], base[i]];
      same = known === row || (known.slug === row.slug && !known.changing && !row.changing && known.buffer.equals(row.buffer));
    }
    number = same ? numbered.version : ++versions;
    versionOf.set(rows, number);
    numbered = { rows, version: number };
    return number;
  }

  return {
    records,
    // The rows of the last list, for a count that starts from them. See lib/limits.js.
    known: () => last,
    version,
  };
}
