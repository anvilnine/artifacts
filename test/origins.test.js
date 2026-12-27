// Artifacts on their own address: a page someone uploads must not share an origin with the dashboard.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

import { fixture, makeIpa } from './helpers/app-builds.js';
import { startServer } from './helpers/server.js';

// fetch() refuses to set Host, so these go through http.request at the server's real address.
function ask(server, host, route, { method = 'GET', headers = {}, body } = {}) {
  const { port } = new URL(server.base);
  return new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', path: route, method, headers: { ...headers, host: `${host}.localhost:${port}` } }, (res) => {
      let text = '';
      res.on('data', (d) => { text += d; });
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

const split = (port) => ({ BASE_URL: `http://dash.localhost:${port}`, CONTENT_URL: `http://files.localhost:${port}` });

async function signIn(server) {
  const res = await ask(server, 'dash', '/api/auth/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer test-bootstrap-key-0123456789' },
    body: JSON.stringify({ username: 'operator', password: 'correct-horse' }),
  });
  assert.equal(res.status < 300, true, res.text);
  return { cookie: res.headers['set-cookie'][0].split(';')[0], csrf: JSON.parse(res.text).csrf };
}

// Each case has its own server, so four run at once.
describe('separate addresses for files', { concurrency: 4 }, () => {
  test('with CONTENT_URL set, artifacts and the dashboard answer on different addresses', async (t) => {
    const server = await startServer(split);
    t.after(() => server.stop());
    const { port } = new URL(server.base);
    const publish = async (body) => (await server.api('POST', '/api/artifacts', { type: 'html', content: '<p>hello</p>', ...body })).json();
    const open = await publish({ slug: 'open-page', visibility: 'public' });
    const secret = await publish({ slug: 'secret-page' });

    await t.test('every link handed out is on the files address', async () => {
      for (const made of [open, secret]) assert.ok(made.url.startsWith(`http://files.localhost:${port}/a/`), made.url);
      const link = await (await server.api('GET', '/api/artifacts/secret-page/link')).json();
      assert.ok(link.url.startsWith(`http://files.localhost:${port}/a/`), link.url);
      assert.equal((await (await server.api('GET', '/api/config')).json()).artifactUrl, `http://files.localhost:${port}`);
    });

    await t.test('the files address serves artifacts and nothing of the dashboard', async () => {
      assert.match((await ask(server, 'files', '/a/open-page?raw=1')).text, /hello/);
      for (const route of ['/', '/api/artifacts', '/api/auth/session', '/mcp', '/healthz', '/API/config', '//api/config', '/a/../api/config']) {
        assert.equal((await ask(server, 'files', route)).status, 404, route);
      }
      const login = await ask(server, 'files', '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
      assert.equal(login.status, 404);
      assert.equal((await ask(server, 'FILES', '/api/config')).status, 404, 'host names are not case sensitive');
    });

    await t.test('the dashboard address sends /a/ over and keeps the key', async () => {
      const res = await ask(server, 'dash', '/a/secret-page?k=abc&raw=1');
      assert.equal(res.status, 302);
      assert.equal(res.headers.location, `http://files.localhost:${port}/a/secret-page?k=abc&raw=1`);
      assert.equal((await ask(server, 'dash', '/a/secret-page/unlock', { method: 'POST' })).status, 404);
    });

    await t.test('a signed-in owner opens a private file through a short key link, and only the owner', async () => {
      const { cookie } = await signIn(server);
      const stranger = await ask(server, 'dash', '/a/secret-page');
      assert.equal(stranger.headers.location, `http://files.localhost:${port}/a/secret-page`);
      const owner = await ask(server, 'dash', '/a/secret-page', { headers: { cookie, 'sec-fetch-site': 'none' } });
      const link = new URL(owner.headers.location);
      assert.equal(link.host, `files.localhost:${port}`);
      const key = JSON.parse(Buffer.from(link.searchParams.get('k').split('.')[0], 'base64url'));
      assert.ok(key.exp - Date.now() <= 5 * 60_000, 'the key is short-lived');
      const opened = await ask(server, 'files', link.pathname + link.search);
      assert.equal(opened.status, 302);
      assert.equal(opened.headers['set-cookie'].some((c) => c.startsWith('artifacts_session')), false);
    });

    await t.test('a page on the files address cannot use the owner session', async () => {
      const { cookie, csrf } = await signIn(server).catch(async () => {
        const res = await ask(server, 'dash', '/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'operator', password: 'correct-horse' }) });
        return { cookie: res.headers['set-cookie'][0].split(';')[0], csrf: JSON.parse(res.text).csrf };
      });
      const headers = { cookie, 'x-artifacts-csrf': csrf };
      assert.equal((await ask(server, 'dash', '/api/artifacts', { headers })).status, 200, 'the session itself works');
      assert.equal((await ask(server, 'dash', '/api/artifacts', { headers: { ...headers, origin: `http://files.localhost:${port}` } })).status, 403);
    });
  });

  test('without CONTENT_URL one address serves both, as before', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    const made = await (await server.api('POST', '/api/artifacts', { type: 'html', content: '<p>hello</p>', slug: 'one-host', visibility: 'public' })).json();
    assert.equal(made.url, `${server.base}/a/one-host`);
    assert.equal((await fetch(made.url)).status, 200);
    assert.equal((await fetch(`${server.base}/`)).status, 200);
  });

  test('only the owner\'s own click gets a key for a private link', async (t) => {
    const server = await startServer(split);
    t.after(() => server.stop());
    await server.api('POST', '/api/artifacts', { slug: 'secret-page', type: 'html', content: 'x' });
    const { cookie } = await signIn(server);
    const open = async (site) => (await ask(server, 'dash', '/a/secret-page', { headers: { cookie, ...(site && { 'sec-fetch-site': site }) } })).headers.location;
    for (const site of ['none', 'same-origin']) assert.match(await open(site), /[?&]k=/, site);
    // Over plain HTTP a browser sends no Sec-Fetch-Site, also when another page asks.
    for (const site of [undefined, 'same-site', 'cross-site']) assert.doesNotMatch(await open(site), /[?&]k=/, String(site));
    // A page can have the browser load the link early. That says "none" too.
    for (const early of [{ 'sec-purpose': 'prefetch' }, { 'sec-purpose': 'prefetch;prerender' }, { purpose: 'prefetch' }]) {
      const res = await ask(server, 'dash', '/a/secret-page', { headers: { cookie, 'sec-fetch-site': 'none', ...early } });
      assert.deepEqual([res.status, res.headers.location], [503, undefined]);
    }
  });

  test('a cookie another page planted does not hide the real unlock', async (t) => {
    const server = await startServer(split);
    t.after(() => server.stop());
    const { url } = await (await server.api('POST', '/api/artifacts', { slug: 'secret-page', type: 'html', content: '<p>mine</p>' })).json();
    const { pathname, search } = new URL(url);
    const real = (await ask(server, 'files', pathname + search)).headers['set-cookie'][0].split(';')[0];
    const planted = `${real.split('=')[0]}=junk`;
    for (const cookie of [`${planted}; ${real}`, `${real}; ${planted}`]) {
      assert.match((await ask(server, 'files', '/a/secret-page?raw=1', { headers: { cookie } })).text, /mine/);
    }
  });

  test('pins and their feedback work on the files address, and only there', async (t) => {
    const server = await startServer(split);
    t.after(() => server.stop());
    const { port } = new URL(server.base);
    const files = `http://files.localhost:${port}`;
    const { revision, url } = await (await server.api('POST', '/api/artifacts', { slug: 'secret-page', type: 'md', content: 'draft A' })).json();
    const pin = await (await server.api('POST', '/api/artifacts/secret-page/pins', { expectedRevision: revision, feedback: true })).json();
    assert.ok(pin.url.startsWith(`${files}/a/_pins/secret-page/`), pin.url);
    const { pathname, search } = new URL(pin.url);
    assert.equal((await ask(server, 'dash', pathname + search)).headers.location, pin.url, 'an older link on the dashboard address keeps its key');

    const cookie = (await ask(server, 'files', pathname + search)).headers['set-cookie'][0].split(';')[0];
    const token = /data-token="([^"]+)"/.exec((await ask(server, 'files', pathname, { headers: { cookie: `pin=junk; ${cookie}` } })).text)[1];
    assert.match((await ask(server, 'files', `${pathname}/view`, { headers: { cookie } })).text, /draft A/);
    const send = (host, route, headers) => ask(server, host, route, {
      method: 'POST', headers: { 'content-type': 'application/json', origin: files, cookie, 'x-answer-token': token, ...headers }, body: JSON.stringify({ note: 'n' }),
    });
    assert.equal((await send('files', `${pathname}/feedback`)).status, 201);
    assert.equal((await send('files', `${pathname}/feedback`, { cookie: '' })).status, 404);
    assert.notEqual((await send('dash', `${pathname}/feedback`)).status, 201);
    for (const route of [pathname, `${pathname}/view`, '/api/artifacts/secret-page/feedback', '/api/artifacts/secret-page/pins']) {
      assert.equal((await send('files', route)).status, 404, route);
    }

    // What an open draft asks when its reader comes back.
    const live = new URL(url);
    const unlock = (await ask(server, 'files', live.pathname + live.search)).headers['set-cookie'][0].split(';')[0];
    const check = () => ask(server, 'files', '/a/secret-page/source', { method: 'HEAD', headers: { cookie: unlock } });
    assert.equal((await check()).headers['x-artifact-revision'], revision);
    const next = await (await server.api('PUT', '/api/artifacts/secret-page', { type: 'md', content: 'draft B' })).json();
    assert.equal((await check()).headers['x-artifact-revision'], next.revision);
  });

  test('an iPhone build is judged by the address it installs from', async (t) => {
    const send = async (BASE_URL, CONTENT_URL) => {
      const server = await startServer({ BASE_URL, CONTENT_URL });
      t.after(() => server.stop());
      return server.api('POST', '/api/artifacts/app/installable?visibility=public', makeIpa());
    };
    assert.equal((await send('http://dash.test', 'https://files.test')).status, 201);
    assert.equal((await send('https://dash.test', 'http://files.test')).status, 422);
  });

  test('the dashboard session opens nothing on the files address', async (t) => {
    const server = await startServer(split);
    t.after(() => server.stop());
    const { revision } = await (await server.api('POST', '/api/artifacts', { slug: 'secret-page', type: 'md', content: 'x' })).json();
    const pin = await (await server.api('POST', '/api/artifacts/secret-page/pins', { expectedRevision: revision })).json();
    await server.api('POST', '/api/artifacts/app?slug=secret-build', fixture('sample.apk'));
    // One host name with two ports shares its cookies, so the browser can send this one.
    const { cookie } = await signIn(server);
    const pinned = new URL(pin.url).pathname;
    for (const route of ['/a/secret-page', '/a/secret-page?raw=1', '/a/secret-page/source', '/a/secret-build', '/a/secret-build/source', pinned, `${pinned}/view`]) {
      assert.equal((await ask(server, 'files', route, { headers: { cookie } })).status, 404, route);
    }
  });

  test('the dashboard opens a private file through a key that ends soon and an unlock that does not', async (t) => {
    const server = await startServer(split);
    t.after(() => server.stop());
    await server.api('POST', '/api/artifacts', { slug: 'secret-page', type: 'html', content: 'x' });
    const link = new URL((await (await server.api('GET', '/api/artifacts/secret-page/link?open=1')).json()).url);
    assert.ok(JSON.parse(Buffer.from(link.searchParams.get('k').split('.')[0], 'base64url')).exp - Date.now() <= 5 * 60_000);
    const opened = await ask(server, 'files', link.pathname + link.search);
    assert.ok(Number(/Max-Age=(\d+)/.exec(opened.headers['set-cookie'].at(-1))[1]) > 24 * 60 * 60);
  });

  test('the loopback address shows artifacts only to the browser that draws previews', async (t) => {
    const chromium = fileURLToPath(new URL('./helpers/fake-chromium.js', import.meta.url));
    const server = await startServer((port) => ({ BASE_URL: `http://127.0.0.1:${port}`, CONTENT_URL: `http://files.localhost:${port}`, PREVIEW_CHROMIUM: chromium }));
    t.after(() => server.stop());
    for (const visibility of ['public', 'private']) {
      await server.api('POST', '/api/artifacts', { slug: `${visibility}-page`, type: 'html', content: '<p>mine</p>', visibility });
      assert.equal((await fetch(`${server.base}/a/${visibility}-page?raw=1`, { redirect: 'manual' })).status, 302);
      assert.equal((await server.api('POST', `/api/artifacts/${visibility}-page/preview/refresh`)).status, 200);
      assert.match(await (await server.api('GET', `/api/artifacts/${visibility}-page/preview`)).text(), /page:200[^]*mine/);
    }
  });

  test('a redirect cannot loop through either address', async (t) => {
    const server = await startServer(split);
    t.after(() => server.stop());
    const { port } = new URL(server.base);
    for (const host of ['dash', 'files']) {
      const res = await server.api('POST', '/api/artifacts', { slug: 'loop', type: 'redirect', content: `http://${host}.localhost:${port}/a/loop` });
      assert.equal(res.status, 400, host);
    }
  });

  test('a CONTENT_URL that would not separate anything stops the start', async () => {
    for (const CONTENT_URL of ['not a url', 'ftp://files.example.com']) {
      await assert.rejects(startServer({ CONTENT_URL }), /CONTENT_URL/);
    }
    await assert.rejects(startServer((port) => ({ CONTENT_URL: `http://127.0.0.1:${port}` })), /CONTENT_URL/);
  });

  // The dashboard draws a Markdown file from this, so it must answer the signed-in owner and nobody else.
  for (const [name, env] of [['one address', {}], ['CONTENT_URL set', split]]) {
    test(`the finished page of a file is for the signed-in owner only, with ${name}`, async (t) => {
      const server = await startServer(env);
      t.after(() => server.stop());
      for (const [slug, type, content] of [['notes-page', 'md', '# Heading'], ['html-page', 'html', '<p>x</p>']]) {
        assert.equal((await server.api('POST', '/api/artifacts', { slug, type, content })).status, 201);
      }
      assert.equal((await server.api('PATCH', '/api/artifacts/notes-page', { disabled: true })).status, 200);
      const { cookie, csrf } = await signIn(server);
      const owner = { cookie, 'x-artifacts-csrf': csrf };
      const page = (slug, headers) => ask(server, 'dash', `/api/artifacts/${slug}/page`, { headers });
      assert.equal((await page('notes-page', {})).status, 401);
      assert.equal((await page('notes-page', { authorization: 'Bearer test-bootstrap-key-0123456789' })).status, 401, 'no key opens it');
      assert.equal((await page('notes-page', { cookie })).status, 401, 'a cookie alone is not enough');
      const shown = await page('notes-page', owner);
      assert.equal(shown.status, 200, 'the owner sees a file that is turned off');
      assert.match(shown.text, /<h1[^>]*>Heading<\/h1>/);
      assert.match(shown.headers['content-type'], /^text\/plain/);
      assert.equal(shown.headers['cache-control'], 'no-store');
      assert.equal(shown.headers['x-content-type-options'], 'nosniff');
      assert.match(shown.headers['content-security-policy'], /sandbox/);
      for (const slug of ['html-page', 'no-such-file']) assert.equal((await page(slug, owner)).status, 404, slug);
    });
  }
});
