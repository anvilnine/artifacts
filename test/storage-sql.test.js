// Unit tests for the SQL-backed stores, driven through sqlite. node:sqlite ships with the Node
// >=22 this project already requires, so this runs with no external service. postgres.js hands
// makeSqlStore the same operations against the same one-table schema, so the shared core these
// tests drive is the same code postgres runs. postgres's own SQL is not: `DELETE FROM artifacts
// WHERE key = $1` (storage/postgres.js) only ever runs under the CI backend matrix.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { tmpDir } from './helpers/tmp.js';

import { create } from '../storage/sqlite.js';

async function tmpStore() {
  const dir = await tmpDir('artifacts-sqlite-');
  process.env.SQLITE_PATH = path.join(dir, 'artifacts.db');
  return create();
}

// The prefix operations use range predicates so a key is never read as a LIKE pattern. A
// single-key delete takes an equality match, so the same worry does not apply, but a key that
// looks like a pattern must still hit only itself.
test('delete matches one key exactly', async () => {
  const store = await tmpStore();
  await store.put('conv/a%b.html', 'percent');
  await store.put('conv/a_b.html', 'underscore');
  await store.put('conv/axb.html', 'literal');
  await store.delete('conv/a_b.html');
  assert.equal(await store.getBuffer('conv/a_b.html'), null);
  assert.equal((await store.getBuffer('conv/a%b.html')).toString('utf8'), 'percent');
  assert.equal((await store.getBuffer('conv/axb.html')).toString('utf8'), 'literal');
});

test('delete refuses a key that escapes the namespace', async () => {
  const store = await tmpStore();
  await assert.rejects(() => store.delete('../outside.json'));
  await assert.rejects(() => store.delete('/etc/passwd'));
});

test('deleteSlug still takes the whole namespace', async () => {
  const store = await tmpStore();
  await store.put('conv/meta.json', '{"slug":"conv"}');
  await store.put('conv/site/index.html', 'site');
  await store.put('conv-two/meta.json', '{"slug":"conv-two"}');
  await store.deleteSlug('conv');
  assert.equal(await store.getBuffer('conv/site/index.html'), null);
  assert.deepEqual(
    (await store.listMetas()).map((m) => m.slug),
    ['conv-two'],
  );
});

test('opening a database file that already has the index is not an error', async () => {
  const store = await tmpStore();
  await store.put('kept/meta.json', '{"slug":"kept"}');
  const again = await create();
  assert.deepEqual((await again.listMetas()).map((m) => m.slug), ['kept']);
});

test('a duplicate leaves history behind but keeps a site folder named versions', async () => {
  const store = await tmpStore();
  await store.put('source/versions/old', 'old body');
  await store.put('source/site/versions/index.html', 'site');
  await store.copySlug('source', 'copy');
  assert.equal(await store.getBuffer('copy/versions/old'), null);
  assert.equal((await store.getBuffer('copy/site/versions/index.html')).toString(), 'site');
  await store.move('source', 'renamed');
  assert.equal((await store.getBuffer('renamed/versions/old')).toString(), 'old body');
});

test('listKeys names every object under one folder and none beside it', async () => {
  const store = await tmpStore();
  for (const key of ['conv/site-1/index.html', 'conv/site-1/css/a.css', 'conv/site-10/index.html', 'conv/meta.json']) {
    await store.put(key, 'x');
  }
  assert.deepEqual((await store.listKeys('conv/site-1')).sort(), ['conv/site-1/css/a.css', 'conv/site-1/index.html']);
  assert.deepEqual(await store.listKeys('conv/gone'), []);
  await assert.rejects(store.listKeys('../conv'));
});

test('a cached listing notices same-length edits here and on a second connection', async () => {
  const store = await tmpStore();
  const other = await create();
  let previous = new Map();
  const read = async () => {
    const rows = await store.listMetas({ previous, strict: true });
    previous = new Map(rows.map(row => [row.slug, row]));
    return rows[0].buffer.toString();
  };
  await store.put('item/meta.json', 'one');
  assert.equal(await read(), 'one');
  await store.put('item/meta.json', 'two');
  assert.equal(await read(), 'two');
  await other.put('item/meta.json', 'six');
  assert.equal(await read(), 'six');
});
