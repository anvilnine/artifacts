// Two servers on one S3 store. S3 cannot rename a folder, so another server can look in the middle.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';

import { startS3 } from './helpers/s3.js';
import { startServer } from './helpers/server.js';

const skip = await import('aws4fetch').then(() => false, () => 'aws4fetch is not installed');

async function twoServers(t, options) {
  const store = await startS3(options);
  t.after(() => store.stop());
  const [a, b] = await Promise.all([startServer(store.env), startServer(store.env)]);
  t.after(() => Promise.all([a.stop(), b.stop()]));
  await a.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'ONLY COPY' });
  return { store, a, b };
}

const text = async (server, slug) => (await server.api('GET', `/api/artifacts/${slug}/source`)).text();

const done = (res) => res.arrayBuffer().then(() => res.status);
const others = {
  'an export': (b) => b.api('GET', '/api/export').then(done),
  'a replace at the new address': (b) => b.api('PUT', '/api/artifacts/two', { type: 'md', content: 'other' }).then(done),
  'a delete at the new address': (b) => b.api('DELETE', '/api/artifacts/two').then(done),
  'a change at the old address': (b) => b.api('PATCH', '/api/artifacts/one', { title: 'other' }).then(done),
  'a delete at the old address': (b) => b.api('DELETE', '/api/artifacts/one').then(done),
};

