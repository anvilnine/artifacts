import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createZipSites, siteRoot } from '../lib/zip-site.js';
import fs, { readFile } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { startServer } from './helpers/server.js';

function zip(files) {
  const archive = new AdmZip();
  for (const [name, body] of Object.entries(files)) archive.addFile(name, Buffer.from(body));
  return archive.toBuffer();
}

// Each case has its own server, so four run at once.
describe('replacing a site', { concurrency: 4 }, () => {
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
        async getBuffer(key) { return data.get(key); },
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
      async getBuffer(key) { return data.get(key); },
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
    const storage = { getBuffer: async () => null, put: async () => {}, deleteSlug: async (root) => { gone.push(root); left(); } };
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

  test('at start the sweep takes only folders nothing needs', async (t) => {
    // Only the second server may sweep: an early sweep by this one would pass the test for it.
    const first = await startServer({ FIRST_SWEEP_MS: '60000' });
    t.after(() => first.stop());
    const root = path.join(first.dataDir, 'artifacts');
    const at = (...parts) => path.join(root, ...parts);
    const read = async (slug) => JSON.parse(await fs.readFile(at(slug, 'meta.json'), 'utf8'));
    for (const slug of ['album', 'broken', 'done']) {
      await first.api('POST', `/api/artifacts/zip?slug=${slug}`, zip({ 'index.html': 'live' }), { 'Content-Type': 'application/zip' });
      await fs.cp(at(slug, `site-${(await read(slug)).siteId}`), at(slug, 'site'), { recursive: true });
    }
    const { revision: expectedRevision } = await (await first.api('POST', '/api/artifacts', { slug: 'page', type: 'md', content: 'A' })).json();
    const pin = await (await first.api('POST', '/api/artifacts/page/pins', { expectedRevision })).json();
    await first.api('PUT', '/api/artifacts/page', { type: 'md', content: 'B' });
    const live = `site-${(await read('album')).siteId}`;
    // A folder copied by hand names the album and an older site of it. That says nothing about the album.
    await fs.mkdir(at('a-copy'));
    await fs.writeFile(at('a-copy', 'meta.json'), JSON.stringify({ ...(await read('album')), siteId: undefined }));
    await fs.writeFile(at('broken', 'meta.json'), '{"slug":"bro');
    const old = new Date(Date.now() - 5 * 3_600_000);
    for (const file of await fs.readdir(root, { recursive: true })) await fs.utimes(at(file), old, old);
    // start.json is the server's own note, which it may add as it starts.
    const kept = async () => (await fs.readdir(root, { recursive: true })).filter((file) => !/^(album|done)\/site(\/|$)/.test(file) && file !== 'start.json').sort();
    const before = await kept();

    const server = await startServer({ DATA_DIR: first.dataDir, FIRST_SWEEP_MS: '10' });
    t.after(() => server.stop());
    // Records are swept in the order the folders are listed, so ask until both left-over sites are gone.
    const gone = async (slug) => fs.stat(at(slug, 'site')).then(() => false, () => true);
    for (let n = 0; n < 100 && !((await gone('album')) && (await gone('done'))); n++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual([await gone('album'), await gone('done')], [true, true]);
    assert.deepEqual(await kept(), before);
    assert.equal(await fs.readFile(at('album', live, 'index.html'), 'utf8'), 'live');
    assert.equal((await fetch(pin.url.replace(first.base, server.base), { redirect: 'manual' })).status, 302);
  });

  test('a copy takes the live site and its picture, and no replaced folder', async (t) => {
    const s = await startServer();
    t.after(() => s.stop());
    const at = (...parts) => path.join(s.dataDir, 'artifacts', ...parts);
    const files = { 'index.html': 'live', 'meta.json': 'mine', 'versions/one.html': 'one' };
    await s.api('POST', '/api/artifacts/zip?slug=album', zip(files), { 'Content-Type': 'application/zip' });
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    assert.equal((await s.api('PUT', '/api/artifacts/album/preview', png, { 'Content-Type': 'image/png' })).status, 200);
    const live = `site-${JSON.parse(await readFile(at('album', 'meta.json'), 'utf8')).siteId}`;
    const names = async (slug) => (await fs.readdir(at(slug), { recursive: true })).sort();
    await s.api('POST', '/api/artifacts/album/duplicate', { slug: 'plain' });
    for (const old of ['site', 'site-00000000-0000-4000-8000-000000000001']) {
      await fs.mkdir(at('album', old));
      await fs.writeFile(at('album', old, 'index.html'), 'old');
    }
    await fs.writeFile(at('album', 'preview.webp'), 'old');
    assert.equal((await s.api('POST', '/api/artifacts/album/duplicate', { slug: 'copy' })).status, 201);
    assert.deepEqual(await names('copy'), await names('plain'));
    for (const [name, body] of Object.entries(files)) assert.equal(await readFile(at('copy', live, name), 'utf8'), body);
    assert.deepEqual(Buffer.from(await (await s.api('GET', '/api/artifacts/copy/preview')).arrayBuffer()), png);
  });
});
