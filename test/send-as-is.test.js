// A picture and a pdf sent as their own bytes must be what the same file sent as base64 in JSON is.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import { request } from 'node:http';
import { join } from 'node:path';

import { startServer, TEST_KEY } from './helpers/server.js';
import { exif, exifSegment, gif, jpeg, png, webp } from './helpers/pictures.js';

const pdf = Buffer.from('%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const KINDS = {
  png: ['image', png()],
  jpeg: ['image', jpeg({ extra: [exifSegment(exif({ gps: true }))] })],
  webp: ['image', webp()],
  gif: ['image', gif()],
  pdf: ['pdf', pdf],
};

function client(srv) {
  const send = async (method, path, headers, body) => {
    const res = await fetch(srv.base + path, { method, headers: { Authorization: `Bearer ${TEST_KEY}`, ...headers }, body });
    return { status: res.status, data: await res.json() };
  };
  return {
    json: (method, path, fields, headers) => send(method, path, { 'Content-Type': 'application/json', ...headers }, JSON.stringify(fields)),
    bytes: (method, path, fields, file, headers) => send(method, `${path}?${new URLSearchParams(fields)}`, { 'Content-Type': 'application/octet-stream', ...headers }, file),
    list: async () => (await send('GET', '/api/artifacts', {})).data,
    source: async (slug) => Buffer.from(await (await fetch(`${srv.base}/api/artifacts/${slug}/source`, { headers: { Authorization: `Bearer ${TEST_KEY}` } })).arrayBuffer()),
  };
}
// An answer or a record without what is each file's own.
const same = (value) => JSON.parse(JSON.stringify(value ?? null, (key, v) => (['slug', 'url', 'title', 'createdAt', 'updatedAt', 'contentUpdatedAt', 'previousUpdatedAt'].includes(key) ? undefined : v))
  .replace(/json-/g, 'raw-'));

