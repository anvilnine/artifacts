// A self-hosted server needs nobody: it does its work with no way out of this computer.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import AdmZip from 'adm-zip';

import { SOURCE_EXT } from '../lib/artifact-files.js';
import { png } from './helpers/pictures.js';
import { CSRF_HEADER } from '../lib/auth.js';
import { fixture, makeIpa } from './helpers/app-builds.js';
import { startServer } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

const GUARD = new URL('./helpers/no-network.js', import.meta.url).href;

async function guarded() {
  const log = path.join(await tmpDir(), 'tried');
  const lines = () => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean) : []);
  return {
    env: { NODE_OPTIONS: `--import=${GUARD}`, NO_NETWORK_LOG: log },
    watched: () => new Set(lines().filter((line) => line.startsWith('watching '))),
    tried: () => [...new Set(lines().filter((line) => !line.startsWith('watching ')))],
  };
}

test('the guard names every way out, from a forked process too', async () => {
  const guard = await guarded();
  await promisify(execFile)(process.execPath, [fileURLToPath(new URL('./helpers/reaches-out.js', import.meta.url))], { env: guard.env });
  assert.deepEqual(guard.tried().sort(), [
    'connect 192.0.2.1:80',
    'connect child.invalid:80',
    'connect fetch.invalid:443',
    'lookup lookup.invalid',
    'lookup resolve.invalid',
    'program curl',
    'udp udp.invalid',
  ]);
});

const zipOf = (files) => {
  const zip = new AdmZip();
  for (const [name, text] of Object.entries(files)) zip.addFile(name, Buffer.from(text));
  return zip.toBuffer();
};

// The smallest files each desktop format is told apart by.
function desktopBuilds() {
  const dmg = Buffer.alloc(1024);
  dmg.write('koly', 512);
  dmg.writeUInt32BE(512, 520);
  const pkg = Buffer.alloc(128);
  pkg.write('xar!');
  pkg.writeUInt16BE(28, 4);
  pkg.writeUInt16BE(1, 6);
  pkg.writeBigUInt64BE(100n, 8);
  const deb = Buffer.from('!<arch>\ndebian-binary   0           0     0     100644  4         `\n2.0\ncontrol.tar.xz');
  const msix = zipOf({ 'AppxManifest.xml': '<xml/>', 'AppxBlockMap.xml': '<xml/>', '[Content_Types].xml': '<xml/>' });
  return { dmg, pkg, deb, msix };
}

const TEXTS = {
  html: '<h1>offline</h1>',
  md: '# offline\n\n```mermaid\ngraph TD; a-->b\n```',
  jsx: 'export default () => <h1 className="text-2xl">offline</h1>;',
  tsx: 'const n: number = 1;\nexport default () => <h1>offline {n}</h1>;',
  bpmn: readFileSync(new URL('./fixtures/bpmn/order-pools.bpmn', import.meta.url), 'utf8'),
  pdf: Buffer.from('%PDF-1.4\noffline\n%%EOF\n').toString('base64'),
  image: png().toString('base64'),
  // Publishing a redirect must not call the address it points at.
  redirect: 'https://redirect.invalid/page',
};

