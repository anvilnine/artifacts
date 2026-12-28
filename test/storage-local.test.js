// Unit tests for storage/local.js. createAt roots a store at any directory, so a fresh temp
// dir is enough to drive the real filesystem paths (the git backend uses the same code).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { tmpDir } from './helpers/tmp.js';
import { startServer } from './helpers/server.js';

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

test('the background sweep moves old scratch files to the trash and removes them 7 days after the move', async (t) => {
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
    await fs.writeFile(path.join(root, folder, stray), text);
    await store.sweepScratch();
    const added = (await fs.readdir(trash)).filter((name) => !before.includes(name));
    assert.equal(added.length, 1);
    return path.join(trash, added[0]);
  };
  const read = (dir) => fs.readFile(path.join(dir, 'race', stray), 'utf8');
  const first = await move('first');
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
  // A crash before the rename leaves a marker and empty folders.
  const interrupted = await move('interrupted');
  await fs.unlink(path.join(interrupted, 'race', stray));
  const missing = await move('missing');
  await fs.unlink(path.join(missing, '.move.json'));
  const invalid = await move('invalid');
  await fs.writeFile(path.join(invalid, '.move.json'), '{');
  const replaced = await move('replaced');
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
  const month = new Date(now - 30 * day);
  await fs.utimes(path.join(first, 'race', stray), month, month);
  clock += 6 * day;
  await store.sweepScratch();
  assert.equal(await read(first), 'first');
  clock += day;
  await store.sweepScratch();
  assert.equal(await read(first), 'first');
  assert.ok((await fs.stat(interrupted)).isDirectory());
  clock++;
  await store.sweepScratch();
  for (const dir of [top, pin, interrupted]) await assert.rejects(fs.stat(dir), { code: 'ENOENT' });
  await assert.rejects(fs.stat(first), { code: 'ENOENT' });
  await assert.rejects(read(second), { code: 'ENOENT' });
  assert.equal(await fs.readFile(extra, 'utf8'), 'by hand');
  for (const name of handMade) assert.equal(await fs.readFile(path.join(trash, name, stray), 'utf8'), 'keep');
  assert.equal(await read(missing), 'missing');
  assert.equal(await read(unreadable), 'unreadable');
  assert.equal(await read(invalid), 'invalid');
  assert.equal(await read(replaced), 'by hand');
});

test('the background sweep leaves scratch files in folders that are not slugs', async (t) => {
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
  await store.sweepScratch();
  // A move from a folder the purge refuses would stay in the trash for good.
  assert.deepEqual(await fs.readdir(path.join(root, 'race')), []);
  assert.deepEqual(await fs.readdir(path.join(root, 'Not_A_Slug')), [stray]);
  assert.equal((await fs.readdir(path.join(root, '.scratch-trash'))).length, 1);
});

test('a hosted server sweeps right after the port opens instead of on a timer', async (t) => {
  // An expired move the purge removes, so the test can see when the sweep ran.
  const expiredMove = async () => {
    const dataDir = await tmpDir('artifacts-hosted-');
    const move = { time: Date.now() - 8 * 86_400_000, id: randomUUID(), file: '.meta.json.0e4b1c2d-1111-4222-8333-444455556666.tmp' };
    const dir = path.join(dataDir, 'artifacts', '.scratch-trash', `${move.time}-${move.id}`);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, move.file), SHORT);
    await fs.writeFile(path.join(dir, '.move.json'), JSON.stringify({ ...move, ino: (await fs.stat(path.join(dir, move.file))).ino }));
    return { dataDir, dir };
  };
  const hosted = await expiredMove();
  const selfHosted = await expiredMove();
  const servers = await Promise.all([
    startServer({ DATA_DIR: hosted.dataDir, HOSTED: '1' }),
    startServer({ DATA_DIR: selfHosted.dataDir }),
  ]);
  t.after(() => Promise.all(servers.map((srv) => srv.stop())));
  const deadline = Date.now() + 10_000;
  while (await fs.stat(hosted.dir).then(() => true, () => false)) {
    assert.ok(Date.now() < deadline, 'the hosted server waited for a timer');
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  // Without HOSTED the sweep waits 30 s, so the move is still there.
  assert.ok((await fs.stat(selfHosted.dir)).isDirectory());
});

test('the purge keeps records the sweep could not have made and never cleans through a link', async () => {
  const root = await tmpDir('artifacts-local-');
  const store = await createAt(root, { deferSweep: true });
  const trash = path.join(root, '.scratch-trash');
  const id = '0e4b1c2d-1111-4222-8333-444455556666';
  const stray = `.meta.json.${id}.tmp`;
  const time = 1600000000000;
  const kept = [];
  for (const move of [
    { time, id: id.replace('4222', '1222'), file: stray },
    { time, id: id.replace('8333', '0333'), file: stray },
    { time: 1, id, file: stray },
    { time, id, file: path.join('bad_slug', stray) },
    { time: time + 1, id, file: path.join('page', 'site', stray) },
  ]) {
    const dir = path.join(trash, `${move.time}-${move.id}`);
    const target = path.join(dir, move.file);
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.writeFile(target, 'keep');
    await fs.writeFile(path.join(dir, '.move.json'), JSON.stringify({ ...move, ino: (await fs.stat(target)).ino }));
    kept.push(target);
  }
  const outside = await tmpDir('artifacts-outside-');
  const dir = path.join(trash, `${time + 2}-${id}`);
  await fs.mkdir(dir);
  await fs.mkdir(path.join(outside, 'versions', 'pins'), { recursive: true });
  await fs.symlink(outside, path.join(dir, 'page'));
  const file = path.join('page', 'versions', 'pins', stray);
  await fs.writeFile(path.join(dir, '.move.json'), JSON.stringify({ time: time + 2, id, file, ino: 1 }));
  await store.sweepScratch();
  for (const target of kept) assert.equal(await fs.readFile(target, 'utf8'), 'keep');
  assert.ok((await fs.stat(path.join(outside, 'versions', 'pins'))).isDirectory());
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
