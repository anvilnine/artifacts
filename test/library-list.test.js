// Lists reuse the records they read before (storage/library.js). These check that a reused list
// never hides a change, and that the list route never answers 304 for an answer that changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { tmpDir } from './helpers/tmp.js';
import { startServer } from './helpers/server.js';

import { createAt } from '../storage/local.js';
import { createLibraryReader } from '../storage/library.js';

const titles = (rows) => Object.fromEntries(rows.map(({ slug, buffer }) => [slug, JSON.parse(buffer).title]));

// A list shared by mistake can wait on the held one forever, so this fails rather than hangs.
test('a list shows a record edited on disk by another process, and a write of this server', { timeout: 10_000 }, async () => {
  const root = await tmpDir('artifacts-library-');
  // No settling time, so the second list already keeps a fingerprint for each record.
  const store = await createAt(root, { settleMs: 0 });
  // Holds one list after it has read: `hold.read` settles once it has, `hold.go` lets it finish.
  let hold;
  const held = Object.create(store);
  held.listMetas = async (options) => {
    const rows = await store.listMetas(options);
    const wait = hold;
    hold = undefined;
    wait?.read.resolve();
    await wait?.go.promise;
    return rows;
  };
  const holdNext = () => (hold = { read: Promise.withResolvers(), go: Promise.withResolvers() });
  const library = createLibraryReader(held);
  await store.put('one-file/meta.json', JSON.stringify({ slug: 'one-file', title: 'aaaa' }));
  await store.put('two-file/meta.json', JSON.stringify({ slug: 'two-file', title: 'bbbb' }));
  await library.records();
  const stamped = await library.records();
  const reused = await library.records();
  assert.equal(reused.find((row) => row.slug === 'one-file').buffer, stamped.find((row) => row.slug === 'one-file').buffer);

  // Same length, same inode: only the file's own times tell.
  const file = path.join(root, 'one-file/meta.json');
  const handle = await fs.open(file, 'r+');
  await handle.write(JSON.stringify({ slug: 'one-file', title: 'cccc' }), 0);
  await handle.close();
  await fs.utimes(file, new Date(), new Date(Date.now() + 60_000));
  assert.deepEqual(titles(await library.records()), { 'one-file': 'cccc', 'two-file': 'bbbb' });

  // A request that arrives while a list runs, after another server wrote, gets the next list.
  const first = holdNext();
  const running = library.records(performance.now());
  await first.read.promise;
  await fs.writeFile(file, JSON.stringify({ slug: 'one-file', title: 'eeee' }));
  const later = library.records(performance.now());
  first.go.resolve();
  assert.equal(titles(await later)['one-file'], 'eeee');
  await running;

  // One that arrived before the list began may share it, but not across a write of this server.
  const second = holdNext();
  const arrived = performance.now();
  const before = library.records(arrived);
  await second.read.promise;
  await held.put('two-file/meta.json', JSON.stringify({ slug: 'two-file', title: 'dddd' }));
  const after = library.records(arrived);
  second.go.resolve();
  assert.equal(titles(await after)['two-file'], 'dddd');
  await before;
});

// A shared list that waits on the held one forever fails here rather than hangs.
test('a dashboard refresh shares a list, but never across a write of this server', { timeout: 10_000 }, async () => {
  const store = await createAt(await tmpDir('artifacts-library-'), { settleMs: 0 });
  let hold;
  const held = Object.create(store);
  held.listMetas = async (options) => {
    const rows = await store.listMetas(options);
    const wait = hold;
    hold = undefined;
    wait?.read.resolve();
    await wait?.go.promise;
    return rows;
  };
  const holdNext = () => (hold = { read: Promise.withResolvers(), go: Promise.withResolvers() });
  const library = createLibraryReader(held);
  const title = async (rows) => titles(await rows)['one-file'];
  await held.put('one-file/meta.json', JSON.stringify({ slug: 'one-file', title: 'aaaa' }));
  await library.records();

  const first = holdNext();
  const running = library.records(performance.now());
  await first.read.promise;
  const joined = library.records(performance.now(), { refresh: true });
  first.go.resolve();
  assert.equal(await joined, await running);

  // Right after that list ended, a write of this server shows on the next refresh.
  await held.put('one-file/meta.json', JSON.stringify({ slug: 'one-file', title: 'bbbb' }));
  assert.equal(await title(library.records(performance.now(), { refresh: true })), 'bbbb');

  // A write while a list runs keeps a refresh off that list.
  const second = holdNext();
  const before = library.records(performance.now());
  await second.read.promise;
  await held.put('one-file/meta.json', JSON.stringify({ slug: 'one-file', title: 'cccc' }));
  const after = library.records(performance.now(), { refresh: true });
  second.go.resolve();
  assert.equal(await title(after), 'cccc');
  await before;
});

test('a refresh measures the age of running and finished lists from the start', async (t) => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const held = Promise.withResolvers();
  let reads = 0;
  const library = createLibraryReader({ listMetas: async () => ++reads === 1 ? held.promise : [] });
  const refresh = () => library.records(0, { refresh: true });

  const slow = refresh();
  now = 1100;
  held.resolve([]);
  const rows = await slow;
  now = 4900;
  assert.equal(await refresh(), rows);
  now = 5000;
  const running = refresh();
  now += 5000;
  const later = refresh();
  assert.notEqual(await running, rows);
  assert.notEqual(await later, await running);
});

