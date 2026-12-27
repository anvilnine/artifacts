// Local-filesystem backend (default). Stores each artifact as plain files under
// `${DATA_DIR}/artifacts/<slug>/...`, exactly as the server always has — so an existing
// `/data` volume keeps working with zero migration.

import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { constants, unlinkSync } from 'node:fs';
import path from 'node:path';

import { checkRecord, readRecords, RecordChanged } from './read-many.js';
import { assertSafeKey, UnsafeKeyError } from './index.js';

function isMissing(err) {
  return err && (err.code === 'ENOENT' || err.code === 'ENOTDIR');
}

// The mode fs.writeFile would have created a new file with. Read once at load: the no-argument
// process.umask() is implemented as umask(0) followed by umask(old), so calling it per write
// leaves a window where the mask is 0 and any directory another request creates in that window
// comes out world-writable. Publishing hard enough produced 0777 artifact directories, and
// meta.json lives in one of those.
const DEFAULT_FILE_MODE = 0o666 & ~process.umask();

// Leave the UUID last so older servers also exclude scratch files from copies,
// listings and git commits. A scratch file can contain a whole password record.
const SCRATCH_RE = /^\..+\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.tmp$/;
const OWNER = /^\.put\.([1-9]\d*)\.(host|unknown|\d+)\./;
// Unique names work across stores, symlinked roots and a slug renamed during a write.
const inFlight = new Set();

export function isScratchFile(name) {
  return SCRATCH_RE.test(name);
}

const LEASE = /^\.writer\.([1-9]\d*)\.(host|unknown|\d+)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.lease$/;
const MINUTE = 60_000;

// Register before the first local put, so a read-only store can still start.
// Keep renewing while a write is stalled, even after the request times out.
function writerLease(file) {
  let timer, pending, refreshed;
  async function renew() {
    const now = new Date();
    try {
      await fs.lutimes(file, now, now);
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      await fs.writeFile(file, '', { flag: 'wx', mode: 0o600 });
    }
    refreshed = now.getTime();
  }

  function refresh() {
    return pending ??= renew().finally(() => { pending = undefined; });
  }

  return () => {
    if (!timer) {
      timer = setInterval(() => {
        refresh().catch(err => console.error('storage: could not renew writer lease', err));
      }, MINUTE).unref();
      process.once('exit', () => {
        clearInterval(timer);
        try { unlinkSync(file); } catch { /* The next start can clear it. */ }
      });
    }
    // After a suspension or failed renewal, register again before writing.
    if (!refreshed || Math.abs(Date.now() - refreshed) >= MINUTE) return refresh();
  };
}

