// A record that does not parse still holds its address: nothing may publish over the files beside it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import AdmZip from 'adm-zip';

import { fixture } from './helpers/app-builds.js';
import { startServer } from './helpers/server.js';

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
  ];
  assert.deepEqual(answers.map((r) => r.status), [409, 409]);
  assert.equal(await readFile(at('notes', 'source.md'), 'utf8'), 'notes');
  assert.equal(await readFile(at('build', 'meta.json'), 'utf8'), before);
  assert.equal((await server.api('PUT', '/api/artifacts/other', { type: 'md', content: 'new' })).status, 200);
});
