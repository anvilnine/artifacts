// Unit tests for storage/local.js. createAt roots a store at any directory, so a fresh temp
// dir is enough to drive the real filesystem paths (the git backend uses the same code).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpDir } from './helpers/tmp.js';

import { scheduleScratchSweep } from '../storage/index.js';
import { createAt } from '../storage/local.js';

async function tmpStore() {
  const root = await tmpDir('artifacts-local-');
  return { root, store: await createAt(root) };
}

// Two records of different lengths. A write that interleaves with another one leaves bytes
// from both, which JSON.parse refuses; that is exactly the shape that took an artifact's
// meta.json out of the list and made it 404 on its own DELETE.
function record(tag, pad) {
  return JSON.stringify({ slug: 'race', tag, filler: tag.repeat(pad) }, null, 2);
}
const SHORT = record('a', 2000);
const LONG = record('bb', 40000);

test('overlapping puts to one key never leave a torn object', async () => {
  const { store } = await tmpStore();
  await store.put('race/meta.json', SHORT);
  for (let round = 0; round < 20; round++) {
    await Promise.all([
      store.put('race/meta.json', LONG),
      store.put('race/meta.json', SHORT),
    ]);
    const text = (await store.getBuffer('race/meta.json')).toString('utf8');
    assert.doesNotThrow(
      () => JSON.parse(text),
      `round ${round} read a half-written object (${text.length} bytes)`,
    );
    assert.ok(text === SHORT || text === LONG, `round ${round} read neither whole record`);
  }
});

test('ranged reads bind the open file to the checked fingerprint', async () => {
  const { store } = await tmpStore();
  const key = 'race/file.txt';
  const range = { start: 2, end: 4 };
  await store.put(key, 'abcdef');
  const { fingerprint } = await store.head(key);
  const opened = await store.get(key, { range, ifMatch: fingerprint });
  await store.put(key, 'uvwxyz');
  assert.equal((await store.get(key, { range, ifMatch: fingerprint })).changed, true);
  const chunks = [];
  for await (const bytes of opened.stream) chunks.push(bytes);
  assert.equal(Buffer.concat(chunks).toString(), 'cde');
});

// The scratch file is written, then the rename fails: a directory sitting at the target path
// makes it EISDIR. Handing put() unwritable bytes instead would throw in argument validation
// before anything was created, so the cleanup branch would never run and the test would pass
// against a put that leaks every scratch file it writes.
test('a put that cannot land leaves the stored object alone and cleans up', async () => {
  const { root, store } = await tmpStore();
  await fs.mkdir(path.join(root, 'busy', 'meta.json'), { recursive: true });
  await assert.rejects(() => store.put('busy/meta.json', SHORT));
  assert.deepEqual(await fs.readdir(path.join(root, 'busy')), ['meta.json']);
});

test('delete removes one object and leaves the rest of the namespace alone', async () => {
  const { root, store } = await tmpStore();
  await store.put('conv/meta.json', SHORT);
  await store.put('conv/index.html', '<h1>was html</h1>');
  await store.put('conv/source.html', '<h1>was html</h1>');
  await store.delete('conv/source.html');
  assert.deepEqual((await fs.readdir(path.join(root, 'conv'))).sort(), ['index.html', 'meta.json']);
  assert.equal(await store.getBuffer('conv/source.html'), null);
  assert.equal((await store.getBuffer('conv/meta.json')).toString('utf8'), SHORT);
});

// A conversion runs the same delete on every backend, and the object may already be gone (an
// artifact published before the type owned that file). A throw there would turn a write that
// already landed into a 500.
test('deleting an object that is not there is not an error', async () => {
  const { store } = await tmpStore();
  await store.put('conv/meta.json', SHORT);
  await store.delete('conv/source.url');
  await store.delete('never-published/source.md');
});

test('delete refuses a key that escapes the namespace', async () => {
  const { store } = await tmpStore();
  await assert.rejects(() => store.delete('../outside.json'));
  await assert.rejects(() => store.delete('/etc/passwd'));
});

