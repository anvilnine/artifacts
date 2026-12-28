// Local-filesystem backend (default). Stores each artifact as plain files under
// `${DATA_DIR}/artifacts/<slug>/...`, exactly as the server always has — so an existing
// `/data` volume keeps working with zero migration.

import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { close, constants, fstat, open, read } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

import { checkRecord, readRecords, RecordChanged } from './read-many.js';
import { assertSafeKey, UnsafeKeyError } from './index.js';

const [openFd, fstatFd, readFd, closeFd] = [open, fstat, read, close].map((call) => promisify(call));

function isMissing(err) {
  return err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');
}

// The mode fs.writeFile would have created a new file with. Read once at load: the no-argument
// process.umask() is implemented as umask(0) followed by umask(old), so calling it per write
// leaves a window where the mask is 0 and any directory another request creates in that window
// comes out world-writable. Publishing hard enough produced 0777 artifact directories, and
// meta.json lives in one of those.
const DEFAULT_FILE_MODE = 0o666 & ~process.umask();

// The scratch file put() renames into place: a dot, the target's name, a uuid, `.tmp`.
// Matched rather than guessed at, so a published file that happens to end in `.tmp` is never
// mistaken for one. A killed process leaves one behind holding the whole record it was writing,
// which for meta.json includes the view-password hash, so sweepScratch clears them (git: removed
// before the first write; local: moved to TRASH_DIR once they are over an hour old)
// and copySlug and the git backend refuse to carry them anywhere.
const SCRATCH_RE = /^\..+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;

export function isScratchFile(name) {
  return SCRATCH_RE.test(name);
}

// The local backend's sweep moves old scratch files into this folder of the storage root instead
// of removing them, and clears their bytes after 7 days. No slug can take this name (a slug
// starts with a letter or a digit), and listings, counts, copies and git skip it.
export const TRASH_DIR = '.scratch-trash';
const TRASH_KEEP_MS = 7 * 86_400_000;
const MOVE_MARKER = '.move.json';
// The slug rule from server.js. The sweep and the purge both use it, so they agree.
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
// Milliseconds since 1970 and the lowercase version 4 UUID from randomUUID().
const TRASH_ENTRY_RE = /^[1-9]\d{12}-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// A self-hosted local store can accept writes while the sweep runs.
// The sweep never removes a name in this set: the scratch files this process is writing now.
// The names hold a random uuid, so they stay unique across stores, symlinked roots and renames.
const writing = new Set();

// Beyond that, the background sweep removes only scratch files whose mtime and ctime both
// predate this process's start by an hour. Creating a file sets its ctime, which no copy or
// touch can move back. The set cannot see another process writing to this folder (an
// overlapping restart), so the hour covers clock problems: a disk or a nested mount whose clock
// runs behind, a clock stepped back, a resumed VM. The cost is that a crash leftover from the
// last hour waits for a later start. Listings, copies and git skip it meanwhile.
const SWEEP_MARGIN_MS = 3_600_000;

// File times come from the disk's clock, which on a network disk can run behind this host's.
// A probe file reads that clock, and the earlier of the two starts wins. If the probe cannot be
// written (a full or read-only disk), the sweep goes on with this host's clock.
async function sweepCutoff(root) {
  let start = performance.timeOrigin;
  const probe = path.join(root, `.sweep.${randomUUID()}.tmp`);
  let file;
  try {
    file = await fs.open(probe, 'wx', 0o600);
    start = Math.min(start, (await file.stat()).ctimeMs);
  } catch (err) {
    console.warn(`storage: could not read the disk's clock (${err.code || err.message}); sweeping by this host's clock.`);
  } finally {
    if (file) {
      await file.close().catch(() => {});
      await fs.rm(probe, { force: true }).catch(() => {});
    }
  }
  return start - SWEEP_MARGIN_MS;
}

