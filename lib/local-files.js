// What the bridge may read from this computer for an agent, and nothing else. Text in a page or a
// repository can talk an agent into publishing a private file, so the agent's word is not enough:
// only files under the folder it was started in (or a root its client names) are read, links are
// resolved first, and secrets and tool folders are refused or left out.
import { constants, existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import AdmZip from 'adm-zip';

import { inspectAppBuild } from './app-build.js';
import { isAppType } from './app-types.js';
import { isBinary } from './artifact-files.js';
import { imageKind } from './image.js';
import { EXT_TYPES } from './publish-files.js';
import { safeLine } from './safe-text.js';
import { isEnvOrKeyName, leftOutReason, secretInside } from './secret-files.js';
import { isSiteFile } from './site-files.js';
import { readZipEntry } from './zip-entry.js';

// Why something was not published. The message is written for the person.
export class Refusal extends Error {
  constructor(code, message, more) {
    super(message);
    this.code = code;
    this.more = more;
  }
}

// Folders that hold keys or other people's code. Nothing in or under one is read, wherever it lies.
const CLOSED = new Set(['.git', '.ssh', '.aws', '.gnupg', '.kube', '.docker', '.azure', 'node_modules']);
// Settings of tools, which often hold a token. Refused below the allowed folder, so that a project
// further down one of them still works, and never an allowed folder themselves.
const TOOL_FOLDERS = new Set(['.config', '.claude', '.codex', '.gemini', '.opencode', '.cursor', '.npm', '.cargo',
  '.terraform', '.vercel', '.netlify', '.wrangler', '.firebase', 'secrets']);
// Where those keep ordinary project folders and builds.
const BUILD_FOLDERS = { '.claude': ['worktrees'], '.vercel': ['output'], '.netlify': ['dist', 'static', 'publish', 'build'] };
// Files that a system or an archiver adds by itself. Dropped without a word.
const NOISE = new Set(['.DS_Store', 'Thumbs.db', '__MACOSX']);
const MAX_ENTRIES = 50_000;
// An app holds thousands of files. More than this is no app.
const MAX_BUILD_ENTRIES = 100_000;
const NOT_A_SITE_FILE = 'a type a website cannot hold';

const shown = (text) => `"${safeLine(text).slice(0, 300)}"`;
const inside = (dir, file) => file === dir || file.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
const sameFile = (a, b) => Boolean(a && b && a.dev === b.dev && a.ino === b.ino);
const statOf = (file) => fs.stat(file).catch(() => null);

// Is the home folder this folder or below it? Asked by inode and under every name it could have, so
// that another spelling of the same place (/System/Volumes/Data on macOS) does not pass.
async function holdsHome(folder, homes) {
  for (const home of homes) {
    const stat = await statOf(home);
    if (!stat) continue;
    const parts = (await fs.realpath(home)).split(path.sep).filter(Boolean);
    for (let i = 0; i <= parts.length; i++) {
      if (sameFile(await fs.lstat(path.join(folder, ...parts.slice(i))).catch(() => null), stat)) return true;
    }
  }
  return false;
}

async function tooWide(folder, stat, homes) {
  const lower = folder.toLowerCase().split(path.sep);
  if (lower.some((part) => CLOSED.has(part)) || TOOL_FOLDERS.has(lower.at(-1))) return true;
  for (const home of homes) if (sameFile(await statOf(path.join(home, 'Library')), stat)) return true;
  return holdsHome(folder, homes);
}

// Both names macOS has for its temporary and system folders.
const otherName = (folder) => (folder.startsWith('/private/') ? folder.slice('/private'.length)
  : /^\/(tmp|var|etc)(\/|$)/.test(folder) ? `/private${folder}` : folder);

// The folders that may be published from, links resolved, the start folder first. `spellings` are
// the names a path into one of them can be written with.
export async function allowedFolders({ cwd, roots = [], homes }) {
  const named = roots.flatMap((root) => {
    try { return [fileURLToPath(root.uri)]; } catch { return []; }
  });
  const folders = [];
  const spellings = new Set();
  for (const candidate of [cwd, ...named]) {
    if (!candidate) continue;
    const real = await fs.realpath(candidate).catch(() => null);
    const stat = real && await statOf(real);
    if (!stat?.isDirectory() || await tooWide(real, stat, homes)) continue;
    if (!folders.includes(real)) folders.push(real);
    for (const name of [real, path.resolve(candidate)]) spellings.add(name).add(otherName(name));
  }
  if (!folders.length) {
    throw new Refusal('no_folder', 'Nothing can be published from disk here, because the agent was started in your home folder, '
      + 'above it, or in a folder of settings or keys. Start the agent in the folder of your project.');
  }
  return { folders, spellings: [...spellings] };
}

// A part of a website that happens to be called "secrets". Its files are looked at one by one.
const isPage = (dir) => fs.lstat(path.join(dir, 'index.html')).then((stat) => stat.isFile(), () => false);

// Does any part of this path, below the folder, point somewhere else?
async function throughLink(folder, file) {
  let at = folder;
  for (const part of path.relative(folder, file).split(path.sep)) {
    at = path.join(at, part);
    const stat = await fs.lstat(at).catch(() => null);
    if (!stat) return false;
    if (stat.isSymbolicLink()) return true;
  }
  return false;
}

// The real file or folder behind what the agent named, if it may be published.
export async function allowedPath(input, { folders, spellings }, closed = []) {
  if (typeof input !== 'string' || !input || input.includes('\0')) throw new Refusal('invalid_request', 'Give the path of a file or a folder.');
  const outside = () => new Refusal('outside_folder', `${shown(input)} is not published, because it is outside the folder the agent was started in `
    + `(${folders.map(shown).join(', ')}). A link that leads out of it counts as outside. A page you wrote yourself may go with publish_artifact.`);
  const asked = path.resolve(folders[0], input);
  // Answered before the disk is looked at, so that a refusal does not tell what exists elsewhere.
  const fold = (name) => (process.platform === 'darwin' ? name.toLowerCase() : name);
  if (!spellings.some((name) => inside(fold(name), fold(asked)))) throw outside();
  const real = await fs.realpath(asked).catch(async (err) => {
    const from = folders.find((dir) => inside(dir, asked));
    if (from && await throughLink(from, asked)) throw outside();
    throw new Refusal('file_not_found', err.code === 'ENOENT' || err.code === 'ENOTDIR'
      ? `There is no file or folder at ${shown(input)}.`
      : `${shown(input)} cannot be read (${err.code}).`);
  });
  const folder = folders.find((dir) => inside(dir, real));
  if (!folder) throw outside();
  const stat = await fs.stat(real);
  const why = (reason) => new Refusal('secret_file', `${shown(input)} is not published, because ${reason}.`);
  for (const dir of closed) {
    const own = await fs.realpath(dir).catch(() => null);
    if (own && inside(own, real)) throw why('it holds the saved keys of this computer');
  }
  const locked = real.split(path.sep).find((part) => CLOSED.has(part.toLowerCase()));
  if (locked) throw why(`${locked} holds keys or installed packages`);
  const parts = real === folder ? [] : path.relative(folder, real).split(path.sep);
  const folderParts = stat.isDirectory() ? parts : parts.slice(0, -1);
  for (const [i, part] of folderParts.entries()) {
    const name = part.toLowerCase();
    if (!TOOL_FOLDERS.has(name) || BUILD_FOLDERS[name]?.includes(parts[i + 1])) continue;
    if (name === 'secrets' && await isPage(path.join(folder, ...parts.slice(0, i + 1)))) continue;
    throw why(`${part} holds settings or secrets`);
  }
  if (!stat.isDirectory()) {
    const reason = leftOutReason(path.basename(real), false, {
      parents: real.split(path.sep).slice(0, -1).slice(-parts.length),
      beside: () => false,
    });
    if (reason) throw why(`it is ${reason}`);
  }
  return { real, stat };
}

const mb = (bytes) => `${Number((bytes / 1024 / 1024).toFixed(1))} MB`;
const tooLarge = (what, limit) => new Refusal('too_large', `${what} is over the limit of this server (${limit}). Nothing was uploaded.`);
const unreadable = (name, err) => new Refusal('unreadable', `${shown(name)} cannot be read (${err.code}). Nothing was published.`);
const changed = (name) => new Refusal('folder_changed', `${shown(name)} changed while it was read. Nothing was published. Try again.`);

// A file or folder that was swapped for a link since it was checked has another real path.
export async function unchanged(real, name = path.basename(real)) {
  if (await fs.realpath(real).catch(() => null) !== real) throw changed(name);
}

// The size is looked at before the file is read, and no more than that is read.
async function readAt(file, max, what) {
  // NONBLOCK: a pipe would otherwise hold the open until somebody writes to it.
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    .catch((err) => { throw unreadable(what, err); });
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Refusal('unsupported_file', `${shown(what)} is not a file.`);
    if (stat.size > max) throw tooLarge(shown(what), mb(max));
    const bytes = Buffer.alloc(stat.size);
    for (let done = 0; done < bytes.length;) {
      const { bytesRead } = await handle.read(bytes, done, bytes.length - done, done);
      if (!bytesRead) throw changed(what);
      done += bytesRead;
    }
    await unchanged(file, what);
    return bytes;
  } finally {
    await handle.close();
  }
}

