// One press is one file or one new version: an upload that is sent again, because no answer came, finds
// the first one.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';

import AdmZip from 'adm-zip';

import { fixture } from './helpers/app-builds.js';
import { startS3 } from './helpers/s3.js';
import { startServer } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

const skip = await import('aws4fetch').then(() => false, () => 'aws4fetch is not installed');
const clock = { NODE_OPTIONS: `--import ${new URL('./helpers/clock.js', import.meta.url).href}` };

const zipped = () => {
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from('<h1>site</h1>'));
  return zip.toBuffer();
};
// The three ways a new file arrives, each as [route with the query, body, headers].
const KINDS = {
  text: (slug) => ['/api/artifacts', { type: 'md', content: '# June report', ...(slug && { slug }) }, {}],
  site: (slug) => [`/api/artifacts/zip${slug ? `?slug=${slug}` : ''}`, zipped(), { 'Content-Type': 'application/zip' }],
  app: (slug) => [`/api/artifacts/app${slug ? `?slug=${slug}` : ''}`, fixture('sample.apk'), { 'Content-Type': 'application/octet-stream' }],
};
async function send(server, id, [route, body, headers], key) {
  const res = await server.api('POST', route, body, { ...headers, 'X-Upload-Id': id, ...(key && { Authorization: `Bearer ${key}` }) });
  return { status: res.status, ...(await res.json()) };
}
const look = async (server, id, slug, key) =>
  (await server.api('GET', `/api/uploads${slug ? `?slug=${slug}` : ''}`, undefined, { 'X-Upload-Id': id, ...(key && { Authorization: `Bearer ${key}` }) })).json();
const files = async (server) => (await (await server.api('GET', '/api/artifacts')).json()).map((a) => a.slug).sort();
// A private link is made anew each time, so it is compared without its key.
const bare = ({ url, state, status, ...answer }) => ({ ...answer, url: new URL(url).pathname });

const siteOf = (text) => {
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from(text));
  return zip.toBuffer();
};
// The three ways a new version arrives. `n` makes the content of one unlike the next.
const VERSIONS = {
  text: (slug, n, revision) => [`/api/artifacts/${slug}`, { type: 'md', content: `# version ${n}`, ...(revision && { expectedRevision: revision }) }, {}],
  site: (slug, n) => [`/api/artifacts/${slug}/zip`, siteOf(`<h1>version ${n}</h1>`), { 'Content-Type': 'application/zip' }],
  app: (slug) => [`/api/artifacts/${slug}/app`, fixture('sample.apk'), { 'Content-Type': 'application/octet-stream' }],
};
async function put(server, id, [route, body, headers]) {
  const res = await server.api('PUT', route, body, { ...headers, ...(id && { 'X-Upload-Id': id }) });
  return { status: res.status, ...(await res.json()) };
}
const lookVersion = async (server, id, slug) =>
  (await server.api('GET', `/api/uploads?of=version&slug=${slug}`, undefined, { 'X-Upload-Id': id })).json();
const history = async (server, slug) => (await (await server.api('GET', `/api/artifacts/${slug}/versions`)).json());
const contentAt = async (server, slug) => (await (await server.api('GET', '/api/artifacts')).json()).find((a) => a.slug === slug).contentUpdatedAt;
const source = async (server, slug) => (await server.api('GET', `/api/artifacts/${slug}/source`)).text();
const STORES = {
  local: async () => ({ env: { DATA_DIR: await tmpDir('uploads-') } }),
  S3: async (t) => {
    const store = await startS3();
    t.after(() => store.stop());
    return { env: store.env };
  },
};

