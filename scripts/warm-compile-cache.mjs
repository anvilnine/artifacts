// Run while the image is built, with NODE_COMPILE_CACHE set: runs the server once and publishes
// one of everything it can, so Node keeps the compiled code and no start has to make it again.
// Any failure fails the build, so a module that is only loaded on first use cannot be missing.

import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import { createRequire, getCompileCacheDir } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const require = createRequire(import.meta.url);
const data = await fs.mkdtemp(path.join(os.tmpdir(), 'warm-'));
const port = await new Promise((resolve) => {
  const probe = net.createServer().listen(0, '127.0.0.1', () => {
    const found = probe.address().port;
    probe.close(() => resolve(found));
  });
});
const key = randomBytes(24).toString('hex');
const password = randomBytes(24).toString('hex');
Object.assign(process.env, {
  PORT: String(port),
  DATA_DIR: data,
  STORAGE_BACKEND: 'local',
  ARTIFACTS_API_KEY: key,
  ARTIFACTS_ADMIN_USERNAME: 'warm',
  ARTIFACTS_ADMIN_PASSWORD: password,
});
await import('../server.js');

const base = `http://127.0.0.1:${port}`;
async function call(route, body, headers = {}) {
  const res = await fetch(base + route, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', ...headers },
    body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`warm-up: ${route} answered ${res.status} ${await res.text()}`);
  await res.arrayBuffer();
}

const AdmZip = require('adm-zip');
const site = new AdmZip();
site.addFile('index.html', Buffer.from('<h1>site</h1>'));
const bpmn = '<definitions xmlns="http://www.omg.org/spec/BPMN/20100524/MODEL" id="d" targetNamespace="http://bpmn.io/schema/bpmn">' +
  '<process id="p"><startEvent id="s"/></process></definitions>';

for (const [slug, type, content] of [
  ['warm-html', 'html', '<h1>page</h1>'],
  ['warm-md', 'md', '# page'],
  ['warm-jsx', 'jsx', 'export default () => null'],
  ['warm-bpmn', 'bpmn', bpmn],
]) {
  await call('/api/artifacts', { slug, type, content, visibility: 'public' });
  await call(`/a/${slug}`);
}
await call('/api/artifacts/zip?slug=warm-zip&visibility=public', site.toBuffer(), { 'Content-Type': 'application/zip' });
await call('/a/warm-zip/');
await call('/api/auth/login', { username: 'warm', password });
await call('/api/artifacts');
await call('/', undefined, { Authorization: '' });
await call('/healthz');
await call('/mcp', { jsonrpc: '2.0', id: 1, method: 'tools/list' }, { Accept: 'application/json, text/event-stream' });

// The storage drivers a person may choose are loaded only when chosen, so compile them here too.
for (const driver of ['s3', 'git', 'postgres', 'sqlite']) await import(`../storage/${driver}.js`);
await import('pg');

await fs.rm(data, { recursive: true, force: true });

// Node keeps one folder per user id. The build runs as root, so the image's `node` user gets a
// link to the same folder. Any other user id starts without the cache.
const made = getCompileCacheDir();
if (process.getuid?.() === 0 && made?.endsWith('-0')) {
  await fs.symlink(path.basename(made), `${made.slice(0, -1)}1000`);
}
// The server is still listening, and a normal exit is what writes the cache.
process.exit(0);
