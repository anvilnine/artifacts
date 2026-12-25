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

// An ordinary list can still show the other files. A limit needs every record.
export async function readRecords(items, read, strict) {
  const rows = await readMany(items, async item => {
    try {
      return await read(item);
    } catch (err) {
      if (strict) throw err;
      return null;
    }
  });
  return rows.filter(Boolean);
}

// The same record can point to a changed source after a partial write.
// Reuse its bytes, but count again when any object length changed.
export function reuseRecord(row, known) {
  if (!row.stamp || known?.stamp !== row.stamp || known.buffer.length !== row.sizes.get(`${row.slug}/meta.json`)) return row;
  if (known.sizes.size === row.sizes.size && [...row.sizes].every(([key, size]) => known.sizes.get(key) === size)) return known;
  return { ...row, buffer: known.buffer };
}
