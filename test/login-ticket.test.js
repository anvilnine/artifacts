// One-time sign-in: the only door to a dashboard whose owner is known to another service.
import test from 'node:test';
import assert from 'node:assert/strict';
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

test('a ticket opens one dashboard, once, inside its minute', () => {
  const { privateKey, publicKey } = pair();
  const now = 1_800_000_000_000;
  const iat = now / 1000;
  const seen = new Map();
  const check = (text, at = now) => verifyLoginTicket(text, { publicKey, audience: 'https://mine.example.com', now: at, startedAt: now - 1000, seen });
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
    'issued before this server started': make({ iat: iat - 2, exp: iat + 58 }),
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

const post = (server, text) => fetch(`${server.base}/api/auth/ticket`, {
  method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ ticket: text }),
});
const cookieOf = (res) => (res.headers.get('set-cookie') || '').split(';')[0];
const session = async (server, cookie) => (await fetch(`${server.base}/api/auth/session`, { headers: { cookie } })).json();

test('with the key set, a ticket signs in and a password does not', async (t) => {
  const { privateKey, publicKey } = pair();
  const plain = await startServer();
  t.after(() => plain.stop());
  const byPassword = cookieOf(await plain.api('POST', '/api/auth/setup', { username: 'operator', password: 'correct-horse' }));
  assert.equal((await post(plain, ticket(privateKey, { aud: plain.base }))).status, 404, 'no key, no route');

  const server = await startServer({ LOGIN_TICKET_PUBLIC_KEY: pem(publicKey), DATA_DIR: plain.dataDir });
  t.after(() => server.stop());
  // The start second itself is refused, so wait it out by dating the ticket in the next one.
  const iat = Math.floor(Date.now() / 1000) + 1;
  const mine = ticket(privateKey, { aud: server.base, iat, exp: iat + 60 });
  const res = await post(server, mine);
  assert.equal(res.status, 303);
  assert.equal(res.headers.get('location'), '/');
  assert.match(res.headers.get('set-cookie'), /HttpOnly/i);
  const cookie = cookieOf(res);
  assert.equal((await session(server, cookie)).authenticated, true);
  assert.equal((await post(server, mine)).status, 401);

  assert.equal((await server.api('POST', '/api/auth/login', { username: 'operator', password: 'correct-horse' })).status, 403);
  assert.equal((await session(server, byPassword)).authenticated, false, 'a password session from before does not carry over');
  assert.equal((await session(plain, cookie)).authenticated, false, 'a ticket session needs the key to stay set');
});

test('a new server with the key set cannot be claimed by whoever arrives first', async (t) => {
  const server = await startServer({ LOGIN_TICKET_PUBLIC_KEY: pem(pair().publicKey) });
  t.after(() => server.stop());
  assert.equal((await session(server, '')).needsSetup, false);
  assert.equal((await server.api('POST', '/api/auth/setup', { username: 'operator', password: 'correct-horse' })).status, 403);
});
