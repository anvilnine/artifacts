// One request must never end the server, whatever it asks for and whatever storage does meanwhile.
import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';

import { startServer } from './helpers/server.js';

const hook = new URL('./helpers/held-reads.js', import.meta.url).href;

test('a visitor cannot stop the server, and neither can a read that fails', async (t) => {
  const srv = await startServer({ NODE_OPTIONS: `--import=${hook}` });
  t.after(() => srv.stop());
  await srv.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'x', visibility: 'public' });
  // fetch cannot send a whole address in place of a path.
  const raw = (target) => new Promise((resolve) => {
    let answer = '';
    const socket = net.connect(Number(new URL(srv.base).port), '127.0.0.1');
    socket.on('data', (chunk) => { answer += chunk; }).on('error', () => {}).on('close', () => resolve(answer.split(' ')[1]));
    socket.write(`GET ${target} HTTP/1.1\r\nHost: localhost\r\nConnection: close\r\n\r\n`);
  });
  assert.deepEqual([await raw('http://x:99999/a/one?raw=1'), await raw('http://x/a/one?raw=1')], ['400', '200']);
  for (const [method, page] of [['GET', '/a/one'], ['GET', '/a/one/file.pdf'], ['POST', '/a/one/unlock']]) {
    await writeFile(`${path.join(srv.dataDir, 'artifacts', 'one', 'meta.json')}.fail`, '');
    assert.equal((await fetch(srv.base + page, { method })).status, 500, page);
  }
  // A person gets a page, and nothing about it is kept.
  await writeFile(`${path.join(srv.dataDir, 'artifacts', 'one', 'meta.json')}.fail`, '');
  const page = await fetch(`${srv.base}/a/one`, { headers: { accept: 'text/html' } });
  assert.deepEqual([page.status, page.headers.get('cache-control'), page.headers.get('content-type')], [500, 'no-store', 'text/html; charset=utf-8']);
  assert.match(await page.text(), /This page is taking a break/);
  assert.equal((await fetch(`${srv.base}/a/one?raw=1`)).status, 200);
});
