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

test('a list shows a record edited on disk by another process, and a write of this server', async () => {
  const root = await tmpDir('artifacts-library-');
  const store = await createAt(root);
  const library = createLibraryReader(store);
  await store.put('one-file/meta.json', JSON.stringify({ slug: 'one-file', title: 'aaaa' }));
  await store.put('two-file/meta.json', JSON.stringify({ slug: 'two-file', title: 'bbbb' }));
  const first = await library.records();
  assert.deepEqual(titles(first), { 'one-file': 'aaaa', 'two-file': 'bbbb' });

  // Same length, same inode: only the file's own times tell.
  const file = await fs.open(path.join(root, 'one-file/meta.json'), 'r+');
  await file.write(JSON.stringify({ slug: 'one-file', title: 'cccc' }), 0);
  await file.close();
  const second = await library.records();
  assert.deepEqual(titles(second), { 'one-file': 'cccc', 'two-file': 'bbbb' });
  assert.notEqual(library.version(second), library.version(first));

  // A list that began before a write of this server is not handed to a request after it.
  const before = library.records();
  await store.put('two-file/meta.json', JSON.stringify({ slug: 'two-file', title: 'dddd' }));
  const after = await library.records();
  await before;
  assert.equal(titles(after)['two-file'], 'dddd');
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
