// Unit tests for storage/local.js. createAt roots a store at any directory, so a fresh temp
// dir is enough to drive the real filesystem paths (the git backend uses the same code).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpDir } from './helpers/tmp.js';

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
  await fs.writeFile(path.join(root, 'race', '.put.1.unknown.0e4b1c2d-1111-4222-8333-444455556666.tmp'), SHORT);
  await store.copySlug('race', 'copy');
  assert.deepEqual(await fs.readdir(path.join(root, 'copy')), []);
  await createAt(root); // a restart
  assert.deepEqual(await fs.readdir(path.join(root, 'race')), ['meta.json']);
});

test('a second store leaves a stalled write alone until its hidden writer stops renewing', async (t) => {
  const root = await tmpDir('artifacts-local-');
  const stat = fs.stat;
  t.mock.method(fs, 'stat', async (file, ...args) => {
    if (file === '/proc/self/ns/pid') throw Object.assign(new Error('denied'), { code: 'EACCES' });
    return stat(file, ...args);
  });
  const writer = await createAt(root, { deferSweep: true });
  const other = await createAt(root, { deferSweep: true });
  const dir = path.join(root, 'race');
  const hidden = '.put.1.unknown.0e4b1c2d-1111-4222-8333-444455556666.tmp';
  async function* bytes() {
    yield 'first';
    // Model another process's file, which cannot be in this process's in-flight set.
    await fs.writeFile(path.join(dir, hidden), SHORT);
    assert.deepEqual(await other.listKeys('race'), []);
    await other.sweepScratch();
    assert.equal(await fs.readFile(path.join(dir, hidden), 'utf8'), SHORT);
    yield 'second';
  }
  await writer.put('race/meta.json', bytes());
  const lease = (await fs.readdir(root)).find(name => name.endsWith('.lease'));
  await fs.utimes(path.join(root, lease), 1, 1);
  await other.sweepScratch();
  assert.deepEqual(await fs.readdir(dir), ['meta.json']);
  assert.equal(String(await writer.getBuffer('race/meta.json')), 'firstsecond');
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
