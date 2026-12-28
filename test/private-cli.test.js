import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename, dirname, join } from 'node:path';
import test, { describe } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import AdmZip from 'adm-zip';

import { startServer, TEST_KEY } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

// Each case has its own server, so four run at once.
describe('the CLI with private files', { concurrency: 4 }, () => {
  test('CLI replaces a zip with one PUT and sends link lifetimes to the right endpoints', async (t) => {
    const requests = [];
    const hints = [];
    const server = createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      // The look for a file of the same name fails here, and the publish must not.
      if (req.method === 'GET' && req.url.startsWith('/api/artifacts?')) {
        hints.push(Object.fromEntries(new URL(req.url, 'http://localhost').searchParams));
        return res.writeHead(500).end();
      }
      requests.push({ method: req.method, url: req.url, body: Buffer.concat(chunks) });
      res.end(JSON.stringify({ slug: 'demo', url: 'https://example.test/a/demo/?k=token', visibility: 'private', files: 1 }));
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
    assert.equal(requests[0].url, `/api/artifacts/demo/zip?${new URLSearchParams({ filename: basename(dir), ttl: 'never' })}`);
    assert.equal(new AdmZip(requests[0].body).readAsText('index.html'), 'new site');

    const zip = join(dir, 'demo.zip');
    await writeFile(zip, requests[0].body);
    await cli('deploy', zip, '--ttl', '60');
    assert.equal(requests[1].method, 'POST');
    assert.equal(requests[1].url, '/api/artifacts/zip?filename=demo.zip&ttl=60');
    assert.deepEqual(requests[1].body, requests[0].body);

    await cli('publish', page, '--ttl', '90');
    assert.equal(JSON.parse(requests[2].body).ttl, '90');
    assert.deepEqual(hints, [{ fileSlug: 'index', sameAs: 'demo' }]);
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

  test('upsert creates only on a confirmed miss and keeps create settings off the PUT', async (t) => {
    const requests = [];
    let code;
    const server = createServer((req, res) => {
      requests.push([req.method, req.url]);
      req.resume();
      if (req.method === 'PUT') {
        res.writeHead(404);
        res.end(JSON.stringify({ error: 'missing', code }));
      } else {
        res.writeHead(201);
        res.end(JSON.stringify({ slug: 'demo', url: 'https://example.test/a/demo/', visibility: 'public', files: 1 }));
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const dir = await tmpDir();
    await writeFile(join(dir, 'index.html'), 'site');
    const env = { ARTIFACTS_URL: `http://127.0.0.1:${server.address().port}`, ARTIFACTS_API_KEY: 'test' };
    const script = fileURLToPath(new URL('../cli.js', import.meta.url));
    const deploy = () => promisify(execFile)(process.execPath, [
      script, 'deploy', dir, '--slug', 'demo', '--upsert', '--visibility', 'public', '--json',
    ], { env });
    await assert.rejects(deploy(), (err) => err.code === 1 && JSON.parse(err.stdout).status === 404);
    const put = ['PUT', `/api/artifacts/demo/zip?filename=${basename(dir)}`];
    assert.deepEqual(requests, [put]);
    code = 'artifact_not_found';
    const { stdout } = await deploy();
    assert.equal(JSON.parse(stdout).visibility, 'public');
    assert.deepEqual(requests.slice(1), [
      put,
      ['POST', `/api/artifacts/zip?filename=${basename(dir)}&slug=demo&visibility=public`],
    ]);
  });

  test('--require-installable uses a route that an older server does not have', async (t) => {
    const requests = [];
    let old = true;
    const server = createServer((req, res) => {
      requests.push(`${req.method} ${req.url}`);
      req.resume();
      res.statusCode = old ? 404 : 200;
      res.end(JSON.stringify(old ? { error: 'not found' } : { slug: 'demo', url: 'https://example.test/a/demo', type: 'ipa', installCheck: 'no_known_blocker' }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const file = join(await tmpDir(), 'Kiln.ipa');
    await writeFile(file, 'build');
    const env = { ARTIFACTS_URL: `http://127.0.0.1:${server.address().port}`, ARTIFACTS_API_KEY: 'test' };
    const script = fileURLToPath(new URL('../cli.js', import.meta.url));
    const update = () => promisify(execFile)(process.execPath, [script, 'update', 'demo', file, '--require-installable'], { env });
    await assert.rejects(update(), /Nothing was uploaded/);
    old = false;
    await update();
    assert.deepEqual(new Set(requests), new Set(['PUT /api/artifacts/demo/app/installable?type=ipa&filename=Kiln.ipa']));
  });

  test('a second publish names the first file, and a folder is sent to deploy, in words a shell takes back', async (t) => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const dir = await tmpDir();
    const file = join(dir, "it's a draft.md");
    await writeFile(file, '# Plan');
    const script = fileURLToPath(new URL('../cli.js', import.meta.url));
    const run = (...args) => promisify(execFile)(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ARTIFACTS_URL: srv.base, ARTIFACTS_API_KEY: TEST_KEY } });
    const first = await run('publish', file);
    assert.doesNotMatch(first.stderr, /second file/);
    const slug = new URL(first.stdout.trim()).pathname.split('/').at(-1);
    const command = (await run('publish', file)).stderr.match(/use: (artifacts update .+)/)[1];
    const { stdout } = await promisify(execFile)('/bin/sh', ['-c', `artifacts() { printf '%s\\n' "$@"; }; ${command}`]);
    assert.deepEqual(stdout.trim().split('\n'), ['update', slug, file]);
    // A newer match by address wins over a title match, even with a different title.
    await srv.api('POST', '/api/artifacts', { slug: 'it-s-a-draft', type: 'md', content: '# Other' });
    assert.match((await run('publish', file)).stderr, /artifacts update it-s-a-draft /);
    await assert.rejects(run('publish', dir), /artifacts deploy/);
    await writeFile(join(dir, 'a.mp4'), 'x');
    await assert.rejects(run('publish', join(dir, 'a.mp4')), /MP4 files cannot be published/);
  });

  // People and CI jobs deploy whole build folders. A site that loses a file with exit code 0 is broken in silence.
  test('deploy keeps every ordinary file, warns about what looks secret, and leaves hidden and key files here', async (t) => {
    const srv = await startServer();
    t.after(() => srv.stop());
    const dir = await realpath(await tmpDir());
    const outside = await realpath(await tmpDir());
    await writeFile(join(outside, 'other.html'), 'other');
    const sent = { 'index.html': 'home', 'env.json': '{}', 'locales/en/passwords.json': '{}', 'docs/secrets/index.html': 'x', 'docs/secrets/a.txt': 'x',
      'node_modules/lib/a.js': 'x', '.well-known/security.txt': 'x', 'v2/a.html': 'x', 'guide.html': 'AKIAIOSFODNN7EXAMPLE', 'app.js': `sk_live_${'x1Y2z3W4'.repeat(3)}` };
    for (const [name, text] of Object.entries({ ...sent, '.env': 'A=1', 'server.pem': 'x', '.claude/settings.json': '{}' })) {
      await mkdir(join(dir, dirname(name)), { recursive: true });
      await writeFile(join(dir, name), text);
    }
    await symlink('v2', join(dir, 'latest'));
    await symlink('.', join(dir, 'loop'));
    await symlink(join(outside, 'other.html'), join(dir, 'other.html'));
    const script = fileURLToPath(new URL('../cli.js', import.meta.url));
    const run = (...args) => promisify(execFile)(process.execPath, [script, ...args], { env: { PATH: process.env.PATH, ARTIFACTS_URL: srv.base, ARTIFACTS_API_KEY: TEST_KEY } });
    const { stdout, stderr } = await run('deploy', dir, '--slug', 'whole-site', '--json');
    assert.deepEqual(JSON.parse(stdout).leftOut.map(({ path }) => path).sort(), ['.claude/', '.env', 'loop/', 'other.html', 'server.pem']);
    assert.match(stderr, /app\.js \(a Stripe key\)/);
    assert.doesNotMatch(stderr, /guide\.html|passwords\.json/);
    const got = new AdmZip(Buffer.from(await (await srv.api('GET', '/api/artifacts/whole-site/source')).arrayBuffer())).getEntries().map((e) => e.entryName).sort();
    assert.deepEqual(got, [...Object.keys(sent), 'latest/a.html'].sort());
  });

  test('source gives the files of a site as a ZIP, never the page the site has at that address', async (t) => {
    const srv = await startServer({ DEFAULT_VISIBILITY: 'public' });
    t.after(() => srv.stop());
    const zip = new AdmZip();
    zip.addFile('index.html', Buffer.from('home'));
    zip.addFile('source/index.html', Buffer.from('a page'));
    await srv.api('POST', '/api/artifacts/zip?slug=custom', zip.toBuffer(), { 'Content-Type': 'application/zip' });
    await srv.api('POST', '/api/artifacts', { slug: 'plain', type: 'md', content: '# text' });
    const dir = await tmpDir('dropkiln-cli-source-');
    const script = fileURLToPath(new URL('../cli.js', import.meta.url));
    const run = (key, ...args) => promisify(execFile)(process.execPath, [script, 'source', ...args], { env: { PATH: process.env.PATH, ARTIFACTS_URL: srv.base, ...(key && { ARTIFACTS_API_KEY: key }) } });
    await run(TEST_KEY, 'custom', '-o', join(dir, 'a.zip'));
    assert.deepEqual(new AdmZip(join(dir, 'a.zip')).getEntries().map((e) => e.entryName).sort(), ['index.html', 'source/index.html']);
    await assert.rejects(run('', 'custom', '-o', join(dir, 'b.zip')));
    await assert.rejects(readFile(join(dir, 'b.zip')), { code: 'ENOENT' });
    for (const key of ['', 'wrong-key']) assert.equal((await run(key, 'plain')).stdout, '# text');
    await srv.api('POST', '/api/artifacts', { slug: 'letters', type: 'html', content: 'PK example <h1>Title</h1>' });
    await assert.rejects(run(TEST_KEY, 'letters', '-o', join(dir, 'c.zip')), /did not come back as a ZIP/);
    await assert.rejects(readFile(join(dir, 'c.zip')), { code: 'ENOENT' });
  });

  test('CLI chooses the upload format before sending a password or replacing a revision', async (t) => {
    const dir = await tmpDir();
    const file = join(dir, 'map.png');
    const bytes = Buffer.from([137, 80, 78, 71, 255]);
    await writeFile(file, bytes);
    const writes = [];
    let lists = 0;
    const server = createServer(async (req, res) => {
      if (req.method === 'GET') {
        const query = new URL(req.url, 'http://localhost').searchParams;
        if (lists < 2 ? query.get('fileSlug') !== 'map' : query.get('limit') !== '1') return res.writeHead(400).end();
        if (++lists > 2) res.setHeader('X-Takes-Bytes', 'pdf, image');
        if (lists > 4) res.setHeader('X-Password-Header', 'X-Artifact-Password');
        res.setHeader('X-More-Matches', 'false');
        return res.end('[]');
      }
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      writes.push({ url: new URL(req.url, 'http://localhost'), headers: req.headers, body: Buffer.concat(chunks) });
      res.end(JSON.stringify({ slug: 'map', url: 'https://example.test/a/map', visibility: 'password' }));
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => server.close());
    const env = { HOME: dir, ARTIFACTS_URL: `http://127.0.0.1:${server.address().port}`, ARTIFACTS_API_KEY: TEST_KEY };
    const script = fileURLToPath(new URL('../cli.js', import.meta.url));
    const password = 'two & 三%';
    const run = (...args) => promisify(execFile)(process.execPath, [script, ...args, '--visibility', 'password', '--password', password], { env });
    await assert.rejects(run('publish', file, '--alt', 'A river'));
    await run('publish', file);
    await run('update', 'map', file, '--expected-revision', 'first', '--alt', '', '--description', 'A map');
    assert.equal(lists, 3);
    assert.equal(writes[1].url.searchParams.get('alt'), '');
    assert.equal(writes.length, 2);
    for (const { url } of writes) assert.equal(url.searchParams.has('password'), false);
    const old = JSON.parse(writes[0].body);
    assert.equal(old.content, bytes.toString('base64'));
    assert.equal(old.password, password);
    assert.deepEqual(writes[1].body, bytes);
    assert.equal(writes[1].url.searchParams.get('expectedRevision'), 'first');
    assert.equal(writes[1].headers['x-artifact-password'], encodeURIComponent(password));

    await run('deploy', file);
    assert.equal(writes[2].url.searchParams.get('password'), password);
    await run('deploy', file);
    await run('publish', file, '--type', 'ipa');
    await run('update', 'map', file, '--type', 'ipa');
    assert.equal(writes.length, 6);
    for (const { url, headers } of writes.slice(3)) {
      assert.equal(url.searchParams.has('password'), false);
      assert.equal(headers['x-artifact-password'], encodeURIComponent(password));
    }
  });
});
