// The rules of an MCP client's sign-in that HTTP cannot reach: time, and what happens while the token
// is being saved. The rest is in oauth-routes.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createAuthStore } from '../lib/auth.js';
import { findClient, returnsHome } from '../lib/oauth-clients.js';
import { createOAuthGrants, LIFE } from '../lib/oauth-grants.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const HOME = 'https://desk.example.org';
const client = findClient('t3-code');
const redirect = 'http://127.0.0.1:4711/callback';
const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

// The real auth store on storage in memory. `saving` runs before a write lands and `saved` after it.
async function setup(world = { at: Date.now(), mode: 'active', files: new Map(), saving() {}, saved() {} }, origin = HOME) {
  const store = await createAuthStore({
    getBuffer: async (key) => world.files.get(key) ?? null,
    async put(key, data) {
      await world.saving();
      world.files.set(key, Buffer.from(data));
      await world.saved();
    },
  }, { apiKey: 'boot', baseUrl: origin });
  const { auth, update, createKey } = store;
  if (!auth.adminSecret) await update((a) => { a.adminSecret = 'one'; });
  const resource = `${origin}/mcp`;
  const grants = createOAuthGrants({ auth, update, createKey, mode: () => world.mode, origin, resource, now: () => world.at });
  const session = { cookie: 'cookie-a', get exp() { return world.at + 60 * MINUTE; }, sub: 'owner' };
  const review = () => grants.review({ client, redirect, challenge, state: 's', session });
  const approve = () => grants.decide({ handle: review(), allow: true, session }).code;
  const exchange = (code, extra) => grants.exchange({ client: client.id, code, verifier, redirect, target: resource, ...extra });
  const signIn = () => exchange(approve());
  const renew = (token) => grants.renew({ token, client: client.id });
  const works = ({ access }) => grants.resolve(access) !== null;
  const stored = () => JSON.parse(world.files.get('auth.json')).keys;
  const restart = (to) => setup(world, to);
  return { world, auth, update, grants, session, review, approve, exchange, signIn, renew, works, stored, restart };
}
const code = (name) => ({ code: name });
const ended = code('invalid_grant');

test('a code that comes twice ends the access it gave, also while the token is being saved', async () => {
  const later = await setup();
  const first = later.approve();
  await later.exchange(first);
  assert.equal(later.auth.keys.length, 1);
  await assert.rejects(later.exchange(first), code('invalid_grant'));
  assert.equal(later.auth.keys.length, 0);

  const once = await setup();
  const second = once.approve();
  const both = await Promise.allSettled([once.exchange(second), once.exchange(second)]);
  assert.deepEqual(both.map((r) => r.status), ['rejected', 'rejected']);
  assert.equal(once.auth.keys.length, 0);
});

test('reviews and codes end on time, and one wrong try ends a code', async () => {
  const { world, auth, grants, session, review, approve, exchange } = await setup();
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
    pause: ({ world }) => { world.mode = 'no_uploads'; },
  };
  for (const [what, end] of Object.entries(endings)) {
    const all = await setup();
    const running = all.exchange(all.approve());
    end(all);
    await assert.rejects(running, ended, what);
    assert.equal(all.stored().length, 0, what);
  }
  const everywhere = await setup();
  const approved = everywhere.approve();
  everywhere.update((a) => { a.adminSecret = 'two'; });
  await assert.rejects(everywhere.exchange(approved), ended);
  const late = await setup();
  const { session, grants } = late;
  late.world.saving = () => grants.forgetSession(session.cookie);
  await assert.rejects(late.exchange(late.approve()), ended);
  assert.equal(late.stored().length, 0);
});

