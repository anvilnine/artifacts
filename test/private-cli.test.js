import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import AdmZip from 'adm-zip';

import { tmpDir } from './helpers/tmp.js';

test('CLI replaces a zip with one PUT and sends link lifetimes to the right endpoints', async (t) => {
  const requests = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({ method: req.method, url: req.url, body: Buffer.concat(chunks) });
    res.end(JSON.stringify({ url: 'https://example.test/a/demo/?k=token', visibility: 'private', files: 1 }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const env = { ARTIFACTS_URL: `http://127.0.0.1:${server.address().port}`, ARTIFACTS_API_KEY: 'test' };
  const script = fileURLToPath(new URL('../cli.js', import.meta.url));
  const cli = (...args) => promisify(execFile)(process.execPath, [script, ...args], { env });
  const dir = await tmpDir();
  const page = join(dir, 'index.html');
  await writeFile(page, 'new site');

  await assert.rejects(cli('deploy', dir, '--replace'));
  await assert.rejects(cli('deploy', dir, '--replace', '--slug', 'demo', '--visibility', 'public'));
  const replaced = await cli('deploy', dir, '--slug', 'demo', '--replace', '--ttl', 'never');
  assert.equal(replaced.stdout.trim(), 'https://example.test/a/demo/?k=token');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].method, 'PUT');
  assert.equal(requests[0].url, '/api/artifacts/demo/zip?ttl=never');
  assert.equal(new AdmZip(requests[0].body).readAsText('index.html'), 'new site');

  const zip = join(dir, 'demo.zip');
  await writeFile(zip, requests[0].body);
  await cli('deploy', zip, '--ttl', '60');
  assert.equal(requests[1].method, 'POST');
  assert.equal(requests[1].url, '/api/artifacts/zip?ttl=60');
  assert.deepEqual(requests[1].body, requests[0].body);

  await cli('publish', page, '--ttl', '90');
  assert.equal(JSON.parse(requests[2].body).ttl, '90');
  await cli('publish', page, '--type', 'apk', '--ttl', '90');
  const app = new URL(requests[3].url, env.ARTIFACTS_URL);
  assert.equal(app.pathname, '/api/artifacts/app');
  assert.equal(app.searchParams.get('ttl'), '90');
  await cli('rotate', 'demo', '--ttl', 'never');
  assert.deepEqual(JSON.parse(requests[4].body), { rotateToken: true, ttl: 'never' });
  await cli('project-access', 'Sites/Gallery', 'shared');
  assert.equal(requests[5].method, 'PUT');
  assert.equal(requests[5].url, '/api/projects/access');
  assert.deepEqual(JSON.parse(requests[5].body), { path: 'Sites/Gallery', access: 'shared' });
});
