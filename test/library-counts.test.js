import assert from 'node:assert/strict';
import { chmod, mkdir, writeFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { createLimits } from '../lib/limits.js';
import { createUsage } from '../lib/usage-report.js';
import { createAt } from '../storage/local.js';
import { startServer } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

test('a failed record read blocks a limited upload, but other files still open', async t => {
  const server = await startServer({ MAX_LIVE_FILES: '3' });
  t.after(() => server.stop());
  const publish = slug => server.api('POST', '/api/artifacts', { slug, type: 'md', content: slug });
  for (const slug of ['readable', 'blocked']) assert.equal((await publish(slug)).status, 201);
  const file = path.join(server.dataDir, 'artifacts', 'blocked', 'meta.json');
  await chmod(file, 0);
  try {
    const refused = await publish('third');
    assert.equal(refused.status, 409);
    assert.equal((await refused.json()).code, 'usage_unavailable');
    assert.equal((await server.api('GET', '/api/artifacts/readable/source')).status, 200);
    assert.deepEqual((await (await server.api('GET', '/api/artifacts')).json()).map(m => m.slug), ['readable']);
    assert.equal((await (await server.api('GET', '/api/usage')).json()).limits, null);
  } finally {
    await chmod(file, 0o600);
  }
  const answers = await Promise.all(['third', 'fourth'].map(publish));
  assert.deepEqual(answers.map(r => r.status).sort(), [201, 409]);
  assert.equal((await answers.find(r => !r.ok).json()).code, 'no_room_files');
});

test('a warm count notices another writer and a changed source under the same record', async () => {
  const root = await tmpDir();
  const storage = await createAt(root);
  const other = await createAt(root);
  const limits = createLimits({
    env: { STORAGE_LIMIT_MB: '1', MAX_LIVE_FILES: '2' }, storage,
    listMetas: rows => rows.map(row => JSON.parse(row.buffer)),
  });
  const add = async slug => {
    await other.put(`${slug}/source.md`, 'a');
    await other.put(`${slug}/meta.json`, JSON.stringify({ slug, type: 'md' }));
  };
  await add('one');
  const before = await limits.usage();
  await writeFile(path.join(root, 'one/source.md'), 'longer');
  assert.equal((await limits.usage()).bytes, before.bytes + 5);
  await add('two');
  await assert.rejects(limits.write({ isNew: true }, assert.fail), { code: 'no_room_files' });
  await other.deleteSlug('two');
  assert.equal((await limits.usage()).files, 1);
  await other.delete('one/source.md');
  await limits.write({ bytes: 1 }, async () => {});
  assert.equal((await limits.usage()).damaged, 1);
});

test('mixed changes match a cold count after each step and across a restart', async t => {
  const dir = await tmpDir();
  const env = { DATA_DIR: dir, STORAGE_LIMIT_MB: '32', MAX_LIVE_FILES: '20' };
  let server = await startServer(env);
  t.after(() => server.stop());
  const storage = await createAt(path.join(dir, 'artifacts'));
  let seed = 239;
  const random = n => (seed = seed * 16807 % 2147483647) % n;
  const call = async (method, route, body) => {
    const res = await server.api(method, route, body);
    const value = await res.json();
    assert.ok(res.ok, `${method} ${route}: ${JSON.stringify(value)}`);
    return value;
  };
  const live = new Map(), trash = new Map(), seen = new Set();
  for (let i = 0; i < 50; i++) {
    const actions = ['publish'];
    if (live.size) actions.push('replace', 'pin', 'version', 'trash', 'rename', 'delete');
    if (trash.size) actions.push('restore');
    const action = actions[random(actions.length)];
    seen.add(action);
    const slug = [...live.keys()][random(live.size || 1)];
    const item = `/api/artifacts/${slug}`;
    const next = `draft-${i}`;
    const content = 'x'.repeat(1 + random(8000));
    if (action === 'publish') {
      live.set(next, (await call('POST', '/api/artifacts', { slug: next, content, type: 'md' })).revision);
    } else if (action === 'replace') {
      live.set(slug, (await call('PUT', item, { type: 'md', content })).revision);
    } else if (action === 'version') {
      await call('PATCH', item + '/versions', { limit: random(4) + 1 });
    } else if (action === 'pin') {
      await call('POST', item + '/pins', { expectedRevision: live.get(slug) });
    } else if (action === 'rename') {
      await call('PATCH', item, { slug: next });
      live.set(next, live.get(slug));
      live.delete(slug);
    } else if (action === 'trash') {
      await call('POST', item + '/trash');
      trash.set(slug, live.get(slug));
      live.delete(slug);
    } else if (action === 'restore') {
      const restored = [...trash.keys()][random(trash.size)];
      await call('POST', `/api/trash/${restored}/restore`);
      live.set(restored, trash.get(restored));
      trash.delete(restored);
    } else {
      await call('DELETE', item);
      live.delete(slug);
    }
    if (i === 25) {
      await server.stop();
      server = await startServer(env);
    }
    const fresh = createLimits({ env, storage, listMetas: rows => rows.map(row => JSON.parse(row.buffer)) });
    const { limits } = await call('GET', '/api/usage');
    assert.deepEqual(limits, await fresh.usage({ detail: true }), `step ${i} ${action}`);
    assert.equal(limits.files, live.size);
    assert.equal(Object.values(limits.parts).reduce((sum, n) => sum + n), limits.bytes);
  }
  assert.equal(seen.size, 8);
});

test('only one writer can take the last bytes above four GiB', async () => {
  const gb = 1024 ** 3;
  const metas = [{ slug: 'site', type: 'zip', bytes: 30 * gb - 65536, files: 1 }];
  const limits = createLimits({
    env: { STORAGE_LIMIT_MB: String(30 * 1024) }, storage: {}, listMetas: async () => metas,
  });
  const add = slug => limits.write({ bytes: 32768, files: 2, isNew: true }, async () => {
    metas.push({ slug, type: 'zip', bytes: 32768, files: 1 });
  });
  const results = await Promise.allSettled([add('first'), add('second')]);
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'rejected']);
  assert.equal(results[1].reason.code, 'no_room_storage');
  assert.ok((await limits.usage()).bytes <= 30 * gb);
});

