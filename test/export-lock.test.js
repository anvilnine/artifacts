// "Download everything" runs one at a time, so its one place must come back however a download ends.
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import AdmZip from 'adm-zip';

import { startServer, TEST_KEY } from './helpers/server.js';

const hook = new URL('./helpers/held-reads.js', import.meta.url).href;

async function until(check, what) {
  for (let tries = 0; tries < 300; tries++) {
    if (await check()) return;
    await wait(10);
  }
  assert.fail(what);
}

test('a download that is left or fails gives its place back', async (t) => {
  const srv = await startServer({ NODE_OPTIONS: `--import=${hook}` });
  t.after(() => srv.stop());
  const home = path.join(srv.dataDir, 'artifacts');
  const file = (slug, name) => path.join(home, slug, name);
  // Bigger than the buffers on the way, so bytes reach the caller before the next file is read.
  for (const [slug, content] of [['first', 'x'.repeat(3 * 1024 * 1024)], ['second', 'small']]) {
    assert.equal((await srv.api('POST', '/api/artifacts', { slug, type: 'html', content })).status, 201);
  }

  // Arms one held read, and hands back a wait for the server to reach it.
  async function hold(target, { pass = false } = {}) {
    const times = () => srv.output().split(`holding ${target}\n`).length;
    const before = times();
    await writeFile(`${target}.hold`, '');
    if (pass) await writeFile(`${target}.go`, '');
    return () => until(() => times() > before, `the server never read ${target}`);
  }

  // Asks for everything. `got` counts what has come back.
  function send() {
    const socket = net.connect(Number(new URL(srv.base).port), '127.0.0.1');
    const caller = {
      got: 0,
      // The round trip lets the server hear of it before the test lets a read go on.
      async leave() {
        socket.destroy();
        await (await srv.api('GET', '/healthz')).arrayBuffer();
      },
    };
    socket.on('data', (chunk) => { caller.got += chunk.length; });
    socket.on('error', () => {});
    socket.write(`GET /api/export HTTP/1.1\r\nHost: localhost\r\nAuthorization: Bearer ${TEST_KEY}\r\n\r\n`);
    return caller;
  }

  // The next caller gets everything. A short wait covers the server noticing that the last one left.
  async function free(after) {
    let res;
    await until(async () => {
      res = await srv.api('GET', '/api/export');
      if (res.status !== 200) await res.arrayBuffer();
      return res.status !== 429;
    }, `${after}: a download of everything is still "running"`);
    assert.equal(res.status, 200, after);
    const zip = new AdmZip(Buffer.from(await res.arrayBuffer()));
    assert.equal(JSON.parse(zip.readAsText('files.json')).files.length, 2, after);
  }

  // These reads never finish: the place must come back all the same.
  let reached = await hold(file('first', 'source.html'));
  let caller = send();
  await reached();
  await caller.leave();
  await free('left before the first byte');

  reached = await hold(file('second', 'source.html'));
  caller = send();
  await reached();
  await until(() => caller.got > 1024 * 1024, 'no bytes arrived');
  await caller.leave();
  await free('left in the middle');

  reached = await hold(file('first', 'meta.json'));
  caller = send();
  await reached();
  await caller.leave();
  await writeFile(`${file('first', 'meta.json')}.go`, '');
  await free('left while the files were being listed');

  // The list waits in the write queue to finish a rename, behind a write that waits for storage.
  const record = JSON.parse(await readFile(file('first', 'meta.json'), 'utf8'));
  await mkdir(path.join(home, 'renamed'));
  await writeFile(file('renamed', 'meta.json'), JSON.stringify({ ...record, renamingTo: 'renamed' }));
  reached = await hold(file('first', 'meta.json'));
  const write = srv.api('PATCH', '/api/artifacts/first', { title: 'held' });
  await reached();
  reached = await hold(file('renamed', 'meta.json'), { pass: true });
  caller = send();
  await reached();
  await caller.leave();
  await writeFile(`${file('first', 'meta.json')}.go`, '');
  assert.equal((await write).status, 200);
  await free('left while the list waited in the write queue');

  await writeFile(`${file('second', 'source.html')}.fail`, '');
  await assert.rejects((await srv.api('GET', '/api/export')).arrayBuffer(), 'half a download must not look complete');
  await free('a read failed in the middle');

  // A record that cannot be read is named, never left out without a word.
  await chmod(file('second', 'meta.json'), 0);
  const zip = new AdmZip(Buffer.from(await (await srv.api('GET', '/api/export')).arrayBuffer()));
  const list = JSON.parse(zip.readAsText('files.json'));
  assert.ok(list.notIncluded.some((f) => f.slug === 'second' && /could not be read/.test(f.reason)), JSON.stringify(list.notIncluded));
});
