// `artifacts connect` over HTTP: who may start, approve and collect, and what the key can do after.
// Timing, limits and races are in connect-requests.test.js.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto, { generateKeyPairSync } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { createAuthStore } from '../lib/auth.js';
import { startServer } from './helpers/server.js';

const ADMIN = { ARTIFACTS_ADMIN_USERNAME: 'admin', ARTIFACTS_ADMIN_PASSWORD: 'admin-password' };
const OPENED = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const API = '/api/auth/connect';

// fetch() replaces Host and Sec-Fetch-Mode with its own, so what a browser sends goes out by hand.
function visit(base, route, headers) {
  const { port } = new URL(base);
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route, headers }, (res) => {
      let html = '';
      res.on('data', (d) => { html += d; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, html }));
    }).on('error', reject);
  });
}

async function setup(t, env = {}) {
  const srv = await startServer(typeof env === 'function' ? (port) => ({ ...ADMIN, ...env(port) }) : { ...ADMIN, ...env });
  t.after(() => srv.stop());
  const post = (route, body, headers = {}) => fetch(`${srv.base}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const login = async () => {
    const res = await post('/api/auth/login', { username: 'admin', password: 'admin-password' });
    const { csrf } = await res.json();
    return { Cookie: res.headers.get('set-cookie').split(';')[0], 'X-Artifacts-Csrf': csrf, Origin: srv.base };
  };
  const start = async (extra) => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    const res = await post(`${API}/start`, { client_id: 'artifacts-cli', code_challenge: challenge, os: 'linux', label: 'amber otter', ...extra });
    return { res, verifier, ...(await res.json()) };
  };
  const collect = ({ device_code, verifier }) => post(`${API}/exchange`, { client_id: 'artifacts-cli', device_code, code_verifier: verifier });
  const lookup = async (user_code, who) => (await post(`${API}/lookup`, { user_code }, who)).json();
  const decide = (handle, decision, who) => post(`${API}/decide`, { handle, decision }, who);
  const page = (headers, route = '/connect') => visit(srv.base, route, headers);
  return { srv, post, login, start, collect, lookup, decide, page };
}
const said = async (res, status, code) => {
  assert.equal(res.status, status);
  assert.equal((await res.json()).code, code);
};
const token = /<meta name="artifacts-csrf"/;
const shown = (html) => html.match(/id="main" data-state="([a-z-]+)"/)[1];

// Each case has its own server, so four run at once.
describe('the connect routes', { concurrency: 4 }, () => {
  test('a terminal gets one publish key after a person approves, and the key can end itself', async (t) => {
    const { srv, login, start, collect, lookup, decide, post } = await setup(t);
    const who = await login();
    const asked = await start({ expires_in_days: 30 });
    assert.equal(asked.verification_uri, `${srv.base}/connect`);
    await said(await collect(asked), 400, 'authorization_pending');

    const review = await lookup(asked.user_code.toLowerCase().replace('-', ' '), who);
    const decided = await decide(review.handle, 'allow', who);
    const browserSaw = JSON.stringify(review) + JSON.stringify(await decided.json());
    assert.equal(decided.status, 200);

    // The first poll came a moment ago, so this one is early. Ask the same request as a new terminal would.
    const second = await start({ expires_in_days: 30 });
    const page = await lookup(second.user_code, who);
    await decide(page.handle, 'allow', who);
    const both = await Promise.all([collect(second), collect(second)]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 400]);
    const made = await both.find((r) => r.status === 200).json();
    assert.deepEqual({ ...made, key: 0, id: 0 }, { key: 0, id: 0, name: page.name, scope: page.scope, expiresAt: page.expiresAt, origin: srv.base });

    const listed = await (await srv.api('GET', '/api/keys')).json();
    assert.equal(listed.length, 1);
    assert.deepEqual([listed[0].scopes, listed[0].expiresAt, listed[0].name], [['publish'], page.expiresAt, page.name]);

    const bearer = { Authorization: `Bearer ${made.key}` };
    assert.equal((await post('/api/artifacts', { type: 'html', content: '<p>hi</p>', slug: 'from-terminal' }, bearer)).status, 201);
    assert.equal((await srv.api('DELETE', '/api/artifacts/from-terminal', undefined, bearer)).status, 403);
    const self = await srv.api('GET', `${API}/self`, undefined, bearer);
    assert.deepEqual(await self.json(), { id: made.id, name: made.name, origin: srv.base, scope: 'publish', expiresAt: made.expiresAt, mode: 'active', full: false });

    const other = await (await srv.api('POST', '/api/keys', { name: 'by hand' })).json();
    assert.equal((await srv.api('DELETE', `${API}/self`, undefined, bearer)).status, 204);
    await said(await srv.api('GET', `${API}/self`, undefined, bearer), 401, 'key_invalid');
    assert.equal((await srv.api('GET', '/api/artifacts', undefined, bearer)).status, 401);
    assert.deepEqual((await (await srv.api('GET', '/api/keys')).json()).map((k) => k.id), [other.id]);

    // Nothing secret reached the browser, the log or the stored record.
    const kept = srv.output() + browserSaw + await readFile(path.join(srv.dataDir, 'artifacts', 'auth.json'), 'utf8');
    for (const secret of [made.key, second.device_code, second.verifier, asked.device_code]) assert.ok(!kept.includes(secret));
    for (const code of [asked.user_code, second.user_code, page.handle]) assert.ok(!srv.output().includes(code));
  });

  test('only a connected key reaches self', async (t) => {
    const { srv, login } = await setup(t);
    const plain = await (await srv.api('POST', '/api/keys', { name: 'full', scopes: ['full'] })).json();
    for (const method of ['GET', 'DELETE']) {
      await said(await srv.api(method, `${API}/self`), 403, 'not_connected');
      await said(await srv.api(method, `${API}/self`, undefined, { Authorization: `Bearer ${plain.key}` }), 403, 'not_connected');
      const { Origin, ...session } = await login();
      await said(await srv.api(method, `${API}/self`, undefined, { ...session, Authorization: '' }), 401, 'key_missing');
    }
    assert.equal((await (await srv.api('GET', '/api/keys')).json()).length, 1);
  });

  test('looking up and deciding need the live session, its token and this exact origin', async (t) => {
    const { srv, post, login, start, lookup, decide } = await setup(t);
    const who = await login();
    const { user_code } = await start();
    const { handle } = await lookup(user_code, who);
    const without = (name) => Object.fromEntries(Object.entries(who).filter(([key]) => key !== name));
    const tries = [
      [without('Cookie'), 401, 'sign_in_required'],
      [without('X-Artifacts-Csrf'), 401, 'sign_in_required'],
      [{ ...without('Cookie'), Authorization: 'Bearer test-bootstrap-key-0123456789' }, 401, 'sign_in_required'],
      [without('Origin'), 403, 'wrong_origin'],
      [{ ...who, Origin: 'null' }, 403, 'wrong_origin'],
      [{ ...who, Origin: srv.base.replace('127.0.0.1', 'localhost') }, 403, 'wrong_origin'],
    ];
    for (const [headers, status, code] of tries) {
      await said(await post(`${API}/lookup`, { user_code }, headers), status, code);
      await said(await decide(handle, 'allow', headers), status, code);
    }
    await post('/api/auth/logout', {}, who);
    await said(await decide(handle, 'allow', who), 401, 'sign_in_required');
  });

  test('a browser cannot act as the terminal, and a wrong host is refused', async (t) => {
    const { srv, post, start, page } = await setup(t);
    for (const route of ['start', 'exchange']) await said(await post(`${API}/${route}`, {}, { Origin: srv.base }), 403, 'browser_refused');
    const elsewhere = { Host: 'evil.example', ...OPENED };
    assert.match((await page(elsewhere, `${API}/self`)).html, /"wrong_address"/);
    assert.equal(shown((await page(elsewhere)).html), 'address');
    assert.equal((await start({ scope: 'full' })).code, 'invalid_request');
    // The page shows this name beside the code, so it must not be able to persuade.
    for (const label of ['<img src=x>', 'your macbook', 'otter amber']) assert.equal((await start({ label })).code, 'invalid_request');
    assert.equal((await start({ hostname: 'my-laptop' })).code, 'invalid_request');
  });

  // What a browser sends when another page frames, fetches, scripts or preloads /connect. A published
  // page on the same address sends the session along, so for it only these headers make the difference.
  test('only a person opening the page gets the token, with the files on the same address too', async (t) => {
    const { login, page, start } = await setup(t);
    const { Cookie } = await login();
    const { user_code } = await start();
    const opened = await page({ Cookie, ...OPENED });
    assert.match(opened.html, token);
    assert.equal(opened.headers['x-frame-options'], 'DENY');
    assert.equal(opened.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(opened.headers['cache-control'], 'no-store');
    assert.match(opened.headers['content-security-policy'], /script-src 'nonce-[^']+';.*frame-ancestors 'none'/);

    const others = {
      'a frame': { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' },
      'an object': { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'object' },
      'fetch()': { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' },
      'a script tag': { 'Sec-Fetch-Mode': 'no-cors', 'Sec-Fetch-Dest': 'script' },
      'a browser that does not say': {},
      'a prerender': { ...OPENED, 'Sec-Purpose': 'prefetch;prerender' },
      'an old prefetch': { ...OPENED, Purpose: 'prefetch' },
    };
    for (const [what, headers] of Object.entries(others)) {
      const res = await page({ Cookie, ...headers });
      assert.doesNotMatch(res.html, token, what);
      assert.ok(res.headers['x-frame-options'] === 'DENY' || res.status === 503, what);
    }
    assert.equal(shown((await page(OPENED)).html), 'signed-out');
    // A code in the link reaches nothing: neither the page nor the request.
    const linked = await page({ Cookie, ...OPENED }, `/connect?user_code=${user_code}&decision=allow`);
    assert.equal(shown(linked.html), 'enter');
    assert.ok(!linked.html.includes(user_code));
  });

  test('two sessions that approve one code at the same moment make one key', async (t) => {
    const { srv, login, start, collect, lookup, decide } = await setup(t);
    const people = [await login(), await login(), await login()];
    assert.notEqual(people[0].Cookie, people[1].Cookie);
    const asked = await start();
    const reviews = await Promise.all(people.map((who) => lookup(asked.user_code, who)));
    await said(await decide(reviews[0].handle, 'allow', people[1]), 409, 'review_expired');
    const answers = await Promise.all(reviews.map(({ handle }, i) => decide(handle, 'allow', people[i])));
    assert.deepEqual(answers.map((r) => r.status).sort(), [200, 409, 409]);
    assert.equal((await collect(asked)).status, 200);
    assert.equal((await (await srv.api('GET', '/api/keys')).json()).length, 1);
  });

  test('signing out here, everywhere, or changing the password ends an approval nobody collected', async (t) => {
    const { srv, post, login, start, collect, lookup, decide } = await setup(t);
    const endings = {
      here: (who) => post('/api/auth/logout', { here: true }, who),
      everywhere: (who) => post('/api/auth/logout', {}, who),
      password: (who) => post('/api/auth/password', { currentPassword: 'admin-password', newPassword: 'admin-password-2' }, who),
    };
    for (const [what, end] of Object.entries(endings)) {
      const who = await login();
      const asked = await start();
      await decide((await lookup(asked.user_code, who)).handle, 'allow', who);
      assert.equal((await end(who)).status, 200, what);
      await said(await collect(asked), 400, 'access_denied');
    }
    assert.deepEqual(await (await srv.api('GET', '/api/keys')).json(), []);
  });

  test('a paused or closed server refuses, on the page and from the terminal', async (t) => {
    for (const mode of ['no_uploads', 'closed']) {
      const { login, page, start, lookup } = await setup(t, { SERVICE_MODE: mode });
      const who = await login();
      const asked = await start();
      assert.deepEqual([asked.res.status, asked.code], [403, 'unavailable']);
      assert.equal((await lookup('BBBB-BBBB', who)).code, 'unavailable');
      const { html } = await page({ Cookie: who.Cookie, ...OPENED });
      assert.equal(shown(html), 'paused');
      assert.doesNotMatch(html, token);
    }
  });

  test('plain http on a network address is refused', async (t) => {
    const { page } = await setup(t, { BASE_URL: 'http://desk.example.org' });
    const headers = { Host: 'desk.example.org', ...OPENED };
    assert.match((await page(headers, `${API}/self`)).html, /"https_required"/);
    assert.equal(shown((await page(headers)).html), 'insecure');
  });

  test('with files on their own address, that address has no connect page or routes', async (t) => {
    const { srv, page, start } = await setup(t, (port) => ({ CONTENT_URL: `http://localhost:${port}` }));
    const files = srv.base.replace('127.0.0.1', 'localhost');
    assert.equal((await page({ Host: new URL(files).host, ...OPENED })).status, 404);
    assert.equal((await fetch(`${files}${API}/start`, { method: 'POST' })).status, 404);
    assert.equal((await start()).res.status, 200);
  });

  test('with sign-in from another service, the page sends people there and asks to have them back', async (t) => {
    const { publicKey } = generateKeyPairSync('ed25519');
    const { page } = await setup(t, {
      LOGIN_TICKET_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }),
      LOGIN_TICKET_URL: 'https://account.example.com/open?copy=7&x="><script>',
    });
    const { html } = await page(OPENED);
    assert.match(html, /href="https:\/\/account\.example\.com\/open\?copy=7&amp;x=[^"<>]*&amp;to=code"/);
    assert.doesNotMatch(html, /type="password"|href="\/" target/);
  });

  // A store that keeps auth.json in memory, to start the auth store twice on one record.
  test('an issued key outlives a restart, and only at the address and scope it was approved for', async () => {
    const files = new Map();
    const storage = { getBuffer: async (key) => files.get(key) ?? null, put: async (key, data) => { files.set(key, Buffer.from(data)); } };
    const boot = (baseUrl = 'https://desk.example.org') => createAuthStore(storage, { apiKey: 'boot', baseUrl });
    const grant = { kind: 'connect', origin: 'https://desk.example.org' };
    const input = (name) => ({ name, scopes: ['publish'], expiresAt: null });
    const first = await boot();
    const connected = await first.createKey(input('connected'), { grant });
    const plain = await first.createKey(input('plain'));
    const works = (store, { token: key }) => Boolean(store.identify({ headers: { authorization: `Bearer ${key}` } }));

    const restarted = await boot();
    assert.deepEqual([works(restarted, connected), works(restarted, plain)], [true, true]);
    const moved = await boot('https://new.example.org');
    assert.deepEqual([works(moved, connected), works(moved, plain)], [false, true]);
    await restarted.update((a) => { a.keys[0].scopes = ['full']; });
    assert.equal(works(await boot(), connected), false);
  });

  // A publish key may not ask for the numbers, and has to learn that its next upload would be refused.
  test('a connected key is told when the server is full', async (t) => {
    const { srv, login, start, collect, lookup, decide } = await setup(t, { MAX_LIVE_FILES: '1' });
    const asked = await start();
    const who = await login();
    await decide((await lookup(asked.user_code, who)).handle, 'allow', who);
    const { key } = await (await collect(asked)).json();
    const room = async () => (await (await srv.api('GET', `${API}/self`, undefined, { Authorization: `Bearer ${key}` })).json()).full;
    assert.equal(await room(), false);
    assert.equal((await srv.api('POST', '/api/artifacts', { content: '<p>hi</p>' })).status, 201);
    assert.equal(await room(), 'files');
  });
});
