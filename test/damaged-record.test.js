// A record that does not parse still holds its address: nothing may publish over the files beside it.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';

import { fixture } from './helpers/app-builds.js';
import { startServer } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

// Each case has its own server, so four run at once.
describe('damaged records', { concurrency: 4 }, () => {
  test('no way in writes over a file with a damaged record', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    const folder = path.join(server.dataDir, 'artifacts', 'notes');
    await server.api('POST', '/api/artifacts', { slug: 'notes', type: 'md', content: 'mine' });
    await server.api('POST', '/api/artifacts', { slug: 'other', type: 'md', content: 'other' });
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('site'));

    for (const damaged of ['{"slug":"no', 'null', '']) {
      await writeFile(path.join(folder, 'meta.json'), damaged);
      const answers = [
        await server.api('POST', '/api/artifacts', { slug: 'notes', type: 'md', content: 'new' }),
        await server.api('POST', '/api/artifacts/zip?slug=notes', zip.toBuffer(), { 'Content-Type': 'application/zip' }),
        await server.api('POST', '/api/artifacts/app?slug=notes', fixture('sample.apk')),
        await server.api('POST', '/api/artifacts/other/duplicate', { slug: 'notes' }),
        await server.api('PATCH', '/api/artifacts/other', { slug: 'notes' }),
      ];
      assert.deepEqual(answers.map((r) => r.status), [409, 409, 409, 409, 409], damaged);
      assert.equal(await readFile(path.join(folder, 'source.md'), 'utf8'), 'mine');
      assert.equal(await readFile(path.join(folder, 'meta.json'), 'utf8'), damaged);
      assert.deepEqual((await readdir(folder)).sort(), ['meta.json', 'source.md']);
    }
    assert.equal(await (await server.api('GET', '/api/artifacts/other/source')).text(), 'other');
  });

  test('nothing replaces a file whose record names another one', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    const at = (...parts) => path.join(server.dataDir, 'artifacts', ...parts);
    for (const slug of ['notes', 'other']) await server.api('POST', '/api/artifacts', { slug, type: 'md', content: slug });
    for (const slug of ['build', 'spare']) await server.api('POST', `/api/artifacts/app?slug=${slug}`, fixture('sample.apk'));
    for (const [from, to] of [['other', 'notes'], ['spare', 'build']]) await writeFile(at(to, 'meta.json'), await readFile(at(from, 'meta.json')));
    const before = await readFile(at('build', 'meta.json'), 'utf8');
    const answers = [
      await server.api('PUT', '/api/artifacts/notes', { type: 'md', content: 'new' }),
      await server.api('PUT', '/api/artifacts/build/app', fixture('sample.apk')),
      await server.api('PUT', '/api/artifacts/build/app/installable', fixture('sample.apk')),
    ];
    for (const res of answers) assert.deepEqual([res.status, (await res.json()).code], [409, 'record_damaged']);
    assert.equal(await readFile(at('notes', 'source.md'), 'utf8'), 'notes');
    assert.equal(await readFile(at('build', 'meta.json'), 'utf8'), before);
    assert.equal((await server.api('PUT', '/api/artifacts/other', { type: 'md', content: 'new' })).status, 200);

    // A rename that stopped names the old address too. A replace finishes it and goes through.
    const stopped = { ...JSON.parse(await readFile(at('other', 'meta.json'), 'utf8')), renamingTo: 'moved' };
    await rename(at('other'), at('moved'));
    await writeFile(at('moved', 'meta.json'), JSON.stringify(stopped));
    assert.equal((await server.api('PUT', '/api/artifacts/moved', { type: 'md', content: 'newer' })).status, 200);
    assert.equal(JSON.parse(await readFile(at('moved', 'meta.json'), 'utf8')).slug, 'moved');
  });

  test('a file deleted for good is in no download while its folder is still there', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    for (const slug of ['ended', 'kept']) {
      await server.api('POST', '/api/artifacts', { slug, type: 'md', content: slug });
      await server.api('POST', `/api/artifacts/${slug}/trash`);
    }
    const record = path.join(server.dataDir, 'artifacts', 'ended', 'meta.json');
    const meta = JSON.parse(await readFile(record, 'utf8'));
    // What a permanent delete stores before it removes the files.
    await writeFile(record, JSON.stringify({ ...meta, trashedAt: new Date(0).toISOString() }));
    assert.equal((await server.api('GET', '/api/trash/ended/source')).status, 404);
    assert.equal((await server.api('GET', '/api/trash/kept/source')).status, 200);
    const zip = new AdmZip(Buffer.from(await (await server.api('GET', '/api/export')).arrayBuffer()));
    assert.deepEqual(JSON.parse(zip.readAsText('files.json')).files.map((file) => file.slug), ['kept']);
  });

  test('a rename goes to an address where only files without a record are left', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    const left = path.join(server.dataDir, 'artifacts', 'left');
    await server.api('POST', '/api/artifacts', { slug: 'notes', type: 'md', content: 'mine' });
    await mkdir(left);
    await writeFile(path.join(left, 'source.md'), 'left over');
    assert.equal((await server.api('PATCH', '/api/artifacts/notes', { slug: 'left' })).status, 200);
    assert.equal(await (await server.api('GET', '/api/artifacts/left/source')).text(), 'mine');
    assert.deepEqual((await readdir(left)).sort(), ['meta.json', 'source.md']);
  });

  test('a file that an old version lost halfway through a rename comes back, turned off', async (t) => {
    const DATA_DIR = await tmpDir();
    const folder = (...parts) => path.join(DATA_DIR, 'artifacts', ...parts);
    const record = (slug, createdAt) => JSON.stringify({ slug, type: 'md', title: 'Lost', createdAt, updatedAt: createdAt });
    const day = '2026-01-01T00:00:00.000Z';
    // `two` was renamed from `one`. `copy` was made by hand and its original is there.
    for (const [name, slug] of [['two', 'one'], ['copy', 'kept'], ['kept', 'kept']]) {
      await mkdir(folder(name), { recursive: true });
      await writeFile(folder(name, 'source.md'), name);
      await writeFile(folder(name, 'meta.json'), record(slug, day));
    }
    // One damaged record must not stop the search for the others.
    await mkdir(folder('empty'));
    await writeFile(folder('empty', 'meta.json'), '');
    const server = await startServer({ DATA_DIR, FIRST_SWEEP_MS: '10' });
    t.after(() => server.stop());
    for (let i = 0; i < 200 && !server.output().includes('Found "two" again'); i++) await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(await (await server.api('GET', '/api/artifacts/two/source')).text(), 'two');
    const two = JSON.parse(await readFile(folder('two', 'meta.json'), 'utf8'));
    assert.deepEqual([two.slug, two.disabled], ['two', true]);
    assert.equal(await readFile(folder('copy', 'meta.json'), 'utf8'), record('kept', day));
  });

  test('a stored non-text title falls back to the slug on the page and in search', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    const slug = 'old-title';
    const published = await server.api('POST', '/api/artifacts', { slug, content: '# Hello', type: 'md', visibility: 'public' });
    assert.equal(published.status, 201);
    const record = path.join(server.dataDir, 'artifacts', slug, 'meta.json');
    const meta = JSON.parse(await readFile(record, 'utf8'));
    await writeFile(record, JSON.stringify({ ...meta, title: { x: '1' } }));
    const page = await fetch(`${server.base}/a/${slug}`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /<title>old-title<\/title>/);
    const list = await server.api('GET', '/api/artifacts?q=old-title');
    assert.equal(list.status, 200);
    assert.equal((await list.json()).find((item) => item.slug === slug)?.title, slug);
    assert.equal((await server.api('GET', '/api/export')).status, 200);
    // No title was always the same as an empty one.
    const without = await server.api('POST', '/api/artifacts', { slug: 'no-title', content: '# Hello', type: 'md', title: null });
    assert.equal(without.status, 201);
  });
});
