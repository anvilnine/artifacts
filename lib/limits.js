// Optional limits for a server with a fixed amount of room: total storage, live files, upload and
// zip sizes, accepted formats, and two paused modes. With nothing set, nothing here refuses.

import { readMany } from '../storage/read-many.js';
import { APP_TYPES } from './app-types.js';
import { SOURCE_EXT, ownedKeys, sourceKey } from './artifact-files.js';
import { ApiError } from './errors.js';
import { feedbackKey } from './review-notes.js';
import { siteRoot } from './zip-site.js';

const MB = 1024 * 1024;
const MODES = ['active', 'no_uploads', 'closed'];
const KNOWN_TYPES = [...Object.keys(SOURCE_EXT), 'zip'];
const HEADS_AT_ONCE = 8;
// What one stored object can take on disk beyond its own bytes. Without it, a million one-byte files
// would fill a disk while the total stays near zero.
const BLOCK = 4096;

// A value that cannot be read stops the server. Ignoring it would run without the limit.
function wholeNumber(env, name) {
  const raw = (env[name] || '').trim();
  if (!raw) return null;
  if (!/^[1-9]\d{0,8}$/.test(raw)) throw new Error(`${name} must be a whole number above 0`);
  return Number(raw);
}

// A record takes up what is stored, line breaks included.
export const recordSize = (meta) => (meta ? Buffer.byteLength(JSON.stringify(meta, null, 2)) : 0);