// Scan the root, each slug and its pin directory for interrupted writes. Avoid a full
// recursive walk: that would read every file of every zip site before the port opens, and it
// would follow a symlinked directory out of the storage root. Dirent.isDirectory() is false for
// a symlink, so this descends into real directories only.
async function sweepScratch(root, { background = false } = {}) {
  let swept = 0;
  let kept = 0;
  let trash;
  if (background) await purgeTrash(root);
  const beforeNs = background ? (await sweepCutoff(root)) * 1e6 : Infinity;
  const clear = async (dir, entries) => {
    for (const entry of entries) {
      if (!entry.isFile() || !isScratchFile(entry.name)) continue;
      if (background && (writing.has(entry.name) || entry.name.includes('\\'))) continue;
      const file = path.join(dir, entry.name);
      if (!background) {
        // Checked right before the removal, after the last await.
        if (writing.has(entry.name)) continue;
        await fs.rm(file, { force: true }).catch(() => {});
        swept++;
        continue;
      }
      const st = await fs.lstat(file, { bigint: true }).catch(() => null);
      if (!st?.isFile() || st.ino <= 0n || st.nlink !== 1n) continue;
      if (st.mtimeNs >= beforeNs || st.ctimeNs >= beforeNs) continue;
      // Made on the first file to move, so a store with nothing to move gets no trash folder.
      trash ??= trashFolder(root);
      if ((await trash) && (await moveToTrash(root, file, entry.name, st))) swept++;
      else kept++;
    }
  };
  let top;
  try {
    top = await fs.readdir(root, { withFileTypes: true });
  } catch (err) {
    if (isMissing(err)) return;
    throw err;
  }
  await clear(root, top);
  // Several folders at a time: the git backend's start waits for this. The background sweep
  // visits slug folders only, because the purge removes only what lies under a slug name.
  // Scratch files in any other folder stay where they are.
  const folders = top
    .filter((entry) => entry.isDirectory() && entry.name !== TRASH_DIR && (!background || SLUG_RE.test(entry.name)))
    .map((entry) => path.join(root, entry.name))
    .values();
  await Promise.all(Array.from({ length: 16 }, async () => {
    for (const dir of folders) {
      const inner = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      await clear(dir, inner);
      if (!inner.some((entry) => entry.name === 'versions' && entry.isDirectory())) continue;
      const history = path.join(dir, 'versions');
      const versions = await fs.readdir(history, { withFileTypes: true }).catch(() => []);
      if (!versions.some((entry) => entry.name === 'pins' && entry.isDirectory())) continue;
      const pins = path.join(history, 'pins');
      await clear(pins, await fs.readdir(pins, { withFileTypes: true }).catch(() => []));
    }
  }));
  if (swept && background) {
    console.log(`storage: moved ${swept} interrupted write(s) to ${path.join(root, TRASH_DIR)}. `
      + 'Copy files out to recover them. A startup scan clears verified bytes after 7 days. '
      + 'Allow disk space until then. A paused PUT that lost its file will fail.');
  } else if (swept) {
    console.log(`storage: cleared ${swept} half-written file(s) left behind by a previous run.`);
  }
  if (kept) console.warn(`storage: could not move ${kept} half-written file(s) to ${TRASH_DIR}. They stay where they are.`);
}

// App writes replace the inode. The timestamps also catch changes made in place.
function fingerprint(st) {
  return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
}

// A same-size edit can fit in one tick of the disk clock. Hash in chunks and reject
// files that changed while we read them. Never clear bytes shared by another hard link.
async function scratchDigest(handle, stamp) {
  const hash = createHash('sha256');
  for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
  const after = await handle.stat({ bigint: true });
  if (after.nlink !== 1n || fingerprint(after) !== stamp) return null;
  return hash.digest('hex');
}

// Hold the original open across the rename. A replacement at the source must never get
// its own expiry record. A crash or an uncertain move leaves recoverable bytes alone.
async function moveToTrash(root, file, name, st) {
  const entry = `${Date.now()}-${randomUUID()}`;
  const dir = path.join(root, TRASH_DIR, entry);
  const relative = path.relative(root, file);
  const target = path.join(dir, relative);
  let handle;
  let renamed = false;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    if (fingerprint(await handle.stat({ bigint: true })) !== fingerprint(st)) return false;
    await fs.mkdir(dir, { mode: 0o700 });
    await fs.mkdir(path.dirname(target), { recursive: true });
    if (writing.has(name)) return false;
    await fs.rename(file, target);
    renamed = true;
    const time = Date.now();
    const moved = await fs.lstat(target, { bigint: true });
    if (!moved.isFile() || moved.dev !== st.dev || moved.ino !== st.ino || moved.nlink !== 1n
      || moved.size !== st.size || moved.mtimeNs !== st.mtimeNs) return true;
    const stamp = fingerprint(moved);
    const digest = await scratchDigest(handle, stamp);
    if (!digest) return true;
    const record = JSON.stringify({ entry, time, file: relative, stamp, digest });
    await fs.writeFile(path.join(dir, MOVE_MARKER), record, { flag: 'wx', mode: 0o600 });
  } catch (err) {
    if (!renamed) return false;
    console.warn(`storage: keeping an unconfirmed move in ${dir} (${err.code || err.message}).`);
  } finally {
    await handle?.close();
  }
  return true;
}