test('a renewal gives a new pair, keeps one row, and stores no token', async () => {
  const { world, signIn, renew, works, stored } = await setup();
  const pairs = [await signIn()];
  const [{ id, name }] = stored();
  for (let hour = 0; hour < 30; hour++) {
    world.at += LIFE.access - 5 * MINUTE;
    pairs.push(await renew(pairs.at(-1).renewal));
    // The token before it runs out by itself, so a call that is on its way does not fail.
    assert.deepEqual([works(pairs.at(-2)), works(pairs.at(-1))], [true, true]);
  }
  world.at += 6 * MINUTE;
  assert.deepEqual([works(pairs.at(-2)), works(pairs.at(-1))], [false, true]);
  world.at += LIFE.access;
  assert.equal(works(pairs.at(-1)), false);
  assert.deepEqual(stored().map((k) => [k.id, k.name, k.scopes]), [[id, name, ['publish']]]);
  const text = world.files.get('auth.json').toString();
  for (const { access, renewal } of pairs) assert.ok(!text.includes(access) && !text.includes(renewal) && !text.includes(renewal.slice(4, 36)));
});

test('an old renewal token ends the whole access', async () => {
  const { world, signIn, renew, works, stored } = await setup();
  const first = await signIn();
  const second = await renew(first.renewal);
  const third = await renew(second.renewal);
  await assert.rejects(renew(first.renewal), ended);
  assert.deepEqual([works(second), works(third), stored().length], [false, false, 0]);
  await assert.rejects(renew(third.renewal), ended);

  // The token just given up counts as old once its follower was used, or after a minute.
  const used = await signIn();
  assert.ok(works(await renew(used.renewal)));
  await assert.rejects(renew(used.renewal), ended);
  const waited = await signIn();
  await renew(waited.renewal);
  world.at += LIFE.retry;
  await assert.rejects(renew(waited.renewal), ended);
  assert.equal(stored().length, 0);
});

test('a client that lost the answer asks again, and a thief who does the same is found out', async () => {
  const { world, signIn, renew, works, stored } = await setup();
  const first = await signIn();
  const lost = await renew(first.renewal);
  world.at += 30_000;
  const second = await renew(first.renewal);
  world.at += 29_999;
  const third = await renew(first.renewal);
  world.at += 1;
  assert.equal(stored().length, 1);
  assert.deepEqual([works(lost), works(second), works(third)], [false, false, true]);
  // The owner of an answer that was not lost comes back with it: both sides lose the access.
  await assert.rejects(renew(lost.renewal), ended);
  assert.deepEqual([works(third), stored().length], [false, 0]);
});

test('two renewals at the same moment get one answer', async () => {
  const { signIn, renew, works, stored } = await setup();
  const { renewal } = await signIn();
  const [one, two] = await Promise.all([renew(renewal), renew(renewal)]);
  assert.deepEqual(one, two);
  assert.equal(stored().length, 1);
  assert.ok(works(await renew(one.renewal)));
});

test('a restart between saving and answering costs no sign-in, and forgets no used token', async () => {
  const before = await setup();
  const first = await before.signIn();
  await before.renew(first.renewal); // the answer never left
  const after = await before.restart();
  const second = await after.renew(first.renewal);
  assert.ok(after.works(second));
  await after.update(() => {}); // the note that it was used is saved by now
  const later = await after.restart();
  assert.ok(later.works(second));
  await assert.rejects(later.renew(first.renewal), ended);
  assert.equal(later.stored().length, 0);
});

test('a renewal that cannot be saved takes nothing away', async () => {
  const { world, signIn, renew, works, stored } = await setup();
  const first = await signIn();
  const fail = () => { throw new Error('disk full'); };
  world.saving = fail;
  await assert.rejects(renew(first.renewal), /disk full/);
  world.saving = () => {};
  assert.ok(works(first));
  const second = await renew(first.renewal);
  // Here the write lands and only its answer fails.
  world.saved = fail;
  await assert.rejects(renew(second.renewal), /disk full/);
  world.saved = () => {};
  assert.ok(works(await renew(second.renewal)));
  assert.equal(stored().length, 1);
  // The same when an old token turns up: the access ends once the storage works again.
  world.saving = fail;
  await assert.rejects(renew(first.renewal), /disk full/);
  world.saving = () => {};
  await assert.rejects(renew(first.renewal), ended);
  assert.equal(stored().length, 0);
});