for (const [name, make] of Object.entries(STORES)) {
  test(`a second try of a new version answers as the first did and adds no version, on ${name}`, { skip: name === 'S3' && skip }, async (t) => {
    const { env } = await make(t);
    const server = await startServer(env);
    t.after(() => server.stop());
    for (const [kind, version] of Object.entries(VERSIONS)) {
      const slug = `my-${kind}`;
      assert.equal((await send(server, randomUUID(), KINDS[kind](slug))).status, 201);
      const id = randomUUID();
      const request = version(slug, 1, kind === 'text' && (await history(server, slug)).revision);
      const first = await put(server, id, request);
      assert.equal(first.status, 200, `${kind}: ${first.error}`);
      const at = await contentAt(server, slug);
      assert.equal(first.updatedAt, at, `${kind} version timestamp`);
      // The revision in the request is the old one by now.
      assert.deepEqual(bare(await put(server, id, request)), bare(first), `${kind} again`);
      assert.deepEqual(bare(await lookVersion(server, id, slug)), bare(first), `${kind} looked up`);
      assert.equal(await contentAt(server, slug), at);
      if (kind !== 'site') assert.equal((await history(server, slug)).versions.length, 1);
      // An id of a version says nothing about a new file.
      assert.deepEqual(await look(server, id, slug), { state: 'absent' });
      assert.deepEqual(await lookVersion(server, randomUUID(), slug), { state: 'absent' });

      // Somebody else writes. The upload arrived, and a second try must not put it back.
      assert.equal((await put(server, undefined, version(slug, 2))).status, 200);
      const late = await put(server, id, request);
      assert.deepEqual([late.status, late.newer], [200, true], `${kind} after another writer`);
      assert.equal((await lookVersion(server, id, slug)).state, 'newer');
      if (kind === 'text') assert.equal(await source(server, slug), '# version 2');
      if (kind !== 'site') assert.equal((await history(server, slug)).versions.length, 2);
    }
  });

  test(`a second try of a first upload makes no second file once new versions replaced it, on ${name}`, { skip: name === 'S3' && skip }, async (t) => {
    const { env } = await make(t);
    const server = await startServer(env);
    t.after(() => server.stop());
    // With an address the client chose, and with one the server makes from the id.
    for (const chosen of ['report', undefined]) {
      const id = randomUUID();
      const request = KINDS.text(chosen);
      const { slug } = await send(server, id, request);
      // The same id on a new version writes it: the new file does not answer for a version.
      const ids = [id, ...Array.from({ length: 11 }, () => randomUUID())];
      for (const [n, each] of ids.entries()) assert.equal((await put(server, each, VERSIONS.text(slug, n))).newer, undefined);
      const again = await send(server, id, request);
      assert.deepEqual([again.status, again.slug, again.newer, again.revision], [201, slug, true, undefined]);
      assert.equal((await look(server, id, chosen)).state, 'newer');
      assert.equal(await source(server, slug), '# version 11');
      assert.equal((await lookVersion(server, ids.at(-2), slug)).state, 'newer');
      // Too many versions ago to tell from one that never arrived.
      assert.equal((await lookVersion(server, ids[0], slug)).state, 'unknown');
      assert.equal((await lookVersion(server, randomUUID(), slug)).state, 'unknown');
    }
    assert.equal((await files(server)).length, 2);
  });
}