// Make TRASH_DIR if it is missing. True only if it is a real folder: a link in its place could
// lead out of the storage root, so nothing is moved into it or removed from it.
async function trashFolder(root) {
  const trash = path.join(root, TRASH_DIR);
  await fs.mkdir(trash).catch(() => {});
  return (await fs.lstat(trash).catch(() => null))?.isDirectory() ?? false;
}

// A rename keeps the old mtime. Use the recorded move time, once per start, even if the
// server runs for weeks. A folder name alone never gives us permission to delete anything.
async function purgeTrash(root) {
  const trash = path.join(root, TRASH_DIR);
  if (!(await fs.lstat(trash).catch(() => null))?.isDirectory()) return;
  const entries = await fs.readdir(trash, { withFileTypes: true }).catch(() => []);
  const now = Date.now();
  for (const entry of entries) {
    if (!entry.isDirectory() || !TRASH_ENTRY_RE.test(entry.name)) continue;
    const dir = path.join(trash, entry.name);
    const marker = path.join(dir, MOVE_MARKER);
    try {
      if (await fs.realpath(dir) !== dir) continue;
      const info = await fs.lstat(marker);
      if (!info.isFile() || info.size > 4096) continue;
      const record = await fs.readFile(marker, {
        encoding: 'utf8', flag: constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
      });
      const { time, file, stamp, digest } = JSON.parse(record);
      if (record !== JSON.stringify({ entry: entry.name, time, file, stamp, digest })) continue;
      if (!Number.isSafeInteger(time) || time < Number(entry.name.slice(0, 13)) || now - time <= TRASH_KEEP_MS) continue;
      if (typeof file !== 'string' || typeof stamp !== 'string' || typeof digest !== 'string') continue;
      await purgeMove(dir, file, stamp, digest);
    } catch {
      // Keep the folder if the marker or the recorded path cannot be read.
    }
  }
}

// The scan only visits the root, a slug and its versions/pins folder.
async function purgeMove(dir, file, stamp, digest) {
  const folders = file.split(path.sep);
  const name = folders.pop();
  if (!isScratchFile(name) || name.includes('\\')) return;
  if (folders.length && !SLUG_RE.test(folders[0])) return;
  if (folders.length > 1 && (folders.length !== 3 || folders[1] !== 'versions' || folders[2] !== 'pins')) return;
  const target = path.join(dir, file);
  let parent = dir;
  for (const folder of folders) {
    parent = path.join(parent, folder);
    if (!(await fs.lstat(parent)).isDirectory()) return;
  }
  const st = await fs.lstat(target, { bigint: true });
  if (!st.isFile() || !st.size || st.ino <= 0n || st.nlink !== 1n || fingerprint(st) !== stamp) return;
  const handle = await fs.open(target, constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.nlink !== 1n || fingerprint(opened) !== stamp) return;
    if (await scratchDigest(handle, stamp) !== digest) return;
    // A rename can change any path after validation. Only the open handle still
    // identifies the file we checked. Leave the empty file, record and folders.
    await handle.truncate(0);
  } finally {
    await handle.close();
  }
}

export async function create() {
  const dataDir = path.resolve(process.env.DATA_DIR || '/data');
  return createAt(path.join(dataDir, 'artifacts'), { deferSweep: true });
}