test('a scratch file a crash left behind is swept at startup and never copied', async () => {
  const { root, store } = await tmpStore();
  await store.put('race/meta.json', SHORT);
  const stray = path.join(root, 'race', '.meta.json.0e4b1c2d-1111-4222-8333-444455556666.tmp');
  await fs.writeFile(stray, SHORT);
  await store.copySlug('race', 'copy');
  assert.deepEqual(await fs.readdir(path.join(root, 'copy')), []);
  await createAt(root); // a restart
  assert.deepEqual(await fs.readdir(path.join(root, 'race')), ['meta.json']);
});

test('the background sweep keeps a write in flight and removes old scratch files', async (t) => {
  const root = await tmpDir('artifacts-local-');
  const store = await createAt(root, { deferSweep: true });
  await store.put('race/meta.json', SHORT);
  const stray = '.meta.json.0e4b1c2d-1111-4222-8333-444455556666.tmp';
  await fs.writeFile(path.join(root, 'race', stray), SHORT);
  // A start a day ahead, far past the sweep's margin, makes every file look old: only the in-flight set keeps the write.
  Object.defineProperty(performance, 'timeOrigin', { value: Date.now() + 86_400_000, configurable: true });
  t.after(() => delete performance.timeOrigin);
  let probeFails = true;
  const open = fs.open;
  t.mock.method(fs, 'open', async (file, ...args) => {
    if (probeFails && path.basename(file).startsWith('.sweep.')) throw Object.assign(new Error('read-only'), { code: 'EROFS' });
    return open(file, ...args);
  });
  let inFlight, sweepDone, write, sweptAtChmod = false;
  const started = new Promise(resolve => { inFlight = resolve; });
  const swept = new Promise(resolve => { sweepDone = resolve; });
  async function* bytes() {
    yield 'first';
    inFlight();
    await swept;
    yield 'second';
  }
  const chmod = fs.chmod;
  t.mock.method(fs, 'chmod', async (file, ...args) => {
    // Sweep again between writeFile and rename.
    if (write && !sweptAtChmod) {
      sweptAtChmod = true;
      await store.sweepScratch();
    }
    return chmod(file, ...args);
  });
  const readdir = fs.readdir;
  t.mock.method(fs, 'readdir', async (dir, ...args) => {
    // List the slug only once the new write's scratch file is on disk.
    if (path.basename(dir) === 'race' && !write) {
      write = store.put('race/meta.json', bytes());
      await started;
    }
    return readdir(dir, ...args);
  });
  await store.sweepScratch();
  sweepDone();
  await write;
  assert.equal(String(await store.getBuffer('race/meta.json')), 'firstsecond');
  assert.deepEqual(await readdir(path.join(root, 'race')), ['meta.json']);
  // With the probe working, the disk's own clock keeps a fresh file.
  probeFails = false;
  await fs.writeFile(path.join(root, 'race', stray), SHORT);
  await store.sweepScratch();
  assert.deepEqual((await readdir(path.join(root, 'race'))).sort(), [stray, 'meta.json']);
  // A copy with an old mtime keeps its new ctime, and that alone keeps it.
  const old = new Date(Date.now() - 2 * 86_400_000);
  await fs.utimes(path.join(root, 'race', stray), old, old);
  await store.sweepScratch();
  assert.deepEqual((await readdir(path.join(root, 'race'))).sort(), [stray, 'meta.json']);
});

async function recoveryFixture(t) {
  const root = await tmpDir('artifacts-local-');
  const store = await createAt(root, { deferSweep: true });
  await store.put('race/meta.json', SHORT);
  // A start a day ahead with no disk clock makes every file look old.
  Object.defineProperty(performance, 'timeOrigin', { value: Date.now() + 86_400_000, configurable: true });
  t.after(() => delete performance.timeOrigin);
  const open = fs.open;
  t.mock.method(fs, 'open', async (file, ...args) => {
    if (path.basename(file).startsWith('.sweep.')) throw Object.assign(new Error('read-only'), { code: 'EROFS' });
    return open(file, ...args);
  });
  const trash = path.join(await fs.realpath(root), '.scratch-trash');
  const uuid = '0e4b1c2d-1111-4222-8333-444455556666';
  const stray = `.meta.json.${uuid}.tmp`;
  const day = 86_400_000;
  const now = Date.now();
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const move = async (text, folder = 'race') => {
    const before = await fs.readdir(trash).catch(() => []);
    const source = path.join(root, folder, stray);
    await fs.writeFile(source, text);
    const month = new Date(now - 30 * day);
    await fs.utimes(source, month, month);
    await store.sweepScratch();
    const added = (await fs.readdir(trash)).filter((name) => !before.includes(name));
    assert.equal(added.length, 1);
    return path.join(trash, added[0]);
  };
  const read = (dir) => fs.readFile(path.join(dir, 'race', stray), 'utf8');
  return { root, store, trash, stray, move, read, day, advance: ms => { clock += ms; } };
}

