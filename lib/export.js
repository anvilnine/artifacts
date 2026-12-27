// "Download everything": the original of every file in one zip, with projects as folders, zipped sites
// as folders, Trash in a folder of its own, pinned copies and clients' answers beside their file, and
// files.json saying what each path is.

import { BUILT_IN } from './agent-docs.js';
import { isBinary, sourceKey } from './artifact-files.js';
import { artifactExpired } from './expiry.js';
import { imageKind, recordedKind } from './image.js';
import { activePins, pinKey } from './pins.js';
import { heldAddress } from './trash.js';
import { resolveRedirectTarget } from './redirect.js';
import { FEEDBACK_NOTICE, readFeedback } from './review-notes.js';
import { siteRoot } from './zip-site.js';

const MANIFEST = 'files.json';
const TRASH = 'Trash';
const NAME_BYTES = 120;
// Some unzip tools stop at 4 GB. Pinned copies never take the download past it. What is left of the
// 4 GB is for files.json and the list at the end of the zip.
const ZIP_ROOM = 2 ** 32 - 64 * 2 ** 20;
// Its two headers name each entry, so it takes this much beside the data.
const entryBytes = (name, size) => size + 76 + 2 * Buffer.byteLength(name);

// What Windows refuses in a name (macOS refuses fewer), and the marks that can make a name read backwards.
const BAD_CHARS = /[\u0000-\u001f\u007f<>:"/\\|?*]/g;
const REORDERING = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
// Windows keeps these names for devices, with any extension or none.
const DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *(\.|$)/i;

// One path segment that Windows and macOS both accept. A title loses its leading dots, which would
// hide the file. A file inside a site keeps them.
export function safeName(value, { hidden = false, max = NAME_BYTES } = {}) {
  let name = String(value ?? '').normalize('NFC').replace(BAD_CHARS, '-').replace(REORDERING, '').trim();
  if (!hidden) name = name.replace(/^[. ]+/, '');
  if (Buffer.byteLength(name) > max) {
    const chars = [];
    let bytes = 0;
    for (const char of name) {
      bytes += Buffer.byteLength(char);
      if (bytes > max) break;
      chars.push(char);
    }
    name = chars.join('');
  }
  // Windows drops dots and spaces at the end.
  name = name.replace(/[. ]+$/, '') || '_';
  return DEVICE.test(name) ? `_${name}` : name;
}

// Both systems treat names that differ only in case, or in how an accent is stored, as one name.
const fold = (name) => name.normalize('NFD').toUpperCase().toLowerCase();

export function createFolder(path = '', reserved = []) {
  const taken = new Set(reserved.map(fold));
  const folders = new Map();

  // A free name in this folder: the one asked for, or the same with a number.
  function claim(stem, ext = '') {
    let name = stem + ext;
    for (let n = 2; taken.has(fold(name)); n++) name = `${stem} (${n})${ext}`;
    taken.add(fold(name));
    return name;
  }

  // The folder for one segment. Asking again for the same segment gives the same folder.
  function folder(segment, options) {
    if (!folders.has(segment)) folders.set(segment, createFolder(`${path}${claim(safeName(segment, options))}/`));
    return folders.get(segment);
  }

  // `file` and `own` always take a new name, so two files with one title stay two.
  const file = (stem, ext) => path + claim(stem, ext);
  const own = (stem) => createFolder(`${path}${claim(stem)}/`);

  return { path, folder, file, own };
}

// A picture goes by what its bytes are, and by its record when the bytes are gone.
function extensionFor(type, bytes, meta) {
  if (type === 'redirect') return '.txt';
  return `.${type === 'image' ? imageKind(bytes) || recordedKind(meta) || type : type}`;
}

// A title that already ends in the extension does not get it twice.
function stemFor(title, ext) {
  const name = String(title);
  return safeName(name.toLowerCase().endsWith(ext) ? name.slice(0, -ext.length) : name);
}

// The names inside a zipped site. Folders are claimed first, so a file cannot take the name of one.
export function sitePaths(folder, names) {
  const homes = names.map((name) => {
    const parts = name.split('/');
    const file = parts.pop();
    return { file, home: parts.reduce((at, part) => at.folder(part, { hidden: true }), folder) };
  });
  return homes.map(({ file, home }) => {
    const dot = file.lastIndexOf('.');
    const [stem, ext] = dot > 0 ? [file.slice(0, dot), file.slice(dot)] : [file, ''];
    const tail = ext ? safeName(`x${ext}`, { hidden: true }).slice(1) : '';
    return home.file(safeName(stem, { hidden: true }), tail);
  });
}

function stateOf(meta) {
  if (meta.trashedAt !== undefined) return 'trash';
  if (meta.disabled) return 'turned_off';
  return artifactExpired(meta) ? 'expired' : 'live';
}

// Named fields only, so a password hash or a link epoch cannot end up in the download.
function describe(meta, path, size) {
  return {
    ...(path && { path }),
    title: meta.title || meta.slug,
    slug: meta.slug,
    type: meta.type,
    ...(meta.project && { project: meta.project }),
    ...(meta.alt && { alt: meta.alt }),
    ...(meta.tags?.length && { tags: meta.tags }),
    state: stateOf(meta),
    visibility: meta.visibility || 'public',
    createdAt: meta.createdAt,
    updatedAt: meta.updatedAt,
    ...(meta.expiresAt && { expiresAt: meta.expiresAt }),
    ...(meta.trashedAt && { trashedAt: meta.trashedAt }),
    ...(size !== undefined && { size }),
  };
}

// What a single-file artifact holds, or null when the store no longer has it.
async function originalBytes(storage, meta) {
  if (meta.type === 'redirect') {
    const target = await resolveRedirectTarget({ meta, readSource: () => storage.getBuffer(`${meta.slug}/source.url`) });
    return target === null ? null : Buffer.from(target);
  }
  const key = sourceKey(meta);
  return key ? storage.getBuffer(key) : null;
}

// Everything a new line can be to some reader of a text file.
const LINE_BREAK = /\r\n|[\n\r\v\f\u0085\u2028\u2029]/;
const CONTROL = /[\u0000-\u0008\u000e-\u001f\u007f-\u009f]/g;
const ANSWERS = { 'looks-good': 'Looks good', 'needs-changes': 'Needs changes' };
const oneLine = (value) => String(value ?? '').split(LINE_BREAK).join(' ').replace(CONTROL, '').replace(REORDERING, '');

// Anyone with a pin link can write an answer, so its text only ever appears indented by four spaces.
// Markdown reads that as plain text: it cannot start a heading, a list or what looks like another answer.
function notesText(title, notes, about, linkName) {
  const out = [`# Answers for ${oneLine(title)}`, '', FEEDBACK_NOTICE];
  for (const [index, note] of notes.entries()) {
    const name = linkName(note);
    out.push('', `## Answer ${index + 1} of ${notes.length}`, '',
      `- Time: ${oneLine(note.createdAt)}`,
      ...(name ? [`- Link: ${oneLine(name)}`] : []),
      ...(note.name ? [`- Name typed by the sender, not checked: ${oneLine(note.name)}`] : []),
      `- Choice: ${Object.hasOwn(ANSWERS, note.decision) ? ANSWERS[note.decision] : 'none, only text'}`,
      `- About: the copy pinned at ${oneLine(note.pinnedAt)}, saved at ${oneLine(note.savedAt)}, revision ${oneLine(note.revision)}. ${about(note.pinId)}`);
    if (typeof note.note !== 'string' || !note.note) continue;
    out.push('', 'Text:', '', ...note.note.split(LINE_BREAK).map((line) => `    ${line.replace(CONTROL, '').replace(REORDERING, '')}`));
  }
  return `${out.join('\n')}\n`;
}

// The stored notes on a file, or null when what is stored cannot be read. A storage error still ends
// the download, as it does for a file.
async function storedNotes(storage, slug) {
  try {
    const list = await readFeedback(storage, slug);
    return Array.isArray(list) ? list.filter((note) => note && typeof note === 'object') : null;
  } catch (err) {
    if (err instanceof SyntaxError || err instanceof TypeError) return null;
    throw err;
  }
}

const pinStamp = (value) => (Number.isFinite(Date.parse(value)) ? new Date(value).toISOString().slice(0, 16).replace('T', ' ').replace(':', '.') : 'undated');

// Keep at most this many reads ahead of the writer. Start a replacement only when the writer asks
// for another entry. A later read can fail first, so handle its rejection now and throw in order.
const READS = 32;
// Reserve the full upload limit for each text source. Larger files written straight to storage
// can exceed this budget. Read binaries, site members and pins only when it is their turn.
const TEXT_READS = Math.min(READS - 1, Math.max(1, Math.floor(80 * 1024 * 1024 / BUILT_IN.jsonBytes)));

function* readAhead(items, width, read, signal) {
  const pending = [];
  for (const item of items) {
    signal?.throwIfAborted();
    const result = read(item);
    result.catch(() => {}); // awaited below unless the download stops
    pending.push(result);
    if (pending.length === width) yield pending.shift();
  }
  yield* pending;
}

// The zip starts with the records in `metas`. A download can run beside other writes, so
// `readMeta` checks each record again as it enters the queue. `skipped` lists unreadable records.
// Pinned copies go in only while the zip stays within `room` bytes.
export async function* libraryEntries({ storage: store, metas, readMeta, signal, skipped = [], now = Date.now(), room = ZIP_ROOM }) {
  const storage = {
    getBuffer(key) {
      signal?.throwIfAborted();
      return store.getBuffer(key, { signal });
    },
    listKeys(folder) {
      signal?.throwIfAborted();
      return store.listKeys(folder, { signal });
    },
  };
  const root = createFolder('', [MANIFEST, TRASH]);
  const trash = createFolder(`${TRASH}/`);
  // Oldest first, so that of two files with one title the same one keeps the plain name every time.
  const ordered = metas.filter((meta) => !heldAddress(meta.trashedAt)).sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.slug.localeCompare(b.slug));
  // Every project folder is named before any file, so a title cannot take a project's name.
  const homes = ordered.map((meta) => String(meta.project || '').split('/').filter(Boolean)
    .reduce((at, part) => at.folder(part), meta.trashedAt === undefined ? root : trash));

  const files = [];
  const notIncluded = [...skipped];
  // Pinned copies and notes are named after every file of the owner, so none of them takes a name
  // from one.
  const beside = [];
  let used = 0;
  const pack = (name, data) => {
    used += entryBytes(name, data.length);
    return { name, data };
  };
  const lost = (meta, slug, home) => {
    const entry = { ...describe(meta), reason: 'its content is missing from storage' };
    notIncluded.push(entry);
    const ext = meta.type === 'zip' ? '' : extensionFor(meta.type, null, meta);
    beside.push({ slug, meta, home, entry, name: stemFor(meta.title || meta.slug, ext || '.zip') + ext });
  };

  // A file that went while the download ran is named, so the zip never looks complete without it. One
  // with another creation date is a new file at an old address.
  const gone = 'it was renamed or deleted while the download was made';
  const current = async (listed) => {
    signal?.throwIfAborted();
    const meta = await readMeta(listed.slug);
    return meta && meta.createdAt === listed.createdAt ? meta : null;
  };
  const still = async (listed) => {
    const meta = await current(listed);
    if (!meta) notIncluded.push({ ...describe(listed), reason: gone });
    return meta;
  };

  // A rename can free the address for a different file while its source is queued or being read.
  // Check again after the bytes arrive, before they can take the old file's name. The entry is named
  // from that later record. If it holds other content, read again for it, so name, times and bytes
  // agree. After a second change, pack the record read just before the last read, as a plain
  // read of record then source would. One call reads the source at most three times. A file goes
  // through at most three calls: ahead of the writer, at its turn as a binary, and when bytes are missing.
  const sameContent = (a, b) => a.updatedAt === b.updatedAt && a.type === b.type && a.target === b.target && sourceKey(a) === sourceKey(b);
  const readOriginal = async (file, meta, ahead = false) => {
    for (let reads = 1; ; reads++) {
      const data = await originalBytes(storage, meta);
      const latest = data && await current(file.listed);
      // Ahead of the writer, a file that became binary keeps its record and waits for the writer's turn.
      if (ahead && latest && isBinary(latest.type)) return Object.assign(file, { meta: latest, data: undefined });
      if (data && latest && !sameContent(latest, meta) && reads < 3) {
        meta = latest;
        continue;
      }
      // Missing bytes keep the record for the caller to look again. A new file at the address is none.
      file.meta = !data ? meta : latest && (sameContent(latest, meta) ? latest : meta);
      file.data = data;
      return file;
    }
  };

  // Binary files and sites wait for the writer. Check their records then, so a replaced site
  // cannot be listed from an old folder that is being removed.
  const records = readAhead(ordered.entries(), READS - TEXT_READS, async ([index, listed]) => ({
    listed, home: homes[index], meta: isBinary(listed.type) ? listed : await current(listed),
  }), signal);
  const originals = readAhead(records, TEXT_READS, async (record) => {
    const file = await record;
    if (file.meta && !isBinary(file.meta.type)) await readOriginal(file, file.meta, true);
    return file;
  }, signal);
  for await (const file of originals) {
    signal?.throwIfAborted();
    const { listed, home } = file;
    // A site is listed from the record read now. Other binaries read the bytes first and check after.
    if (file.meta?.type === 'zip') file.meta = await current(listed);
    else if (file.meta && isBinary(file.meta.type)) await readOriginal(file, file.meta);
    let { meta, data } = file;
    if (!meta) {
      notIncluded.push({ ...describe(listed), reason: gone });
      continue;
    }

    if (meta.type === 'zip') {
      let keys = await storage.listKeys(siteRoot(meta));
      // A replaced site moves to a new folder, so ask again where it is.
      if (!keys.length) {
        if (!(meta = await still(listed))) continue;
        keys = await storage.listKeys(siteRoot(meta));
      }
      if (!keys.length) {
        lost(meta, listed.slug, home);
        continue;
      }
      const prefix = `${siteRoot(meta)}/`;
      keys.sort();
      const names = keys.map((key) => key.slice(prefix.length));
      const folder = home.own(stemFor(meta.title || meta.slug, '.zip'));
      const paths = sitePaths(folder, names);
      const renamed = {};
      let size = 0;
      for (const [at, key] of keys.entries()) {
        const data = await storage.getBuffer(key);
        // Ends the download with an error. A zip with a file missing would look complete.
        if (!data) throw new Error(`${key} went away while it was being packed`);
        size += data.length;
        if (paths[at] !== folder.path + names[at]) renamed[names[at]] = paths[at];
        yield pack(paths[at], data);
      }
      const entry = { ...describe(meta, folder.path, size), ...(Object.keys(renamed).length && { renamed }) };
      files.push(entry);
      beside.push({ slug: listed.slug, meta, home, entry, name: folder.path.slice(home.path.length, -1) });
      continue;
    }

    // A change of type between the two reads drops the old file. The new record names the new one.
    if (!data) {
      if (!(meta = await still(listed))) continue;
      ({ meta, data } = await readOriginal(file, meta));
      if (!meta) {
        notIncluded.push({ ...describe(listed), reason: gone });
        continue;
      }
    }
    if (!data) {
      lost(meta, listed.slug, home);
      continue;
    }
    const ext = extensionFor(meta.type, data, meta);
    const path = home.file(stemFor(meta.title || meta.slug, ext), ext);
    const entry = describe(meta, path, data.length);
    files.push(entry);
    beside.push({ slug: listed.slug, meta, home, entry, name: path.slice(home.path.length) });
    yield pack(path, data);
  }

  const answers = readAhead(beside, READS, async (file) => ({
    ...file, notes: await storedNotes(storage, file.slug),
  }), signal);
  for await (const { slug, meta: listed, home, entry, name, notes } of answers) {
    signal?.throwIfAborted();
    if (notes === null) entry.answersLeftOut = 'the stored answers cannot be read';
    if (!notes?.length && !activePins(listed).length) continue;
    // Read again, so a copy revoked while the download ran stays out.
    const meta = await readMeta(slug);
    if (meta?.createdAt !== listed.createdAt) {
      if (notes?.length) entry.answersLeftOut = gone;
      if (activePins(listed).length) entry.pinnedCopiesLeftOut = gone;
      continue;
    }
    const pins = activePins(meta);
    const copies = new Map();
    const needed = pins.reduce((sum, pin) => sum + (Number(pin.size) || 0) + 1024, 0);
    if (used + needed > room) entry.pinnedCopiesLeftOut = 'they do not fit in this download';
    else {
      for (const pin of pins) {
        let key;
        try {
          key = pinKey(slug, pin);
        } catch {
          // a damaged entry in the record
        }
        const data = key && await storage.getBuffer(key);
        if (!data) {
          entry.pinnedCopiesLeftOut = 'at least one is missing from storage';
          continue;
        }
        const ext = extensionFor(pin.type, data, pin);
        const called = typeof pin.name === 'string' && pin.name ? `${safeName(pin.name, { max: 80 })}, ` : '';
        const path = home.file(`${stemFor(meta.title || meta.slug, ext)} (${called}pinned ${pinStamp(pin.createdAt)})`, ext);
        copies.set(pin.id, path);
        (entry.pinnedCopies ||= []).push({ path, ...(called && { name: pin.name }), pinnedAt: pin.createdAt, savedAt: pin.savedAt, revision: pin.revision, size: data.length });
        yield pack(path, data);
      }
    }
    if (!notes?.length) continue;
    const active = new Set(pins.map((pin) => pin.id));
    const path = home.file(`${name}.answers`, '.md');
    entry.answers = { path, count: notes.length };
    yield pack(path, Buffer.from(notesText(meta.title || meta.slug, notes, (id) => {
      if (copies.has(id)) return `In this download as ${oneLine(copies.get(id))}`;
      return active.has(id) ? 'That copy is not in this download.' : 'That pinned copy has ended.';
    }, (note) => meta.pins?.find((pin) => pin.id === note.pinId)?.name ?? note.pinName)));
  }

  const manifest = { exportedAt: new Date(now).toISOString(), files, ...(notIncluded.length && { notIncluded }) };
  yield { name: MANIFEST, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) };
}