// Each case has its own store and servers, so four run at once.
describe('two servers on one store', { concurrency: 4 }, () => {
  test('nothing on another server disturbs a rename', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    // While the original is copied, and while the new record is stored.
    for (const match of [
      ({ copy, key }) => copy && key === 'two/source.md',
      ({ method, key }) => method === 'PUT' && key === 'two/meta.json' && store.objects.has('two/source.md'),
    ]) {
      for (const [name, act] of Object.entries(others)) {
        const held = store.hold(match);
        const renamed = a.api('PATCH', '/api/artifacts/one', { slug: 'two' });
        await held.reached;
        const status = await act(b);
        held.go();
        assert.equal((await renamed).status, 200, name);
        assert.ok(status === 409 || (status === 200 && name === 'an export') || status === 404, `${name}: ${status}`);
        assert.equal(await text(a, 'two'), 'ONLY COPY', name);
        assert.deepEqual([...store.objects.keys()].filter((key) => /^(one|two)/.test(key)).sort(), ['two/meta.json', 'two/source.md'], name);
        assert.equal((await a.api('PATCH', '/api/artifacts/two', { slug: 'one' })).status, 200);
      }
    }
  });

  test('an export while the original is removed keeps the file', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    const held = store.hold(({ method, key }) => method === 'DELETE' && key.startsWith('one/'));
    const renamed = a.api('PATCH', '/api/artifacts/one', { slug: 'two' });
    await held.reached;
    await others['an export'](b);
    held.go();
    assert.equal((await renamed).status, 200);
    assert.equal(await text(b, 'two'), 'ONLY COPY');
  });

  test('a file that is renamed while an export lists the files is in it', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    // The list of names is there, and the record is read next.
    const held = store.hold(({ method, key }) => method === 'GET' && key === 'one/meta.json');
    const exported = b.api('GET', '/api/export');
    await held.reached;
    assert.equal((await a.api('PATCH', '/api/artifacts/one', { slug: 'two' })).status, 200);
    held.go();
    const list = JSON.parse(new AdmZip(Buffer.from(await (await exported).arrayBuffer())).readAsText('files.json'));
    assert.deepEqual([list.files.map(({ slug }) => slug), list.notIncluded ?? []], [['two'], []]);
  });

  // Copying a link and opening the answers note something on the record. That must not end a rename.
  test('a link and the answers can be read during a rename', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    await a.api('PATCH', '/api/artifacts/one', { visibility: 'private' });
    // Both requests have something to note: a wrong count, and an end of the link that is not stored yet.
    store.objects.set('one/meta.json', Buffer.from(JSON.stringify({ ...store.record('one'), feedbackCount: 1, linkEnd: undefined })));
    const held = store.hold(({ copy, key }) => copy && key === 'two/source.md');
    const renamed = a.api('PATCH', '/api/artifacts/one', { slug: 'two' });
    await held.reached;
    const link = await b.api('GET', '/api/artifacts/one/link').then(done);
    const answers = await b.api('GET', '/api/artifacts/one/feedback').then(done);
    held.go();
    assert.deepEqual([link, answers, (await renamed).status], [200, 200, 200]);
    assert.equal(await text(b, 'two'), 'ONLY COPY');
  });

  // A delete that is still running would remove files with the same names from the new file.
  test('no file moves to an address that another server is still clearing', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    await a.api('POST', '/api/artifacts', { slug: 'old', type: 'md', content: 'old' });
    const held = store.hold(({ method, key }) => method === 'DELETE' && key === 'old/source.md');
    const deleted = a.api('DELETE', '/api/artifacts/old');
    await held.reached;
    const renamed = await b.api('PATCH', '/api/artifacts/one', { slug: 'old' });
    const published = await b.api('POST', '/api/artifacts', { slug: 'old', type: 'md', content: 'new' });
    held.go();
    await deleted;
    assert.deepEqual([renamed.status, published.status], [409, 409]);
    assert.equal(await text(b, 'one'), 'ONLY COPY');
    assert.equal((await b.api('PATCH', '/api/artifacts/one', { slug: 'old' })).status, 200);
    assert.equal(await text(a, 'old'), 'ONLY COPY');
  });

  test('two servers that rename two files to one address keep both', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    await b.api('POST', '/api/artifacts', { slug: 'six', type: 'md', content: 'SIX' });
    // Both have seen a free address before either takes it.
    const first = store.hold(({ method, key }) => method === 'PUT' && key === 'one/meta.json');
    const second = store.hold(({ method, key }) => method === 'PUT' && key === 'six/meta.json');
    const answers = [a.api('PATCH', '/api/artifacts/one', { slug: 'two' }), b.api('PATCH', '/api/artifacts/six', { slug: 'two' })];
    await Promise.all([first.reached, second.reached]);
    first.go();
    assert.equal((await answers[0]).status, 200);
    second.go();
    assert.equal((await answers[1]).status, 409);
    assert.deepEqual([await text(a, 'two'), await text(a, 'six')], ['ONLY COPY', 'SIX']);
  });

  test('a rename that a crash stopped is settled after the wait, and loses nothing', { skip }, async (t) => {
    const steps = {
      'before the copy': [({ copy }) => copy, 'one'],
      'before the new record': [({ method, key }) => method === 'PUT' && key === 'two/meta.json' && store.objects.has('two/source.md'), 'one'],
      'before the original is marked as gone': [({ method, key }) => method === 'PUT' && key === 'one/meta.json' && store.objects.has('two/source.md'), 'two'],
      'while the original is removed': [({ method, key }) => method === 'DELETE' && key === 'one/source.md', 'two'],
    };
    const { store, b } = await twoServers(t);
    const clock = new URL('./helpers/clock.js', import.meta.url).href;
    const next = await startServer({ ...store.env, NODE_OPTIONS: `--import ${clock}` });
    t.after(() => next.stop());
    for (const [step, [match, home]] of Object.entries(steps)) {
      const crashing = await startServer(store.env);
      const held = store.hold(match);
      const answer = crashing.api('PATCH', '/api/artifacts/one', { slug: 'two' }).catch(() => {});
      await held.reached;
      await crashing.stop();
      await answer;
      store.drop();
      const change = () => next.api('PATCH', `/api/artifacts/${home}`, { title: step });
      if (step !== 'while the original is removed') {
        const early = await next.api('DELETE', `/api/artifacts/${home}`);
        assert.deepEqual([early.status, (await early.json()).code], [409, 'rename_unfinished'], step);
      }
      assert.equal(await text(next, home), 'ONLY COPY', step);
      // The address that is not the file's takes nothing until the wait is over.
      const other = home === 'one' ? 'two' : 'one';
      const publish = () => next.api('POST', '/api/artifacts', { slug: other, type: 'md', content: 'new' });
      assert.equal((await publish()).status, 409, step);
      next.signal('SIGUSR2');
      await next.api('GET', '/healthz');
      assert.equal((await next.api('POST', `/api/artifacts/${home}/trash`)).status, 200, step);
      assert.equal((await next.api('POST', `/api/trash/${home}/restore`)).status, 200, step);
      assert.equal((await change()).status, 200, step);
      assert.equal(await text(b, home), 'ONLY COPY', step);
      if (home === 'two') assert.equal((await next.api('PATCH', '/api/artifacts/two', { slug: 'one' })).status, 200, step);
      assert.deepEqual([...store.objects.keys()].filter((key) => /^(one|two)/.test(key)).sort(), ['one/meta.json', 'one/source.md'], step);
    }
  });

  test('a publish that is refused has not touched the file at that address', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    // B has seen a free address. Meanwhile a rename takes it.
    const held = store.hold(({ method, key }) => method === 'PUT' && key === 'two/meta.json');
    const published = b.api('POST', '/api/artifacts', { slug: 'two', type: 'md', content: 'other' });
    await held.reached;
    assert.equal((await a.api('PATCH', '/api/artifacts/one', { slug: 'two' })).status, 200);
    held.go();
    assert.equal((await published).status, 409);
    assert.equal(await text(a, 'two'), 'ONLY COPY');
  });

  test('a second delete does not take the file that came after the first', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    const held = store.hold(({ method, key }) => method === 'PUT' && key === 'one/meta.json');
    const second = b.api('DELETE', '/api/artifacts/one');
    await held.reached;
    assert.equal((await a.api('DELETE', '/api/artifacts/one')).status, 200);
    assert.equal((await a.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'NEW' })).status, 201);
    held.go();
    assert.equal((await second).status, 409);
    assert.equal(await text(a, 'one'), 'NEW');
  });

  test('a store that cannot refuse a write works as before', { skip }, async (t) => {
    for (const conditional of ['ignored', 'refused']) {
      const { a, b } = await twoServers(t, { conditional });
      assert.equal((await b.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'other' })).status, 409, conditional);
      assert.equal((await b.api('PATCH', '/api/artifacts/one', { slug: 'two' })).status, 200, conditional);
      assert.equal(await text(a, 'two'), 'ONLY COPY', conditional);
      assert.equal((await a.api('DELETE', '/api/artifacts/two')).status, 200, conditional);
      assert.equal((await b.api('POST', '/api/artifacts', { slug: 'two', type: 'md', content: 'new' })).status, 201, conditional);
    }
  });

  test('a rename that runs out of time copies nothing more, and a copy without an answer keeps the address', { skip }, async (t) => {
    const { store, a } = await twoServers(t);
    const server = await startServer({ ...store.env, NODE_OPTIONS: `--import ${new URL('./helpers/clock.js', import.meta.url).href}` });
    t.after(() => server.stop());
    for (const content of ['v2', 'v3', 'v4']) await a.api('PUT', '/api/artifacts/one', { type: 'md', content });
    let copies = 0;
    store.hold(({ copy }) => { copies += copy ? 1 : 0; return false; });
    let held = store.hold(({ copy }) => copy);
    let renamed = server.api('PATCH', '/api/artifacts/one', { slug: 'two' });
    await held.reached;
    server.signal('SIGUSR2');
    await server.api('GET', '/healthz');
    held.go();
    assert.equal((await renamed).status, 503);
    assert.equal(copies, 1);
    assert.deepEqual([...store.objects.keys()].filter((key) => key.startsWith('two/')), []);

    held = store.hold(({ copy }) => copy);
    renamed = server.api('PATCH', '/api/artifacts/one', { slug: 'two' });
    await held.reached;
    store.drop();
    assert.equal((await renamed).status, 500);
    const publish = () => server.api('POST', '/api/artifacts', { slug: 'two', type: 'md', content: 'new' });
    assert.equal((await publish()).status, 409, 'the copy could still land on a new file');
    assert.equal(await text(server, 'one'), 'v4');
    server.signal('SIGUSR2');
    await server.api('GET', '/healthz');
    assert.equal((await publish()).status, 201);
  });

  const ZIP = { 'Content-Type': 'application/zip' };
  const clock = { NODE_OPTIONS: `--import ${new URL('./helpers/clock.js', import.meta.url).href}` };
  const later = async (server) => {
    server.signal('SIGUSR2');
    await server.api('GET', '/healthz');
  };
  const site = (...names) => {
    const zip = new AdmZip();
    for (const name of ['index.html', ...names]) zip.addFile(name, Buffer.from(`${name} ${names}`));
    return zip.toBuffer();
  };
  const page = async (server, slug) => {
    const res = await fetch(`${server.base}/a/${slug}/?raw=1`);
    return res.status === 200 ? await res.text() : res.status;
  };
  async function oneServer(t, options) {
    const store = await startS3(options);
    t.after(() => store.stop());
    const server = await startServer({ ...store.env, ...clock });
    t.after(() => server.stop());
    return { store, server };
  }

  test('the old address is closed as soon as the new one has its record, and is always cleared', { skip }, async (t) => {
    const { store, server } = await oneServer(t);
    const changes = {
      zip: () => server.api('PUT', '/api/artifacts/two/zip', site('new.txt'), ZIP),
      html: () => server.api('PUT', '/api/artifacts/two', { type: 'md', content: 'other type' }),
      md: async () => {
        await server.api('PATCH', '/api/artifacts/two/versions', { limit: 1 });
        const { trashedAt } = await (await server.api('POST', '/api/artifacts/two/trash')).json();
        return server.api('POST', `/api/trash/two/restore?undo=1&trashedAt=${encodeURIComponent(trashedAt)}`);
      },
    };
    for (const [type, change] of Object.entries(changes)) {
      if (type === 'zip') await server.api('POST', '/api/artifacts/zip?slug=one&visibility=public', site('old.txt'), ZIP);
      else await server.api('POST', '/api/artifacts', { slug: 'one', type, content: 'first', visibility: 'public' });
      if (type === 'md') await server.api('PUT', '/api/artifacts/one', { type, content: 'second' });
      assert.notEqual(await page(server, 'one'), 404, type);
      const held = store.hold(({ method, key }) => method === 'PUT' && key === 'one/meta.json' && store.record('two')?.slug === 'two');
      const renamed = server.api('PATCH', '/api/artifacts/one', { slug: 'two', visibility: 'private' });
      await held.reached;
      assert.equal(await page(server, 'one'), 404, type);
      held.go(403);
      assert.equal((await (await renamed).json()).code, 'rename_unfinished', type);
      assert.equal(await page(server, 'one'), 404, type);
      assert.deepEqual((await (await server.api('GET', '/api/artifacts')).json()).map((file) => file.slug), ['two'], type);
      assert.equal((await change()).status, 200, type);
      await server.api('PATCH', '/api/artifacts/one', { title: 'any request here settles it' });
      assert.deepEqual([...store.objects.keys()].filter((key) => key.startsWith('one/')), [], type);
      assert.equal(await page(server, 'two'), 404, type);
      assert.equal((await server.api('GET', '/api/artifacts/two/source')).status, 200, type);
      assert.equal((await server.api('DELETE', '/api/artifacts/two')).status, 200, type);
    }
  });

  test('the first guarded write of a server is not repeated without its guard', { skip }, async (t) => {
    for (const verdict of [409, 503, 'dropped']) {
      const store = await startS3();
      t.after(() => store.stop());
      // Even if the server could not find out at its start what the store can do.
      store.noProof = true;
      const [a, b] = await Promise.all([startServer(store.env), startServer(store.env)]);
      t.after(() => Promise.all([a.stop(), b.stop()]));
      const held = store.hold(({ method, key }) => method === 'PUT' && key === 'two/meta.json');
      const first = a.api('POST', '/api/artifacts', { slug: 'two', type: 'md', content: 'A' });
      await held.reached;
      assert.equal((await b.api('POST', '/api/artifacts', { slug: 'two', type: 'md', content: 'B' })).status, 201);
      held.go(verdict);
      assert.notEqual((await first).status, 201, String(verdict));
      assert.equal(await text(b, 'two'), 'B', String(verdict));
    }
  });

  test('a store that has shown nothing yet is asked before a write', { skip }, async (t) => {
    const store = await startS3({ conditional: 'ignored' });
    t.after(() => store.stop());
    store.noProof = true;
    const [a, b] = await Promise.all([startServer(store.env), startServer(store.env)]);
    t.after(() => Promise.all([a.stop(), b.stop()]));
    const held = store.hold(({ method, key }) => method === 'PUT' && key.startsWith('_boot_probe/'));
    const first = a.api('POST', '/api/artifacts', { slug: 'two', type: 'md', content: 'A' });
    await held.reached;
    assert.equal((await b.api('POST', '/api/artifacts', { slug: 'two', type: 'md', content: 'B' })).status, 201);
    held.go();
    assert.equal((await first).status, 409);
    assert.equal(await text(b, 'two'), 'B');
  });

  test('a closed address is no file, and gets free after a publish that was refused there', { skip }, async (t) => {
    const store = await startS3();
    t.after(() => store.stop());
    const [a, b] = await Promise.all([startServer(store.env), startServer({ ...store.env, ...clock, MAX_LIVE_FILES: '2' })]);
    t.after(() => b.stop());
    await a.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'ONLY COPY' });
    const held = store.hold(({ method, key }) => method === 'PUT' && key === 'one/meta.json' && store.record('two')?.slug === 'two');
    const renamed = a.api('PATCH', '/api/artifacts/one', { slug: 'two' }).catch(() => {});
    await held.reached;
    await a.stop();
    await renamed;
    store.drop();
    const publish = async (slug) => (await b.api('POST', '/api/artifacts', { slug, type: 'md', content: 'new' })).status;
    assert.equal(await publish('one'), 409);
    assert.equal(await publish('three'), 201, 'the list shows one file, so there is room for a second');
    assert.equal((await b.api('DELETE', '/api/artifacts/three')).status, 200);
    await later(b);
    // The refused one clears the address right after its answer.
    let status;
    for (let i = 0; i < 20 && status !== 201; i++) status = await publish('one');
    assert.equal(status, 201);
    assert.equal(await text(b, 'two'), 'ONLY COPY');
  });

  test('a copy whose original went away meanwhile is refused', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    const held = store.hold(({ method, key }) => method === 'PUT' && key === 'six/meta.json');
    const copied = b.api('POST', '/api/artifacts/one/duplicate', { slug: 'six' });
    await held.reached;
    assert.equal((await a.api('PATCH', '/api/artifacts/one', { slug: 'two' })).status, 200);
    held.go();
    assert.equal((await copied).status, 409);
    assert.deepEqual([...store.objects.keys()].filter((key) => key.startsWith('six/')), []);
  });

  test('a zip record that lands late does not break the site that came after it', { skip }, async (t) => {
    const { store, server } = await oneServer(t);
    const zip = (method, path, ...names) => server.api(method, path, site(...names), ZIP);
    const record = ({ method, key }) => method === 'PUT' && key === 'one/meta.json' && [...store.objects.keys()].some((name) => name.endsWith('/first.txt'));
    for (const [method, path] of [['POST', '/api/artifacts/zip?slug=one&visibility=public'], ['PUT', '/api/artifacts/one/zip']]) {
      const held = store.hold(record);
      const first = zip(method, path, 'first.txt');
      const late = await held.reached;
      store.drop();
      assert.equal((await first).status, 500, method);
      assert.equal((await zip(method, path, 'second.txt')).status, method === 'POST' ? 201 : 200, method);
      late.write();
      assert.equal(await page(server, 'one'), 'index.html second.txt', method);
    }
    // Without a second try the late one counts, with all its files.
    const held = store.hold(({ method, key }) => method === 'PUT' && key === 'one/meta.json');
    const last = zip('PUT', '/api/artifacts/one/zip', 'last.txt');
    const late = await held.reached;
    store.drop();
    await last;
    assert.equal(await page(server, 'one'), 'index.html second.txt');
    late.write();
    assert.equal(await page(server, 'one'), 'index.html last.txt');
    // A rename takes only the live site along. Nothing would remove the other one there.
    assert.equal((await server.api('PATCH', '/api/artifacts/one', { slug: 'two' })).status, 200);
    assert.equal(await page(server, 'two'), 'index.html last.txt');
    assert.equal(new Set([...store.objects.keys()].filter((key) => key.startsWith('two/site')).map((key) => key.split('/')[1])).size, 1);
  });

  test('a rename that is refused because the file was deleted leaves nothing', { skip }, async (t) => {
    for (const conditional of ['kept', 'ignored']) {
      const { store, a, b } = await twoServers(t, { conditional });
      // The delete has read the record before the rename marks it, and stores its own after that.
      const held = store.hold(({ method, key }) => method === 'PUT' && key === 'one/meta.json');
      const copy = store.hold((call) => call.copy);
      const deleted = b.api('DELETE', '/api/artifacts/one');
      await held.reached;
      const renamed = a.api('PATCH', '/api/artifacts/one', { slug: 'two' });
      await copy.reached;
      held.go();
      const status = (await deleted).status;
      copy.go();
      const renameStatus = (await renamed).status;
      assert.equal(store.record('two')?.slug, conditional === 'kept' ? 'two' : undefined);
      assert.deepEqual([status, renameStatus], conditional === 'kept' ? [409, 200] : [200, 409]);
    }
  });

  test('a copy whose original was deleted on an older version comes back turned off', { skip }, async (t) => {
    const { store, server } = await oneServer(t);
    await server.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'deleted', visibility: 'public' });
    const mark = { ...store.record('one'), renamingTo: 'two', renamingId: 'a' };
    for (const slug of ['two', 'six']) store.objects.set(`${slug}/meta.json`, Buffer.from(JSON.stringify({ ...mark, renamingTo: slug })));
    store.objects.set('two/source.md', store.objects.get('one/source.md')); // `six` had no content yet
    for (const key of store.objects.keys()) if (key.startsWith('one/')) store.objects.delete(key);
    for (const slug of ['two', 'six']) await server.api('PATCH', `/api/artifacts/${slug}`, { title: 'x' });
    await later(server);
    for (const slug of ['two', 'six']) await server.api('PATCH', `/api/artifacts/${slug}`, { title: 'x' });
    assert.equal(store.record('two').disabled, true);
    assert.equal(await page(server, 'two'), 404);
    assert.equal(store.record('six'), null);
  });

  test('the wait after a delete without an answer starts with the delete', { skip }, async (t) => {
    const { store, server } = await oneServer(t);
    await server.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'old' });
    const held = store.hold(({ method, key }) => method === 'DELETE' && key === 'one/source.md');
    const deleted = server.api('DELETE', '/api/artifacts/one');
    await held.reached;
    store.drop();
    assert.equal((await deleted).status, 200);
    await later(server);
    assert.equal((await server.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'new' })).status, 201);
  });

  test('a good record that arrives between two looks is not called damaged', { skip }, async (t) => {
    const { store, a, b } = await twoServers(t);
    let look = 0;
    const held = store.hold(({ method, key }) => method === 'GET' && key === 'two/meta.json' && ++look === 3);
    const second = a.api('DELETE', '/api/artifacts/two');
    await held.reached;
    assert.equal((await b.api('POST', '/api/artifacts', { slug: 'two', type: 'md', content: 'good' })).status, 201);
    held.go();
    assert.notEqual((await (await second).json()).code, 'record_damaged');
    assert.equal(await text(a, 'two'), 'good');
  });
});