function refuseSecretInside(bytes, name) {
  const found = secretInside(bytes);
  if (found) throw new Refusal('secret_file', `Nothing was published, because ${shown(name)} holds ${found}. Remove it from the file and make a new one if it was ever shared.`);
}

// An archive under another name would take its files past every rule here.
function refuseArchive(bytes, name) {
  const mark = bytes.length >= 4 && bytes.readUInt32LE(0);
  if (mark === 0x04034b50 || mark === 0x06054b50 || mark === 0x08074b50) {
    throw new Refusal('secret_file', `Nothing was published, because ${shown(name)} is a ZIP archive under another name, and what it holds cannot be checked.`);
  }
}

// The files of a folder that may go to a website. Links are never followed. `root` is a real path.
// What the server would refuse is left out too, and a hidden archive refuses the whole folder.
export async function folderFiles(root, { limits, closed = [], signal }) {
  const files = [];
  const leftOut = [];
  let total = 0;
  let seen = 0;
  const own = await Promise.all(closed.map((dir) => fs.realpath(dir).catch(() => null)));
  const walk = async (dir, prefix, parents) => {
    const entries = [];
    try {
      for await (const entry of await fs.opendir(dir)) {
        if (++seen > MAX_ENTRIES) throw tooLarge('The folder', `${MAX_ENTRIES} files and folders`);
        entries.push(entry);
      }
    } catch (err) {
      throw err instanceof Refusal ? err : unreadable(prefix || path.basename(dir), err);
    }
    const names = new Set(entries.map((entry) => entry.name.toLowerCase()));
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      signal?.throwIfAborted();
      if (NOISE.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const name = prefix + entry.name;
      let reason = entry.isSymbolicLink() ? 'a link'
        : own.includes(full) ? 'the saved keys of this computer'
          : leftOutReason(entry.name, entry.isDirectory(), { parents, beside: (other) => names.has(other) })
            ?? (entry.isDirectory() ? null : !entry.isFile() ? 'not a file' : !isSiteFile(name) ? NOT_A_SITE_FILE : null);
      if (reason === 'a folder of secrets' && await isPage(full)) reason = null;
      if (reason) leftOut.push({ path: entry.isDirectory() ? `${name}/` : name, why: reason });
      else if (entry.isDirectory()) await walk(full, `${name}/`, [...parents, entry.name]);
      else {
        if (files.length >= limits.zipFiles) throw tooLarge('The folder', `${limits.zipFiles} files`);
        const { size } = await fs.lstat(full).catch((err) => { throw unreadable(name, err); });
        if (total + size > limits.zipUnpacked) throw tooLarge('The folder', `${mb(limits.zipUnpacked)} of files`);
        const data = await readAt(full, limits.zipUnpacked - total, name);
        refuseArchive(data, name);
        refuseSecretInside(data, name);
        total += data.length;
        files.push({ name, data });
      }
    }
  };
  await walk(root, '', []);
  return { files, leftOut };
}