test('a startup scan clears only confirmed scratch bytes more than seven days after the move', async (t) => {
  const { root, store, trash, stray, move, read, day, advance } = await recoveryFixture(t);
  const rename = fs.rename;
  const slowMove = t.mock.method(fs, 'rename', async (...args) => {
    advance(day);
    return rename(...args);
  });
  const first = await move('first');
  slowMove.mock.restore();
  const second = await move('second');
  assert.deepEqual(await fs.readdir(path.join(root, 'race')), ['meta.json']);
  assert.equal(await read(first), 'first');
  assert.equal(await read(second), 'second');

  const handMade = ['by-hand', '1-00000000-0000-0000-0000-000000000000'];
  for (const name of handMade) {
    await fs.mkdir(path.join(trash, name));
    await fs.writeFile(path.join(trash, name, stray), 'keep');
  }
  const top = await move('root', '');
  await fs.mkdir(path.join(root, 'race', 'versions', 'pins'), { recursive: true });
  const pin = await move('pin', path.join('race', 'versions', 'pins'));
  // A missing payload gives the scan no authority to clean up the record.
  const interrupted = await move('interrupted');
  await fs.unlink(path.join(interrupted, 'race', stray));
  const missing = await move('missing');
  await fs.unlink(path.join(missing, '.move.json'));
  const invalid = await move('invalid');
  await fs.writeFile(path.join(invalid, '.move.json'), '{');
  const edited = await move('initial');
  await fs.writeFile(path.join(edited, 'race', stray), 'by hand');
  const linked = await move('linked');
  await fs.link(path.join(linked, 'race', stray), path.join(linked, 'other'));
  const replaced = await move('replace');
  await fs.rename(path.join(replaced, 'race', stray), path.join(replaced, 'original'));
  await fs.writeFile(path.join(replaced, 'race', stray), 'by hand');
  const unreadable = await move('unreadable');
  const readFile = fs.readFile;
  t.mock.method(fs, 'readFile', async (file, ...args) => {
    if (file === path.join(unreadable, '.move.json')) throw Object.assign(new Error('denied'), { code: 'EACCES' });
    return readFile(file, ...args);
  });
  const extra = path.join(second, 'race', 'keep');
  await fs.writeFile(extra, 'by hand');
  advance(6 * day);
  await store.sweepScratch();
  assert.equal(await read(first), 'first');
  advance(day);
  await store.sweepScratch();
  assert.equal(await read(first), 'first');
  assert.ok((await fs.stat(interrupted)).isDirectory());
  const copy = path.join(await tmpDir('artifacts-recovered-'), 'meta.json');
  await fs.copyFile(path.join(first, 'race', stray), copy);
  advance(1);
  await (await createAt(root, { deferSweep: true })).sweepScratch();
  assert.equal(await fs.readFile(copy, 'utf8'), 'first');
  assert.equal((await fs.stat(path.join(top, stray))).size, 0);
  assert.equal((await fs.stat(path.join(pin, 'race', 'versions', 'pins', stray))).size, 0);
  assert.ok((await fs.stat(path.join(interrupted, '.move.json'))).isFile());
  assert.equal(await read(first), '');
  assert.equal(await read(second), '');
  assert.equal(await read(edited), 'by hand');
  assert.equal(await read(linked), 'linked');
  assert.equal(await fs.readFile(extra, 'utf8'), 'by hand');
  for (const name of handMade) assert.equal(await fs.readFile(path.join(trash, name, stray), 'utf8'), 'keep');
  assert.equal(await read(missing), 'missing');
  assert.equal(await read(unreadable), 'unreadable');
  assert.equal(await read(invalid), 'invalid');
  assert.equal(await read(replaced), 'by hand');
});

