// Optional limits for a server with a fixed amount of room: total storage, live files, upload and
// zip sizes, accepted formats, and two paused modes. With nothing set, nothing here refuses.

import { APP_TYPES } from './app-types.js';
import { SOURCE_EXT, ownedKeys } from './artifact-files.js';
import { ApiError } from './errors.js';
import { feedbackKey } from './feedback.js';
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

  // slug -> { stamp, size, files }. Content changes only with updatedAt, so a file is measured once.
  const measured = new Map();
  const headSize = async (key) => (await storage.head(key))?.size ?? 0;
  const whole = (n) => (Number.isSafeInteger(n) && n > 0 ? n : 0);

  // The bytes and the number of objects that hold what was published.
  async function content(meta) {
    // An older version keeps the size of the site before when it replaces one. See lib/usage-report.js.
    const sized = Number.isSafeInteger(meta.bytes) && Number.isSafeInteger(meta.files) && (meta.bytesOf ?? meta.siteId) === meta.siteId;
    if (meta.type === 'zip' && sized) return { size: whole(meta.bytes), files: whole(meta.files) };
    const stamp = meta.record ?? `${meta.type}|${meta.siteId ?? ''}|${meta.updatedAt}`;
    const known = measured.get(meta.slug);
    if (known?.stamp === stamp) return known;
    // A site published before its size was written into the record is added up once.
    const folder = meta.record !== undefined ? meta.slug : meta.type === 'zip' ? siteRoot(meta) : null;
    const keys = folder ? await storage.listKeys(folder) : ownedKeys(meta.slug, meta.type, meta.app);
    let size = 0;
    for (const key of keys) size += await headSize(key);
    const found = { stamp, size, files: keys.length };
    measured.set(meta.slug, found);
    return found;
  }

  // Everything on disk counts: the live file, its record, old versions, pins, feedback, its
  // preview image, and Trash.
  async function usage() {
    const metas = await listMetas();
    const slugs = new Set(metas.map((meta) => meta.slug));
    for (const slug of measured.keys()) if (!slugs.has(slug)) measured.delete(slug);
    let bytes = 0;
    const queue = metas.values();
    await Promise.all(Array.from({ length: HEADS_AT_ONCE }, async () => {
      for (const meta of queue) {
        const { size, files } = await content(meta);
        const extras = [];
        if (meta.record === undefined) {
          const kept = [meta.versions, meta.pins].flatMap((list) => (Array.isArray(list) ? list : []));
          extras.push(recordSize(meta), ...kept.map((copy) => copy?.size));
          if (meta.preview) extras.push(meta.preview.size);
          if (meta.feedbackCount) extras.push(await headSize(feedbackKey(meta.slug)));
        }
        bytes += size + extras.reduce((total, n) => total + whole(n), 0) + (files + extras.length) * BLOCK;
      }
    }));
    for (const site of retired()) bytes += whole(site.bytes) + whole(site.files) * BLOCK;
    const live = metas.filter((meta) => meta.trashedAt === undefined);
    return { bytes, files: live.length, damaged: live.filter((meta) => meta.damaged).length, limitBytes, limitFiles };
  }

  // Refuses before any work is done on the content. Without a type it checks only the mode, and
  // `app` means any kind of app build, for a route that has not read the file yet.
  function accept(type) {
    if (mode !== 'active') throw new ApiError(403, 'uploads are paused on this server');
    if (type === undefined || !types.length) return;
    if (type === 'app' ? types.some((known) => APP_TYPES.includes(known)) : types.includes(type)) return;
    throw new ApiError(403, `this server does not accept ${type === 'app' ? 'app builds' : `${type} files`}. It accepts: ${types.join(', ')}`);
  }

  // What a copy of this file adds, a record included. Its history does not come along.
  async function sizeOf(meta) {
    if (!limitBytes) return {};
    const { size, files } = await content(meta);
    return { bytes: size + whole(meta.preview?.size), files: files + (meta.preview ? 1 : 0) + 1 };
  }

  // Measure, check and write as one step, one write at a time. Two uploads that each fit alone
  // would otherwise both pass the check and end up over the limit together. `bytes` is new content,
  // `files` the objects this adds, the record of a new file included, and `record` what the record
  // grows by. Without `bytes` nothing is added, and only the number of files is checked.
  let last = Promise.resolve();
  function write({ bytes, files = 1, record = 0, isNew = false }, work) {
    if (!limitBytes && !limitFiles) return work();
    const run = last.then(async () => {
      const now = await usage();
      if (isNew && limitFiles && now.files >= limitFiles) {
        throw new ApiError(409, `this server holds ${limitFiles} files at most. Move one to Trash to make room.`);
      }
      const needed = bytes === undefined ? 0 : bytes + files * BLOCK + Math.max(0, record);
      if (needed && limitBytes && now.bytes + needed > limitBytes) {
        throw new ApiError(413, `not enough storage: this needs ${size(needed)} and ${size(Math.max(0, limitBytes - now.bytes))} of ${size(limitBytes)} is free. Old versions and Trash count too.`);
      }
      return work();
    });
    last = run.catch(() => {});
    return run;
  }

  return {
    mode,
    // What the dashboard needs to offer only what will be accepted.
    settings: { mode, types: types.length ? types : null, uploadBytes },
    limited: Boolean(limitBytes || limitFiles),
    // These two only lower what the server allows anyway.
    uploadMax: (builtIn) => Math.min(builtIn, uploadBytes ?? builtIn),
    // A file inside JSON takes more room than the file: every quote and line break doubles. So with an
    // upload limit set, the request may be twice as big and acceptSize looks at the file itself.
    jsonMax: (builtIn) => (uploadBytes ? 2 * Math.min(builtIn, uploadBytes) : builtIn),
    acceptSize(bytes, builtIn) {
      const max = Math.min(builtIn, uploadBytes ?? Infinity);
      if (uploadBytes && bytes > max) throw new ApiError(413, `this file is ${size(bytes)} and the limit is ${size(max)}`);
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
