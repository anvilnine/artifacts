// The rules of a pending connect request, with a clock the test moves. What needs HTTP is in
// connect-routes.test.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import { createConnectRequests } from '../lib/connect-requests.js';

const MINUTE = 60_000;
const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');

function setup({ write = async () => {} } = {}) {
  const world = { at: 1_800_000_000_000, mode: 'active', record: { adminSecret: 'one' }, keys: [] };
  const requests = createConnectRequests({
    adminSecret: () => world.record.adminSecret,
    mode: () => world.mode,
    origin: 'https://desk.example.org',
    now: () => world.at,
    async createKey(input, { grant, check }) {
      await null; // the queue in lib/auth.js
      check(world.record);
      await write();
      world.keys.push({ ...input, grant });
      return { token: `secret-${world.keys.length}`, record: input };
    },
  });
  const session = { cookie: 'cookie-a', exp: world.at + 60 * MINUTE, sub: 'owner' };
  let address = 0;
  // Each request comes from its own address unless a test names one, so no limit gets in the way.
  const start = (extra = {}) => requests.start({ challenge, label: 'amber otter', os: 'macos', ip: `10.0.0.${++address}`, ...extra });
  const look = (code, extra = {}) => requests.lookup({ code, session, ip: '10.1.0.1', ...extra });
  const collect = (deviceCode, extra = {}) => requests.collect({ deviceCode, verifier, ip: '10.2.0.1', ...extra });
  const approve = (userCode) => requests.decide({ handle: look(userCode).handle, allow: true, session });
  return { world, requests, session, start, look, collect, approve };
}
const code = (name) => ({ code: name });

test('an approved request gives its key once, also to two callers at the same moment', async () => {
  const { world, start, collect, approve } = setup();
  const { deviceCode, userCode } = start();
  await assert.rejects(collect(deviceCode), code('authorization_pending'));
  approve(userCode);
  world.at += 5000;
  const both = await Promise.allSettled([collect(deviceCode), collect(deviceCode)]);
  assert.deepEqual(both.map((r) => r.status).sort(), ['fulfilled', 'rejected']);
  assert.equal(both.find((r) => r.status === 'rejected').reason.code, 'invalid_grant');
  world.at += 60_000;
  await assert.rejects(collect(deviceCode), code('invalid_grant'));
  assert.equal(world.keys.length, 1);
});

test('the first decision stands and ends every other review of the request', async () => {
  const { world, requests, session, start, look, collect } = setup();
  const { deviceCode, userCode } = start();
  const [one, two] = [look(userCode), look(userCode)];
  requests.decide({ handle: one.handle, allow: false, session });
  for (const { handle } of [one, two]) assert.throws(() => requests.decide({ handle, allow: true, session }), code('review_expired'));
  assert.throws(() => look(userCode), code('code_not_found'));
  await assert.rejects(collect(deviceCode), code('access_denied'));
  assert.equal(world.keys.length, 0);
});

test('a wrong verifier gets nothing and does not use the request up', async () => {
  const { world, start, collect, approve } = setup();
  const { deviceCode, userCode } = start();
  approve(userCode);
  await assert.rejects(collect(deviceCode, { verifier: crypto.randomBytes(32).toString('base64url') }), code('invalid_grant'));
  assert.equal(world.keys.length, 0);
  assert.ok((await collect(deviceCode)).token);
});

test('codes, reviews and approvals end on time', async () => {
  const { world, requests, session, start, look, collect, approve } = setup();
  const first = start();
  const { handle } = look(first.userCode);
  world.at += 90_000;
  assert.throws(() => requests.decide({ handle, allow: true, session }), code('review_expired'));
  approve(first.userCode);
  world.at += 5 * MINUTE - 90_000;
  await assert.rejects(collect(first.deviceCode), code('expired_token'));
  const second = start();
  world.at += 5 * MINUTE;
  assert.throws(() => look(second.userCode), code('code_not_found'));
  world.at += 5 * MINUTE;
  await assert.rejects(collect(second.deviceCode), code('invalid_grant'));
  assert.equal(world.keys.length, 0);
});

test('time that runs out while the key waits to be written means no key', async () => {
  const { world, start, collect, approve } = setup();
  const { deviceCode, userCode } = start();
  approve(userCode);
  world.at += 5 * MINUTE - 1;
  const waiting = collect(deviceCode);
  world.at += 1;
  await assert.rejects(waiting, code('expired_token'));
  assert.equal(world.keys.length, 0);
});