test('a record read while its folder was swapped is not kept under the real one\'s fingerprint', async (t) => {
  const root = await tmpDir('artifacts-library-');
  const store = await createAt(root, { settleMs: 0 });
  // Same length, so only the fingerprint tells the live record from the trashed one.
  await store.put('one-file/meta.json', JSON.stringify({ slug: 'one-file', title: 'live' }));
  await store.put('spare-file/meta.json', JSON.stringify({ slug: 'one-file', title: 'gone' }));
  const library = createLibraryReader(store);
  await library.records();
  const move = async (from, to) => fs.rename(path.join(root, from), path.join(root, to));
  // Swap the folders after the list looked at the record, before it reads it.
  const realpath = fs.realpath;
  let armed = true;
  t.mock.method(fs, 'realpath', async (file, ...rest) => {
    if (armed && file.endsWith(path.join('one-file', 'meta.json'))) {
      armed = false;
      await move('one-file', 'held-file');
      await move('spare-file', 'one-file');
    }
    return realpath(file, ...rest);
  });
  await library.records();
  assert.equal(armed, false);
  await move('one-file', 'spare-file');
  await move('held-file', 'one-file');
  assert.equal(titles(await library.records())['one-file'], 'live');
});

test('the list is not answered 304 after an edit on disk, or with the tag of another view', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  for (const slug of ['first-file', 'other-file']) {
    assert.equal((await srv.api('POST', '/api/artifacts', { slug, type: 'md', content: '# x', title: 'Old', tags: [slug] })).status, 201);
  }
  const list = (route, tag) => srv.api('GET', route, undefined, tag ? { 'If-None-Match': tag } : {});
  const tag = (await list('/api/artifacts')).headers.get('etag');
  assert.equal((await list('/api/artifacts', tag)).status, 304);
  // A filtered view holds less, so the whole list's tag must not match it.
  assert.equal((await list('/api/artifacts?tag=first-file', tag)).status, 200);

  const metaPath = path.join(srv.dataDir, 'artifacts', 'first-file', 'meta.json');
  const meta = JSON.parse(await fs.readFile(metaPath, 'utf8'));
  await fs.writeFile(metaPath, JSON.stringify({ ...meta, title: 'New' }, null, 2));
  const changed = await list('/api/artifacts', tag);
  assert.equal(changed.status, 200);
  assert.equal((await changed.json()).find((a) => a.slug === 'first-file').title, 'New');
});

test('a failed gzip response does not give a retry the ETag for the file list', async (t) => {
  const hook = `
    import zlib from 'node:zlib';
    import { syncBuiltinESMExports } from 'node:module';
    const gzip = zlib.gzip;
    let fail = true;
    zlib.gzip = function (input, opts, callback) {
      if (!fail || !input.includes('retry-file')) return gzip.apply(this, arguments);
      fail = false;
      queueMicrotask(() => callback(new Error('test gzip failure')));
    };
    syncBuiltinESMExports();
  `;
  const srv = await startServer({ NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(hook) });
  t.after(() => srv.stop());
  const api = '/api/artifacts';
  for (let i = 0; i < 6; i++) {
    assert.equal((await srv.api('POST', api, { slug: 'retry-file-' + i, type: 'md', content: '# x' })).status, 201);
  }
  const list = (tag) => srv.api('GET', api, undefined, {
    'Accept-Encoding': 'gzip', 'X-Refresh': '1', 'If-None-Match': tag,
  });
  const failed = await list('"old"');
  assert.equal(failed.status, 500);
  await failed.text();
  const retry = await list(failed.headers.get('etag') ?? '"old"');
  assert.equal(retry.status, 200);
  assert.equal(retry.headers.get('content-encoding'), 'gzip');
  assert.equal((await retry.json()).length, 6);
  assert.notEqual(failed.headers.get('etag'), retry.headers.get('etag'));
  assert.equal((await list(retry.headers.get('etag'))).status, 304);
});

test('SQLite refresh sees a move on this server and an equal-length edit by another writer', async (t) => {
  const srv = await startServer({ STORAGE_BACKEND: 'sqlite' });
  t.after(() => srv.stop());
  const api = '/api/artifacts';
  const projects = async () => (await (await srv.api('GET', '/api/projects')).json()).map((row) => row.path);
  const refresh = (tag) => srv.api('GET', api, undefined, { 'If-None-Match': tag });
  await srv.api('POST', api, { slug: 'one', type: 'md', content: 'x', project: 'Old' });
  const tag = (await srv.api('GET', api)).headers.get('etag');
  assert.equal((await refresh(tag)).status, 304);
  assert.deepEqual(await projects(), ['Old']);

  await srv.api('PATCH', api + '/one', { project: 'New' });
  const moved = await refresh(tag);
  assert.equal((await moved.json())[0].project, 'New');
  assert.deepEqual(await projects(), ['New']);

  const db = new DatabaseSync(path.join(srv.dataDir, 'artifacts.db'));
  try {
    // A table in the file can shadow SQLite's built-in pragma_data_version.
    db.exec('CREATE TABLE pragma_data_version AS SELECT 1 AS data_version');
    assert.deepEqual(await projects(), ['New']);
    assert.equal((await refresh(moved.headers.get('etag'))).status, 304);
    db.exec("UPDATE artifacts SET data = CAST(replace(CAST(data AS TEXT), 'New', 'Two') AS BLOB) WHERE key = 'one/meta.json'");
  } finally {
    db.close();
  }
  assert.deepEqual(await projects(), ['Two']);
  const edited = await refresh(moved.headers.get('etag'));
  assert.equal((await edited.json())[0].project, 'Two');
});