test('a parent or filename swap cannot redirect expiry to a same-size replacement', async (t) => {
  const { store, stray, move, day, advance } = await recoveryFixture(t);
  const swaps = new Map();
  for (const when of ['before open', 'filename', 'parent', 'symlink']) {
    const dir = await move('mine');
    const parent = path.join(dir, 'race');
    const target = path.join(parent, stray);
    const saved = path.join(dir, 'saved');
    const swap = async () => {
      if (when === 'parent') {
        await fs.rename(parent, saved);
        await fs.mkdir(parent);
      } else {
        await fs.rename(target, saved);
      }
      if (when === 'symlink') {
        await fs.writeFile(path.join(dir, 'other'), 'keep');
        await fs.symlink('../other', target);
      } else {
        await fs.writeFile(target, 'keep');
      }
    };
    swaps.set(target, { when, swap, original: when === 'parent' ? path.join(saved, stray) : saved });
  }
  advance(8 * day);
  const open = fs.open;
  t.mock.method(fs, 'open', async (file, ...args) => {
    const change = swaps.get(file);
    if (change?.when === 'before open') await change.swap();
    const handle = await open(file, ...args);
    if (change && change.when !== 'before open') {
      const truncate = handle.truncate.bind(handle);
      t.mock.method(handle, 'truncate', async size => {
        await change.swap();
        return truncate(size);
      });
    }
    return handle;
  });
  await store.sweepScratch();
  for (const [target, { when, original }] of swaps) {
    assert.equal(await fs.readFile(target, 'utf8'), 'keep', when);
    assert.equal(await fs.readFile(original, 'utf8'), when === 'before open' ? 'mine' : '', when);
  }
});

test('a source swap or a failed record write leaves bytes without permission to expire', async (t) => {
  const { store, move, read, day, advance } = await recoveryFixture(t);
  const rename = fs.rename;
  const swap = t.mock.method(fs, 'rename', async (source, target) => {
    await rename(source, source + '.saved');
    await fs.writeFile(source, 'keep');
    return rename(source, target);
  });
  const replaced = await move('mine');
  swap.mock.restore();
  const write = fs.writeFile;
  t.mock.method(fs, 'writeFile', async (file, ...args) => {
    if (path.basename(file) === '.move.json') throw Object.assign(new Error('full'), { code: 'ENOSPC' });
    return write(file, ...args);
  });
  const interrupted = await move('interrupted');
  advance(8 * day);
  await store.sweepScratch();
  for (const dir of [replaced, interrupted]) {
    await assert.rejects(fs.stat(path.join(dir, '.move.json')), { code: 'ENOENT' });
  }
  assert.equal(await read(replaced), 'keep');
  assert.equal(await read(interrupted), 'interrupted');
});

test('two scans racing to move one file leave one recoverable copy', async (t) => {
  const { root, store, trash, stray, day, advance } = await recoveryFixture(t);
  const source = path.join(root, 'race', stray);
  const bytes = Buffer.from([0, 255, 42, 10]);
  await fs.writeFile(source, bytes);
  let ready;
  const both = new Promise(resolve => { ready = resolve; });
  const rename = fs.rename;
  let calls = 0;
  t.mock.method(fs, 'rename', async (...args) => {
    if (++calls === 2) ready();
    await both;
    return rename(...args);
  });
  await Promise.all([store.sweepScratch(), store.sweepScratch()]);
  assert.equal(calls, 2);
  const copies = (await fs.readdir(trash, { recursive: true })).filter(file => path.basename(file) === stray);
  assert.equal(copies.length, 1);
  const copy = path.join(trash, copies[0]);
  assert.deepEqual(await fs.readFile(copy), bytes);
  advance(8 * day);
  await Promise.all([store.sweepScratch(), store.sweepScratch()]);
  assert.equal((await fs.stat(copy)).size, 0);
});

test('a root trash symlink blocks both moves and expiry without following it', async (t) => {
  const { store, root, trash, move, stray, day, advance } = await recoveryFixture(t);
  const dir = await move('saved');
  const outside = path.join(await tmpDir('artifacts-outside-'), 'trash');
  await fs.rename(trash, outside);
  await fs.symlink(outside, trash);
  const source = path.join(root, 'race', stray);
  await fs.writeFile(source, 'stay');
  advance(8 * day);
  const reads = t.mock.method(fs, 'readdir');
  await store.sweepScratch();
  assert.ok(!reads.mock.calls.some(({ arguments: [file] }) => file === trash));
  assert.equal(await fs.readFile(source, 'utf8'), 'stay');
  assert.equal(await fs.readFile(path.join(dir, 'race', stray), 'utf8'), 'saved');
});