test('signing out, a new signing secret, a lapsed session and a pause each end an approval', async () => {
  const endings = {
    'signed out in this browser': ({ requests, session }) => requests.forgetSession(session.cookie),
    'signed out everywhere, or a new password': ({ world }) => { world.record = { adminSecret: 'two' }; },
    'the session lapsed': ({ session, world }) => { session.exp = world.at; },
    paused: ({ world }) => { world.mode = 'no_uploads'; },
  };
  for (const [why, end] of Object.entries(endings)) {
    for (const during of [false, true]) {
      const all = setup();
      // The session's end is read at the approval, so for that case it has to be near already.
      if (why === 'the session lapsed') all.session.exp = all.world.at + 1000;
      const { deviceCode, userCode } = all.start();
      all.approve(userCode);
      let result;
      if (during) result = all.collect(deviceCode);
      if (why === 'the session lapsed') all.world.at += 1000;
      else end(all);
      await assert.rejects(result ?? all.collect(deviceCode), code('access_denied'), `${why}, during=${during}`);
      assert.equal(all.world.keys.length, 0, why);
    }
  }
});

test('a review belongs to the session that opened it', () => {
  const { requests, session, start, look } = setup();
  const { handle } = look(start().userCode);
  assert.throws(() => requests.decide({ handle, allow: true, session: { ...session, cookie: 'cookie-b' } }), code('review_expired'));
  requests.forgetSession(session.cookie);
  assert.throws(() => requests.decide({ handle, allow: true, session }), code('review_expired'));
});

test('wrong codes run out per session and per address, and a right one is refused then too', () => {
  const { world, session, start, look } = setup();
  const { userCode } = start();
  for (let i = 0; i < 5; i++) assert.throws(() => look('BBBB-BBBB'), code('code_not_found'));
  assert.throws(() => look(userCode), { status: 429, retryAfter: 300 });
  const other = { session: { ...session, cookie: 'cookie-b' } };
  for (let i = 0; i < 5; i++) assert.throws(() => look('BBBB-BBBB', other), code('code_not_found'));
  assert.throws(() => look(userCode, { session: { ...session, cookie: 'cookie-c' } }), { status: 429 }, 'a third session at the same address');
  world.at += 5 * MINUTE;
  assert.ok(look(start().userCode).handle);
});

test('starts, waiting requests and polls are bounded', async () => {
  const { world, start, collect } = setup();
  for (let i = 0; i < 5; i++) start({ ip: 'one' });
  assert.throws(() => start({ ip: 'one' }), { status: 429, retryAfter: 300 });
  for (let i = 0; i < 55; i++) start();
  assert.throws(() => start(), { status: 429 }, 'the whole server');
  const { deviceCode } = setup().start();
  for (let i = 0; i < 60; i++) await assert.rejects(collect(deviceCode), code('invalid_grant'));
  await assert.rejects(collect(deviceCode), { status: 429, code: 'slow_down', retryAfter: 60 });
  world.at += MINUTE;
  await assert.rejects(collect(deviceCode), code('invalid_grant'));
});

test('polling early makes the wait longer for good', async () => {
  const { world, start, collect } = setup();
  const { deviceCode } = start();
  await assert.rejects(collect(deviceCode), code('authorization_pending'));
  world.at += 2000;
  await assert.rejects(collect(deviceCode), code('slow_down'));
  world.at += 5000;
  await assert.rejects(collect(deviceCode), code('slow_down'));
  world.at += 15_000;
  await assert.rejects(collect(deviceCode), code('authorization_pending'));
});

test('a restart loses what was waiting, approved or not', async () => {
  const before = setup();
  const { deviceCode, userCode } = before.start();
  const waiting = before.start();
  before.approve(userCode);
  const after = setup();
  await assert.rejects(after.collect(deviceCode), code('invalid_grant'));
  assert.throws(() => after.look(waiting.userCode), code('code_not_found'));
});

test('a key that could not be saved is never handed out later', async () => {
  const { world, start, collect, approve } = setup({ write: async () => { throw new Error('disk full at /private/path'); } });
  const { deviceCode, userCode } = start();
  approve(userCode);
  await assert.rejects(collect(deviceCode), (err) => err.status === 500 && err.code === 'invalid_grant' && !err.message.includes('/private'));
  world.at += 5000;
  await assert.rejects(collect(deviceCode), code('invalid_grant'));
});

test('the end date is fixed when the terminal asks', async () => {
  const { world, start, look, collect, approve } = setup();
  const { deviceCode, userCode } = start({ days: 30 });
  const expected = new Date(world.at + 30 * 24 * 60 * MINUTE).toISOString();
  world.at += 4 * MINUTE;
  assert.equal(look(userCode).request.expiresAt, expected);
  approve(userCode);
  await collect(deviceCode);
  assert.equal(world.keys[0].expiresAt, expected);
  assert.deepEqual(world.keys[0].scopes, ['publish']);
});
