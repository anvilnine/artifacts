import { randomUUID } from 'node:crypto';

// Old sites use site/. Each new upload gets a sibling, never a path inside a live site.
export function siteRoot(meta) {
  return `${meta.slug}/${meta.siteId ? 'site-' + meta.siteId : 'site'}`;
}

export function createZipSites(storage) {
  // Take a snapshot of in-flight reads at cutover. A reader may have the old meta
  // but still be opening a file, including a range or the site's custom 404 page.
  const readers = new Map();
  const committing = new Map();

  // Git serves a local working tree while a push is pending. Readers must
  // still see the previous site if that push fails.
  function visible(slug, meta) {
    if (committing.has(slug)) return committing.get(slug);
    if (meta?.type === 'zip' && meta.siteId !== undefined && !/^[0-9a-f-]{36}$/.test(meta.siteId)) return null;
    return meta;
  }

  function track(req, res, next) {
    const { slug } = req.params;
    if (!readers.has(slug)) readers.set(slug, new Set());
    const active = readers.get(slug);
    const done = new Promise((resolve) => res.once('close', resolve));
    active.add(done);
    done.then(() => {
      active.delete(done);
      if (!active.size) readers.delete(slug);
    });
    next();
  }

  async function discard(root) {
    try {
      await storage.deleteSlug(root);
      await storage.flush?.();
    } catch (err) {
      console.warn(`Could not remove unused site ${root}: ${err.message}`);
    }
  }

  async function publish(existing, meta, files) {
    meta.siteId = randomUUID();
    if (meta.bytes !== undefined) meta.bytesOf = meta.siteId;
    const root = siteRoot(meta);
    const key = `${meta.slug}/meta.json`;
    const writeMeta = (value) => storage.put(key, JSON.stringify(value, null, 2), { contentType: 'application/json' });
    try {
      for (const { relPath, data } of files) await storage.put(`${root}/${relPath}`, data);
    } catch (err) {
      await discard(root);
      throw err;
    }
    // Commit with one whole-object write. Never delete a generation after an
    // ambiguous metadata write unless the old pointer is back in place.
    committing.set(meta.slug, existing);
    try {
      await writeMeta(meta);
      await storage.flush?.();
    } catch (err) {
      if (existing) await writeMeta(existing);
      else await storage.delete(key);
      await discard(root);
      throw err;
    } finally {
      committing.delete(meta.slug);
    }
    if (existing) {
      const active = readers.get(meta.slug);
      if (active) Promise.all(active).then(() => discard(siteRoot(existing)));
      else await discard(siteRoot(existing));
    }
  }

  return { track, publish, visible };
}
