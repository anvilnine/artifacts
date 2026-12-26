// Saved connections of the `artifacts connect` command: one owner-only file per connection, which
// is the only place its key is ever written. Anything odd about the folder or a file (a link,
// another owner, readable by others) stops the command instead of being repaired quietly.
import { constants, readFileSync, renameSync } from 'node:fs';
import fs from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

const MAX_BYTES = 64 * 1024;
const ID = /^[0-9a-f]{18}$/;
const LEFTOVER = /^[0-9a-f]{18}\.json\.[0-9a-f]{12}\.tmp$/;
export const KEY_FORMAT = /^ah_[0-9a-f]{48}$/;
// The only answers that say a key is dead. A 401 with any other code, or none, came from a proxy.
export const KEY_IS_DEAD = ['key_invalid', 'key_ended'];
const LOCAL_HOSTS = ['localhost', '127.0.0.1', '[::1]'];

// An error whose message is written for the person at the terminal.
export class PlainError extends Error {}

// The typed address decides who gets the published files, so only a plain origin passes. For an
// IP address, what was typed must be what the URL parser reads: 127.1 and 0x7f.0.0.1 both reach
// localhost while looking like something else. A name with accents is typed in its xn-- form.
export function parseAddress(text) {
  const say = (why) => { throw new PlainError(`${why} Use only the address of your server, like https://desk.example.org`); };
  if (typeof text !== 'string' || !text) say('No server address given.');
  if (!/^https?:\/\//i.test(text)) say('The address must start with https://.');
  const parts = /^https?:\/\/(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::[1-9]\d{0,4})?\/?$/i.exec(text);
  let url;
  try { url = new URL(text); } catch { /* reported below */ }
  if (!parts || !url || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    say('That is not a plain server address.');
  }
  const host = parts[1].toLowerCase();
  const isIp = url.hostname.startsWith('[') || /^\d+(\.\d+){3}$/.test(url.hostname);
  if ((isIp && host !== url.hostname) || url.hostname.endsWith('.') || url.hostname.includes('..')) {
    say('That is not a plain server address.');
  }
  if (url.protocol === 'http:' && !LOCAL_HOSTS.includes(url.hostname)) {
    say('Plain http works only for localhost.');
  }
  return url.origin;
}

// An address as a person types it. Without a scheme, this computer's own names get http://.
export function typedAddress(text) {
  if (typeof text === 'string' && !text.includes('://')) {
    if (/^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\/?$/i.test(text)) return parseAddress(`http://${text}`);
    if (/^([\w.-]+|\[[0-9a-f:.]+\])(:\d+)?\/?$/i.test(text)) throw new PlainError('Add https:// in front.');
  }
  return parseAddress(text);
}

export function profilesDir({ platform, env, home }) {
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'Dropkiln');
  const config = env.XDG_CONFIG_HOME && path.isAbsolute(env.XDG_CONFIG_HOME) ? env.XDG_CONFIG_HOME : path.join(home, '.config');
  return path.join(config, 'dropkiln');
}

const mine = (stat) => stat.uid === process.getuid();
const hidden = (stat) => (stat.mode & 0o077) === 0;
const missing = (err) => { if (err.code === 'ENOENT') return null; throw err; };

// Writes next to the target and renames over it, so a crash leaves the old file or the new one.
// With `expected`, it gives up when the target holds anything else. That check and the rename have
// nothing in between, so only a save in that instant could be lost. No file system offers less.
export async function replaceFile(file, contents, mode, expected) {
  const temp = `${file}.${randomBytes(6).toString('hex')}.tmp`;
  const handle = await fs.open(temp, 'wx', mode);
  try {
    await handle.chmod(mode);
    await handle.writeFile(contents);
    await handle.sync();
    await handle.close();
    if (expected !== undefined && readFileSync(file, 'utf8') !== expected) throw new Error('the file changed meanwhile');
    renameSync(temp, file);
  } catch (err) {
    await handle.close().catch(() => {});
    await fs.rm(temp, { force: true });
    throw err;
  }
}

