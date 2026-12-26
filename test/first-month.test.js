// The line about the first month, through the server: counted from the files and answers it has, and
// gone for good once it was put away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { startS3 } from './helpers/s3.js';
import { startServer } from './helpers/server.js';

const s3 = await import('../storage/s3.js').catch(() => null);

const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();

async function ownerOf(srv) {
  const account = { username: 'owner', password: 'owner-password-1' };
  const setup = await fetch(`${srv.base}/api/auth/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(account) });
  const headers = { cookie: setup.headers.getSetCookie()[0].split(';')[0], 'x-artifacts-csrf': (await setup.json()).csrf, 'content-type': 'application/json' };
  return async (method = 'GET', body) => (await fetch(`${srv.base}/api/start`, { method, headers, body: body && JSON.stringify(body) })).json();
}

test('a month after the first file the dashboard is told what happened, until it is put away', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const start = await ownerOf(srv);
  // This server is young when it first looks.
  assert.equal((await start()).month, undefined);

  for (const slug of ['first', 'second']) await srv.api('POST', '/api/artifacts', { slug, type: 'md', content: `# ${slug}` });
  const at = (...parts) => path.join(srv.dataDir, 'artifacts', ...parts);
  for (const slug of ['first', 'second']) {
    const meta = JSON.parse(await readFile(at(slug, 'meta.json'), 'utf8'));
    await writeFile(at(slug, 'meta.json'), JSON.stringify({ ...meta, createdAt: ago(31), ...(slug === 'first' && { feedbackCount: 1 }) }));
  }
  await mkdir(at('first', 'versions', 'pins'), { recursive: true });
  await writeFile(at('first', 'versions', 'pins', 'feedback.json'), JSON.stringify({ responses: [{ id: 'a', createdAt: ago(20), decision: 'looks-good' }] }));

  assert.deepEqual((await start()).month, { files: 2, pages: true, answers: 1, yes: 1 });
  await start('PUT', { seen: 'month' });
  assert.equal((await start()).month, undefined);
});

// In S3 each record is a request, on every visit of the dashboard.
test('the dashboard reads each record once, before the line and after it was put away', { skip: s3 ? false : 'aws4fetch is not installed' }, async (t) => {
  const store = await startS3();
  const srv = await startServer(store.env);
  t.after(async () => { await srv.stop(); await store.stop(); });
  const start = await ownerOf(srv);
  for (const slug of ['one', 'two', 'three']) assert.equal((await srv.api('POST', '/api/artifacts', { slug, type: 'md', content: slug })).status, 201);
  let reads = 0;
  store.hold(({ method, key }) => { if (method === 'GET' && /^(one|two|three)\/meta\.json$/.test(key)) reads++; return false; });
  await start();
  assert.equal(reads, 3);
  await start('PUT', { seen: 'month' });
  reads = 0;
  await start();
  assert.equal(reads, 3);
});
