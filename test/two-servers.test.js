// Two servers on one S3 store. S3 cannot rename a folder, so another server can look in the middle.
import test from 'node:test';
import assert from 'node:assert/strict';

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
