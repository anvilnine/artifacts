// Optional limits for a server with a fixed amount of room: total storage, live files, upload and
// zip sizes, accepted formats, and two paused modes. With nothing set, nothing here refuses.

import { readMany, RecordChanged } from '../storage/read-many.js';
import { APP_TYPES } from './app-types.js';
import { SOURCE_EXT, ownedKeys, sourceKey } from './artifact-files.js';
import { ApiError } from './errors.js';
import { feedbackKey } from './review-notes.js';
import { siteRoot } from './zip-site.js';
import { heldAddress } from './trash.js';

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
// `listed` gives the rows an ordinary list has already read, by slug. See scan.
export function createLimits({ env, storage, listMetas, retired = () => [], listed = () => null }) {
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
  // The last complete count. After a failed write nothing of it is trusted again, but its sizes are
  // still the best guess for a file that cannot be measured now.
  let counted = previous;
  let seeded = false;
  const forget = () => { previous = new Map(); };
  const measured = new WeakMap();
  const whole = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);

  // Ordinary lists can still open other files when a count is incomplete.
  async function records() {
    if (!limited) return storage.listMetas();
    return storage.listMetas({ previous }).catch(() => storage.listMetas());
  }

  const warned = new Set();

  // A record read decides whether the file exists. A failed content read only
  // affects its size. Keep the best estimate until the next successful count.
  async function headSize(key, row, damage, stored = 0) {
    let size = row?.sizes?.get(key);
    let absent = false;
    if (size === undefined) {
      try {
        const found = await storage.head(key);
        if (found?.unreadable) damage.key ??= key;
        absent = found === null;
        size = found?.size;
      } catch {
        size = undefined;
      }
    }
    if (!Number.isSafeInteger(size) || size < 0) {
      damage.key ??= key;
      damage.absent ||= absent;
      const last = damage.before?.sizes?.get(key) ?? damage.before?.estimates?.get(key);
      const estimate = Math.max(whole(stored), absent ? 0 : whole(last));
      if (row && estimate) (row.estimates ??= new Map()).set(key, estimate);
      return estimate;
    }
    row?.sizes?.set(key, size);
    return size;
  }

  // The source alone goes into the report. The storage limit also covers baked
  // pages and any second build. S3 already gave us sizes in the listing.
  async function content(meta, row, damage) {
    const sized = Number.isSafeInteger(meta.bytes) && Number.isSafeInteger(meta.files) && (meta.bytesOf ?? meta.siteId) === meta.siteId;
    if (meta.type === 'zip' && sized) return { size: whole(meta.bytes), files: whole(meta.files) };
    const folder = meta.record !== undefined ? meta.slug : meta.type === 'zip' ? siteRoot(meta) : null;
    if (folder && row?.sites) {
      if (meta.record !== undefined) return { size: row.total, files: row.objects };
      if (row.sites.has(folder)) return row.sites.get(folder);
    }
    const keys = folder ? await storage.listKeys(folder, { strict: true }).catch(err => {
      if (err.code !== 'ENOENT' && err.code !== 'ENOTDIR') throw err;
      if (!damage.final) throw new RecordChanged(folder);
      return [];
    }) : ownedKeys(meta.slug, meta.type, meta.app);
    if (folder && !keys.length) {
      damage.key = folder;
      damage.absent = true;
      return measured.get(damage.before)?.body ?? { size: Buffer.byteLength(meta.record ?? ''), files: 1 };
    }
    const source = sourceKey(meta);
    let size = 0, sourceSize = null;
    for (const key of keys) {
      const stored = key === source ? meta.app?.size ?? meta.bytes : meta.app?.universalApk?.size;
      const bytes = await headSize(key, folder ? undefined : row, damage, stored);
      if (key === source && damage.key !== key) sourceSize = bytes;
      size += bytes;
    }
    return { size, files: keys.length, sourceSize };
  }

  // Reuse a file's contribution only while the backend can identify the same record
  // and content. A version, pin, preview or Trash change rewrites the record.
  async function measure(meta, row, before, final) {
    const known = row && measured.get(row);
    if (known && meta.record === undefined) return known;
    const damage = { before, final };
    // The same damaged record can count as a spare until a rename finishes.
    const body = known?.body ?? await content(meta, row, damage);
    const { size, files, sourceSize } = body;
    const own = { slug: meta.slug, title: meta.title || meta.slug, type: meta.type, trashed: meta.trashedAt !== undefined, held: heldAddress(meta.trashedAt), bytes: 0, versions: 0, previews: 0 };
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
      if (meta.feedbackCount) add('pins', await headSize(feedbackKey(meta.slug), row, damage), 1);
      if (meta.preview) own.previews += add('previews', whole(meta.preview.size), 1);
    }
    if (row?.changing) {
      // A constantly edited record may be larger on either side of the read.
      // Charge at least the entire listed folder and keep the larger record.
      const listed = row.total === undefined
        ? [...row.sizes.values()].reduce((sum, n) => sum + n + BLOCK, 0)
        : row.total + row.objects * BLOCK;
      const prior = measured.get(before)?.own.bytes ?? 0;
      const extra = Math.max(0, row.listedSize - row.buffer.length);
      add('current', Math.max(extra, listed - own.bytes, prior - own.bytes), 0);
    }
    const result = { own, parts, sourceSize, body, missing: damage.key };
    if (row && !damage.key && !row.changing) measured.set(row, result);
    return result;
  }

  async function scan(final, first) {
    // The first count starts from what an ordinary list read since the start, so a woken server does
    // not read every record again. A row is reused only while the listing shows its validator and
    // sizes, and it is measured as if new. Never after a failed write: see forget.
    if (!seeded) {
      seeded = true;
      if (!previous.size) previous = new Map(listed() ?? []);
    }
    const stored = await storage.listMetas?.({ strict: true, previous, final });
    const rows = new Map(stored?.map(row => [row.slug, row]));
    if (!final && stored?.some(row => row.changing)) {
      // Validate the listing again but keep the good reads, including on cold start.
      for (const row of stored) if (!row.changing) previous.set(row.slug, row);
      throw new RecordChanged();
    }
    // A file that was renamed between two pages of the listing is on neither. Look once more.
    if (first && stored?.paged && [...previous.keys()].some(slug => !rows.has(slug))) {
      for (const row of stored) previous.set(row.slug, row);
      throw new RecordChanged();
    }
    const metas = await listMetas(stored);
    const parts = { current: 0, versions: 0, previews: 0, pins: 0, trash: 0 };
    const sources = new Map();
    const missing = new Set();
    const each = await readMany(metas, async meta => {
      const item = await measure(meta, rows.get(meta.slug), previous.get(meta.slug) ?? counted.get(meta.slug), final);
      if (item.missing) {
        missing.add(meta.slug);
        if (!warned.has(meta.slug)) console.warn('Could not measure stored content', item.missing);
      }
      for (const part in parts) parts[part] += item.parts[part];
      if (meta.type !== 'zip' && meta.record === undefined) sources.set(meta.slug, item.sourceSize);
      return item.own;
    }, HEADS_AT_ONCE);
    warned.clear();
    for (const slug of missing) warned.add(slug);
    for (const site of retired()) parts.versions += whole(site.bytes) + whole(site.files) * BLOCK;
    const bytes = Object.values(parts).reduce((total, n) => total + n, 0);
    const taking = metas.filter(meta => meta.trashedAt === undefined || rows.get(meta.slug)?.changing);
    const room = { bytes, parts, files: taking.length, damaged: taking.filter(meta => meta.damaged || missing.has(meta.slug)).length, limitBytes, limitFiles };
    previous = counted = rows;
    return { room, stored, sources, each };
  }

  async function count() {
    for (let attempt = 0; ; attempt++) {
      const final = attempt === 2;
      try {
        return await scan(final, attempt === 0);
      } catch (err) {
        if (!final && err instanceof RecordChanged) continue;
        forget();
        console.error('Could not count the files', err);
        throw err;
      }
    }
  }

  // Limited writes wait for each other. During a long upload the usage page shows the complete count
  // before it. A rename does not wait: a count that meets one starts again.
  let last = Promise.resolve();
  let writing;
  function queued(work) {
    const run = last.then(work);
    last = run.catch(() => {});
    return run;
  }

  async function snapshot(detail = false) {
    const { room, stored, sources, each } = await (writing ?? queued(count));
    if (!detail) return { room, stored, sources };
    const most = (key, list = each) => [...list].sort((a, b) => b[key] - a[key] || a.slug.localeCompare(b.slug));
    const live = each.filter(own => !own.trashed);
    return { stored, sources, room: {
      ...room,
      // What only holds an address takes its few bytes and is not a file to name.
      largest: most('bytes', each.filter(own => !own.held)).slice(0, 5),
      history: most('versions', live).find(own => own.versions) ?? null,
      picture: most('previews', live).find(own => own.previews) ?? null,
    } };
  }
  const usage = async ({ detail = false } = {}) => (await snapshot(detail)).room;

  // The scheduled cleanup also warms the count. A missing source must not
  // prevent cleanup of other files, including a pending rename.
  async function forCleanup() {
    if (!limited) return storage.listMetas();
    try {
      return (await snapshot()).stored;
    } catch {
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
    const damage = { final: true };
    const { size, files } = await content(meta, undefined, damage).catch(() => { throw unavailable(); });
    if (damage.key && !damage.absent) throw unavailable();
    if (damage.key) throw new ApiError(409, 'This file is missing content. Repair it before making a copy.', 'source_missing');
    return { bytes: size + whole(meta.preview?.size), files: files + (meta.preview ? 1 : 0) + 1 };
  }

  // Measure, check and write as one step, one write at a time. Two uploads that each fit alone
  // would otherwise both pass the check and end up over the limit together. `bytes` is new content,
  // `files` the objects this adds, the record of a new file included, and `record` what the record
  // grows by. `page` says that a finished page is stored beside the original. Without `bytes` nothing is added, and only the number of files is checked.
  function write({ bytes, files = 1, record = 0, isNew = false, page = false }, work) {
    if (!limited) return work();
    return queued(async () => {
      writing = count();
      try {
        const { room: now } = await writing.catch(() => { throw unavailable(); });
        if (isNew && limitFiles && now.files >= limitFiles) {
          throw new ApiError(409, `no room for another file: this server holds ${limitFiles} files at most. Move one to Trash to make room. Files that are turned off or expired count too.${now.damaged ? ` So does a file with a damaged record or missing content: there ${now.damaged === 1 ? 'is 1' : `are ${now.damaged}`} here.` : ''}`, 'no_room_files');
        }
        const needed = bytes === undefined ? 0 : bytes + files * BLOCK + Math.max(0, record);
        if (needed && limitBytes && now.bytes + needed > limitBytes) {
          throw new ApiError(413, `not enough storage: this needs ${size(needed)} and ${size(Math.max(0, limitBytes - now.bytes))} of ${size(limitBytes)} is free.${page ? ' The file is stored twice, as you sent it and as the finished page.' : ''} ${wayToRoom(now.parts)}`, 'no_room_storage');
        }
        try {
          return await work();
        } catch (err) {
          forget();
          throw err;
        }
      } finally {
        writing = undefined;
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

// Names only the places that hold something.
function wayToRoom({ trash, versions }) {
  if (trash && versions) return 'Earlier versions and Trash count too. To make room, delete files from Trash or keep fewer earlier versions.';
  if (trash) return 'Trash counts too. To make room, delete files from Trash.';
  if (versions) return 'Earlier versions count too. To make room, keep fewer earlier versions.';
  return 'To make room, send a smaller file or delete one you do not need.';
}

function size(bytes) {
  const mb = bytes / MB;
  return mb >= 10 ? `${Math.floor(mb)} MB` : `${mb.toFixed(1)} MB`;
}
