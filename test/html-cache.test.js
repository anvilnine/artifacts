import assert from 'node:assert/strict';
import { unlink, utimes, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { createHtmlCache } from '../lib/html-cache.js';
import { contentRevision } from '../lib/revision.js';
import { createAt } from '../storage/local.js';
import { tmpDir } from './helpers/tmp.js';

test('a same-size edit outside the store invalidates the HTML revision and ETag', async () => {
  const root = await tmpDir();
  const store = await createAt(root);
  const lookup = createHtmlCache(store);
  const key = 'report/source.html';
  const first = Buffer.from('old');
  const next = Buffer.from('new');
  await store.put(key, first);
  await utimes(root + '/' + key, 1, 1);
  const page = await lookup('report');
  assert.deepEqual(await page.read(), first);
  page.gzipTag = { key: 'gzip', tag: '"old"' };
  assert.equal((await lookup('report')).revision, contentRevision('html', first));

  await writeFile(root + '/' + key, next);
  const current = await lookup('report');
  assert.equal(current.gzipTag, undefined);
  assert.equal(current.revision, undefined);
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

test('a full S3 read takes the revision and tags only from the matching object', async () => {
  let value = 'old';
  const lookup = createHtmlCache({
    kind: 's3', streams: true,
    async get() {
      return { fingerprint: value, size: value.length, bytes: Buffer.from(value) };
    },
  });
  const first = await lookup('report');
  await first.read();
  first.identityTag = { key: 'identity', tag: '"old"' };
  value = 'new';
  const current = await lookup('report', first.revision);
  assert.equal((await current.read()).toString(), value);
  assert.equal(current.revision, contentRevision('html', value));
  assert.equal(current.identityTag, undefined);
});
