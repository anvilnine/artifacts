import { randomUUID } from 'node:crypto';
import { LEFT_BEHIND_MS } from './left-behind.js';
import { previewKey } from './preview.js';

// Old sites use site/. Each new upload gets a sibling, never a path inside a live site.
export function siteRoot(meta) {
  return `${meta.slug}/${meta.siteId ? 'site-' + meta.siteId : 'site'}`;
}

const RETIRED = /^[^/]+\/site(-[0-9a-f-]{36})?$/;
const SWEEP_AFTER_MS = 60 * 60 * 1000;

export function createZipSites(storage, { readerGraceMs = 30_000, doubtMs = LEFT_BEHIND_MS } = {}) {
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

  // Does the stored record still name this folder? Another server may have changed it meanwhile.
  async function inUse(root) {
    const slug = root.split('/')[0];
    const record = JSON.parse((await storage.getBuffer(`${slug}/meta.json`))?.toString('utf8') ?? 'null');
    return record?.type === 'zip' && siteRoot({ ...record, slug }) === root;
  }

  // On a shared store `save` stores the record, and only if nobody else changed it. If S3 gives no answer
  // to that, the record can still arrive later. So nothing is put back then, and both sites stay until
  // it is sure which one the record names.
  async function publish(existing, meta, files, save) {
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
      await (save ?? writeMeta)(meta);
      await storage.flush?.();
    } catch (err) {
      if (save) {
        if (!err.unanswered && !(await inUse(root).catch(() => true))) await discard(root);
        else if (existing) dropLater([meta, existing]);
        throw err;
      }
      if (existing) await writeMeta(existing);
      else if (await inUse(root)) await storage.delete(key);
      await discard(root);
      throw err;
    } finally {
      committing.delete(meta.slug);
    }
    if (existing) await retire(existing);
  }

  async function dropUnused(root) {
    try {
      if (!(await inUse(root))) await discard(root);
    } catch (err) {
      console.warn(`Could not remove unused site ${root}: ${err.message}`);
    } finally {
      leaving.delete(root);
    }
  }

  // A stop before this leaves the unused site in storage, as a stop during any replace does.
  function dropLater([added, live]) {
    leaving.set(siteRoot(added), { bytes: added.bytes ?? 0, files: added.files ?? 0 });
    setTimeout(async () => {
      for (const site of [added, live]) await dropUnused(siteRoot(site));
    }, doubtMs).unref();
  }

  // A reader needs the old files only until it has opened the one it asked for. The wait has an end,
  // or one visitor who stops reading would keep every replaced site on disk.
  async function retire(existing) {
    const root = siteRoot(existing);
    leaving.set(root, { bytes: existing.bytes ?? 0, files: existing.files ?? 0 });
    const drop = () => dropUnused(root);
    const active = readers.get(existing.slug);
    if (!active) return drop();
    let timer;
    const grace = new Promise((resolve) => { timer = setTimeout(resolve, readerGraceMs); timer.unref(); });
    Promise.race([Promise.all(active), grace]).then(() => { clearTimeout(timer); return drop(); });
  }

  // Copies the live site and its picture, and nothing else that may still lie beside them. The caller
  // writes the record.
  async function copy(meta, target) {
    const live = `${siteRoot(meta)}/`;
    const picture = meta.preview && previewKey(meta.slug, meta.preview.type);
    const keys = await storage.listKeys(meta.slug);
    const wanted = keys.filter((key) => key.startsWith(live) || key === picture);
    if (wanted.length + 1 === keys.length) return storage.copySlug(meta.slug, target); // all but the record
    for (const key of wanted) {
      await storage.put(target + key.slice(meta.slug.length), await storage.getBuffer(key), key === picture ? { contentType: meta.preview.type } : undefined);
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