test('the report shares one count and only reports the source of a baked page', async () => {
  const storage = await createAt(await tmpDir());
  await storage.put('page/meta.json', JSON.stringify({ slug: 'page', type: 'html' }));
  await storage.put('page/source.html', 'abc');
  await storage.put('page/index.html', 'longer');
  let lists = 0, reads = 0;
  const { listMetas: list, head } = storage;
  storage.listMetas = options => { lists++; return list.call(storage, options); };
  storage.head = key => { reads++; return head.call(storage, key); };
  const listMetas = rows => rows.map(row => JSON.parse(row.buffer));
  const limits = createLimits({ env: { STORAGE_LIMIT_MB: '1' }, storage, listMetas });
  const usage = createUsage({ storage, listMetas, snapshot: limits.snapshot, version: '1.0.0', backend: 'local' });
  const status = await usage.status();
  assert.equal(status.report.bytes, 3);
  assert.ok(status.limits.bytes >= 9 + 3 * 4096);
  assert.deepEqual([lists, reads], [1, 2]);
  await limits.write({ bytes: 1 }, async () => {});
  assert.equal(reads, 2);
});

test('one missing source leaves room to publish, replace, trash and remove it', async t => {
  const server = await startServer({ MAX_LIVE_FILES: '5', STORAGE_LIMIT_MB: '5' });
  t.after(() => server.stop());
  const publish = slug => server.api('POST', '/api/artifacts', { slug, type: 'md', content: 'abc' });
  const usage = async () => (await (await server.api('GET', '/api/usage')).json()).limits;
  const broken = '/api/artifacts/broken';
  const file = path.join(server.dataDir, 'artifacts', 'broken', 'source.md');
  await publish('broken');
  const good = await usage();
  await chmod(file, 0);
  const unreadable = await usage();
  assert.equal(unreadable.damaged, 1);
  assert.equal(unreadable.bytes, good.bytes);
  assert.equal((await publish('beside')).status, 201);
  // Replacing unreadable bytes cannot save a version of them.
  assert.equal((await server.api('PATCH', broken + '/versions', { limit: 1 })).status, 200);
  assert.equal((await server.api('PUT', broken, { type: 'md', content: 'readable' })).status, 200);
  // Replacing bytes preserves the operator's file permissions.
  assert.equal((await usage()).damaged, 1);
  await chmod(file, 0o600);
  assert.equal(await (await server.api('GET', broken + '/source')).text(), 'readable');
  assert.equal((await usage()).damaged, 0);
  await unlink(file);
  assert.equal((await publish('other')).status, 201);
  assert.equal((await usage()).damaged, 1);
  assert.equal((await server.api('PUT', broken, { type: 'md', content: 'new', expectedRevision: null })).status, 200);
  assert.equal((await usage()).damaged, 0);
  await unlink(file);
  assert.equal((await server.api('POST', broken + '/trash')).status, 200);
  assert.equal((await publish('more')).status, 201);
  const [trashed] = await (await server.api('GET', '/api/trash')).json();
  assert.equal((await server.api('DELETE', '/api/trash/broken?trashedAt=' + trashed.trashedAt)).status, 200);
});

