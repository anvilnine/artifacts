import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createZipSites, siteRoot } from '../lib/zip-site.js';
import { readFile } from 'node:fs/promises';
import AdmZip from 'adm-zip';
import { startServer } from './helpers/server.js';

function zip(files) {
  const archive = new AdmZip();
  for (const [name, body] of Object.entries(files)) archive.addFile(name, Buffer.from(body));
  return archive.toBuffer();
}

test('replace a private zip without breaking bookmarks, views or settings', async (t) => {
  const s = await startServer();
  t.after(() => s.stop());
  const headers = { 'Content-Type': 'application/zip' };
  const create = await s.api('POST', '/api/artifacts/zip?slug=album&project=Summer&tags=trip&expiresAt=2099-01-01',
    zip({ 'index.html': 'first', 'old.txt': 'old' }), headers);
  assert.equal(create.status, 201);
  const { url } = await create.json();
  const metadata = async () => JSON.parse(await readFile(s.dataDir + '/artifacts/album/meta.json', 'utf8'));
  const before = await metadata();
  const exchange = () => fetch(url, { redirect: 'manual' });
  const cookie = (await exchange()).headers.get('set-cookie').split(';')[0];
  const view = (path) => fetch(s.base + '/a/album/' + path, { headers: { cookie } });
  const replace = (body) => s.api('PUT', '/api/artifacts/album/zip?ttl=60', body, headers);
  assert.equal((await replace(zip({ 'bad.txt': 'no index' }))).status, 400);
  assert.equal(await (await view('?raw=1')).text(), 'first');
  assert.equal(await (await view('old.txt')).text(), 'old');

  const next = zip({ 'index.html': 'second', 'day/index.html': 'day', '404.html': 'gone' });
  const replaced = await replace(next);
  assert.equal(replaced.status, 200);
  assert.equal((await replaced.json()).files, 3);
  const after = await metadata();
  for (const field of ['tokenEpoch', 'visibility', 'tags', 'project', 'expiresAt', 'createdAt']) {
    assert.deepEqual(after[field], before[field], field);
  }
  assert.equal((await exchange()).status, 302);
  assert.equal(await (await view('?raw=1')).text(), 'second');
  assert.equal(await (await view('day')).text(), 'day');
  const old = await view('old.txt');
  assert.equal(old.status, 404);
  assert.equal(await old.text(), 'gone');
  assert.equal((await s.api('PUT', '/api/artifacts/absent/zip', next, headers)).status, 404);
  await s.api('POST', '/api/artifacts', { slug: 'page', content: 'page' });
  assert.equal((await s.api('PUT', '/api/artifacts/page/zip', next, headers)).status, 400);

  const copy = await s.api('POST', '/api/artifacts/album/duplicate', { slug: 'copy', visibility: 'public' });
  assert.equal(copy.status, 201);
  assert.equal(await (await fetch(s.base + '/a/copy/day/')).text(), 'day');
  assert.equal((await s.api('PATCH', '/api/artifacts/album', { rotateToken: true })).status, 200);
  assert.equal((await exchange()).status, 404);
  assert.equal((await view('day')).status, 404);
});

test('storage errors during a zip upload leave the old site live', async () => {
  const previous = { slug: 'legacy', type: 'zip', tokenEpoch: 42 };
  const original = JSON.stringify(previous, null, 2);
  for (const failure of ['second file', 'meta.json', 'flush']) {
    const data = new Map([['legacy/meta.json', original], ['legacy/site/index.html', 'old']]);
    let failed = false;
    const fail = (step) => {
      if (!failed && failure === step) {
        failed = true;
        throw new Error('storage failed');
      }
    };
    const sites = createZipSites({
      async put(key, value) {
        if (key.endsWith('/meta.json')) fail('meta.json');
        if (key.endsWith('/asset.txt')) fail('second file');
        data.set(key, value);
      },
      async flush() {
        assert.deepEqual(sites.visible('legacy', JSON.parse(data.get('legacy/meta.json'))), previous);
        fail('flush');
      },
      async deleteSlug(root) {
        for (const key of data.keys()) if (key.startsWith(root + '/')) data.delete(key);
      },
    });
    await assert.rejects(sites.publish(previous, { ...previous }, [
      { relPath: 'index.html', data: 'new' }, { relPath: 'asset.txt', data: 'asset' },
    ]), /storage failed/);
    assert.equal(data.get('legacy/meta.json'), original);
    assert.equal(data.get('legacy/site/index.html'), 'old');
    assert.equal(data.size, 2);
  }
});

test('an in-flight request can finish reading a legacy ZIP across a replacement', async () => {
  const data = new Map([['legacy/site/index.html', 'old']]);
  const previous = { slug: 'legacy', type: 'zip' };
  const deleted = Promise.withResolvers();
  const sites = createZipSites({
    async put(key, value) { data.set(key, value); },
    async deleteSlug(root) {
      for (const key of data.keys()) if (key.startsWith(root + '/')) data.delete(key);
      deleted.resolve(root);
    },
  });
  const response = new EventEmitter();
  sites.track({ params: { slug: 'legacy' } }, response, () => {});
  await sites.publish(previous, { ...previous }, [{ relPath: 'index.html', data: 'new' }]);
  const active = JSON.parse(data.get('legacy/meta.json'));
  assert.equal(data.get(siteRoot(active) + '/index.html'), 'new');
  assert.equal(data.get(siteRoot(previous) + '/index.html'), 'old');
  response.emit('close');
  assert.equal(await deleted.promise, 'legacy/site');
  assert.equal(data.size, 2);
});

test('a reader that never finishes cannot keep a replaced site on disk', async () => {
  const gone = [];
  let left;
  const deleted = new Promise((resolve) => { left = resolve; });
  const storage = { put: async () => {}, deleteSlug: async (root) => { gone.push(root); left(); } };
  const sites = createZipSites(storage, { readerGraceMs: 1 });
  sites.track({ params: { slug: 'album' } }, new EventEmitter(), () => {});
  const old = { slug: 'album', type: 'zip', siteId: '0'.repeat(36), bytes: 5, files: 2 };
  await sites.publish(old, { ...old }, []);
  assert.deepEqual(sites.retired(), [{ bytes: 5, files: 2 }], 'counted while it is still there');
  await deleted;
  await new Promise(setImmediate);
  assert.deepEqual(gone, [siteRoot(old)]);
  assert.deepEqual(sites.retired(), []);
});

test('a site folder a crash left behind is removed once it is old, and a live one never is', async () => {
  const hour = 3_600_000;
  const id = (n) => String(n).repeat(8) + '-0000-0000-0000-000000000000';
  const ages = { [`album/site-${id(1)}/index.html`]: 9 * hour, [`album/site-${id(2)}/index.html`]: 9 * hour, [`album/site-${id(3)}/index.html`]: 0, 'album/meta.json': 9 * hour, 'album/versions/x': 9 * hour };
  const gone = [];
  const sites = createZipSites({
    listKeys: async () => Object.keys(ages), head: async (key) => ({ size: 1, mtime: 10 * hour - ages[key] }), deleteSlug: async (root) => { gone.push(root); },
  });
  await sites.sweep([{ slug: 'album', type: 'zip', siteId: id(9) }], { now: 10 * hour });
  assert.deepEqual(gone, [], 'a record that names a missing folder deletes nothing');
  await sites.sweep([{ slug: 'album', type: 'zip', siteId: id(1) }], { now: 10 * hour });
  assert.deepEqual(gone, [`album/site-${id(2)}`]);
});
