// Lists reuse the records they read before (storage/library.js). These check that a reused list
// never hides a change, and that the list route never answers 304 for an answer that changed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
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
  assert.equal(reused.find((row) => row.slug === 'one-file'), stamped.find((row) => row.slug === 'one-file'));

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