test('old sites and damaged folders reuse their measured sizes', async () => {
  const storage = await createAt(await tmpDir());
  await storage.put('old/meta.json', JSON.stringify({ slug: 'old', type: 'zip' }));
  await storage.put('old/site/index.html', 'body');
  await storage.put('bad/meta.json', '{');
  await storage.put('bad/source.md', 'abc');
  let reads = 0;
  const { head } = storage;
  storage.head = key => { reads++; return head(key); };
  const limits = createLimits({ storage, env: { STORAGE_LIMIT_MB: '10' },
    listMetas: rows => rows.map(({ slug, buffer }) => slug === 'bad' ? { slug, record: '{', damaged: true } : JSON.parse(buffer)) });
  const first = await limits.usage();
  const cold = reads;
  assert.ok(first.bytes >= 4 * 4096);
  assert.deepEqual(await limits.usage(), first);
  assert.equal(reads, cold);
});

test('a failed content HEAD keeps the stored size and logs the key once, then recovers', async t => {
  const warn = t.mock.method(console, 'warn', () => {});
  const meta = { slug: 'build', type: 'apk', app: { size: 600000 } };
  let readable = false;
  const storage = { async head() { if (!readable) throw new Error('unavailable'); return { size: 600000 }; } };
  const limits = createLimits({ storage, env: { STORAGE_LIMIT_MB: '1' }, listMetas: async () => [meta] });
  const broken = await limits.usage();
  assert.equal(broken.damaged, 1);
  await assert.rejects(limits.write({ bytes: 500000 }, assert.fail), { code: 'no_room_storage' });
  await limits.write({ bytes: 1 }, async () => {});
  assert.equal(warn.mock.calls.length, 1);
  assert.ok(warn.mock.calls[0].arguments.includes('build/source.apk'));
  readable = true;
  assert.deepEqual(await limits.usage(), { ...broken, damaged: 0 });
});

test('usage can finish while an upload waits on storage', async () => {
  const limits = createLimits({ env: { MAX_LIVE_FILES: '2' }, storage: {}, listMetas: async () => [] });
  const started = Promise.withResolvers(), finish = Promise.withResolvers();
  const upload = limits.write({ isNew: true }, () => {
    started.resolve();
    return finish.promise;
  });
  await started.promise;
  try {
    const result = await Promise.race([limits.usage({ detail: true }), new Promise(resolve => setImmediate(resolve))]);
    assert.equal(result?.files, 0);
  } finally {
    finish.resolve();
    await upload;
  }
});

test('a record that is a folder counts as a damaged file and stops nothing', async t => {
  const server = await startServer({ MAX_LIVE_FILES: '9' });
  t.after(() => server.stop());
  const publish = slug => server.api('POST', '/api/artifacts', { slug, type: 'md', content: slug });
  assert.equal((await publish('odd')).status, 201);
  const file = path.join(server.dataDir, 'artifacts', 'odd', 'meta.json');
  await unlink(file);
  await mkdir(file);
  assert.equal((await publish('other')).status, 201);
  assert.equal((await (await server.api('GET', '/api/usage')).json()).limits.damaged, 1);
});

test('a file that cannot be measured keeps its size after another write failed', async () => {
  const root = await tmpDir();
  const storage = await createAt(root);
  await storage.put('big/source.md', 'x'.repeat(700_000));
  await storage.put('big/meta.json', JSON.stringify({ slug: 'big', type: 'md' }));
  let broken = false;
  const limits = createLimits({
    env: { STORAGE_LIMIT_MB: '1' },
    storage: {
      ...storage,
      // A disk that still lists the record and no longer gives the size of the source.
      listMetas: async options => (await storage.listMetas(options)).map(row => (broken ? { ...row, sizes: new Map() } : row)),
      head: async key => { if (broken) throw new Error('EIO'); return storage.head(key); },
    },
    listMetas: rows => rows.map(row => JSON.parse(row.buffer)),
  });
  await limits.usage();
  broken = true;
  await assert.rejects(limits.write({ bytes: 1 }, async () => { throw new Error('disk full'); }), /disk full/);
  await assert.rejects(limits.write({ bytes: 500_000 }, assert.fail), { code: 'no_room_storage' });
});
