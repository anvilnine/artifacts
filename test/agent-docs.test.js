import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { request } from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { LEFT_OUT, llmsTxt, openApi } from '../lib/agent-docs.js';
import { startServer } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

const server = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
const sample = {
  baseUrl: 'https://files.example.com',
  types: ['html', 'image', 'pdf', 'zip', 'apk'],
  limits: { text: 1, image: 1, pdf: 1, zip: 1, zipFiles: 1, zipUnpacked: 1, app: 1, preview: 1 },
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

// The cases that start a server have one each, so four run at once.
describe('documents for agents', { concurrency: 4 }, () => {
  // A route that is added, moved or given another scope would otherwise leave /openapi.json wrong.
  test('the OpenAPI document names every API route in server.js, with its scope', () => {
    const routes = {};
    for (const [, method, path, gate, scope] of server.matchAll(/\bapp\.(get|post|put|patch|delete)\(\s*([^,]+),\s*(\w+)?(?:\('(\w+)')?/g)) {
      assert.match(path, /^'[^']*'$/, `this test cannot read the route app.${method}(${path}`);
      const route = path.slice(1, -1).replace(/:(\w+)/g, '{$1}');
      // No key gets past requireSession.
      if (route.startsWith('/api/') && gate !== 'requireSession') routes[`${method} ${route}`] = ['requireAuth', 'downloadAuth'].includes(gate) ? scope : gate ?? 'open';
    }
    assert.deepEqual(used(server, /app\.use\((\w+)\.router\)/g), ['connect', 'oauth'], 'a new router: its routes are not checked here');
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
    const build = doc.paths['/api/artifacts/app'].post.parameters.filter((p) => p.in === 'query').map((p) => p.name);
    const legacyPassword = destructured(between('function uploadPassword(', '// Everything that can be refused'), 'req.query');
    assert.deepEqual(sorted(build), sorted([...destructured(between('function appQuery(', 'const newBuild'), 'query'), ...legacyPassword]));
  });

  test('OpenAPI describes binary uploads and the password header read by the server', () => {
    const password = /const PASSWORD_HEADER = '([^']+)'/.exec(server)[1];
    for (const [path, method, schema] of [['/api/artifacts', 'post', 'Publish'], ['/api/artifacts/{slug}', 'put', 'Update']]) {
      const route = doc.paths[path][method];
      assert.equal(route.requestBody.content['application/octet-stream']?.schema.format, 'binary');
      const bodyFields = Object.keys(doc.components.schemas[schema].properties)
        .filter((name) => !['content', 'password'].includes(name) && (method !== 'put' || name !== 'slug'));
      assert.deepEqual(sorted(route.parameters.filter((p) => p.in === 'query').map((p) => p.name)), sorted(bodyFields));
    }
    for (const [method, path] of [
      ['post', '/api/artifacts'], ['put', '/api/artifacts/{slug}'],
      ['post', '/api/artifacts/zip'],
      ['post', '/api/artifacts/app'], ['put', '/api/artifacts/{slug}/app'],
      ['post', '/api/artifacts/app/installable'], ['put', '/api/artifacts/{slug}/app/installable'],
    ]) {
      assert.ok(doc.paths[path][method].parameters.some((p) => p.in === 'header' && p.name === password), `${method} ${path}`);
    }
  });

  // `artifacts connect` refuses plain http off localhost, so an agent must not be told to run it there.
  test('llms.txt offers connect only where connect works', () => {
    const offers = (baseUrl) => llmsTxt({ ...sample, baseUrl }).includes(`artifacts connect ${baseUrl}`);
    assert.deepEqual(['https://files.example.com', 'http://localhost:3000', 'http://files.example.com', 'https://example.com/files'].map(offers),
      [true, true, false, false]);
  });

  // Both are public: what BASE_URL carries besides the address must not reach a stranger.
  test('neither page shows a user name, password, path or query of BASE_URL', () => {
    for (const baseUrl of ['https://bob:hunter2@files.example.com', 'https://files.example.com/hidden-path?token=hidden-query']) {
      const pages = llmsTxt({ ...sample, baseUrl }) + JSON.stringify(openApi({ ...sample, baseUrl }));
      assert.doesNotMatch(pages, /bob|hunter2|hidden-/);
    }
  });

  // "Send it every time" made an agent turn a public or password file private with its next update.
  test('an agent is told to leave visibility out of an update', () => {
    assert.match(llmsTxt(sample), /When you update a file, leave visibility out/);
    assert.match(doc.components.schemas.Update.properties.visibility.description, /Leave it out/);
  });

  // fetch() does not let a test choose the Host header, which is what tells the two addresses apart.
  const asHost = (base, path, host, headers = {}) => new Promise((resolve, reject) => {
    request(`${base}${path}`, { headers: { host, ...headers } }, (res) => {
      let body = '';
      res.on('data', (chunk) => { body += chunk; }).on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject).end();
  });

  // With BASE_URL unset the server calls itself localhost, which on another computer is that computer.
  test('a reader on another computer is never sent to localhost', async (t) => {
    const server = await startServer({ BASE_URL: '' });
    t.after(() => server.stop());
    const own = new URL(server.base).host;
    for (const path of ['/llms.txt', '/openapi.json']) {
      assert.match((await asHost(server.base, path, own)).body, /localhost/);
      for (const [host, headers] of [['files.example.com', {}], [own, { 'x-forwarded-for': '203.0.113.9' }]]) {
        const { body } = await asHost(server.base, path, host, headers);
        assert.doesNotMatch(body, /localhost|127\.0\.0\.1/, `${path} for ${host}`);
        assert.match(body, /BASE_URL/);
      }
    }
  });

  test('AGENT_DOCS=off removes both, and the artifact address never has them', async (t) => {
    const off = await startServer({ AGENT_DOCS: 'off' });
    t.after(() => off.stop());
    const split = await startServer((port) => ({ CONTENT_URL: `http://files.localhost:${port}` }));
    t.after(() => split.stop());
    const content = `files.localhost:${new URL(split.base).port}`;
    const own = new URL(split.base).host;
    for (const path of ['/llms.txt', '/openapi.json']) {
      assert.equal((await asHost(off.base, path, new URL(off.base).host)).status, 404, path);
      assert.equal((await asHost(split.base, path, content)).status, 404, path);
      assert.equal((await asHost(split.base, path, own)).status, 200, path);
    }
    assert.ok(!(await (await fetch(`${off.base}/robots.txt`)).text()).includes('Allow:'));
  });

  // Something else answers these for a server that sleeps: it writes them once for a stand-in address
  // and puts each copy's address in its place.
  test('scripts/agent-docs.mjs writes what a server answers, with the address in one plain form', async (t) => {
    const settings = { ALLOWED_TYPES: 'html,pdf,zip,apk', UPLOAD_MAX_MB: '3', ZIP_MAX_FILES: '7', ZIP_MAX_UNPACKED_MB: '2', APP_MAX_MB: '4' };
    const write = async (baseUrl) => {
      const folder = await tmpDir('agent-docs-');
      execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/agent-docs.mjs', import.meta.url)), folder], {
        env: { PATH: process.env.PATH, ...settings, BASE_URL: baseUrl }, stdio: 'pipe',
      });
      return ['llms.txt', 'openapi.json', 'robots.txt'].map((name) => [name, readFileSync(path.join(folder, name), 'utf8')]);
    };
    const standIn = 'https://copy.example.invalid';
    const other = 'https://desk.example.org:8443';
    const files = await write(standIn);
    assert.deepEqual(files.map(([name, text]) => [name, text.replaceAll(standIn, other)]), await write(other));
    assert.doesNotMatch(files.map(([, text]) => text.replaceAll(standIn, '')).join(''), /copy\.example/);

    const server = await startServer({ ...settings, BASE_URL: standIn });
    t.after(() => server.stop());
    for (const [name, text] of files) assert.equal(await (await fetch(`${server.base}/${name}`)).text(), text, name);
  });
});
