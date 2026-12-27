import assert from 'node:assert/strict';
import { unlink, utimes, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { createHtmlCache } from '../lib/html-cache.js';
import { contentRevision } from '../lib/revision.js';
import { createAt } from '../storage/local.js';
import { tmpDir } from './helpers/tmp.js';

test('a same-size edit outside the store invalidates the HTML revision and gzip body', async () => {
  const root = await tmpDir();
  const store = await createAt(root);
  const lookup = createHtmlCache(store);
  const key = 'report/source.html';
  const first = Buffer.alloc(65536, 65);
  const next = Buffer.alloc(first.length, 66);
  await store.put(key, first);
  await utimes(root + '/' + key, 1, 1);
  const page = await lookup('report');
  await page.gzip(await page.read());
  assert.ok(await (await lookup('report')).compressed);

  await writeFile(root + '/' + key, next);
  const current = await lookup('report');
  assert.equal(current.compressed, undefined);
  assert.deepEqual(await current.read(), next);
  assert.equal(current.revision, contentRevision('html', next));
  await unlink(root + '/' + key);
  assert.equal(await lookup('report'), null);
});

test('a replacement between the file check and read cannot fill the old cache entry', async () => {
  const store = await createAt(await tmpDir());
  const lookup = createHtmlCache(store);
  await store.put('page/source.html', 'old');
  const page = await lookup('page');
  await store.put('page/source.html', 'new');
  assert.equal(await page.read(), null);
  assert.equal(page.revision, undefined);
  const current = await lookup('page');
  const reads = await Promise.all([current.read(), current.read()]);
  assert.equal(reads[0], reads[1]);
  assert.equal(reads[0].toString(), 'new');
});
