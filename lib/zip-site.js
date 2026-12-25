import { randomUUID } from 'node:crypto';

// Old sites use site/. Each new upload gets a sibling, never a path inside a live site.
export function siteRoot(meta) {
  return `${meta.slug}/${meta.siteId ? 'site-' + meta.siteId : 'site'}`;
}

const RETIRED = /^[^/]+\/site(-[0-9a-f-]{36})?$/;
const SWEEP_AFTER_MS = 60 * 60 * 1000;

export function createZipSites(storage, { readerGraceMs = 30_000 } = {}) {
  // Take a snapshot of in-flight reads at cutover. A reader may have the old meta
  // but still be opening a file, including a range or the site's custom 404 page.
  const readers = new Map();
  const committing = new Map();
  // Replaced sites still on disk: root -> what they take up. They count toward a storage limit.
  const leaving = new Map();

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
    if (existing) await retire(existing);
  }

  // A reader needs the old files only until it has opened the one it asked for. The wait has an end,
  // or one visitor who stops reading would keep every replaced site on disk.
  async function retire(existing) {
    const root = siteRoot(existing);
    leaving.set(root, { bytes: existing.bytes ?? 0, files: existing.files ?? 0 });
    const drop = () => discard(root).finally(() => leaving.delete(root));
    const active = readers.get(existing.slug);
    if (!active) return drop();
    let timer;
    const grace = new Promise((resolve) => { timer = setTimeout(resolve, readerGraceMs); timer.unref(); });
    Promise.race([Promise.all(active), grace]).then(() => { clearTimeout(timer); return drop(); });
  }

  // Copies a site without the replaced folders that may still lie beside it. The caller writes the record.
  async function copy(meta, target) {
    const live = siteRoot(meta);
    const unused = (key) => {
      const root = key.split('/').slice(0, 2).join('/');
      return root !== live && RETIRED.test(root);
    };
    const keys = await storage.listKeys(meta.slug);
    if (!keys.some(unused)) return storage.copySlug(meta.slug, target);
    for (const key of keys) {
      const rest = key.slice(meta.slug.length);
      if (unused(key) || rest === '/meta.json' || rest.startsWith('/versions/')) continue;
      const image = rest.startsWith('/preview.') && meta.preview?.type;
      await storage.put(`${target}${rest}`, await storage.getBuffer(key), image ? { contentType: image } : undefined);
    }
  }

  const retired = () => [...leaving.values()];

  // Removes site folders no record points at, which a crash between a replace and its clean-up leaves
  // behind. Only old ones: an upload writes its files before the record that names them. And only beside
  // a live folder that is there: when the record names one that is not, a person has to look first.
  async function sweep(metas, { now = Date.now() } = {}) {
    for (const meta of metas.filter((m) => m.type === 'zip')) {
      const live = siteRoot(meta);
      const newest = new Map();
      const keys = await storage.listKeys(meta.slug);
      if (!keys.some((key) => key.startsWith(`${live}/`))) continue;
      for (const key of keys) {
        const root = key.split('/').slice(0, 2).join('/');
        if (root === live || leaving.has(root) || !RETIRED.test(root)) continue;
        newest.set(root, Math.max(newest.get(root) ?? 0, (await storage.head(key))?.mtime ?? now));
      }
      for (const [root, mtime] of newest) if (now - mtime > SWEEP_AFTER_MS) await discard(root);
    }
  }

  return { track, publish, visible, retired, sweep, copy };
}