test('the background sweep leaves paths the purge would reject', async (t) => {
  const root = await tmpDir('artifacts-local-');
  const store = await createAt(root, { deferSweep: true });
  // A start a day ahead with no disk clock makes every file look old.
  Object.defineProperty(performance, 'timeOrigin', { value: Date.now() + 86_400_000, configurable: true });
  t.after(() => delete performance.timeOrigin);
  const open = fs.open;
  t.mock.method(fs, 'open', async (file, ...args) => {
    if (path.basename(file).startsWith('.sweep.')) throw Object.assign(new Error('read-only'), { code: 'EROFS' });
    return open(file, ...args);
  });
  const stray = '.meta.json.0e4b1c2d-1111-4222-8333-444455556666.tmp';
  for (const folder of ['race', 'Not_A_Slug']) {
    await fs.mkdir(path.join(root, folder));
    await fs.writeFile(path.join(root, folder, stray), SHORT);
  }
  // A backslash is a filename character on Unix, but never part of a valid storage key.
  const unsupported = path.join(root, stray.replace('meta', 'me\\ta'));
  if (path.sep === '/') await fs.writeFile(unsupported, SHORT);
  await store.sweepScratch();
  if (path.sep === '/') assert.equal(await fs.readFile(unsupported, 'utf8'), SHORT);
  assert.deepEqual(await fs.readdir(path.join(root, 'race')), []);
  assert.deepEqual(await fs.readdir(path.join(root, 'Not_A_Slug')), [stray]);
  assert.equal((await fs.readdir(path.join(root, '.scratch-trash'))).length, 1);
});

test('startup waits for the hosted scratch scan and only delays the self-hosted one', async () => {
  let scans = 0;
  const store = { async sweepScratch() { scans++; return 'complete'; } };
  const pending = [];
  let unreferenced = false;
  const schedule = (fn, delay) => {
    assert.equal(delay, 30_000);
    pending.push(fn);
    return { unref() { unreferenced = true; } };
  };
  assert.equal(await scheduleScratchSweep(store, true, schedule), 'complete');
  scheduleScratchSweep({}, true, schedule);
  scheduleScratchSweep({}, false, schedule);
  assert.equal(scans, 1);
  assert.equal(pending.length, 0);
  scheduleScratchSweep(store, false, schedule);
  assert.equal(scans, 1);
  assert.equal(pending.length, 1);
  assert.ok(unreferenced);
  await pending[0]();
  assert.equal(scans, 2);
});

test('the purge rejects impossible records and never follows a parent link', async (t) => {
  const { store, trash, stray, move, day, advance } = await recoveryFixture(t);
  const kept = [];
  for (const change of ['version', 'variant', 'time', 'slug', 'site', 'digest', 'link']) {
    const dir = await move('keep');
    const record = JSON.parse(await fs.readFile(path.join(dir, '.move.json')));
    if (change === 'version') record.entry = `${record.time}-0e4b1c2d-1111-1222-8333-444455556666`;
    if (change === 'variant') record.entry = `${record.time}-0e4b1c2d-1111-4222-0333-444455556666`;
    if (change === 'time') record.time = 1;
    if (change === 'slug') record.file = path.join('bad_slug', stray);
    if (change === 'site') record.file = path.join('page', 'site', stray);
    if (change === 'digest') record.digest = '0'.repeat(64);
    const dest = path.join(trash, record.entry);
    if (dest !== dir) await fs.rename(dir, dest);
    if (change === 'link') {
      const outside = path.join(await tmpDir('artifacts-outside-'), 'page');
      await fs.rename(path.join(dest, 'race'), outside);
      await fs.symlink(outside, path.join(dest, 'race'));
    }
    const target = path.join(dest, record.file);
    if (change === 'slug' || change === 'site') {
      await fs.mkdir(path.dirname(path.dirname(target)), { recursive: true });
      await fs.rename(path.join(dest, 'race'), path.dirname(target));
    }
    await fs.writeFile(path.join(dest, '.move.json'), JSON.stringify(record));
    kept.push(target);
  }
  advance(8 * day);
  await store.sweepScratch();
  for (const target of kept) assert.equal(await fs.readFile(target, 'utf8'), 'keep');
});