export function openProfiles(dir) {
  const fileOf = (id) => {
    if (!ID.test(id)) throw new PlainError('That is not a saved connection.');
    return path.join(dir, `${id}.json`);
  };

  // false when there is no folder yet.
  async function checkDir() {
    const stat = await fs.lstat(dir).catch(missing);
    if (!stat) return false;
    if (!stat.isDirectory() || !mine(stat) || !hidden(stat)) {
      throw new PlainError(`${dir} must be a real folder that only you can open. Check it, then run: chmod 700 "${dir}"`);
    }
    return true;
  }

  // The text of a file here, or null when there is none.
  async function readSafely(file) {
    if (!(await checkDir())) return null;
    const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW).catch((err) => {
      if (err.code === 'ELOOP') throw new PlainError(`${file} is a link. Saved connections must be real files.`);
      return missing(err);
    });
    if (!handle) return null;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || !mine(stat) || !hidden(stat) || stat.nlink !== 1 || stat.size > MAX_BYTES) {
        throw new PlainError(`${file} must be a file that only you can read. Check it, then run: chmod 600 "${file}"`);
      }
      return await handle.readFile('utf8');
    } finally {
      await handle.close();
    }
  }

  // Null when the text is not a whole saved connection.
  function parse(text, id) {
    try {
      const profile = JSON.parse(text);
      return profile.version === 1 && profile.id === id && parseAddress(profile.origin) === profile.origin
        && (profile.key === null || KEY_FORMAT.test(profile.key)) ? profile : null;
    } catch {
      return null;
    }
  }

  async function read(id) {
    const file = fileOf(id);
    const text = await readSafely(file);
    if (text === null) return null;
    const profile = parse(text, id);
    if (!profile) throw new PlainError(`${file} is damaged. Remove its key on your server's Connect page, then delete the file.`);
    return profile;
  }

  return {
    dir,
    read,
    exists: checkDir,
    newId: () => randomBytes(9).toString('hex'),

    async list() {
      if (!(await checkDir())) return [];
      const ids = (await fs.readdir(dir)).filter((name) => ID.test(name.slice(0, -5)) && name.endsWith('.json'));
      return Promise.all(ids.map((name) => read(name.slice(0, -5))));
    },

    async prepare() {
      await fs.mkdir(path.dirname(dir), { recursive: true });
      await fs.mkdir(dir, { mode: 0o700 }).catch((err) => { if (err.code !== 'EEXIST') throw err; });
      await checkDir();
    },

    async save(profile) {
      await checkDir();
      await replaceFile(fileOf(profile.id), `${JSON.stringify(profile, null, 2)}\n`, 0o600);
    },

    async remove(id) {
      await fs.rm(fileOf(id), { force: true });
    },

    // A run that was killed while it saved can leave a key in a file nobody reads. Only for the
    // holder of the lock. Each one becomes a saved connection that waits for its disconnect, so its
    // key can be ended the usual way. `damaged` counts the ones that were cut off in the middle.
    async recover() {
      const found = { profiles: [], damaged: 0 };
      if (!(await checkDir())) return found;
      const known = (await this.list()).map((profile) => profile.key);
      for (const name of (await fs.readdir(dir)).filter((n) => LEFTOVER.test(n))) {
        const file = path.join(dir, name);
        const profile = parse(await readSafely(file), name.slice(0, 18));
        if (!profile) found.damaged++;
        else if (profile.key && !known.includes(profile.key)) {
          const kept = { ...profile, id: this.newId(), state: 'removing', agents: {}, skills: [] };
          await this.save(kept);
          known.push(kept.key);
          found.profiles.push(kept);
        }
        await fs.rm(file, { force: true });
      }
      return found;
    },

    // One connect or disconnect at a time, so two runs cannot make two keys. The lock appears with
    // its content in one step. A lock whose process is gone is moved away and looked at again before
    // it counts as gone, because another run may have replaced it just then.
    async lock() {
      const file = path.join(dir, 'lock');
      const spare = () => `${file}.${randomBytes(6).toString('hex')}`;
      const pidOf = (text) => Number(/^(\d+) /.exec(text ?? '')?.[1]);
      const own = `${process.pid} ${randomBytes(9).toString('hex')}`;
      const now = () => fs.readFile(file, 'utf8').catch(() => null);
      const place = async (from) => fs.link(from, file).then(() => true, (err) => { if (err.code === 'EEXIST') return false; throw err; });
      const mineFile = spare();
      await fs.writeFile(mineFile, own, { flag: 'wx', mode: 0o600 });
      try {
        let held = await place(mineFile);
        const holder = held ? null : pidOf(await now());
        if (holder && !isRunning(holder)) {
          const old = spare();
          const moved = await fs.rename(file, old).then(() => true, () => false);
          if (moved) {
            if (isRunning(pidOf(await fs.readFile(old, 'utf8')))) await place(old);
            await fs.rm(old, { force: true });
          }
          held = await place(mineFile);
          // Somebody else may be at the same point and have moved this lock away.
          if (held) await new Promise((resolve) => { setTimeout(resolve, 50); });
        }
        if (!held || await now() !== own) {
          throw new PlainError(`Another connect or disconnect is running. If not, delete ${file}`);
        }
      } finally {
        await fs.rm(mineFile, { force: true });
      }
      return async () => { if (await now() === own) await fs.rm(file, { force: true }); };
    },
  };
}

function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err.code !== 'ESRCH';
  }
}

// The saved connection for this address, or the only one when no address is given. Null when there is none.
export async function savedConnection(url, { platform, env, home } = { platform: process.platform, env: process.env, home: os.homedir() }) {
  if (platform === 'win32') return null;
  const all = (await openProfiles(profilesDir({ platform, env, home })).list()).filter((profile) => !url || profile.origin === url);
  const active = all.filter((profile) => profile.state === 'active' && profile.key);
  // A disconnect that could not reach the server keeps the key for its next try, and for nothing else.
  if (!active.length && all.length) {
    throw new PlainError(`The disconnect from ${all[0].origin} is not finished, so its key is not used. Run: artifacts disconnect ${all[0].origin}`);
  }
  const origins = new Set(active.map((profile) => profile.origin));
  if (origins.size > 1) throw new PlainError(`You are connected to more than one server. Add --url with one of: ${[...origins].join(', ')}`);
  return active[0] ?? null;
}
