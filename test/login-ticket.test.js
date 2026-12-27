// One-time sign-in: the only door to a dashboard whose owner is known to another service.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { generateKeyPairSync, sign } from 'node:crypto';

import { readTicketKey, verifyLoginTicket } from '../lib/login-ticket.js';
import { startServer } from './helpers/server.js';

const pair = () => generateKeyPairSync('ed25519');
const pem = (key) => key.export({ type: 'spki', format: 'pem' });
const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
let count = 0;

function ticket(privateKey, claims) {
  const iat = Math.floor(Date.now() / 1000);
  const payload = encode({ aud: 'https://mine.example.com', sub: 'owner-1', iat, exp: iat + 60, jti: `ticket-number-${++count}`, ...claims });
  return `${payload}.${sign(null, Buffer.from(payload), privateKey).toString('base64url')}`;
}

// Each case has its own server, and three wait out the second the server started in, so they run at once.
describe('one-time sign-in', { concurrency: 4 }, () => {
  test('a ticket opens one dashboard, once, inside its minute', () => {
    const { privateKey, publicKey } = pair();
    const now = 1_800_000_000_000;
    const iat = now / 1000;
    const seen = new Map();
    const check = (text, at = now, startedAt = now - 5000) => verifyLoginTicket(text, { publicKey, audience: 'https://mine.example.com', now: at, startedAt, seen });
    const make = (claims) => ticket(privateKey, { iat, exp: iat + 60, ...claims });

    const good = make();
    assert.deepEqual(check(good), { sub: 'owner-1' });
    const refused = {
      'used twice': good,
      'used twice under another signature encoding': `${good}=`,
      'for another dashboard': make({ aud: 'https://other.example.com' }),
      'for the same name with a longer address': make({ aud: 'https://mine.example.com.evil.example' }),
      'signed by another key': ticket(pair().privateKey, { iat, exp: iat + 60 }),
      'changed after signing': `${encode({ aud: 'https://mine.example.com', sub: 'x', iat, exp: iat + 60, jti: 'ticket-number-x' })}.${make().split('.')[1]}`,
      'issued before this server started': make({ iat: iat - 6, exp: iat + 54 }),
      'dated ahead': make({ iat: iat + 30, exp: iat + 90 }),
      'made to last longer': make({ exp: iat + 3600 }),
      'without an owner': make({ sub: '' }),
      'without a number of its own': make({ jti: undefined }),
      'not a ticket': 'hello',
      'not text': undefined,
    };
    for (const [why, text] of Object.entries(refused)) assert.throws(() => check(text), { status: 401 }, why);
    assert.throws(() => check(make(), now + 60_000), { status: 401 }, 'expired');
    assert.equal(seen.size, 1, 'a refused ticket leaves nothing behind');
    // A ticket dated by a fast clock, used, then used again after a restart that forgot it.
    const early = make({ iat: iat + 1, exp: iat + 61 });
    assert.throws(() => check(early, now + 500, now + 400), { status: 401 }, 'dated after a restart it could have been used before');
    check(make({ iat: iat + 61, exp: iat + 121 }), now + 61_000);
    assert.equal(seen.size, 1, 'expired numbers are dropped');
  });

  test('only an Ed25519 public key is accepted as the setting', () => {
    const { publicKey, privateKey } = pair();
    assert.equal(readTicketKey(''), null);
    assert.ok(readTicketKey(pem(publicKey).replaceAll('\n', '\\n')), 'one line with \\n works, for env files');
    const rsa = generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey;
    for (const bad of ['nonsense', pem(rsa), privateKey.export({ type: 'pkcs8', format: 'pem' })]) assert.throws(() => readTicketKey(bad), /LOGIN_TICKET_PUBLIC_KEY/);
  });

  const post = (server, text, headers = {}, fields = {}) => fetch(`${server.base}/api/auth/ticket`, {
    method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ ticket: text, ...fields }),
  });
  // A server refuses tickets dated in the second it started, so ask until it is past that.
  async function firstGood(server, privateKey, headers) {
    const deadline = Date.now() + 3000;
    for (;;) {
      const sent = Date.now();
      const text = ticket(privateKey, { aud: server.base });
      const res = await post(server, text, headers);
      if (res.status !== 401) return { text, res };
      assert.ok(sent < deadline, 'a ticket sent 3 s after the start was still refused');
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
  // The same wait without a sign-in: startedAt is before startServer returned, so once a whole
  // second has passed since then, a ticket dated now is past the second the server started in.
  async function pastStart(readyAt) {
    const safe = Math.ceil((readyAt + 1000) / 1000) * 1000;
    while (Date.now() < safe) await new Promise((resolve) => setTimeout(resolve, safe - Date.now()));
  }
  const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
  const session = async (server, cookie) => (await fetch(`${server.base}/api/auth/session`, { headers: { cookie } })).json();

  test('with the key set, a ticket signs in and a password does not', async (t) => {
    const { privateKey, publicKey } = pair();
    const plain = await startServer();
    t.after(() => plain.stop());
    const byPassword = cookieOf(await plain.api('POST', '/api/auth/setup', { username: 'operator', password: 'correct-horse' }));
    assert.equal((await post(plain, ticket(privateKey, { aud: plain.base }))).status, 404, 'no key, no route');

    const server = await startServer({ LOGIN_TICKET_PUBLIC_KEY: pem(publicKey), LOGIN_TICKET_URL: 'https://account.example.com/open', DATA_DIR: plain.dataDir });
    t.after(() => server.stop());
    const { text: mine, res } = await firstGood(server, privateKey, { Origin: 'https://account.example.com' });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get('location'), '/');
    assert.match(res.headers.get('set-cookie'), /HttpOnly/i);
    const cookie = cookieOf(res);
    assert.equal((await session(server, cookie)).authenticated, true);
    assert.equal((await post(server, mine)).status, 401);
    // Beside the ticket only a look comes through, as one of three words.
    for (const [theme, kept] of [['dark', 'dark'], ['dark; Path=/a', 'device']]) {
      const look = await post(server, ticket(privateKey, { aud: server.base }), {}, { theme });
      assert.match(look.headers.get('set-cookie'), new RegExp(`artifacts_door_theme=${kept};`), theme);
    }
    assert.equal((await post(server, mine, {}, { theme: 'dark' })).headers.get('set-cookie'), null, 'a refused ticket sets nothing');
    assert.equal((await post(server, ticket(privateKey, { aud: server.base }), { Origin: 'https://evil.example' })).status, 403, 'a form on another site');

    assert.equal((await server.api('POST', '/api/auth/login', { username: 'operator', password: 'correct-horse' })).status, 403);
    assert.equal((await session(server, byPassword)).authenticated, false, 'a password session from before does not carry over');
    assert.equal((await session(plain, cookie)).authenticated, false, 'a ticket session needs the key to stay set');
  });

  test('a ticket session may do what only the admin may, and a full key may not', async (t) => {
    const { privateKey, publicKey } = pair();
    const server = await startServer({ LOGIN_TICKET_PUBLIC_KEY: pem(publicKey) });
    t.after(() => server.stop());
    const cookie = cookieOf((await firstGood(server, privateKey)).res);
    // fetch() names itself in Sec-Fetch-Mode, and only a page a browser opens carries the token.
    const page = await new Promise((resolve) => http.get(server.base, { headers: { cookie } }, async (res) => resolve(Buffer.concat(await res.toArray()).toString())));
    const csrf = page.match(/<meta name="artifacts-csrf" content="([^"]+)"/)[1];
    const owner = { Authorization: '', cookie, 'X-Artifacts-CSRF': csrf };
    const made = await server.api('POST', '/api/keys', { name: 'robot', scopes: ['full'] }, owner);
    assert.equal(made.status, 201);
    assert.equal((await server.api('PUT', '/api/usage', { enabled: false }, owner)).status, 200);
    const robot = { Authorization: `Bearer ${(await made.json()).key}` };
    assert.equal((await server.api('GET', '/api/usage', undefined, robot)).status, 200);
    for (const [method, route, body] of [['PUT', '/api/usage', { enabled: false }], ['POST', '/api/keys', { name: 'x' }], ['GET', '/api/keys']]) {
      assert.equal((await server.api(method, route, body, robot)).status, 401, `${method} ${route}`);
    }
  });

  test('a form on another site cannot sign the owner out', async (t) => {
    const server = await startServer();
    t.after(() => server.stop());
    for (const [site, status] of [['cross-site', 403], ['same-site', 403], ['same-origin', 200]]) {
      const res = await fetch(`${server.base}/api/auth/logout`, { method: 'POST', headers: { 'sec-fetch-site': site } });
      assert.equal(res.status, status, site);
      assert.equal(Boolean(res.headers.get('set-cookie')), status === 200);
    }
  });

  test('a new server with the key set cannot be claimed by whoever arrives first', async (t) => {
    const server = await startServer({ LOGIN_TICKET_PUBLIC_KEY: pem(pair().publicKey) });
    t.after(() => server.stop());
    assert.equal((await session(server, '')).needsSetup, false);
    assert.equal((await server.api('POST', '/api/auth/setup', { username: 'operator', password: 'correct-horse' })).status, 403);
  });

  // Two services with one key, or one service with many owners: a good signature is not enough.
  test('a server with a named owner takes a ticket for nobody else', async (t) => {
    const { privateKey, publicKey } = pair();
    const server = await startServer({ LOGIN_TICKET_PUBLIC_KEY: pem(publicKey), LOGIN_TICKET_SUBJECT: 'owner-1' });
    const readyAt = Date.now();
    t.after(() => server.stop());
    await pastStart(readyAt); // tickets from before the start are refused, and the wrong owner must be the first to try
    const enter = async (sub) => (await fetch(`${server.base}/api/auth/ticket`, {
      method: 'POST', redirect: 'manual', body: new URLSearchParams({ ticket: ticket(privateKey, { aud: server.base, sub }) }),
    })).status;
    assert.deepEqual([await enter('owner-2'), await enter('owner-1')], [401, 303]);
  });
});
