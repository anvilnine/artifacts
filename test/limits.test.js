// Optional limits: how much one install holds, what it accepts, and the two paused modes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

import { createLimits } from '../lib/limits.js';
import { startServer } from './helpers/server.js';
import { fixture } from './helpers/app-builds.js';
import { tmpDir } from './helpers/tmp.js';

const KB = 1024;
const MB = 1024 * KB;

// A store that holds only sizes, which is all the limits read.
function shelf() {
  const metas = new Map();
  const sizes = new Map();
  return {
    storage: { head: async (key) => (sizes.has(key) ? { size: sizes.get(key) } : null) },
    listMetas: async () => [...metas.values()],
    add(slug, size, extra = {}) {
      metas.set(slug, { slug, type: 'md', updatedAt: `${slug}-1`, ...extra });
      sizes.set(`${slug}/source.md`, size);
    },
  };
}

const refused = (status) => (err) => err.status === status;

test('two uploads that only fit one at a time: exactly one lands', async () => {
  const held = shelf();
  const limits = createLimits({ env: { STORAGE_LIMIT_MB: '1' }, ...held });
  const put = (slug) => limits.write({ bytes: 600 * KB, isNew: true }, async () => held.add(slug, 600 * KB));
  const done = await Promise.allSettled([put('one'), put('two')]);
  assert.deepEqual(done.map((r) => r.status), ['fulfilled', 'rejected']);
  assert.equal(done[1].reason.status, 413);
  assert.equal((await limits.usage()).files, 1);
});

test('an upload that fails gives its place back', async () => {
  const held = shelf();
  const limits = createLimits({ env: { MAX_LIVE_FILES: '1' }, ...held });
  await assert.rejects(limits.write({ bytes: 1, isNew: true }, async () => { throw new Error('disk'); }), /disk/);
  await limits.write({ bytes: 1, isNew: true }, async () => held.add('one', 1));
  await assert.rejects(limits.write({ bytes: 1, isNew: true }, async () => {}), refused(409));
});

test('old versions, previews and Trash count toward storage, and Trash does not count as a live file', async () => {
  const held = shelf();
  held.add('live', 200 * KB, {
    versions: [{ id: '0'.repeat(36), type: 'md', updatedAt: 'x', size: 300 * KB }],
    preview: { type: 'image/png', size: 100 * KB, updatedAt: 'x', source: 'upload' },
  });
  held.add('gone', 300 * KB, { trashedAt: '2026-01-01T00:00:00.000Z' });
  const limits = createLimits({ env: { STORAGE_LIMIT_MB: '1', MAX_LIVE_FILES: '2' }, ...held });
  const { bytes, files, parts } = await limits.usage();
  assert.equal(files, 1);
  assert.equal(Object.values(parts).reduce((total, n) => total + n, 0), bytes);
  // Each kind of thing lands in its own part, or the owner deletes the wrong one.
  for (const [part, min] of [['current', 200], ['versions', 300], ['previews', 100], ['trash', 300]]) {
    assert.ok(parts[part] >= min * KB && parts[part] < (min + 20) * KB, `${part} ${parts[part]}`);
  }
  // Six stored objects, each with the 4 KB it can take on disk, and the two records themselves.
  assert.ok(bytes > 900 * KB + 6 * 4096 && bytes < 900 * KB + 6 * 4096 + KB, String(bytes));
  await assert.rejects(limits.write({ bytes: 200 * KB, isNew: true }, async () => {}), refused(413));
});

test('small files cannot fill the disk while the total stays low', async () => {
  const held = shelf();
  const limits = createLimits({ env: { STORAGE_LIMIT_MB: '1' }, ...held });
  let landed = 0;
  for (let i = 0; i < 50; i++) {
    const site = { type: 'zip', bytes: 100, files: 99, trashedAt: 'x' };
    await limits.write({ bytes: 100, files: 99, isNew: true }, async () => { held.add(`tiny-${i}`, 0, site); landed++; }).catch(() => {});
  }
  assert.ok(landed * 100 * 4096 <= MB, `${landed} sites of 100 objects in 1 MB`);
});

test('a replaced site still on disk counts until it is gone', async () => {
  const held = shelf();
  let waiting = [{ bytes: 900 * KB, files: 1 }];
  const limits = createLimits({ env: { STORAGE_LIMIT_MB: '1' }, ...held, retired: () => waiting });
  const put = () => limits.write({ bytes: 200 * KB, isNew: true }, async () => {});
  await assert.rejects(put(), refused(413));
  waiting = [];
  await put();
});

test('a setting nobody can act on stops the server at start', () => {
  for (const env of [{ STORAGE_LIMIT_MB: '1.5 GB' }, { MAX_LIVE_FILES: '0' }, { ALLOWED_TYPES: 'html,word' }, { SERVICE_MODE: 'paused' }]) {
    assert.throws(() => createLimits({ env, ...shelf() }), new RegExp(Object.keys(env)[0]), JSON.stringify(env));
  }
});