test('listings and counts skip the trash folder', async () => {
  const root = await tmpDir('artifacts-local-');
  const store = await createAt(root, { deferSweep: true });
  await store.put('real/meta.json', SHORT);
  const uuid = '0e4b1c2d-1111-4222-8333-444455556666';
  const moved = path.join(root, '.scratch-trash', `${Date.now()}-${uuid}`, 'gone');
  await fs.mkdir(moved, { recursive: true });
  await fs.writeFile(path.join(moved, 'meta.json'), SHORT);
  await fs.writeFile(path.join(root, '.scratch-trash', 'meta.json'), SHORT);
  const slugs = (list) => list.map(({ slug }) => slug);
  assert.deepEqual(slugs(await store.listMetas()), ['real']);
  assert.deepEqual(slugs(await store.listMetas({ strict: true })), ['real']);
  assert.deepEqual(slugs(await store.listMetas({ previous: new Map() })), ['real']);
  assert.deepEqual(slugs(await store.listMetas({ strict: true, previous: new Map() })), ['real']);
});

// A slug directory that is really a symlink to a directory outside the store. Reads already
// refuse to follow it. A write and a delete used to walk straight through it: the delete
// removed the outside file and the write planted a new one out there.
test('a write and a delete through a symlinked slug directory are both refused', async () => {
  const { root, store } = await tmpStore();
  const outside = await tmpDir('artifacts-outside-');
  await fs.writeFile(path.join(outside, 'source.html'), '<h1>not ours</h1>');
  await fs.symlink(outside, path.join(root, 'myslug'));

  await assert.rejects(() => store.put('myslug/planted.html', '<h1>planted</h1>'));
  await assert.rejects(() => store.delete('myslug/source.html'));

  assert.deepEqual(await fs.readdir(outside), ['source.html']);
});

// The link itself, not a directory holding it: a put through it would write the file it points
// at, and a delete would take that file rather than the link.
test('a write to a symlinked object is refused', async () => {
  const { root, store } = await tmpStore();
  const outside = await tmpDir('artifacts-outside-');
  const target = path.join(outside, 'source.html');
  await fs.writeFile(target, '<h1>not ours</h1>');
  await fs.mkdir(path.join(root, 'realslug'));
  await fs.symlink(target, path.join(root, 'realslug', 'source.html'));

  await assert.rejects(() => store.put('realslug/source.html', '<h1>planted</h1>'));
  await assert.rejects(() => store.delete('realslug/source.html'));

  assert.equal(await fs.readFile(target, 'utf8'), '<h1>not ours</h1>');
});

test('a duplicate leaves history behind but keeps a site folder named versions', async () => {
  const { store } = await tmpStore();
  await store.put('source/versions/old', 'old body');
  await store.put('source/site/versions/index.html', 'site');
  await store.copySlug('source', 'copy');
  assert.equal(await store.getBuffer('copy/versions/old'), null);
  assert.equal((await store.getBuffer('copy/site/versions/index.html')).toString(), 'site');
  await store.move('source', 'renamed');
  assert.equal((await store.getBuffer('renamed/versions/old')).toString(), 'old body');
});

test('listKeys names every object under one folder, none beside it, and follows no symlink', async () => {
  const { root, store } = await tmpStore();
  const outside = await tmpDir('artifacts-outside-');
  await fs.writeFile(path.join(outside, 'secret.txt'), 'x');
  for (const key of ['conv/site-1/index.html', 'conv/site-1/css/a.css', 'conv/site-10/index.html']) await store.put(key, 'x');
  await fs.symlink(outside, path.join(root, 'conv/site-1/out'));
  assert.deepEqual((await store.listKeys('conv/site-1')).sort(), ['conv/site-1/css/a.css', 'conv/site-1/index.html']);
  assert.deepEqual(await store.listKeys('conv/gone'), []);
  await assert.rejects(store.listKeys('../conv'));
});
