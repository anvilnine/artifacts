import assert from 'node:assert/strict';
import { chmod } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { clientFacingError } from '../lib/errors.js';
import { markRefusals } from '../storage/index.js';
import { startS3 } from './helpers/s3.js';
import { startServer } from './helpers/server.js';

const s3 = await import('../storage/s3.js').catch(() => null);
const skip = s3 ? false : 'aws4fetch is not installed';
const file = (slug, content = '# one') => ({ slug, type: 'md', content });

for (const status of [403, 507]) {
  test(`an S3 store that answers ${status} is named, at once and without its own words`, { skip }, async (t) => {
    const store = await startS3();
    const srv = await startServer(store.env);
    t.after(async () => { await srv.stop(); await store.stop(); });
    assert.equal((await srv.api('POST', '/api/artifacts', file('kept'))).status, 201);

    // Refuses one call. A server that asked again would get through.
    const refuse = (end) => store.hold(({ method, key }) => method === 'PUT' && key.endsWith(end)).go(status);
    refuse('fresh/meta.json');
    const started = Date.now();
    const made = await srv.api('POST', '/api/artifacts', file('fresh'));
    const answer = await made.json();
    assert.deepEqual([made.status, answer.code], [507, 'storage_refused']);
    assert.match(answer.error, /full, or the server may not write/);
    assert.doesNotMatch(JSON.stringify(answer), /s3 |fresh\//);
    assert.ok(Date.now() - started < 5000, 'a refusal was asked again and again');
    assert.match(srv.output(), new RegExp(`s3 put fresh/meta\\.json: ${status}`));
    assert.equal(store.record('fresh'), null);

    // The address is taken by then, and is given back.
    refuse('fresh/source.md');
    assert.equal((await (await srv.api('POST', '/api/artifacts', file('fresh'))).json()).code, 'storage_refused');
    assert.equal(store.record('fresh'), null);

    refuse('kept/source.md');
    const changed = await srv.api('PUT', '/api/artifacts/kept', file(undefined, '# two'));
    assert.deepEqual([changed.status, (await changed.json()).code], [507, 'storage_refused']);
    assert.equal(await (await srv.api('GET', '/api/artifacts/kept/source')).text(), '# one');

    // The store takes files again, and the name is free.
    assert.equal((await srv.api('POST', '/api/artifacts', file('fresh'))).status, 201);
  });
}

test('a data folder that may not be written to is named', { skip: process.getuid?.() === 0 || process.platform === 'win32' }, async (t) => {
  const srv = await startServer();
  const folder = path.join(srv.dataDir, 'artifacts');
  t.after(async () => { await chmod(folder, 0o700); await srv.stop(); });
  await chmod(folder, 0o500);
  const res = await srv.api('POST', '/api/artifacts', file('fresh'));
  const body = await res.text();
  assert.deepEqual([res.status, JSON.parse(body).code], [507, 'storage_refused']);
  assert.ok(!body.includes(path.basename(srv.dataDir)), 'the answer names the folder');
});

test('only a refused change is marked, not a read and not another failure', async () => {
  const store = (err) => markRefusals({ put: async () => { throw err; }, getBuffer: async () => { throw err; } });
  const said = async (call) => clientFacingError(await call.then(() => null, (err) => err))?.code;
  const full = () => Object.assign(new Error('x'), { code: 'ENOSPC' });
  assert.equal(await said(store(full()).put()), 'storage_refused');
  assert.equal(await said(store(full()).getBuffer()), undefined);
  const sqlite = (errcode) => Object.assign(new Error('x'), { code: 'ERR_SQLITE_ERROR', errcode });
  assert.equal(await said(store(sqlite(13)).put()), 'storage_refused');
  assert.equal(await said(store(sqlite(5)).put()), undefined);
  assert.equal(await said(store(new Error('x')).put()), undefined);
});