// Each case has its own server and store, so four run at once.
describe('uploads that are tried again', { concurrency: 4 }, () => {
  test('a new version that was renamed away is still found, and writes on no other file', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    await send(server, randomUUID(), KINDS.text('draft'));
    const id = randomUUID();
    await put(server, id, VERSIONS.text('draft', 1));
    await server.api('PATCH', '/api/artifacts/draft', { slug: 'final' });
    assert.deepEqual([(await put(server, id, VERSIONS.text('draft', 1))).slug, (await lookVersion(server, id, 'draft')).state], ['final', 'published']);
    assert.deepEqual(await files(server), ['final']);
  });

  test('on S3 a second server waits for a new version that is being written, and it stays one version', { skip }, async (t) => {
    const store = await startS3();
    t.after(() => store.stop());
    const [a, b] = await Promise.all([startServer(store.env), startServer(store.env)]);
    t.after(() => Promise.all([a.stop(), b.stop()]));
    for (const [kind, version] of Object.entries(VERSIONS)) {
      const slug = `my-${kind}`;
      await send(a, randomUUID(), KINDS[kind](slug));
      const id = randomUUID();
      const request = version(slug, 1);
      const held = store.hold((call) => call.method === 'PUT' && /\/(source\.|site-|app\.)/.test(call.key));
      const first = put(a, id, request);
      await held.reached;
      assert.equal((await put(b, id, request)).code, 'upload_running', kind);
      assert.deepEqual(await lookVersion(b, id, slug), { state: 'running' });
      held.go();
      const done = await first;
      assert.equal(done.status, 200, done.error);
      assert.deepEqual(bare(await put(b, id, request)), bare(done));
      if (kind !== 'site') assert.equal((await history(a, slug)).versions.length, 1);
    }
  });

  test('on S3 a new version whose server stopped is never called the old one, and a later try makes one version', { skip }, async (t) => {
    const store = await startS3();
    t.after(() => store.stop());
    let server = await startServer(store.env);
    t.after(() => server.stop());
    for (const [slug, landed] of [['arrived', true], ['never-arrived', false]]) {
      await send(server, randomUUID(), KINDS.text(slug));
      const id = randomUUID();
      const request = VERSIONS.text(slug, 1, (await history(server, slug)).revision);
      const held = store.hold((call) => call.method === 'PUT' && call.key === `${slug}/source.md`);
      const lost = put(server, id, request).catch(() => 'no answer');
      await held.reached;
      await server.stop();
      // The write that was on its way lands after its server is gone, or is lost with it.
      if (landed) held.go();
      else store.drop();
      assert.equal(await lost, 'no answer');

      server = await startServer({ ...store.env, ...clock });
      assert.deepEqual(await lookVersion(server, id, slug), { state: 'running' });
      server.signal('SIGUSR2');
      await server.api('GET', '/healthz');
      assert.equal((await lookVersion(server, id, slug)).state, landed ? 'unknown' : 'absent', slug);
      const after = await put(server, id, request);
      assert.equal(after.status, 200, after.error);
      assert.equal((await lookVersion(server, id, slug)).state, 'published');
      const { versions } = await history(server, slug);
      assert.equal(versions.length, 1);
      const kept = await (await server.api('GET', `/api/artifacts/${slug}/versions/${versions[0].id}`)).json();
      assert.equal(kept.excerpt, '# June report');
      assert.equal(await source(server, slug), '# version 1');
    }
  });

  test('a second try of an upload answers as the first did and makes no file, also on a full server and after a restart', async (t) => {
    const env = { DATA_DIR: await tmpDir('uploads-'), MAX_LIVE_FILES: '6' };
    let server = await startServer(env);
    t.after(() => server.stop());

    const sent = [];
    for (const [kind, make] of Object.entries(KINDS)) {
      // With an address the client chose, and with one the server makes from the id.
      for (const slug of [`my-${kind}`, undefined]) {
        const id = randomUUID();
        const request = make(slug);
        assert.deepEqual(await look(server, id, slug), { state: 'absent' });
        const first = await send(server, id, request);
        assert.equal(first.status, 201, `${kind}: ${first.error}`);
        assert.equal(first.updatedAt, await contentAt(server, first.slug), `${kind} upload timestamp`);
        if (slug) assert.equal(first.slug, slug);
        const again = await send(server, id, request);
        assert.deepEqual(bare(again), bare(first), `${kind} again`);
        assert.deepEqual(bare(await look(server, id, slug)), bare(first), `${kind} looked up`);
        sent.push({ id, request, first, slug });
      }
    }
    const all = sent.map(({ first }) => first.slug).sort();
    assert.deepEqual(await files(server), all);
    // Every place is taken now, and the last one can still be asked for.
    assert.equal((await send(server, randomUUID(), KINDS.text('one-more'))).code, 'no_room_files');

    await server.stop();
    server = await startServer(env);
    for (const { id, request, first, slug } of sent) {
      assert.deepEqual(bare(await send(server, id, request)), bare(first), `after a restart: ${first.slug}`);
      assert.equal((await look(server, id, slug)).state, 'published');
    }
    assert.deepEqual(await files(server), all);
  });

  test('the same upload sent many times at once is one file', async (t) => {
    const server = await startServer({ MAX_LIVE_FILES: '3' });
    t.after(() => server.stop());
    for (const make of Object.values(KINDS)) {
      const id = randomUUID();
      const answers = await Promise.all(Array.from({ length: 5 }, () => send(server, id, make(undefined))));
      assert.deepEqual(answers.map((a) => a.status), [201, 201, 201, 201, 201]);
      assert.equal(new Set(answers.map((a) => a.slug)).size, 1);
    }
    assert.equal((await files(server)).length, 3);
  });

  test('an id finds nothing that another key sent, and says nothing about a file it did not send', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    const key = async (scopes) => (await (await server.api('POST', '/api/keys', { name: scopes, scopes: [scopes] })).json()).key;
    const [mine, theirs, reader] = [await key('publish'), await key('publish'), await key('read')];
    assert.ok(mine && theirs && reader);
    const id = randomUUID();
    const first = await send(server, id, ['/api/artifacts', { slug: 'mine', type: 'md', content: 'mine', visibility: 'private' }, {}], mine);
    assert.equal(first.status, 201);

    // Another key with the same id is refused as it would be with no id, and looking tells it nothing.
    const other = await send(server, id, ['/api/artifacts', { slug: 'mine', type: 'md', content: 'theirs' }, {}], theirs);
    assert.equal(other.code, 'name_taken');
    assert.equal(other.url, undefined);
    assert.deepEqual(await look(server, id, 'mine', theirs), { state: 'absent' });
    // A made-up id learns the same about a file that is there and about an address that is free.
    for (const slug of ['mine', 'nothing-here']) assert.deepEqual(await look(server, randomUUID(), slug, theirs), { state: 'absent' });
    assert.equal((await send(server, randomUUID(), KINDS.text('mine'), theirs)).code, 'name_taken');
    // Without an address each key has its own, also with one id.
    const a = await send(server, id, KINDS.text(), mine);
    const b = await send(server, id, KINDS.text(), theirs);
    assert.notEqual(a.slug, b.slug);
    assert.equal(await (await server.api('GET', '/api/artifacts/mine/source')).text(), 'mine');

    // Neither the list, a visitor nor a read key sees the id or what was kept of it.
    const asRead = await (await server.api('GET', '/api/artifacts', undefined, { Authorization: `Bearer ${reader}` })).text();
    const asVisitor = await (await fetch(first.url)).text();
    for (const text of [asRead, asVisitor]) assert.ok(!text.includes(id) && !/"upload"/.test(text));
    assert.equal((await server.api('GET', '/api/uploads?slug=mine', undefined, { 'X-Upload-Id': id, Authorization: `Bearer ${reader}` })).status, 403);
    assert.equal((await send(server, 'short', KINDS.text('other'))).status, 400);
    // A question that cannot be answered says why.
    const oddAddress = await server.api('GET', '/api/uploads?slug=My%20file', undefined, { 'X-Upload-Id': id });
    assert.deepEqual([oddAddress.status, /has a character/.test((await oddAddress.json()).error)], [400, true]);
    assert.equal((await server.api('GET', '/api/uploads')).status, 400);

    // A file the owner moved to Trash stays there, and no second one is made.
    await server.api('POST', '/api/artifacts/mine/trash', {});
    assert.equal((await send(server, id, KINDS.text('mine'), mine)).code, 'artifact_in_trash');
    assert.deepEqual(await look(server, id, 'mine', mine), { state: 'trash', slug: 'mine' });
  });

  test('what the owner did between the two tries stays, and a paused server still says what is there', async (t) => {
    const DATA_DIR = await tmpDir('uploads-');
    let server = await startServer({ DATA_DIR });
    t.after(() => server.stop());
    const sent = {};
    for (const name of ['renamed', 'trashed', 'changed']) {
      const id = randomUUID();
      sent[name] = { id, slug: (await send(server, id, KINDS.text())).slug };
    }
    await server.api('PATCH', `/api/artifacts/${sent.renamed.slug}`, { slug: 'new-name' });
    await server.api('POST', `/api/artifacts/${sent.trashed.slug}/trash`);
    await server.api('PUT', `/api/artifacts/${sent.changed.slug}`, { type: 'md', content: '# Newer' });
    await server.stop();
    server = await startServer({ DATA_DIR, SERVICE_MODE: 'no_uploads' });
    const states = await Promise.all(['renamed', 'trashed', 'changed'].map(async (name) => {
      const { state, slug, revision } = await look(server, sent[name].id);
      return [state, slug, revision];
    }));
    assert.deepEqual(states, [['published', 'new-name', states[0][2]], ['trash', sent.trashed.slug, undefined], ['newer', sent.changed.slug, undefined]]);
    assert.equal(await (await server.api('GET', `/api/artifacts/${sent.changed.slug}/source`)).text(), '# Newer');
    assert.equal((await server.api('GET', '/api/uploads?slug=X', undefined, { 'X-Upload-Id': randomUUID() })).status, 400);
  });

  // Every list reads every record, so what an upload keeps in it must not grow with its content.
  test('the record of an upload stays small, whatever its source names', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    const content = `import q from 'https://x.example/${'a'.repeat(1e6)}'; export default () => <p>{q}</p>`;
    const { slug, status } = await send(server, randomUUID(), ['/api/artifacts', { type: 'jsx', title: 'Long', content }, {}]);
    assert.equal(status, 201);
    assert.ok((await stat(path.join(server.dataDir, 'artifacts', slug, 'meta.json'))).size < 10_000);
  });

  test('on S3 a second server says that the first try is still running, and never makes a second file', { skip }, async (t) => {
    const store = await startS3();
    t.after(() => store.stop());
    const [a, b] = await Promise.all([startServer(store.env), startServer(store.env)]);
    t.after(() => Promise.all([a.stop(), b.stop()]));

    for (const [kind, make] of Object.entries(KINDS)) {
      for (const slug of [`my-${kind}`, undefined]) {
        const id = randomUUID();
        const request = make(slug);
        // Stopped while it writes the content, after it took the address.
        const held = store.hold((call) => call.method === 'PUT' && /\/(source\.|site-|app\.)/.test(call.key));
        const first = send(a, id, request);
        await held.reached;
        const early = await send(b, id, request);
        assert.equal(early.code, 'upload_running', `${kind}: ${early.status} ${early.error}`);
        assert.deepEqual(await look(b, id, slug), { state: 'running' });
        // The same server waits its turn instead.
        const waiting = send(a, id, request);
        held.go();
        const done = await first;
        assert.equal(done.status, 201, done.error);
        assert.deepEqual(bare(await waiting), bare(done));
        assert.deepEqual(bare(await send(b, id, request)), bare(done));
      }
    }
    assert.equal((await files(a)).length, 6);

    // Both servers saw a free address. The one that writes second answers with the file of the first.
    const id = randomUUID();
    const held = store.hold((call) => call.method === 'PUT' && call.key === 'raced/meta.json');
    const slow = send(a, id, KINDS.text('raced'));
    await held.reached;
    const fast = await send(b, id, KINDS.text('raced'));
    held.go();
    assert.equal(fast.status, 201, fast.error);
    assert.deepEqual(bare(await slow), bare(fast));
    assert.equal((await files(a)).length, 7);
  });

  test('on S3 an upload that died with its server is stored by a later try, once', { skip }, async (t) => {
    const store = await startS3();
    t.after(() => store.stop());
    let server = await startServer(store.env);
    t.after(() => server.stop());
    const id = randomUUID();
    const held = store.hold((call) => call.method === 'PUT' && call.key.endsWith('/source.md'));
    const lost = send(server, id, KINDS.text()).catch(() => 'no answer');
    await held.reached;
    await server.stop();
    held.go();
    assert.equal(await lost, 'no answer');

    server = await startServer({ ...store.env, ...clock });
    assert.equal((await send(server, id, KINDS.text())).code, 'upload_running');
    // Five minutes on, longer than any write may take.
    server.signal('SIGUSR2');
    await server.api('GET', '/healthz');
    const after = await send(server, id, KINDS.text());
    assert.equal(after.status, 201, after.error);
    assert.deepEqual(await files(server), [after.slug]);
  });
});