// Each case has its own server, so four run at once.
describe('files sent as they are', { concurrency: 4 }, () => {
  test('bytes and base64 make the same record, answer and stored file', async (t) => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const c = client(srv);
    const password = 'pässword & 100% ?=#';
    const fields = { visibility: 'password', tags: 'one,two', project: 'work', description: 'Words', frame: false };
    for (const [kind, [type, file]] of Object.entries(KINDS)) {
      // What a picture shows travels in the JSON body and in the address alike.
      const words = type === 'image' ? { alt: 'Two boats & a pier' } : {};
      const json = await c.json('POST', '/api/artifacts', { ...fields, ...words, password, type, slug: `json-${kind}`, content: file.toString('base64') });
      const raw = await c.bytes('POST', '/api/artifacts', { ...fields, ...words, type, slug: `raw-${kind}` }, file, { 'X-Artifact-Password': encodeURIComponent(password) });
      assert.equal(raw.status, 201, `${kind}: ${raw.data.error}`);
      assert.deepEqual(same(raw), same(json), kind);
      assert.deepEqual(await c.source(`raw-${kind}`), await c.source(`json-${kind}`), kind);
      const records = await c.list();
      assert.deepEqual(same(records.find((a) => a.slug === `raw-${kind}`)), same(records.find((a) => a.slug === `json-${kind}`)), kind);
      assert.equal(records.find((a) => a.slug === `raw-${kind}`).alt, words.alt, kind);
      for (const way of ['json', 'raw']) {
        const opened = await fetch(`${srv.base}/a/${way}-${kind}/unlock`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password }) });
        assert.equal(opened.status, 200, `${way}-${kind} opens with its password`);
      }
    }
  });

  test('a password comes in a header and never in the address', async (t) => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const c = client(srv);
    const fields = { type: 'image', visibility: 'password' };
    const inAddress = await c.bytes('POST', '/api/artifacts', { ...fields, password: 'open sesame' }, png());
    assert.deepEqual([inAddress.status, /X-Artifact-Password/.test(inAddress.data.error)], [400, true]);
    const garbled = await c.bytes('POST', '/api/artifacts', fields, png(), { 'X-Artifact-Password': '100%' });
    assert.equal(garbled.status, 400);
    // As curl sends it: UTF-8 bytes, which a header is read as other letters.
    const unencoded = await c.bytes('POST', '/api/artifacts', fields, png(), { 'X-Artifact-Password': Buffer.from('pässwörd-1').toString('latin1') });
    assert.equal(unencoded.status, 400);
    const without = await c.bytes('POST', '/api/artifacts', fields, png());
    assert.equal(without.data.code, 'password_required');
    assert.equal((await c.list()).length, 0);
  });

  test('a new version sent as bytes keeps what a JSON one keeps and refuses what it refuses', async (t) => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const c = client(srv);
    const first = png(), next = jpeg({ extra: [exifSegment(exif({ gps: true }))] });
    const revisions = {};
    for (const way of ['json', 'raw']) {
      await c.json('POST', '/api/artifacts', { type: 'image', slug: `${way}-photo`, content: first.toString('base64') });
      revisions[way] = (await c.json('PATCH', `/api/artifacts/${way}-photo`, { alt: 'A red door' })).status;
    }
    assert.deepEqual(revisions, { json: 200, raw: 200 });
    const put = (way, extra, file) => (way === 'json'
      ? c.json('PUT', `/api/artifacts/json-photo`, { ...extra, content: file.toString('base64') })
      : c.bytes('PUT', `/api/artifacts/raw-photo`, extra, file));
    const both = async (extra, file) => [await put('json', extra, file), await put('raw', extra, file)];
    // The location note and the note about the words that stayed.
    let [json, raw] = await both({ type: 'image' }, next);
    assert.equal(raw.status, 200, raw.data.error);
    assert.match(raw.data.note, /removed where/);
    assert.deepEqual(same(raw), same(json));
    assert.equal((await c.list()).find((a) => a.slug === 'raw-photo').alt, 'A red door');
    // Somebody else was first: the same 409, with the revision that is there.
    [json, raw] = await both({ type: 'image', expectedRevision: 'f'.repeat(64) }, first);
    assert.equal(raw.status, 409);
    assert.deepEqual(raw, json);
    assert.ok(raw.data.currentRevision);
    for (const [extra, file] of [
      [{ type: 'image' }, Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')],
      [{ type: 'image' }, Buffer.alloc(0)],
      [{ type: 'pdf' }, Buffer.from('not a pdf')],
    ]) {
      [json, raw] = await both(extra, file);
      assert.ok(raw.status >= 400, JSON.stringify(extra));
      assert.deepEqual([raw.status, raw.data.code], [json.status, json.data.code]);
    }
    // Without a type a picture is not replaced, and nothing but a pdf or a picture goes up as bytes.
    for (const extra of [{}, { type: 'html' }]) {
      const refused = await put('raw', extra, first);
      assert.deepEqual([refused.status, refused.data.code], [400, 'wrong_type']);
    }
    // A missing file is repaired, as `expectedRevision: null` does in JSON.
    await rm(join(srv.dataDir, 'artifacts', 'raw-photo', 'source.image'));
    assert.equal((await put('raw', { type: 'image', expectedRevision: 'null' }, next)).status, 200);
  });

  test('a second try of a lost upload finds the first, whichever way each try was sent', async (t) => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const c = client(srv);
    const file = png(), content = file.toString('base64');
    const id = (letter) => ({ 'X-Upload-Id': letter.repeat(32) });
    for (const [letter, first, second] of [['a', 'json', 'raw'], ['b', 'raw', 'json'], ['c', 'raw', 'raw']]) {
      const send = (way) => (way === 'json' ? c.json('POST', '/api/artifacts', { type: 'image', content }, id(letter)) : c.bytes('POST', '/api/artifacts', { type: 'image' }, file, id(letter)));
      const one = await send(first), two = await send(second);
      assert.equal(two.data.slug, one.data.slug, `${first} then ${second}`);
    }
    assert.equal((await c.list()).length, 3);
    // A new version too.
    const slug = (await c.list())[0].slug;
    const sent = await c.bytes('PUT', `/api/artifacts/${slug}`, { type: 'image' }, jpeg(), id('d'));
    const again = await c.json('PUT', `/api/artifacts/${slug}`, { type: 'image', content: jpeg().toString('base64') }, id('d'));
    assert.deepEqual([again.status, again.data.updatedAt], [200, sent.data.updatedAt]);
  });

  test('the list says which kinds this server takes as bytes', async (t) => {
    for (const [types, header] of [[undefined, 'image, pdf'], ['html,pdf', 'pdf'], ['html', null]]) {
      const srv = await startServer(types ? { ALLOWED_TYPES: types } : {});
      t.after(() => srv.stop());
      assert.equal((await srv.api('GET', '/api/artifacts')).headers.get('x-takes-bytes'), header, String(types));
      const refused = await client(srv).bytes('POST', '/api/artifacts', { type: 'image' }, png());
      assert.equal(refused.status, types ? 403 : 201, String(types));
    }
  });

  test('the bytes decide the kind, and size and permission are checked as with JSON', async (t) => {
    const srv = await startServer({ UPLOAD_MAX_MB: '1' });
    t.after(() => srv.stop());
    const c = client(srv);
    for (const [type, said, file] of [['image', 'image/png', jpeg()], ['image', 'application/pdf', png()], ['image', 'text/plain', png()], ['pdf', 'image/png', pdf]]) {
      const refused = await c.bytes('POST', '/api/artifacts', { type }, file, { 'Content-Type': said });
      assert.deepEqual([refused.status, refused.data.code], [400, 'wrong_type'], `${type} as ${said}`);
    }
    assert.equal((await c.bytes('POST', '/api/artifacts', { type: 'image' }, png(), { 'Content-Type': 'image/png' })).status, 201);
    // Over the limit of one file, and over the limit of one request.
    for (const size of [1.5, 3]) {
      const file = png({ tail: Buffer.alloc(size * 1024 * 1024) });
      const json = await c.json('POST', '/api/artifacts', { type: 'image', content: file.toString('base64') });
      const raw = await c.bytes('POST', '/api/artifacts', { type: 'image' }, file);
      assert.deepEqual([raw.status, raw.data.code], [json.status, json.data.code], `${size} MB`);
      assert.equal(raw.status, 413);
    }
    // Refused before the file is read: these answer although not one byte of the announced body is sent.
    const refusedUnread = (headers, type) => new Promise((resolve, reject) => {
      const req = request(`${srv.base}/api/artifacts?type=${type}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': '5000000', ...headers } }, (res) => {
        res.resume();
        resolve(res.statusCode);
        req.destroy();
      });
      req.on('error', reject);
      req.flushHeaders();
    });
    assert.equal(await refusedUnread({}, 'image'), 401);
    assert.equal(await refusedUnread({ Authorization: `Bearer ${TEST_KEY}` }, 'image'), 413);
    assert.equal(await refusedUnread({ Authorization: `Bearer ${TEST_KEY}` }, 'html'), 400);
  });
});