// The folder a person gives `artifacts deploy`. They ran it on purpose, so it goes as it is: only hidden
// files, env and key files stay here, and what else looks like a secret is said. A link is followed as
// long as it stays in the folder.
export async function deployFiles(root, { closed = [] }) {
  const files = [];
  const leftOut = [];
  const looks = [];
  const own = await Promise.all(closed.map((dir) => fs.realpath(dir).catch(() => null)));
  const walk = async (dir, prefix, above) => {
    for (const { name: base } of (await fs.readdir(dir, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (NOISE.has(base)) continue;
      const name = prefix + base;
      const real = await fs.realpath(path.join(dir, base)).catch(() => null);
      const stat = real && await statOf(real);
      const isDir = Boolean(stat?.isDirectory());
      const why = !stat ? 'a link that leads nowhere' : !inside(root, real) ? 'a link out of the folder'
        : own.includes(real) ? 'the saved keys of this computer'
          : isEnvOrKeyName(base) && !isDir ? 'an env or key file'
            : base.startsWith('.') && !(isDir ? base === '.well-known' : isSiteFile(base)) ? `a hidden ${isDir ? 'folder' : 'file'}`
              : above.includes(real) ? 'a link to a folder above it' : !isDir && !stat.isFile() ? 'not a file' : null;
      if (why) leftOut.push({ path: isDir ? `${name}/` : name, why });
      else if (isDir) await walk(real, `${name}/`, [...above, real]);
      else {
        const data = await fs.readFile(real);
        const found = leftOutReason(base, false, { parents: name.split('/').slice(0, -1), beside: (other) => existsSync(path.join(dir, other)) }) ?? secretInside(data);
        if (found) looks.push({ path: name, why: found });
        files.push({ name, data });
      }
    }
  };
  await walk(root, '', [root]);
  return { files, leftOut, looks };
}

// The names a ZIP holds, unless there are more than `most`. The count stands at its end, so this
// costs nothing for a ZIP made of empty entries.
function zipEntries(bytes, most, name) {
  let zip;
  try {
    zip = new AdmZip(bytes);
    if (zip.getEntryCount() <= most) return zip.getEntries().filter((entry) => !entry.isDirectory);
  } catch {
    throw new Refusal('unsupported_file', `${shown(name)} is not a ZIP that can be read.`);
  }
  throw tooLarge(shown(name), `${most} entries`);
}

// The same rules for a ZIP the agent names: what it holds is read out and packed again.
function zipFiles(bytes, limits, name) {
  const entries = zipEntries(bytes, limits.zipFiles * 4, name)
    .map((entry) => ({ entry, parts: entry.entryName.split(/[\\/]/) }))
    .filter(({ parts }) => !parts.some((part) => NOISE.has(part)));
  const inFolder = new Set(entries.map(({ parts }) => parts.join('/').toLowerCase()));
  const kept = [];
  const leftOut = [];
  for (const { entry, parts } of entries) {
    const why = ((entry.attr >>> 16) & 0xf000) === 0xa000 ? 'a link' : parts.map((part, i) => {
      if (!part) return null;
      const isDir = i < parts.length - 1;
      const folder = parts.slice(0, i);
      const reason = leftOutReason(part, isDir, { parents: folder, beside: (other) => inFolder.has([...folder, other].join('/').toLowerCase()) });
      return reason === 'a folder of secrets' && inFolder.has([...folder, part, 'index.html'].join('/').toLowerCase()) ? null : reason;
    }).find(Boolean) ?? (isSiteFile(entry.entryName) ? null : NOT_A_SITE_FILE);
    if (why) leftOut.push({ path: entry.entryName, why });
    else kept.push(entry);
  }
  if (kept.length > limits.zipFiles) throw tooLarge(shown(name), `${limits.zipFiles} files`);
  if (kept.reduce((sum, entry) => sum + entry.header.size, 0) > limits.zipUnpacked) throw tooLarge(shown(name), `${mb(limits.zipUnpacked)} unpacked`);
  let remaining = limits.zipUnpacked;
  const files = kept.map((entry) => {
    let data;
    try {
      data = readZipEntry(entry, remaining, `${name} unpacks to more than ${mb(limits.zipUnpacked)}`);
    } catch (err) {
      throw new Refusal('unsupported_file', safeLine(err.message));
    }
    remaining -= data.length;
    refuseArchive(data, entry.entryName);
    refuseSecretInside(data, entry.entryName);
    return { name: entry.entryName, data };
  });
  return { files, leftOut };
}

function site({ files, leftOut }, limits, name) {
  // One folder around everything is taken off by the server.
  const tops = new Set(files.map((file) => file.name.split('/')[0]));
  const top = tops.size === 1 && files.every((file) => file.name.includes('/')) ? `${[...tops][0]}/` : '';
  if (!files.some((file) => file.name === `${top}index.html`)) {
    const dropped = leftOut.find((item) => item.path.endsWith('index.html'));
    throw new Refusal('unsupported_file', `${shown(name)} is published as a website and needs index.html at its top.`
      + (dropped ? ` ${shown(dropped.path)} was left out, because it is ${dropped.why}.` : ''));
  }
  const zip = new AdmZip();
  for (const file of files) zip.addFile(file.name, file.data);
  const bytes = zip.toBuffer();
  if (bytes.length > limits.zip) throw tooLarge('The website, packed,', mb(limits.zip));
  return { kind: 'site', bytes, files: files.length, leftOut, warnings: [] };
}

// A build is sent as it is, so it is only looked at: what in it looks like a secret is said.
function app(bytes, type, name) {
  const isZip = bytes.length >= 4 && bytes.readUInt32LE(0) === 0x04034b50;
  // Counted first: the check below parses every entry.
  const entries = isZip ? zipEntries(bytes, MAX_BUILD_ENTRIES, name) : [];
  // Refused here if it is not a build, so that a file under another name does not leave the computer.
  try { inspectAppBuild(bytes, { expect: type }); } catch (err) { throw new Refusal('unsupported_file', `${shown(name)}: ${safeLine(err.message)}`); }
  const secrets = entries.map((entry) => entry.entryName).filter((file) => isEnvOrKeyName(path.posix.basename(file)));
  const warnings = [];
  if (secrets.length) {
    warnings.push(`This build holds files that look like secrets or keys, and anyone who downloads it can read them: ${secrets.slice(0, 10).map(shown).join(', ')}`
      + (secrets.length > 10 ? ` and ${secrets.length - 10} more.` : '.'));
  }
  if (['dmg', 'pkg', 'deb'].includes(type)) warnings.push(`Nothing inside a .${type} file was checked.`);
  return { kind: 'app', type, bytes, name, leftOut: [], warnings };
}

// What goes to the server for this path: a page or document, a website or an app build.
export async function prepare({ real, stat }, limits, { closed = [], signal } = {}) {
  const name = path.basename(real);
  if (stat.isDirectory()) return { ...site(await folderFiles(real, { limits, closed, signal }), limits, name), name };
  const ext = path.extname(real).toLowerCase();
  if (ext === '.zip') return { ...site(zipFiles(await readAt(real, limits.zip, name), limits, name), limits, name), name };
  const type = EXT_TYPES[ext];
  if (!type) {
    throw new Refusal('unsupported_file', `${shown(name)} cannot be published. Give an HTML, JSX, TSX, Markdown, BPMN or PDF file, a PNG, JPEG, WebP or GIF, `
      + 'a folder with index.html, a ZIP of a website or an app build.');
  }
  if (isAppType(type)) return app(await readAt(real, limits.app, name), type, name);
  const bytes = await readAt(real, isBinary(type) ? limits[type] : limits.text, name);
  // The server would refuse it too, but then it has left this computer.
  if (type === 'image' ? !imageKind(bytes) : type === 'pdf' && bytes.toString('latin1', 0, 5) !== '%PDF-') {
    throw new Refusal('unsupported_file', `${shown(name)} is not a ${type === 'image' ? 'PNG, JPEG, WebP or GIF picture' : 'PDF'}, whatever its name says. Nothing was published.`);
  }
  refuseArchive(bytes, name);
  refuseSecretInside(bytes, name);
  return { kind: 'page', type, bytes, name, leftOut: [], warnings: [] };
}