// `listMetas` gives every stored record. One with a `record` is damaged or names another file, so its
// whole folder is measured. `retired` lists replaced zip sites that are still on disk. See lib/zip-site.js.
export function createLimits({ env, storage, listMetas, retired = () => [] }) {
  const megabytes = (name) => { const n = wholeNumber(env, name); return n && n * MB; };
  const limitBytes = megabytes('STORAGE_LIMIT_MB');
  const limitFiles = wholeNumber(env, 'MAX_LIVE_FILES');
  const uploadBytes = megabytes('UPLOAD_MAX_MB');
  const zipFiles = wholeNumber(env, 'ZIP_MAX_FILES');
  const zipBytes = megabytes('ZIP_MAX_UNPACKED_MB');

  const mode = (env.SERVICE_MODE || 'active').trim().toLowerCase();
  if (!MODES.includes(mode)) throw new Error(`SERVICE_MODE must be one of: ${MODES.join(', ')}`);
  const types = (env.ALLOWED_TYPES || '').split(',').map((type) => type.trim().toLowerCase()).filter(Boolean);
  const unknown = types.filter((type) => !KNOWN_TYPES.includes(type));
  if (unknown.length) throw new Error(`ALLOWED_TYPES does not know: ${unknown.join(', ')}. Known: ${KNOWN_TYPES.join(', ')}`);

  const limited = Boolean(limitBytes || limitFiles);
  let previous = new Map();
  const measured = new WeakMap();
  const whole = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);

  // Only a complete listing replaces the last one. Ordinary reads can skip a bad record.
  async function records(strict = false) {
    if (!limited) return storage.listMetas();
    let rows;
    try {
      rows = await storage.listMetas({ strict, previous });
    } catch (err) {
      if (strict) throw err;
      return storage.listMetas();
    }
    if (strict) previous = new Map(rows.map(row => [row.slug, row]));
    return rows;
  }

  async function headSize(key, row) {
    const size = row?.sizes?.get(key) ?? (await storage.head(key))?.size;
    if (!Number.isSafeInteger(size) || size < 0) throw new Error('Missing stored object size');
    row?.sizes?.set(key, size);
    return size;
  }

  // The source alone goes into the report. The storage limit also covers baked pages
  // and any second build. A damaged record needs a fresh count of the whole folder.
  async function content(meta, row) {
    const sized = Number.isSafeInteger(meta.bytes) && Number.isSafeInteger(meta.files) && (meta.bytesOf ?? meta.siteId) === meta.siteId;
    if (meta.type === 'zip' && sized) return { size: whole(meta.bytes), files: whole(meta.files) };
    const folder = meta.record !== undefined ? meta.slug : meta.type === 'zip' ? siteRoot(meta) : null;
    const keys = folder ? await storage.listKeys(folder, { strict: true }) : ownedKeys(meta.slug, meta.type, meta.app);
    const source = sourceKey(meta);
    let size = 0, sourceSize = null;
    for (const key of keys) {
      const bytes = await headSize(key, folder ? undefined : row);
      if (key === source) sourceSize = bytes;
      size += bytes;
    }
    return { size, files: keys.length, sourceSize };
  }

  // Reuse a file's contribution only while the backend can identify the same record
  // and content. A version, pin, preview or Trash change rewrites the record.
  async function measure(meta, row) {
    const known = row && measured.get(row);
    if (known && meta.record === undefined && meta.type !== 'zip') return known;
    const { size, files, sourceSize } = await content(meta, row);
    const own = { slug: meta.slug, title: meta.title || meta.slug, type: meta.type, trashed: meta.trashedAt !== undefined, bytes: 0, versions: 0, previews: 0 };
    const parts = { current: 0, versions: 0, previews: 0, pins: 0, trash: 0 };
    const add = (part, n, objects) => {
      const taken = n + objects * BLOCK;
      parts[own.trashed ? 'trash' : part] += taken;
      own.bytes += taken;
      return taken;
    };
    if (meta.record !== undefined) {
      add('current', size, files);
    } else {
      add('current', size + (row?.buffer.length ?? recordSize(meta)), files + 1);
      for (const version of Array.isArray(meta.versions) ? meta.versions : []) own.versions += add('versions', whole(version?.size), 1);
      for (const pin of Array.isArray(meta.pins) ? meta.pins : []) add('pins', whole(pin?.size), 1);
      if (meta.feedbackCount) add('pins', await headSize(feedbackKey(meta.slug), row), 1);
      if (meta.preview) own.previews += add('previews', whole(meta.preview.size), 1);
    }
    const result = { own, parts, sourceSize };
    if (row) measured.set(row, result);
    return result;
  }

  async function count(detail) {
    try {
      const stored = storage.listMetas ? await records(true) : undefined;
      const metas = await listMetas(stored);
      const parts = { current: 0, versions: 0, previews: 0, pins: 0, trash: 0 };
      const sources = new Map();
      const each = await readMany(metas, async meta => {
        const item = await measure(meta, previous.get(meta.slug));
        for (const part in parts) parts[part] += item.parts[part];
        if (item.sourceSize != null) sources.set(meta.slug, item.sourceSize);
        return item.own;
      }, HEADS_AT_ONCE);
      for (const site of retired()) parts.versions += whole(site.bytes) + whole(site.files) * BLOCK;
      const bytes = Object.values(parts).reduce((total, n) => total + n, 0);
      const taking = metas.filter(meta => meta.trashedAt === undefined);
      const room = { bytes, parts, files: taking.length, damaged: taking.filter(meta => meta.damaged).length, limitBytes, limitFiles };
      if (detail) {
        const most = (key, list = each) => [...list].sort((a, b) => b[key] - a[key] || a.slug.localeCompare(b.slug));
        const live = each.filter(own => !own.trashed);
        room.largest = most('bytes').slice(0, 5);
        room.history = most('versions', live).find(own => own.versions) ?? null;
        room.picture = most('previews', live).find(own => own.previews) ?? null;
      }
      return { room, stored, sources };
    } catch (err) {
      previous.clear();
      throw err;
    }
  }

  // Reports and limited writes share the queue, so no report observes half an upload.
  let last = Promise.resolve();
  function queued(work) {
    const run = last.then(work);
    last = run.catch(() => {});
    return run;
  }
  const snapshot = (detail = false) => queued(() => count(detail));
  const usage = async ({ detail = false } = {}) => (await snapshot(detail)).room;

  // The scheduled cleanup also warms the count. A missing source must not
  // prevent cleanup of other files, including a pending rename.
  async function forCleanup() {
    if (!limited) return storage.listMetas();
    try {
      return (await snapshot()).stored;
    } catch (err) {
      console.error('Could not count the files', err);
      return storage.listMetas();
    }
  }

  function unavailable() {
    return new ApiError(409, 'Could not count all stored files. Try again when storage is available.', 'usage_unavailable');
  }

  // Refuses before any work is done on the content. Without a type it checks only the mode, and
  // `app` means any kind of app build, for a route that has not read the file yet.
  function accept(type) {
    if (mode !== 'active') throw new ApiError(403, 'uploads are paused on this server', 'uploads_paused');
    if (type === undefined || !types.length) return;
    if (type === 'app' ? types.some((known) => APP_TYPES.includes(known)) : types.includes(type)) return;
    throw new ApiError(403, `this server does not accept ${type === 'app' ? 'app builds' : `${type} files`}. It accepts: ${types.join(', ')}`, 'type_not_accepted');
  }

  // What a copy of this file adds, a record included. Its history does not come along.
  async function sizeOf(meta) {
    if (!limitBytes) return {};
    const { size, files } = await content(meta).catch(() => { throw unavailable(); });
    return { bytes: size + whole(meta.preview?.size), files: files + (meta.preview ? 1 : 0) + 1 };
  }

  // Measure, check and write as one step, one write at a time. Two uploads that each fit alone
  // would otherwise both pass the check and end up over the limit together. `bytes` is new content,
  // `files` the objects this adds, the record of a new file included, and `record` what the record
  // grows by. Without `bytes` nothing is added, and only the number of files is checked.
  function write({ bytes, files = 1, record = 0, isNew = false }, work) {
    if (!limited) return work();
    return queued(async () => {
      const { room: now } = await count(false).catch(() => { throw unavailable(); });
      if (isNew && limitFiles && now.files >= limitFiles) {
        throw new ApiError(409, `no room for another file: this server holds ${limitFiles} files at most. Move one to Trash to make room. Files that are turned off or expired count too.`, 'no_room_files');
      }
      const needed = bytes === undefined ? 0 : bytes + files * BLOCK + Math.max(0, record);
      if (needed && limitBytes && now.bytes + needed > limitBytes) {
        throw new ApiError(413, `not enough storage: this needs ${size(needed)} and ${size(Math.max(0, limitBytes - now.bytes))} of ${size(limitBytes)} is free. Earlier versions and Trash count too. To make room, delete files from Trash or keep fewer earlier versions.`, 'no_room_storage');
      }
      try {
        return await work();
      } catch (err) {
        previous.clear();
        throw err;
      }
    });
  }

  return {
    mode,
    // What the dashboard needs to offer only what will be accepted.
    settings: { mode, types: types.length ? types : null, uploadBytes, limited },
    limited,
    records,
    snapshot,
    forCleanup,
    // These two only lower what the server allows anyway.
    uploadMax: (builtIn) => Math.min(builtIn, uploadBytes ?? builtIn),
    // A file inside JSON takes more room than the file: every quote and line break doubles. So with an
    // upload limit set, the request may be twice as big and acceptSize looks at the file itself.
    jsonMax: (builtIn) => (uploadBytes ? 2 * Math.min(builtIn, uploadBytes) : builtIn),
    acceptSize(bytes, builtIn, name) {
      const max = Math.min(builtIn, uploadBytes ?? Infinity);
      if (uploadBytes && bytes > max) {
        throw new ApiError(413, `${name} is ${size(bytes)}. The limit is ${size(max)}. Try zipping it or shrinking its images.`);
      }
    },
    zipMax: (files, bytes) => ({ files: Math.min(files, zipFiles ?? files), bytes: Math.min(bytes, zipBytes ?? bytes) }),
    accept,
    sizeOf,
    write,
    usage,
  };
}

function size(bytes) {
  const mb = bytes / MB;
  return mb >= 10 ? `${Math.floor(mb)} MB` : `${mb.toFixed(1)} MB`;
}
