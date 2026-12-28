// Keep the order of the listing. On failure, drain the other workers before a retry starts.
export async function readMany(items, read, width = 16) {
  const results = [];
  const queue = items.entries();
  let failure;
  await Promise.all(Array.from({ length: Math.min(items.length, width) }, async () => {
    for (const [i, item] of queue) {
      if (failure) return;
      try {
        results[i] = await read(item);
      } catch (err) {
        failure = err || new Error('Storage read failed');
      }
    }
  }));
  if (failure) throw failure;
  return results;
}

// An ordinary list can still show the other files. A limit needs every record. A caller that passes
// `unreadable` is told the name of each record that could not be read.
export async function readRecords(items, read, strict, width, unreadable, signal) {
  const rows = await readMany(items, async item => {
    signal?.throwIfAborted();
    try {
      return await read(item);
    } catch (err) {
      signal?.throwIfAborted();
      if (unreadable) unreadable(item);
      else if (strict) throw err;
      return null;
    }
  }, width);
  return rows.filter(Boolean);
}

// A missing or resized record between a listing and a GET can be a concurrent
// rename or edit. Retry only that case. An actual storage error still fails.
export class RecordChanged extends Error {}

export function checkRecord(row, listedSize) {
  if (row.buffer?.length === listedSize) return row;
  // Keep both the listed and the current lengths for a conservative count.
  // Never reuse this combination of a new record and an older listing.
  return { ...row, stamp: undefined, changing: true, buffer: row.buffer ?? Buffer.alloc(0), listedSize };
}

// The same record can point to a changed source after a partial write.
// Reuse its bytes, but count again when any object length changed.
export function reuseRecord(row, known) {
  if (!known || known.changing) return row;
  if (row.buffer ? !row.buffer.equals(known.buffer) : !row.stamp || known.stamp !== row.stamp) return row;
  if (known.buffer.length !== row.sizes.get(`${row.slug}/meta.json`)) return row;
  // A row from a plain list has the record and no sizes. Its bytes can be kept, its count cannot.
  const sameSites = !row.sites || (row.sites.size === known.sites?.size && [...row.sites].every(([key, site]) =>
    known.sites.get(key)?.size === site.size && known.sites.get(key).files === site.files));
  if (sameSites && known.sizes?.size === row.sizes.size && [...row.sizes].every(([key, size]) => known.sizes.get(key) === size)) return known;
  return { ...row, buffer: known.buffer };
}