// Build a filesystem-backed store rooted at an arbitrary directory. Exported so other
// backends (e.g. git, whose working copy is a local tree) can reuse the hardened read/
// write/serve logic (streaming range reads, symlink refusal, realpath containment) and
// layer their own durability on top. With deferSweep the caller runs sweepScratch() itself.
// Otherwise the store removes every scratch file before the first write.
// `settleMs`: how long a changed record is read again on every ordinary list. See listMetas.
export async function createAt(root, { deferSweep = false, settleMs = 2000 } = {}) {
  await fs.mkdir(root, { recursive: true });
  // Resolve the root through any symlinks once (e.g. /tmp -> /private/tmp) so containment
  // checks compare real paths against a real base.
  const realRoot = await fs.realpath(root);
  if (!deferSweep) await sweepScratch(realRoot);

  // Map a validated key to an absolute path and confirm it stays within `root`. The guard
  // already rejects `..`/absolute/backslash segments; this is belt-and-suspenders against
  // path.join surprises.
  function resolveKey(key) {
    assertSafeKey(key);
    const abs = path.join(root, key);
    if (abs !== root && !abs.startsWith(root + path.sep)) {
      throw new UnsafeKeyError('key escapes storage root');
    }
    return abs;
  }

  // Is a resolved real path still inside the store?
  function contained(real) {
    return real === realRoot || real.startsWith(realRoot + path.sep);
  }

  // Refuse symlinks and confirm the real path is still inside realRoot, so a symlink
  // planted out-of-band can never be followed out of the namespace. Returns the lstat, or
  // null if the target is missing / a symlink / a directory (not a servable object).
  async function statFile(abs) {
    let st;
    try {
      st = await fs.lstat(abs, { bigint: true });
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
    if (!st.isFile()) return null;
    let real;
    try {
      real = await fs.realpath(abs);
    } catch (err) {
      if (isMissing(err)) return null;
      throw err;
    }
    if (!contained(real)) return null;
    return st;
  }

  // Read a file whose lstat said it is a plain file: what statFile checks after that. The stat comes
  // from the open descriptor, as in get, so it always describes the bytes read: { buffer, st } or
  // null. A plain descriptor: a FileHandle and readFile made a list's reads half again as slow.
  async function readInside(abs) {
    let fd;
    try {
      if (!contained(await fs.realpath(abs))) return null;
      fd = await openFd(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const st = await fstatFd(fd, { bigint: true });
      if (!st.isFile()) return null;
      // One byte more than the stat says, so a file that grew meanwhile reads as changed. Its own
      // memory, not a slice of Node's shared 8 KB pool: the reader keeps it, and a slice keeps the
      // whole block. A read may return less than asked, so read on to the end of the file.
      const buffer = Buffer.allocUnsafeSlow(Number(st.size) + 1);
      let length = 0;
      for (;;) {
        const { bytesRead } = await readFd(fd, buffer, length, buffer.length - length, length);
        length += bytesRead;
        if (bytesRead === 0 || length === buffer.length) break;
      }
      return { buffer: buffer.subarray(0, length), st };
    } catch (err) {
      if (isMissing(err) || err.code === 'ELOOP') return null;
      throw err;
    } finally {
      if (fd !== undefined) await closeFd(fd).catch(() => {});
    }
  }

  // The write side of the same guard. Reads refuse a symlink and re-check the real path, but
  // put and delete only compared against `root`, which a symlinked slug directory walks
  // straight past: a delete removed the file outside the store and a put wrote a new one out
  // there. The object may not exist yet, so this follows the deepest part of the path that
  // does, which for a new file is the directory it lands in.
  async function assertInsideRoot(key, abs) {
    let st = null;
    try {
      st = await fs.lstat(abs);
    } catch (err) {
      if (!isMissing(err)) throw err;
    }
    // A link at the target itself: a write through it lands on whatever it points at, and a
    // delete through it takes that file rather than the link.
    if (st && st.isSymbolicLink()) {
      throw new UnsafeKeyError(`"${key}" resolves outside storage root`, key);
    }
    let probe = st ? abs : path.dirname(abs);
    while (probe !== root) {
      let real;
      try {
        real = await fs.realpath(probe);
      } catch (err) {
        if (!isMissing(err)) throw err;
        // Nothing there yet, so put() will create it. Ask its parent instead.
        probe = path.dirname(probe);
        continue;
      }
      if (!contained(real)) throw new UnsafeKeyError(`"${key}" resolves outside storage root`, key);
      return;
    }
  }

  return {
    kind: 'local',
    streams: true,
    ...(deferSweep && { sweepScratch: () => sweepScratch(realRoot, { background: true }) }),

    async getBuffer(key, { signal } = {}) {
      const abs = resolveKey(key);
      if (!(await statFile(abs))) return null;
      try {
        return await fs.readFile(abs, { signal });
      } catch (err) {
        if (isMissing(err)) return null;
        throw err;
      }
    },

    async head(key) {
      const st = await statFile(resolveKey(key));
      // mtime is what the sweep's age floor reads (lib/artifact-files.js). The stat is already
      // done here, so it costs nothing.
      return st ? {
        size: Number(st.size), mtime: Number(st.mtimeNs) / 1e6, fingerprint: fingerprint(st),
        ...(!(st.mode & 0o444n) && { unreadable: true }),
      } : null;
    },

    async get(key, { range, ifMatch } = {}) {
      const abs = resolveKey(key);
      if (!(await statFile(abs))) return null;
      let file;
      try {
        // Stat the open handle so the validator and the stream refer to the same inode.
        file = await fs.open(abs, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const st = await file.stat({ bigint: true });
        if (!st.isFile()) return null;
        const tag = fingerprint(st);
        if (ifMatch !== undefined && ifMatch !== tag) return { changed: true };
        const stream = file.createReadStream(range);
        file = null; // the stream closes its handle
        return { stream, size: Number(st.size), fingerprint: tag };
      } catch (err) {
        if (isMissing(err) || err.code === 'ELOOP') return null;
        throw err;
      } finally {
        await file?.close();
      }
    },

    // Write the bytes to a scratch file beside the target, then rename it into place.
    // Rename within one filesystem swaps the whole object at once, so a reader gets either
    // all of the old bytes or all of the new ones. A bare writeFile let two writers to one
    // key interleave: the shorter write landed inside the longer one, meta.json stopped
    // parsing, and the artifact dropped out of the list and answered 404 on its own DELETE.
    // The random name keeps two writers off each other's scratch file and off any name a
    // caller could ask for. s3 and the SQL stores need none of this: one PUT and one upsert
    // are already whole-object writes.
    async put(key, data) {
      const abs = resolveKey(key);
      await assertInsideRoot(key, abs);
      const dir = path.dirname(abs);
      await fs.mkdir(dir, { recursive: true });
      const name = `.${path.basename(abs)}.${randomUUID()}.tmp`;
      const tmp = path.join(dir, name);
      writing.add(name);
      try {
        // 'wx' refuses an existing path, so the write can never follow something planted at the
        // scratch name. 0600 while it is in flight, because it holds the whole record.
        await fs.writeFile(tmp, data, { flag: 'wx', mode: 0o600 });
        // A rename brings a new inode, so it also brings a new mode. writeFile truncated the
        // object in place and kept whatever the file already had, which is what made the
        // `chmod 600 auth.json` in docs/deploy.md stick. Carry the old mode over, and fall back
        // to what writeFile would have created the file with.
        let current = null;
        try {
          current = await fs.stat(abs);
        } catch (err) {
          // Only "there is nothing there yet" means use the default. Anything else (a permission
          // problem on the directory) would quietly hand a hardened file back at 0644.
          if (!isMissing(err)) throw err;
        }
        await fs.chmod(tmp, current ? current.mode & 0o7777 : DEFAULT_FILE_MODE);
        await fs.rename(tmp, abs);
      } catch (err) {
        await fs.rm(tmp, { force: true }).catch(() => {});
        throw err;
      } finally {
        writing.delete(name);
      }
    },

    async listMetas({ strict = false, previous, final, unreadable, signal } = {}) {
      let entries;
      try {
        entries = await fs.readdir(root, { withFileTypes: true });
      } catch (err) {
        if (!strict && isMissing(err)) return [];
        throw err;
      }
      const slugs = entries.filter((e) => e.isDirectory() && e.name !== TRASH_DIR).map((e) => e.name);
      return readRecords(slugs, async slug => {
        const key = `${slug}/meta.json`;
        if (!previous) {
          const buffer = await this.getBuffer(key, { signal });
          return buffer && { slug, buffer };
        }
        // A folder without a record is an unfinished upload. Once we see the record,
        // losing it before we can read it makes this count uncertain.
        let st;
        try {
          st = await fs.lstat(resolveKey(key), { bigint: true });
        } catch (err) {
          if (!isMissing(err)) throw err;
          // A rename can move a record out from under a directory listing.
          if (strict && !(await fs.lstat(resolveKey(slug)).catch(() => null))) {
            if (!final) throw new RecordChanged(slug);
            return previous.get(slug);
          }
          return null;
        }
        // A folder or a link in its place holds no record. It counts as a damaged file.
        if (!st.isFile()) return { slug, buffer: Buffer.alloc(0), stamp: fingerprint(st), sizes: new Map() };
        const stamp = fingerprint(st);
        const known = previous.get(slug);
        if (known?.stamp === stamp) {
          // A failed replacement can leave a changed source under the old record.
          if (strict) {
            for (const [name, size] of known.sizes) {
              const file = await fs.lstat(resolveKey(name)).catch(() => null);
              if (!file?.isFile() || !(file.mode & 0o444) || file.size !== size) return { ...known, sizes: new Map() };
            }
          }
          return known;
        }
        // The lstat above already refused a link or a folder, so only the real path is left to
        // check. A second lstat here made a first list half again as slow at 50,000 files.
        // The fingerprint kept is the one of the file read, not of what the path showed before:
        // a folder swapped in between would otherwise pin other bytes under this one.
        // A record gone by then is a change under way: checkRecord marks it so.
        const read = await readInside(resolveKey(key));
        if (!read) return checkRecord({ slug, buffer: null, sizes: new Map() }, Number(st.size));
        // Some file systems keep time in steps of milliseconds or a whole second, so an edit in
        // place of the same size, soon after this read, could keep this fingerprint. An ordinary
        // list reads a record changed that recently again next time. A count keeps its own rule.
        const settled = strict || Date.now() - Number(read.st.ctimeNs / 1_000_000n) >= settleMs;
        return checkRecord({ slug, buffer: read.buffer, stamp: settled ? fingerprint(read.st) : undefined, sizes: new Map() }, Number(read.st.size));
      }, strict, undefined, unreadable, signal);
    },

    async listKeys(folder, { strict = false, signal } = {}) {
      const keys = [];
      async function walk(key) {
        signal?.throwIfAborted();
        let entries;
        try {
          entries = await fs.readdir(resolveKey(key), { withFileTypes: true });
        } catch (err) {
          if (!strict && isMissing(err)) return;
          throw err;
        }
        for (const entry of entries) {
          const child = `${key}/${entry.name}`;
          // isDirectory and isFile are false for a symlink, so nothing outside the store is named.
          if (entry.isDirectory()) await walk(child);
          else if (entry.isFile() && !isScratchFile(entry.name)) keys.push(child);
        }
      }
      await walk(folder);
      return keys;
    },

    async move(oldSlug, newSlug) {
      await fs.rename(resolveKey(oldSlug), resolveKey(newSlug));
    },

    // Copy a whole namespace's content objects to a new slug. Skips the top-level
    // meta.json so the caller can write the copy's meta LAST (the commit marker) — a crash
    // mid-copy then leaves the destination invisible (no meta), never half-served.
    async copySlug(srcSlug, dstSlug) {
      const absSrc = resolveKey(srcSlug);
      const absDst = resolveKey(dstSlug);
      const skipMeta = path.join(absSrc, 'meta.json');
      const history = path.join(absSrc, 'versions');
      // Scratch files are skipped for the same reason meta.json is: one carries the source's
      // whole record, view-password hash included, and a copy is never allowed to inherit it.
      await fs.cp(absSrc, absDst, {
        recursive: true,
        filter: (source) => source !== skipMeta && source !== history && !isScratchFile(path.basename(source)),
      });
    },

    // Remove one object. `force` so a key that is already gone is not an error: a conversion
    // asks for the old type's files without checking, and an artifact published before that
    // type owned one of them has nothing there to drop.
    async delete(key) {
      const abs = resolveKey(key);
      await assertInsideRoot(key, abs);
      await fs.rm(abs, { force: true });
    },

    async deleteSlug(slug) {
      // meta.json first so a crash mid-delete leaves an invisible (404) namespace, never a
      // live artifact with missing files.
      // A retired ZIP directory has no commit marker. Its own meta.json can be a directory.
      if (!slug.includes('/')) await fs.rm(resolveKey(`${slug}/meta.json`), { force: true });
      // Below a slug, a linked folder could lead out of the store. Deleting a link itself is safe.
      else await assertInsideRoot(slug, resolveKey(slug));
      await fs.rm(resolveKey(slug), { recursive: true, force: true });
    },
  };
}
