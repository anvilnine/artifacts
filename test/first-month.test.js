// The line about the first month, through the server: counted from the files and answers it has, and
// gone for good once it was put away.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { startServer } from './helpers/server.js';

const ago = (days) => new Date(Date.now() - days * 864e5).toISOString();

test('a month after the first file the dashboard is told what happened, until it is put away', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const account = { username: 'owner', password: 'owner-password-1' };
  const setup = await fetch(`${srv.base}/api/auth/setup`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(account) });
  const owner = { cookie: setup.headers.getSetCookie()[0].split(';')[0], 'x-artifacts-csrf': (await setup.json()).csrf, 'content-type': 'application/json' };
  const start = async (method = 'GET', body) => (await fetch(`${srv.base}/api/start`, { method, headers: owner, body: body && JSON.stringify(body) })).json();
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
