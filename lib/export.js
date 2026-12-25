// "Download everything": the original of every file in one zip, with projects as folders, zipped sites
// as folders, Trash in a folder of its own, and files.json saying what each path is.

import { sourceKey } from './artifact-files.js';
import { artifactExpired } from './expiry.js';
import { resolveRedirectTarget } from './redirect.js';
import { siteRoot } from './zip-site.js';

const MANIFEST = 'files.json';
const TRASH = 'Trash';
const NAME_BYTES = 120;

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

const extensionFor = (type) => (type === 'redirect' ? '.txt' : `.${type}`);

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

// The entries of the zip, one at a time, so one file is in memory and not the library. `metas` are the
// records at the start. `readMeta` reads one again just before it is packed, since a long download runs
// beside other writes. `skipped` lists records that could not be read at all.
export async function* libraryEntries({ storage, metas, readMeta, skipped = [], now = Date.now() }) {
  const root = createFolder('', [MANIFEST, TRASH]);
  const trash = createFolder(`${TRASH}/`);
  // Oldest first, so that of two files with one title the same one keeps the plain name every time.
  const ordered = [...metas].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)) || a.slug.localeCompare(b.slug));
  // Every project folder is named before any file, so a title cannot take a project's name.
  const homes = ordered.map((meta) => String(meta.project || '').split('/').filter(Boolean)
    .reduce((at, part) => at.folder(part), meta.trashedAt === undefined ? root : trash));

  const files = [];
  const notIncluded = [...skipped];
  const lost = (meta) => notIncluded.push({ ...describe(meta), reason: 'its content is missing from storage' });

  for (const [index, listed] of ordered.entries()) {
    const home = homes[index];
    let meta = await readMeta(listed.slug);
    if (!meta) continue; // deleted since the download began

    if (meta.type === 'zip') {
      const prefix = `${siteRoot(meta)}/`;
      const keys = (await storage.listKeys(siteRoot(meta))).sort();
      if (!keys.length) {
        lost(meta);
        continue;
      }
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
        yield { name: paths[at], data };
      }
      files.push({ ...describe(meta, folder.path, size), ...(Object.keys(renamed).length && { renamed }) });
      continue;
    }

    let data = await originalBytes(storage, meta);
    // A change of type between the two reads drops the old file. The new record names the new one.
    if (!data && (meta = await readMeta(listed.slug))) data = await originalBytes(storage, meta);
    if (!meta) continue;
    if (!data) {
      lost(meta);
      continue;
    }
    const ext = extensionFor(meta.type);
    const path = home.file(stemFor(meta.title || meta.slug, ext), ext);
    files.push(describe(meta, path, data.length));
    yield { name: path, data };
  }

  const manifest = { exportedAt: new Date(now).toISOString(), files, ...(notIncluded.length && { notIncluded }) };
  yield { name: MANIFEST, data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`) };
}
