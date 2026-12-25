// The rules of an MCP client's sign-in that HTTP cannot reach: time, and what happens while the token
// is being saved. The rest is in oauth-routes.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { findClient, returnsHome } from '../lib/oauth-clients.js';
import { createOAuthGrants } from '../lib/oauth-grants.js';

const MINUTE = 60_000;
const resource = 'https://desk.example.org/mcp';
const client = findClient('t3-code');
const redirect = 'http://127.0.0.1:4711/callback';
const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

function setup({ saving = async () => {} } = {}) {
  const world = { at: Date.now(), mode: 'active', saving };
  const auth = { adminSecret: 'one', keys: [] };
  const grants = createOAuthGrants({
    auth,
    update: async (mutate) => mutate(auth),
    mode: () => world.mode,
    origin: 'https://desk.example.org',
    resource,
    now: () => world.at,
    async createKey(input, { grant, check }) {
      await null; // the queue in lib/auth.js
      check(auth);
      const record = { ...input, grant, id: crypto.randomUUID() };
      auth.keys.push(record);
      await world.saving();
      return { token: 'secret', record };
    },
  });
  const session = { cookie: 'cookie-a', exp: world.at + 60 * MINUTE, sub: 'owner' };
  const review = () => grants.review({ client, redirect, challenge, state: 's', session });
  const approve = () => grants.decide({ handle: review(), allow: true, session }).code;
  const exchange = (code, extra) => grants.exchange({ client: client.id, code, verifier, redirect, target: resource, ...extra });
  return { world, auth, grants, session, review, approve, exchange };
}
const code = (name) => ({ code: name });

test('a code that comes twice ends the access it gave, also while the token is being saved', async () => {
  const later = setup();
  const first = later.approve();
  await later.exchange(first);
  assert.equal(later.auth.keys.length, 1);
  await assert.rejects(later.exchange(first), code('invalid_grant'));
  assert.equal(later.auth.keys.length, 0);

  const once = setup();
  const second = once.approve();
  const both = await Promise.allSettled([once.exchange(second), once.exchange(second)]);
  assert.deepEqual(both.map((r) => r.status), ['rejected', 'rejected']);
  assert.equal(once.auth.keys.length, 0);
});

test('reviews and codes end on time, and one wrong try ends a code', async () => {
  const { world, auth, grants, session, review, approve, exchange } = setup();
  const handle = review();
  world.at += 5 * MINUTE;
  assert.throws(() => grants.decide({ handle, allow: true, session }), code('review_expired'));
  const late = approve();
  world.at += MINUTE;
  await assert.rejects(exchange(late), code('invalid_grant'));
  const guessed = approve();
  await assert.rejects(exchange(guessed, { verifier: crypto.randomBytes(32).toString('base64url') }), code('invalid_grant'));
  await assert.rejects(exchange(guessed), code('invalid_grant'));
  assert.equal(auth.keys.length, 0);
});

test('a sign-out or a pause that lands during the exchange leaves no access behind', async () => {
  const endings = {
    here: ({ grants, session }) => grants.forgetSession(session.cookie),
    everywhere: ({ auth }) => { auth.adminSecret = 'two'; },
    pause: ({ world }) => { world.mode = 'no_uploads'; },
  };
  for (const [what, end] of Object.entries(endings)) {
    const all = setup();
    const running = all.exchange(all.approve());
    end(all);
    await assert.rejects(running, code('invalid_grant'), what);
    assert.equal(all.auth.keys.length, 0, what);
  }
  const all = setup();
  all.world.saving = async () => all.grants.forgetSession(all.session.cookie);
  await assert.rejects(all.exchange(all.approve()), code('invalid_grant'));
  assert.equal(all.auth.keys.length, 0);
});

test('a sign-in clears ended access of MCP clients and no other key', async () => {
  const { auth, approve, exchange } = setup();
  const expiresAt = new Date(Date.now() - 1).toISOString();
  auth.keys.push({ id: 'old', grant: { kind: 'oauth' }, expiresAt }, { id: 'by-hand', expiresAt }, { id: 'terminal', grant: { kind: 'connect' }, expiresAt }, null);
  await exchange(approve());
  assert.deepEqual(auth.keys.slice(0, -1).map((k) => k?.id), ['by-hand', 'terminal', undefined]);
});

test('an answer goes only to the address on this computer that the client uses', () => {
  const claude = findClient('https://claude.ai/oauth/claude-code-client-metadata');
  const hermes = findClient('https://hermesagent.com/oauth/client-metadata.json');
  for (const good of ['http://localhost:53211/callback', 'http://127.0.0.1:9/callback', 'http://localhost/callback']) assert.ok(returnsHome(claude, good), good);
  const bad = [
    'https://evil.example/callback', 'http://localhost.evil.example:1/callback', 'http://localhost:1@evil.example/callback',
    'http://user@localhost:1/callback', 'http://localhost:1/callback/../x', 'http://localhost:1/callback?next=x', 'http://localhost:1/callback#x',
    'https://localhost:1/callback', 'http://LOCALHOST:1/callback', 'http://127.1:1/callback', 'http://[::1]:1/callback', 'javascript:alert(1)//localhost/callback', '', null,
  ];
  for (const address of bad) assert.equal(returnsHome(claude, address), false, address);
  assert.ok(returnsHome(hermes, 'http://127.0.0.1:27891/callback'));
  assert.equal(returnsHome(hermes, 'http://127.0.0.1:27889/callback'), false);
});
