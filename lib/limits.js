// Optional limits for a server with a fixed amount of room: total storage, live files, upload and
// zip sizes, accepted formats, and two paused modes. With nothing set, nothing here refuses.

import { APP_TYPES } from './app-types.js';
import { SOURCE_EXT, ownedKeys } from './artifact-files.js';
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

  // Everything on disk counts: the live file, its record, old versions, pins, feedback, its preview
  // image, and Trash. `parts` splits the bytes by what holds them. A file in Trash counts there with
  // all it keeps, and pins and feedback count with the old versions.
  // `detail` also names the files that take the most room, for the owner's "Room left".
  async function usage({ detail = false } = {}) {
    const metas = await listMetas();
    const slugs = new Set(metas.map((meta) => meta.slug));
    for (const slug of measured.keys()) if (!slugs.has(slug)) measured.delete(slug);
    const parts = { current: 0, versions: 0, previews: 0, trash: 0 };
    const queue = metas.values();
    const each = [];
    await Promise.all(Array.from({ length: HEADS_AT_ONCE }, async () => {
      for (const meta of queue) {
        const { size, files } = await content(meta);
        const own = { slug: meta.slug, title: meta.title || meta.slug, type: meta.type, trashed: meta.trashedAt !== undefined, bytes: 0, versions: 0, previews: 0 };
        each.push(own);
        const add = (part, n, objects) => {
          const taken = n + objects * BLOCK;
          parts[own.trashed ? 'trash' : part] += taken;
          own.bytes += taken;
          return taken;
        };
        // A damaged record: the whole folder was measured, its record included.
        if (meta.record !== undefined) {
          add('current', size, files);
          continue;
        }
        add('current', size + recordSize(meta), files + 1);
        for (const version of Array.isArray(meta.versions) ? meta.versions : []) own.versions += add('versions', whole(version?.size), 1);
        // Not in own.versions: keeping fewer versions does not free these.
        for (const pin of Array.isArray(meta.pins) ? meta.pins : []) add('versions', whole(pin?.size), 1);
        if (meta.feedbackCount) add('versions', await headSize(feedbackKey(meta.slug)), 1);
        if (meta.preview) own.previews += add('previews', whole(meta.preview.size), 1);
      }
    }));
    // A replaced site that is not removed yet is an earlier version still on disk.
    for (const site of retired()) parts.versions += whole(site.bytes) + whole(site.files) * BLOCK;
    const bytes = Object.values(parts).reduce((total, n) => total + n, 0);
    const taking = metas.filter((meta) => meta.trashedAt === undefined);
    const result = { bytes, parts, files: taking.length, damaged: taking.filter((meta) => meta.damaged).length, limitBytes, limitFiles };
    if (!detail) return result;
    const most = (key, list = each) => [...list].sort((a, b) => b[key] - a[key] || a.slug.localeCompare(b.slug));
    const live = each.filter((own) => !own.trashed);
    // `history` and `picture` are the one live file to open for earlier versions and for previews.
    return {
      ...result,
      largest: most('bytes').slice(0, 5),
      history: most('versions', live).find((own) => own.versions) ?? null,
      picture: most('previews', live).find((own) => own.previews) ?? null,
    };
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
        throw new ApiError(409, `no room for another file: this server holds ${limitFiles} files at most. Move one to Trash to make room. Files that are turned off or expired count too.`, 'no_room_files');
      }
      const needed = bytes === undefined ? 0 : bytes + files * BLOCK + Math.max(0, record);
      if (needed && limitBytes && now.bytes + needed > limitBytes) {
        throw new ApiError(413, `not enough storage: this needs ${size(needed)} and ${size(Math.max(0, limitBytes - now.bytes))} of ${size(limitBytes)} is free. Earlier versions and Trash count too. To make room, delete files from Trash or keep fewer earlier versions.`, 'no_room_storage');
      }
      return work();
    });
    last = run.catch(() => {});
    return run;
  }

  return {
    mode,
    // What the dashboard needs to offer only what will be accepted.
    settings: { mode, types: types.length ? types : null, uploadBytes, limited: Boolean(limitBytes || limitFiles) },
    limited: Boolean(limitBytes || limitFiles),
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
