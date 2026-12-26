const RECOVERY_MS = 30 * 24 * 60 * 60 * 1000;

// A trashedAt in 1970 is not Trash: the record only holds its address. Nothing lists, counts,
// restores, downloads or empties it, however many days Trash keeps a file.
export const heldAddress = (trashedAt) => typeof trashedAt === 'string' && trashedAt.startsWith('1970-');

// Never authorize automatic deletion from an unreadable or hand-edited timestamp.
export function trashDeadline(trashedAt) {
  if (typeof trashedAt !== 'string') return NaN;
  const start = Date.parse(trashedAt);
  if (!Number.isFinite(start) || new Date(start).toISOString() !== trashedAt) return NaN;
  return new Date(start + RECOVERY_MS).getTime();
}

export async function purgeTrash({ listTrash, withMetaChain, readStoredMeta, removeArtifact }, now = Date.now()) {
  for (const { slug, trashedAt } of await listTrash()) {
    if (!(trashDeadline(trashedAt) <= now)) continue;
    try {
      await withMetaChain(slug, async () => {
        // Restore, permanent delete and reuse can all happen while the scan waits for this slug.
        const current = await readStoredMeta(slug);
        if (current?.trashedAt === trashedAt) await removeArtifact(slug);
      });
    } catch (err) {
      // Another server on the same store was first.
      if (err.code !== 'changed_elsewhere') console.error('Could not purge trashed artifact', slug, err);
    }
  }
}