test('access ends after 30 days without use and 90 days after the sign-in, and its row goes', async () => {
  const { world, update, signIn, renew, works, stored } = await setup();
  await update((a) => {
    const expiresAt = new Date(world.at - 1).toISOString();
    a.keys.push({ id: 'by-hand', expiresAt }, { id: 'terminal', grant: { kind: 'connect' }, expiresAt }, null);
  });
  const others = ['by-hand', 'terminal', undefined];
  const idle = await signIn();
  world.at += 30 * DAY;
  await assert.rejects(renew(idle.renewal), ended);
  const start = world.at;
  let pair = await signIn();
  assert.deepEqual(stored().slice(0, 3).map((k) => k?.id), others);
  assert.equal(stored().length, 4);
  while (world.at + 29 * DAY < start + 90 * DAY) {
    world.at += 29 * DAY;
    pair = await renew(pair.renewal);
  }
  assert.equal(Date.parse(stored()[3].expiresAt), start + 90 * DAY);
  world.at = start + 90 * DAY - MINUTE;
  pair = await renew(pair.renewal);
  assert.equal(pair.expiresIn, 60);
  assert.ok(works(pair));
  world.at += MINUTE;
  assert.equal(works(pair), false);
  await assert.rejects(renew(pair.renewal), ended);
});

test('a pause or a sign-out leaves access as it is, and another address or another scope ends it', async () => {
  const all = await setup();
  let pair = await all.signIn();
  await all.update((a) => { a.adminSecret = 'two'; });
  for (const mode of ['no_uploads', 'closed']) {
    all.world.mode = mode;
    pair = await all.renew(pair.renewal);
    assert.ok(all.works(pair), mode);
  }
  const moved = await all.restart('https://new.example.org');
  assert.equal(moved.works(pair), false);
  await assert.rejects(moved.renew(pair.renewal), ended);
  await all.update((a) => { a.keys[0].scopes = ['full']; });
  assert.equal(all.works(pair), false);
  await assert.rejects(all.renew(pair.renewal), ended);
});

test('removing or turning off ends a renewal that is already on its way', async () => {
  const all = await setup();
  const removed = await all.signIn();
  const gone = all.update((a) => { a.keys = []; });
  await assert.rejects(all.renew(removed.renewal), ended);
  await gone;
  const off = await all.signIn();
  const turned = all.update((a) => { a.keys[0].disabled = true; });
  await assert.rejects(all.renew(off.renewal), ended);
  await turned;
  assert.equal(all.works(off), false);
  // Turned on again it goes on, because the client still has its token.
  await all.update((a) => { a.keys[0].disabled = false; });
  assert.ok(all.works(await all.renew(off.renewal)));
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

// Version 1.9.2 looks a key up by its plain hash and knows no kinds of keys.
test('nothing in the record is the plain hash of a token', async () => {
  const s = await setup();
  const first = await s.signIn();
  const second = await s.renew(first.renewal);
  const text = JSON.stringify(s.stored());
  for (const token of [first.access, second.access]) {
    assert.ok(!text.includes(`"${crypto.createHash('sha256').update(token).digest('hex')}"`));
  }
  assert.ok(s.works(second));
});

test('a clock that is set back stretches neither the minute nor the hour', async () => {
  const s = await setup();
  const first = await s.signIn();
  s.world.at += DAY;
  const second = await s.renew(first.renewal);
  s.world.at -= DAY;
  assert.equal(s.works(second), false);
  await assert.rejects(s.renew(first.renewal), ended);
});

test('a stolen code or renewal token ends the access also when storage fails at that moment', async () => {
  for (const steal of ['code', 'renewal']) {
    const s = await setup();
    const code = s.approve();
    let pair = await s.exchange(code);
    const old = pair.renewal;
    pair = await s.renew(old);
    assert.ok(s.works(pair)); // the client shows that it got the new pair
    await new Promise((resolve) => setImmediate(resolve));
    s.world.saving = () => { throw new Error('disk full'); };
    await assert.rejects(steal === 'code' ? s.exchange(code) : s.renew(old));
    s.world.saving = () => {};
    assert.equal(s.works(pair), false, steal);
    await assert.rejects(s.renew(pair.renewal), ended, steal);
  }
});
