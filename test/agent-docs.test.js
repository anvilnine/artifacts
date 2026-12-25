import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';

import { LEFT_OUT, llmsTxt, openApi } from '../lib/agent-docs.js';
import { startServer } from './helpers/server.js';

const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const sample = {
  baseUrl: 'https://files.example.com',
  types: ['html', 'zip', 'apk'],
  limits: { text: 1, pdf: 1, zip: 1, zipFiles: 1, zipUnpacked: 1, app: 1, preview: 1 },
};
const doc = openApi(sample);
const between = (from, to) => {
  const start = server.indexOf(from);
  const end = server.indexOf(to, start);
  assert.ok(start >= 0 && end > start, `server.js no longer has ${from} before ${to}`);
  return server.slice(start, end);
};
const sorted = (names) => [...new Set(names)].sort();
const used = (source, pattern) => [...source.matchAll(pattern)].map((match) => match[1]);
const destructured = (source, from) => new RegExp(`const \\{([^}]+)\\} = ${from};`).exec(source)[1].split(',').map((name) => name.trim()).filter(Boolean);

// A route that is added, moved or given another scope would otherwise leave /openapi.json wrong.
test('the OpenAPI document names every API route in server.js, with its scope', () => {
  const routes = {};
  for (const [, method, path, gate, scope] of server.matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*([^,]+),\s*(\w+)?(?:\('(\w+)')?/g)) {
    assert.match(path, /^'[^']*'$/, `this test cannot read the route app.${method}(${path}`);
    const route = path.slice(1, -1).replace(/:(\w+)/g, '{$1}');
    // No key gets past requireSession.
    if (route.startsWith('/api/') && gate !== 'requireSession') routes[`${method} ${route}`] = ['requireAuth', 'downloadAuth'].includes(gate) ? scope : gate ?? 'open';
  }
  assert.deepEqual(used(server, /app\.use\((\w+)\.router\)/g), ['connect'], 'a new router: its routes are not checked here');
  assert.deepEqual(Object.keys(LEFT_OUT).filter((key) => !routes[key]), [], 'left out, but not a route any more');
  const documented = Object.fromEntries(Object.entries(doc.paths).flatMap(([path, methods]) =>
    Object.entries(methods).map(([method, { security }]) => [`${method} ${path}`, security[0].apiKey[0]])));
  assert.deepEqual(documented, Object.fromEntries(Object.entries(routes).filter(([key]) => !LEFT_OUT[key])));
});

// The same for a field a route starts to read.
test('the OpenAPI document names every field that publishing, changing and copying read', () => {
  const names = (schema) => sorted(Object.keys(doc.components.schemas[schema].properties));
  const store = between('async function storeArtifact(', 'async function duplicateArtifact(');
  assert.deepEqual(names('Update'), sorted([...destructured(store, 'input'), ...used(store, /\binput\.(\w+)/g)]));
  const patch = between('async function patchArtifact(', 'async function deleteArtifact(');
  assert.deepEqual(names('Patch'), sorted(used(patch, /\bpatch\??\.(\w+)/g)));
  const copy = between('async function duplicateArtifact(', 'function seedTokenEpoch(');
  assert.deepEqual(names('Duplicate'), sorted(used(copy, /\bbody\.(\w+)/g)));
  const build = doc.paths['/api/artifacts/app'].post.parameters.map((p) => p.name);
  assert.deepEqual(sorted(build), sorted(destructured(between('function appQuery(', 'const newBuild'), 'query')));
});

// `artifacts connect` refuses plain http off localhost, so an agent must not be told to run it there.
test('llms.txt offers connect only where connect works', () => {
  const offers = (baseUrl) => llmsTxt({ ...sample, baseUrl }).includes(`artifacts connect ${baseUrl}`);
  assert.deepEqual(['https://files.example.com', 'http://localhost:3000', 'http://files.example.com', 'https://example.com/files'].map(offers),
    [true, true, false, false]);
});

// fetch() does not let a test choose the Host header, which is what tells the two addresses apart.
const asHost = (base, path, host) => new Promise((resolve, reject) => {
  request(`${base}${path}`, { headers: { host } }, (res) => {
    res.resume();
    resolve(res.statusCode);
  }).on('error', reject).end();
});

test('AGENT_DOCS=off removes both, and the artifact address never has them', async (t) => {
  const off = await startServer({ AGENT_DOCS: 'off' });
  t.after(() => off.stop());
  const split = await startServer((port) => ({ CONTENT_URL: `http://files.localhost:${port}` }));
  t.after(() => split.stop());
  const content = `files.localhost:${new URL(split.base).port}`;
  const own = new URL(split.base).host;
  for (const path of ['/llms.txt', '/openapi.json']) {
    assert.equal(await asHost(off.base, path, new URL(off.base).host), 404, path);
    assert.equal(await asHost(split.base, path, content), 404, path);
    assert.equal(await asHost(split.base, path, own), 200, path);
  }
  assert.ok(!(await (await fetch(`${off.base}/robots.txt`)).text()).includes('Allow:'));
});