test('a server with no Cloud setting and no way out publishes, serves and gives back', async (t) => {
  const guard = await guarded();
  // The helper passes the server no setting of this machine: no report, feedback or account address.
  const srv = await startServer(guard.env);
  t.after(() => srv.stop());

  const run = async () => {
    const send = (method, route, { body, headers } = {}) => fetch(`${srv.base}${route}`, {
      method,
      redirect: 'manual',
      headers: { ...(body && !Buffer.isBuffer(body) && { 'Content-Type': 'application/json' }), ...headers },
      body: body && !Buffer.isBuffer(body) ? JSON.stringify(body) : body,
    });
    const expect = async (status, pending, step) => {
      const res = await pending;
      if (res.status !== status) assert.fail(`${step}: expected ${status}, got ${res.status} ${await res.text()}`);
      return res;
    };

    // Set up, then sign in again as the owner would on another day.
    const account = { username: 'owner', password: 'owner-password-1' };
    await expect(201, send('POST', '/api/auth/setup', { body: account }), 'setup');
    const signIn = await expect(200, send('POST', '/api/auth/login', { body: account }), 'sign-in');
    const owner = { cookie: signIn.headers.getSetCookie()[0].split(';')[0], [CSRF_HEADER]: (await signIn.json()).csrf };
    const page = await (await expect(200, send('GET', '/', { headers: owner }), 'dashboard')).text();
    for (const [, asset] of page.matchAll(/(?:src|href)="(\/(?:dashboard|fonts)\/[^"]+)"/g)) {
      await expect(200, send('GET', asset), asset);
    }

    const made = await expect(201, send('POST', '/api/keys', { headers: owner, body: { name: 'agent', scopes: ['publish'] } }), 'key');
    const { key } = await made.json();
    const auth = { authorization: `Bearer ${key}` };

    // One of each type, so a new type fails here until it is added.
    const builds = { apk: fixture('sample.apk'), aab: fixture('sample.aab'), ipa: makeIpa(), ...desktopBuilds() };
    const published = [];
    for (const [type, content] of Object.entries(TEXTS)) {
      const res = await expect(201, send('POST', '/api/artifacts', { headers: auth, body: { type, content, slug: `off-${type}`, visibility: 'public' } }), `publish ${type}`);
      published.push({ type, ...await res.json() });
    }
    for (const [type, body] of Object.entries(builds)) {
      const res = await expect(201, send('POST', `/api/artifacts/app?slug=off-${type}&visibility=public`, { headers: auth, body }), `publish ${type}`);
      published.push({ type, ...await res.json() });
    }
    const site = zipOf({ 'index.html': '<link rel="stylesheet" href="a.css"><h1>offline</h1>', 'a.css': 'h1{color:red}' });
    const zip = await expect(201, send('POST', '/api/artifacts/zip?slug=off-zip&visibility=public', { headers: { ...auth, 'Content-Type': 'application/zip' }, body: site }), 'publish zip');
    published.push({ type: 'zip', ...await zip.json() });
    assert.deepEqual(published.map((made) => made.type).sort(), [...Object.keys(SOURCE_EXT), 'zip'].sort());

    // A visitor, with no key and no cookie. Each page's own scripts and styles come from here too.
    for (const { type } of published) {
      const route = `/a/off-${type}${type === 'zip' ? '/' : ''}`;
      const res = await expect(type === 'redirect' ? 301 : 200, send('GET', route), `open ${type}`);
      for (const [asset] of (await res.text()).matchAll(/\/viewer-assets\/[\w.-]+/g)) {
        await expect(200, send('GET', asset), asset);
      }
      if (type !== 'redirect') await expect(200, send('GET', `${route}?raw=1`), `open ${type} without the frame`);
    }
    await expect(200, send('GET', '/a/off-zip/a.css'), 'a file of a site');
    const hidden = await expect(201, send('POST', '/api/artifacts', { headers: auth, body: { type: 'html', content: TEXTS.html, slug: 'off-private' } }), 'publish private');
    await expect(404, send('GET', '/a/off-private'), 'private without its link');
    const link = new URL((await hidden.json()).url);
    const opened = await expect(302, send('GET', `${link.pathname}${link.search}`), 'private with its link');
    const visit = { cookie: opened.headers.getSetCookie().map((cookie) => cookie.split(';')[0]).join('; ') };
    await expect(200, send('GET', opened.headers.get('location'), { headers: visit }), 'private after its link');

    const agent = new Client({ name: 'agent', version: '1' });
    await agent.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: auth } }));
    t.after(() => agent.close());
    const call = async (name, args) => {
      const result = await agent.callTool({ name, arguments: args });
      assert.ok(!result.isError, `${name}: ${result.content[0]?.text}`);
      return result;
    };
    await call('publish_artifact', { content: TEXTS.jsx.replace('offline', 'by an agent'), type: 'jsx', slug: 'off-agent' });
    await call('list_artifacts', {});
    await call('get_artifact_source', { slug: 'off-agent' });

    const trashed = async (slug) => (await (await expect(200, send('GET', '/api/trash', { headers: owner }), 'list Trash')).json())
      .find((file) => file.slug === slug).trashedAt;
    await expect(200, send('POST', '/api/artifacts/off-md/trash', { headers: owner }), 'to Trash');
    await expect(404, send('GET', '/a/off-md'), 'open a trashed file');
    await expect(200, send('POST', `/api/trash/off-md/restore?trashedAt=${encodeURIComponent(await trashed('off-md'))}`, { headers: owner }), 'restore');
    await expect(200, send('GET', '/a/off-md'), 'open a restored file');
    await expect(200, send('POST', '/api/artifacts/off-html/trash', { headers: owner }), 'to Trash again');
    await expect(200, send('DELETE', `/api/trash/off-html?trashedAt=${encodeURIComponent(await trashed('off-html'))}`, { headers: owner }), 'delete for good');

    const download = await expect(200, send('GET', '/api/export', { headers: owner }), 'export');
    const exported = new AdmZip(Buffer.from(await download.arrayBuffer()));
    const { files, notIncluded } = JSON.parse(exported.readAsText('files.json'));
    assert.equal(notIncluded, undefined);
    // Every file but the one deleted for good: each type, the private one and the agent's.
    assert.equal(files.length, published.length - 1 + 2);

    // The two things that would call out. With no address set, neither has anywhere to go.
    await expect(404, send('POST', '/api/feedback', { headers: owner, body: { kind: 'bug', text: 'offline' } }), 'feedback');
    await expect(400, send('PUT', '/api/usage', { headers: owner, body: { enabled: true } }), 'usage report');
  };

  // A failed step is often the effect of a refused call, so the address comes first.
  const failure = await run().then(() => null, (err) => err);
  assert.deepEqual(guard.tried(), [], `the server tried to reach outside this computer: ${guard.tried().join(', ')}`);
  if (failure) throw failure;
  // The guard was in the server and in the process that compiles React pages.
  assert.deepEqual([...guard.watched()].sort(), ['watching react-compiler-child.js', 'watching server.js']);
});