function site(files) {
  const zip = new AdmZip();
  for (const [name, text] of Object.entries(files)) zip.addFile(name, Buffer.from(text));
  return zip.toBuffer();
}

test('formats, file count, body size and zip size are held over HTTP and MCP', async (t) => {
  const server = await startServer({
    ALLOWED_TYPES: 'html,md,zip', MAX_LIVE_FILES: '2', UPLOAD_MAX_MB: '1', ZIP_MAX_FILES: '2', ZIP_MAX_UNPACKED_MB: '1',
  });
  t.after(() => server.stop());
  const publish = (body) => server.api('POST', '/api/artifacts', { type: 'md', content: '# hi', ...body });
  const mcp = async (name, args) => {
    const res = await server.api('POST', '/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }, { Accept: 'application/json, text/event-stream' });
    return res.text();
  };

  assert.equal((await server.api('POST', '/api/artifacts/app', fixture('sample.apk'))).status, 403);
  assert.equal((await publish({ type: 'redirect', content: 'https://example.com' })).status, 403);
  assert.match(await mcp('publish_artifact', { type: 'redirect', content: 'https://example.com' }), /"isError":true/);

  assert.equal((await publish({ slug: 'first' })).status, 201);
  assert.equal((await server.api('PUT', '/api/artifacts/first', { type: 'redirect', content: 'https://example.com' })).status, 403, 'a replace cannot change to a refused format');
  assert.equal((await server.api('POST', '/api/artifacts/zip?slug=site', site({ 'index.html': 'a', 'a.css': 'b', 'b.css': 'c' }), { 'Content-Type': 'application/zip' })).status, 400);
  assert.equal((await server.api('POST', '/api/artifacts/zip?slug=site', site({ 'index.html': 'a'.repeat(1.1 * MB) }), { 'Content-Type': 'application/zip' })).status, 400);
  assert.equal((await publish({ content: 'x'.repeat(1.1 * MB) })).status, 413);
  // Quotes double in JSON. The file is what counts, and not the request around it.
  const quoted = await publish({ slug: 'quoted', content: '"'.repeat(0.9 * MB) });
  assert.equal(quoted.status, 201);
  await server.api('DELETE', '/api/artifacts/quoted');
  assert.equal((await server.api('POST', '/api/artifacts/zip?slug=site', site({ 'index.html': 'a' }), { 'Content-Type': 'application/zip' })).status, 201);

  await t.test('at the file limit a new file is refused by every door and a replace still works', async () => {
    // A full library and a taken name share a status. The code is what keeps a client from retrying under another name.
    const full = await publish({ slug: 'third' });
    assert.equal(full.status, 409);
    assert.equal((await full.json()).code, 'no_room_files');
    assert.equal((await (await publish({ slug: 'first' })).json()).code, 'name_taken');
    assert.equal((await server.api('POST', '/api/artifacts/first/duplicate', {})).status, 409);
    assert.match(await mcp('publish_artifact', { type: 'md', content: '# hi' }), /"isError":true/);
    assert.equal((await server.api('PUT', '/api/artifacts/first', { type: 'md', content: '# two' })).status, 200);
  });

  await t.test('Trash frees a place, and a restore needs one', async () => {
    assert.equal((await server.api('POST', '/api/artifacts/first/trash')).status, 200);
    assert.equal((await publish({ slug: 'third' })).status, 201);
    assert.equal((await server.api('POST', '/api/trash/first/restore')).status, 409);
  });
});

test('a closed server still gives the owner every file', async (t) => {
  const data = await tmpDir();
  const first = await startServer({ DATA_DIR: data });
  let running = true;
  t.after(() => running && first.stop());
  for (const [slug, change] of [['turned-off', { disabled: true }], ['ran-out', { expiresAt: '2020-01-01' }]]) {
    assert.equal((await first.api('POST', '/api/artifacts', { slug, type: 'md', content: `# ${slug}`, visibility: 'public' })).status, 201);
    assert.equal((await first.api('PATCH', `/api/artifacts/${slug}`, change)).status, 200);
  }
  await first.stop();
  running = false;
  const closed = await startServer({ DATA_DIR: data, SERVICE_MODE: 'closed' });
  t.after(() => closed.stop());
  for (const slug of ['turned-off', 'ran-out']) {
    assert.equal(await (await closed.api('GET', `/api/artifacts/${slug}/source`)).text(), `# ${slug}`);
    assert.equal((await fetch(`${closed.base}/a/${slug}/source`)).status, 404);
  }
  assert.equal((await closed.api('GET', '/api/export')).status, 200);
});

test('no write goes over the storage limit by what it adds around its content', async (t) => {
  const server = await startServer({ STORAGE_LIMIT_MB: '1', DEFAULT_VISIBILITY: 'public' });
  t.after(() => server.stop());
  const json = async (...args) => (await server.api(...args)).json();
  const free = async () => { const { limits } = await json('GET', '/api/usage'); return limits.limitBytes - limits.bytes; };
  const zip = (names) => server.api('POST', '/api/artifacts/zip?slug=site', site(Object.fromEntries(names.map((name) => [name, '']))), { 'Content-Type': 'application/zip' });
  const tooMany = await zip(['index.html', ...Array.from({ length: 255 }, (_, n) => `${n}.css`)]);
  assert.equal(tooMany.status, 413, 'empty files');
  assert.equal((await tooMany.json()).code, 'no_room_storage');

  for (const slug of ['small', 'draft']) await server.api('POST', '/api/artifacts', { slug, type: 'md', content: 'x' });
  // The first filler shows what a file takes beyond its text. The second leaves exactly 8,200 bytes.
  const filler = (content) => server.api('POST', '/api/artifacts', { slug: 'filler', type: 'md', content });
  const before = await free();
  await filler('x');
  const around = before - await free() - 1;
  await server.api('DELETE', '/api/artifacts/filler');
  await filler('x'.repeat(before - around - 8200));
  assert.equal(await free(), 8200);

  assert.equal((await zip(['index.html'])).status, 413, 'the record of a new site');
  assert.equal((await server.api('POST', '/api/artifacts', { type: 'html', content: 'x' })).status, 413, 'a page is stored twice');
  assert.equal((await server.api('POST', '/api/artifacts/small/duplicate', {})).status, 413, 'a copy has a record too');
  assert.equal((await server.api('PUT', '/api/artifacts/draft', { type: 'md', content: 'y', title: 't'.repeat(9000) })).status, 413, 'a longer title');
  assert.equal(await free(), 8200, 'nothing refused was stored');
  assert.equal((await server.api('PUT', '/api/artifacts/draft', { type: 'md', content: 'y' })).status, 413, 'the version it keeps');
  assert.deepEqual((await json('GET', '/api/artifacts/draft/versions')).versions, []);
});

test('paused uploads keep links up, and a closed server keeps only sign-in and downloads', async (t) => {
  const env = { DEFAULT_VISIBILITY: 'public', PREVIEW_CHROMIUM: fileURLToPath(new URL('./helpers/fake-chromium.js', import.meta.url)) };
  const open = await startServer(env);
  t.after(() => open.stop());
  await open.api('POST', '/api/artifacts', { slug: 'page', type: 'html', content: '<p>mine</p>' });
  await open.api('POST', '/api/artifacts/zip?slug=site', site({ 'index.html': '<p>old</p>' }), { 'Content-Type': 'application/zip' });
  await open.api('PUT', '/api/artifacts/site/zip', site({ 'index.html': '<p>site</p>', 'css/a.css': 'p{}' }), { 'Content-Type': 'application/zip' });

  for (const mode of ['no_uploads', 'closed']) {
    await t.test(mode, async (t2) => {
      const server = await startServer({ ...env, SERVICE_MODE: mode, DATA_DIR: open.dataDir });
      t2.after(() => server.stop());
      assert.equal((await server.api('POST', '/api/artifacts', { type: 'html', content: '<p>new</p>' })).status, 403);
      assert.equal((await server.api('PUT', '/api/artifacts/page', { type: 'html', content: '<p>new</p>' })).status, 403);
      assert.equal((await server.api('POST', '/api/artifacts/page/duplicate', {})).status, 403);
      const links = mode === 'closed' ? 404 : 200;
      for (const route of ['/a/page', '/a/page?raw=1', '/a/page/source']) assert.equal((await fetch(server.base + route)).status, links, route);
      const picture = async () => Buffer.from(await (await server.api('GET', '/api/artifacts/page/preview')).arrayBuffer());
      const shown = await picture();
      assert.equal((await server.api('POST', '/api/artifacts/page/preview/refresh')).status, mode === 'closed' ? 403 : 200);
      assert.equal((await (await server.api('GET', '/api/config')).json()).previews.auto, mode !== 'closed');
      if (mode === 'closed') assert.deepEqual(await picture(), shown, 'the picture is not replaced by the closed door');
      const source = await server.api('GET', '/api/artifacts/page/source');
      assert.equal(await source.text(), '<p>mine</p>');
      const res = await server.api('GET', '/api/artifacts/site/source');
      assert.equal(res.status, 200, 'a zipped site can be taken out too');
      const files = new AdmZip(Buffer.from(await res.arrayBuffer())).getEntries().map((e) => [e.entryName, e.getData().toString()]);
      assert.deepEqual(files, [['css/a.css', 'p{}'], ['index.html', '<p>site</p>']]);
    });
  }
  const setup = await open.api('POST', '/api/auth/setup', { username: 'operator', password: 'correct-horse' });
  assert.equal(setup.status < 300, true);
  const closed = await startServer({ SERVICE_MODE: 'closed', DATA_DIR: open.dataDir });
  t.after(() => closed.stop());
  assert.equal((await closed.api('POST', '/api/auth/login', { username: 'operator', password: 'correct-horse' }, { Authorization: '' })).status, 200);
});