function running(pid, namespace, localNamespace) {
  if (namespace === 'unknown' || namespace !== localNamespace || pid === process.pid) return false;
  try {
    process.kill(pid, 0); // Check for a writer without sending it a signal.
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

// Never infer that a write has stopped from the age of its scratch file.
// A container may hide the PID, but the writer renews its lease on the shared disk.
async function otherWriter(lease, namespace) {
  const root = path.dirname(lease);
  const ownLease = path.basename(lease);
  const entries = await fs.readdir(root);
  let active = false;
  for (const name of entries) {
    const owner = LEASE.exec(name);
    if (!owner || name === ownLease) continue;
    const file = path.join(root, name);
    try {
      const st = await fs.lstat(file);
      if (!st.isFile() || !(st.mode & 0o444) || Date.now() - st.mtimeMs < 10 * MINUTE
          || running(Number(owner[1]), owner[2], namespace)) {
        active = true;
      } else {
        await fs.unlink(file);
      }
    } catch (err) {
      if (!isMissing(err)) active = true;
    }
  }
  return active;
}

// Visit only the root, slug folders and pin folders. Dirent skips symlinks and
// avoids walking the contents of zip sites.
async function sweepScratch(root, localNamespace, ownLease) {
  const candidates = [];
  const collect = (dir, entries) => {
    for (const entry of entries) {
      if (!entry.isFile() || !isScratchFile(entry.name) || inFlight.has(entry.name)) continue;
      const owner = OWNER.exec(entry.name);
      if (ownLease && owner && running(Number(owner[1]), owner[2], localNamespace)) continue;
      candidates.push(path.join(dir, entry.name));
    }
  };
  let top;
  try {
    top = await fs.readdir(root, { withFileTypes: true });
  } catch (err) {
    if (isMissing(err)) return;
    throw err;
  }
  collect(root, top);
  const folders = top.filter((entry) => entry.isDirectory()).map((entry) => path.join(root, entry.name)).values();
  // Leave room in the filesystem thread pool for requests during the scan.
  await Promise.all(Array.from({ length: ownLease ? 2 : 16 }, async () => {
    for (const dir of folders) {
      const inner = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
      collect(dir, inner);
      if (!inner.some((entry) => entry.name === 'versions' && entry.isDirectory())) continue;
      const history = path.join(dir, 'versions');
      const versions = await fs.readdir(history, { withFileTypes: true }).catch(() => []);
      if (!versions.some((entry) => entry.name === 'pins' && entry.isDirectory())) continue;
      const pins = path.join(history, 'pins');
      collect(pins, await fs.readdir(pins, { withFileTypes: true }).catch(() => []));
    }
  }));
  // Check leases AFTER collecting names. A writer that started during the walk
  // registered before it created its file. A later write gets a different UUID.
  if (ownLease && await otherWriter(ownLease, localNamespace)) return;
  let swept = 0;
  for (const file of candidates) {
    // Older versions wrote no lease. Leave recent files alone on upgrade.
    if (ownLease && !OWNER.test(path.basename(file))) {
      const st = await fs.lstat(file).catch(() => null);
      if (!st?.isFile() || Math.max(st.ctimeMs, st.mtimeMs) >= performance.timeOrigin - 2000) continue;
    }
    const real = await fs.realpath(file).catch(() => null);
    if (real !== file) continue;
    try {
      await fs.unlink(file);
      swept++;
    } catch (err) {
      if (!isMissing(err)) console.error('storage: could not remove scratch file', err);
    }
  }
  if (swept) {
    console.log(`storage: cleared ${swept} half-written file(s) left behind by a previous run.`);
  }
}

export async function create() {
  const dataDir = path.resolve(process.env.DATA_DIR || '/data');
  return createAt(path.join(dataDir, 'artifacts'), { deferSweep: true, leaseDir: dataDir });
}

// Build a filesystem-backed store rooted at an arbitrary directory. Exported so other
// backends (e.g. git, whose working copy is a local tree) can reuse the hardened read/
// write/serve logic — streaming range reads, symlink refusal, realpath containment — and
// layer their own durability on top.
export async function createAt(root, { deferSweep = false, leaseDir = root } = {}) {
  await fs.mkdir(root, { recursive: true });
  // Resolve the root through any symlinks once (e.g. /tmp -> /private/tmp) so containment
  // checks compare real paths against a real base.
  const realRoot = await fs.realpath(root);
  // Containers sharing a volume can have different views of the same PID.
  const namespace = process.platform === 'linux'
    ? await fs.stat('/proc/self/ns/pid').then(st => String(st.ino), () => 'unknown')
    : 'host';
  // The single-writer git checkout still cleans up before it accepts any writes.
  const lease = deferSweep && path.join(leaseDir, `.writer.${process.pid}.${namespace}.${randomUUID()}.lease`);
  const register = lease && writerLease(lease);
  const sweep = () => sweepScratch(realRoot, namespace, lease);
  if (!deferSweep) await sweep();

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

  // App writes replace the inode. The timestamps also catch changes made in place.
  function fingerprint(st) {
    return `${st.dev}:${st.ino}:${st.size}:${st.mtimeNs}:${st.ctimeNs}`;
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
    ...(deferSweep && { sweepScratch: sweep }),
    streams: true,

    async getBuffer(key) {
      const abs = resolveKey(key);
      if (!(await statFile(abs))) return null;
      try {
        return await fs.readFile(abs);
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
      if (register) await register();
      const name = `.put.${process.pid}.${namespace}.${randomUUID()}.tmp`;
      const tmp = path.join(dir, name);
      inFlight.add(name);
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
        inFlight.delete(name);
      }
    },

    async listMetas({ strict = false, previous, final, unreadable } = {}) {
      let entries;
      try {
        entries = await fs.readdir(root, { withFileTypes: true });
      } catch (err) {
        if (!strict && isMissing(err)) return [];
        throw err;
      }
      const slugs = entries.filter((e) => e.isDirectory()).map((e) => e.name);
      return readRecords(slugs, async slug => {
        const key = `${slug}/meta.json`;
        if (!previous) {
          const buffer = await this.getBuffer(key);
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
        const buffer = await this.getBuffer(key);
        return checkRecord({ slug, buffer, stamp, sizes: new Map() }, Number(st.size));
      }, strict, undefined, unreadable);
    },

    async listKeys(folder, { strict = false } = {}) {
      const keys = [];
      async function walk(key) {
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
