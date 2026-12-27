// Optional limits: how much one install holds, what it accepts, and the two paused modes.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AdmZip from 'adm-zip';

import { createLimits, recordSize } from '../lib/limits.js';
import { createPin } from '../lib/pins.js';
import { contentRevision } from '../lib/revision.js';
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
    sizes,
    storage: {
      head: async (key) => (sizes.has(key) ? { size: sizes.get(key) } : null),
      listKeys: async (folder) => [...sizes.keys()].filter((key) => key.startsWith(`${folder}/`)),
    },
    listMetas: async () => [...metas.values()],
    add(slug, size, extra = {}) {
      metas.set(slug, { slug, type: 'md', updatedAt: `${slug}-1`, ...extra });
      sizes.set(`${slug}/source.md`, size);
    },
  };
}

const refused = (status) => (err) => err.status === status;

// Each case has its own server or shelf, so four run at once.
describe('limits', { concurrency: 4 }, () => {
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

  test('pins, feedback and a file with a damaged record take up room', async () => {
    const held = shelf();
    const limits = createLimits({ env: { STORAGE_LIMIT_MB: '1' }, ...held });
    const room = async () => {
      const { bytes, parts } = await limits.usage();
      assert.equal(Object.values(parts).reduce((total, n) => total + n, 0), bytes, 'the parts add up');
      return bytes;
    };
    held.add('draft', 10);
    const bare = await room();
    held.add('draft', 10, { pins: [{ size: 300 * KB }], feedbackCount: 1 });
    held.sizes.set('draft/versions/pins/feedback.json', 100 * KB);
    assert.ok(await room() >= bare + 400 * KB);
    const { parts, history } = await limits.usage({ detail: true });
    // Under versions, the owner would be told to keep fewer of them, which frees none of this.
    assert.ok(parts.pins >= 400 * KB);
    assert.deepEqual([parts.versions, history], [0, null]);
    held.sizes.set('broken/source.md', 200 * KB).set('broken/versions/a', 200 * KB);
    const all = await held.listMetas();
    const damaged = createLimits({ env: { STORAGE_LIMIT_MB: '1' }, ...held, listMetas: async () => [...all, { slug: 'broken', record: '{', damaged: true }] });
    assert.ok((await damaged.usage()).bytes >= bare + 800 * KB);
    await assert.rejects(damaged.write({ bytes: 250 * KB }, async () => {}), refused(413));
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

  // The request may be twice the upload limit, so a PDF has to be measured after it is decoded.
  test('a PDF over the upload limit is refused, though its request fits', async (t) => {
    const server = await startServer({ UPLOAD_MAX_MB: '1' });
    t.after(() => server.stop());
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(1.2 * MB, 32), Buffer.from('\n%%EOF\n')]);
    assert.equal((await server.api('POST', '/api/artifacts', { type: 'pdf', content: pdf.toString('base64') })).status, 413);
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

  test('a pin is complete before its room is given back', async () => {
    const stored = new Map([['draft/source.md', Buffer.from('A')]]);
    const storage = { getBuffer: async (key) => stored.get(key) ?? null, put: async (key, data) => { stored.set(key, Buffer.from(data)); } };
    const meta = { slug: 'draft', type: 'md', title: 'Draft', updatedAt: new Date().toISOString() };
    let reserved, inside;
    const before = recordSize(meta);
    await createPin(storage, meta, { expectedRevision: contentRevision('md', Buffer.from('A')), feedback: true }, new Date(Date.now() + 60_000).toISOString(), async (type, added, work) => {
      reserved = added.record;
      await work();
      inside = stored.get('draft/meta.json').toString();
    });
    assert.equal(stored.get('draft/meta.json').toString(), inside, 'nothing is written after the room is given back');
    assert.equal(Buffer.byteLength(inside) - before, reserved);
    assert.equal(JSON.parse(inside).pins[0].feedback, true);
  });

  // Opens a pin link and returns what a reviewer's browser keeps.
  async function openPin(url) {
    const res = await fetch(url, { redirect: 'manual' });
    const page = url.split('?')[0], cookie = (res.headers.get('set-cookie') || '').split(';')[0];
    const token = /data-token="([^"]+)"/.exec(await (await fetch(page, { headers: { cookie } })).text())?.[1] ?? '';
    return { page, cookie, token };
  }
  const respond = ({ page, cookie, token }, note) => fetch(`${page}/feedback`, {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json', 'X-Answer-Token': token }, body: JSON.stringify({ note }),
  });

  test('at the storage limit every way in is refused and leaves the file, its history and its pins alone', async (t) => {
    const server = await startServer({ STORAGE_LIMIT_MB: '1', DEFAULT_VISIBILITY: 'public' });
    t.after(() => server.stop());
    const json = async (...args) => (await server.api(...args)).json();
    const item = '/api/artifacts/draft';
    await server.api('POST', '/api/artifacts', { slug: 'draft', type: 'md', content: 'A'.repeat(200 * KB) });
    const { revision: expectedRevision } = await json('PUT', item, { type: 'md', content: 'B'.repeat(200 * KB) });
    const pin = await json('POST', `${item}/pins`, { expectedRevision, feedback: true });
    const reviewer = await openPin(pin.url);
    const before = await json('GET', '/api/usage');
    assert.ok(before.limits.bytes > 600 * KB, 'the pinned copy counts');
    assert.equal((await server.api('POST', '/api/artifacts', { slug: 'filler', type: 'md', content: 'C'.repeat(1012 * KB - before.limits.bytes) })).status, 201);

    const state = async () => JSON.stringify([
      await json('GET', `${item}/versions`), await json('GET', `${item}/pins`), await (await server.api('GET', `${item}/source`)).text(),
      (await json('GET', '/api/usage')).limits,
    ].map((part) => (part.pins ? part.pins : part)));
    const held = await state();
    const { versions: [version] } = await json('GET', `${item}/versions`);
    assert.equal((await server.api('PUT', item, { type: 'md', content: 'D'.repeat(200 * KB), expectedRevision })).status, 413);
    assert.equal((await server.api('POST', `${item}/versions/${version.id}/restore`, { expectedRevision })).status, 413);
    assert.equal((await server.api('POST', `${item}/pins`, { expectedRevision })).status, 413);
    const answer = await respond(reviewer, 'x'.repeat(2000));
    assert.equal(answer.status, 409);
    assert.doesNotMatch(await answer.text(), /MB/, 'a reviewer does not learn how full the server is');
    assert.equal(await state(), held);
    assert.equal((await fetch(reviewer.page, { headers: { cookie: reviewer.cookie } })).status, 200);

    await t.test('writes of every kind at once all come back', async () => {
      await server.api('DELETE', '/api/artifacts/filler');
      const done = await Promise.all([
        server.api('PUT', item, { type: 'md', content: 'small' }), server.api('POST', `${item}/pins`, { expectedRevision }),
        respond(reviewer, 'one'), respond(reviewer, 'two'), server.api('POST', `${item}/duplicate`, { slug: 'copy' }),
        server.api('POST', `${item}/versions/${version.id}/restore`, {}), server.api('PATCH', item, { title: 'Draft' }),
      ]);
      assert.deepEqual(done.filter((res) => res.status >= 500).map((res) => res.status), []);
      assert.equal((await json('GET', `${item}/feedback`)).responses.length, 2);
    });
  });

  test('no write goes over the storage limit by what it adds around its content', async (t) => {
    const server = await startServer({ STORAGE_LIMIT_MB: '1', DEFAULT_VISIBILITY: 'public' });
    t.after(() => server.stop());
    const json = async (...args) => (await server.api(...args)).json();
    const free = async () => { const { limits } = await json('GET', '/api/usage'); return limits.limitBytes - limits.bytes; };
    const zip = (names) => server.api('POST', '/api/artifacts/zip?slug=site', site(Object.fromEntries(names.map((name) => [name, '']))), { 'Content-Type': 'application/zip' });
    const tooMany = await zip(['index.html', ...Array.from({ length: 255 }, (_, n) => `${n}.css`)]);
    assert.equal(tooMany.status, 413, 'empty files');
    const refused = await tooMany.json();
    assert.equal(refused.code, 'no_room_storage');
    // Trash and the earlier versions hold nothing here, so neither is offered as the way out.
    assert.doesNotMatch(refused.error, /Trash|earlier versions/);

    const { revision: old } = await json('POST', '/api/artifacts', { slug: 'draft', type: 'md', content: 'A', title: 't'.repeat(16 * KB) });
    const { revision: expectedRevision } = await json('PUT', '/api/artifacts/draft', { type: 'md', content: 'B' });
    const pin = await json('POST', '/api/artifacts/draft/pins', { expectedRevision, feedback: true });
    const reviewer = await openPin(pin.url);
    await server.api('POST', '/api/artifacts', { slug: 'small', type: 'md', content: 'x' });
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
    assert.equal((await server.api('POST', '/api/artifacts/draft/pins', { expectedRevision })).status, 413, 'a pin keeps the title');
    for (const [method, route, body] of [['PUT', '', { type: 'md', content: 'C'.repeat(9000) }], ['PUT', '', { type: 'md', content: 'C' }]]) {
      const res = await server.api(method, `/api/artifacts/draft${route}`, { ...body, expectedRevision: old });
      assert.deepEqual([res.status, (await res.json()).currentRevision], [409, expectedRevision], 'a stale revision is named on a full server too');
    }
    assert.equal((await server.api('PUT', '/api/artifacts/small', { type: 'md', content: 'y', title: 't'.repeat(9000) })).status, 413, 'a longer title');
    assert.equal((await server.api('PUT', '/api/artifacts/small', { type: 'md', content: 'y' })).status, 413, 'the version it keeps');
    assert.deepEqual((await json('GET', '/api/artifacts/small/versions')).versions, []);
    assert.equal(await free(), 8200, 'nothing refused was stored');

    await server.api('PATCH', '/api/artifacts/filler/versions', { limit: 1 });
    await server.api('PUT', '/api/artifacts/filler', { type: 'md', content: 'x' });
    const room = await free();
    await server.api('POST', '/api/artifacts', { slug: 'second', type: 'md', content: 'x'.repeat(room - around - 5120) });
    assert.equal((await respond(reviewer, 'n'.repeat(1000))).status, 409, 'the first response needs a file of its own');
    assert.ok(await free() >= 0);
  });

  test('a file with a damaged record still takes a place', async (t) => {
    const first = await startServer();
    t.after(() => first.stop());
    for (const slug of ['broken', 'whole']) await first.api('POST', '/api/artifacts', { slug, type: 'md', content: '# hi' });
    await writeFile(path.join(first.dataDir, 'artifacts', 'broken', 'meta.json'), '{"slug":"bro');
    const server = await startServer({ MAX_LIVE_FILES: '2', DATA_DIR: first.dataDir });
    t.after(() => server.stop());
    assert.equal((await server.api('POST', '/api/artifacts', { type: 'md', content: '# hi' })).status, 409);
    const { limits } = await (await server.api('GET', '/api/usage')).json();
    assert.deepEqual([limits.files, limits.damaged], [2, 1]);
    await server.api('POST', '/api/artifacts/whole/trash');
    assert.equal((await server.api('POST', '/api/artifacts', { slug: 'next', type: 'md', content: '# hi' })).status, 201);
    assert.equal((await server.api('POST', '/api/trash/whole/restore')).status, 409);
  });

  test('paused uploads keep links up, and a closed server keeps only sign-in and downloads', async (t) => {
    const env = { DEFAULT_VISIBILITY: 'public', PREVIEW_CHROMIUM: fileURLToPath(new URL('./helpers/fake-chromium.js', import.meta.url)) };
    const open = await startServer(env);
    t.after(() => open.stop());
    await open.api('POST', '/api/artifacts', { slug: 'page', type: 'html', content: '<p>mine</p>' });
    await open.api('POST', '/api/artifacts/zip?slug=site', site({ 'index.html': '<p>old</p>' }), { 'Content-Type': 'application/zip' });
    await open.api('POST', '/api/artifacts/app?slug=build', fixture('sample.apk'));
    const { revision: expectedRevision } = await (await open.api('PUT', '/api/artifacts/page', { type: 'html', content: '<p>mine</p>' })).json();
    const pin = await (await open.api('POST', '/api/artifacts/page/pins', { expectedRevision, feedback: true })).json();
    const { cookie } = await openPin(pin.url);
    const { versions: [version] } = await (await open.api('GET', '/api/artifacts/page/versions')).json();
    await open.api('PUT', '/api/artifacts/site/zip', site({ 'index.html': '<p>site</p>', 'css/a.css': 'p{}' }), { 'Content-Type': 'application/zip' });

    for (const mode of ['no_uploads', 'closed']) {
      await t.test(mode, async (t2) => {
        const server = await startServer({ ...env, SERVICE_MODE: mode, DATA_DIR: open.dataDir });
        t2.after(() => server.stop());
        assert.equal((await server.api('POST', '/api/artifacts', { type: 'html', content: '<p>new</p>' })).status, 403);
        assert.equal((await server.api('PUT', '/api/artifacts/page', { type: 'html', content: '<p>new</p>' })).status, 403);
        assert.equal((await server.api('POST', '/api/artifacts/page/duplicate', {})).status, 403);
        const links = mode === 'closed' ? 404 : 200;
        for (const route of ['/a/page', '/a/page?raw=1', '/a/page/source', '/a/build', '/a/build/app.apk']) assert.equal((await fetch(server.base + route)).status, links, route);
        const reviewer = { page: server.base + new URL(pin.url).pathname, cookie };
        for (const part of ['', '/view']) assert.equal((await fetch(reviewer.page + part, { headers: { cookie } })).status, links, 'pin' + part);
        assert.equal((await respond(reviewer, 'late')).status, mode === 'closed' ? 404 : 403);
        assert.equal((await server.api('POST', '/api/artifacts/page/pins', { expectedRevision })).status, 403);
        assert.equal((await server.api('POST', `/api/artifacts/page/versions/${version.id}/restore`, {})).status, 403);
        assert.equal((await (await server.api('GET', '/api/artifacts/page/feedback')).json()).responses.length, 0);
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

  test('usage still answers when the files cannot be counted', async (t) => {
    const server = await startServer({ MAX_LIVE_FILES: '5' });
    const folder = path.join(server.dataDir, 'artifacts');
    await chmod(folder, 0o300); // a file in it opens, the list of them does not
    t.after(async () => {
      await chmod(folder, 0o755);
      await server.stop();
    });
    const res = await server.api('GET', '/api/usage');
    assert.equal(res.status, 200);
    const { report, limits, reporting } = await res.json();
    assert.deepEqual([report, limits, reporting.enabled], [null, null, false]);
  });
});
