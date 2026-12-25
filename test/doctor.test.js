import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

import { runDoctor } from '../lib/doctor.js';
import { computer } from './helpers/computer.js';
import { startFakeConnect } from './helpers/fake-connect.js';

const OWN = `ah_${'b'.repeat(48)}`;

// As the real server answers a request without a key.
const keyless = (seen, state, send) => {
  if (seen.url !== '/api/auth/connect/self' || seen.method !== 'GET' || seen.key) return false;
  send(401, { error: 'unauthorized', code: 'key_missing' });
  return true;
};

async function connected(t, override = keyless) {
  const state = await startFakeConnect(t, { override: (...args) => override(...args) });
  state.decision = 'allow';
  const pc = await computer();
  assert.equal((await pc.run('connect', state.origin)).status, 0);
  state.requests.length = 0;
  return { state, pc };
}

async function doctor(pc, address, { env = {}, opts = {} } = {}) {
  const lines = [];
  const status = await runDoctor(address ? [address] : [], opts, {
    ...pc.io, env: { ...pc.env, ...env }, nodeVersion: process.versions.node, wakeNoticeMs: 60_000,
    out: (line) => lines.push(line), err: (line) => lines.push(line),
  });
  return { status, text: lines.join('\n') };
}

// Every file in the home, but for the log the fake agents write about being asked.
async function snapshot(home) {
  const names = await fs.readdir(home, { recursive: true, withFileTypes: true });
  const files = names.filter((entry) => entry.isFile() && entry.name !== 'agent-calls.log').map((entry) => path.join(entry.parentPath, entry.name)).sort();
  return Promise.all(files.map(async (file) => `${file}\n${await fs.readFile(file, 'utf8')}`));
}

test('doctor finds a healthy setup, changes nothing and shows no key', async (t) => {
  const { state, pc } = await connected(t);
  const before = await snapshot(pc.home);
  const { status, text } = await doctor(pc, undefined, { opts: { json: true } });
  assert.equal(status, 0, text);
  assert.deepEqual(await snapshot(pc.home), before);
  assert.deepEqual(state.requests.filter((r) => r.method !== 'GET' && r.url !== '/mcp'), []);
  const [key] = [...state.keys.keys()];
  assert.ok(!text.includes(key));
});

// A page or a person can suggest an address: it must not collect the key of another server.
test('the key in the environment goes to ARTIFACTS_URL and nowhere else', async (t) => {
  const state = await startFakeConnect(t, { override: keyless });
  const pc = await computer();
  for (const env of [{ ARTIFACTS_API_KEY: OWN }, { ARTIFACTS_API_KEY: OWN, ARTIFACTS_URL: 'https://files.example.com' }]) {
    assert.equal((await doctor(pc, state.origin, { env })).status, 1);
  }
  assert.deepEqual(state.requests.filter((r) => r.key), []);
  await doctor(pc, state.origin, { env: { ARTIFACTS_API_KEY: OWN, ARTIFACTS_URL: `${state.origin}/` } });
  assert.ok(state.requests.some((r) => r.key === OWN));
});

test('doctor sends no key over plain http to another computer', async (t) => {
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    sent.push(new Headers(init?.headers).get('authorization'));
    return new Response('{"code":"key_missing"}', { status: 401 });
  });
  const pc = await computer();
  const env = { ARTIFACTS_API_KEY: OWN, ARTIFACTS_URL: 'http://files.example.com' };
  assert.equal((await doctor(pc, 'http://files.example.com', { env })).status, 1);
  assert.equal((await doctor(pc, 'http://files.example.com', { opts: { key: OWN } })).status, 1);
  assert.deepEqual(sent.filter(Boolean), []);
});

test('a server that moved gets no saved key, and what it says about itself cannot show one', async (t) => {
  let key = '';
  const { state, pc } = await connected(t, (seen, ...rest) => {
    const [, send] = rest;
    if (seen.url !== '/api/auth/connect/self' || !key) return keyless(seen, ...rest);
    send(403, { error: `This server answers at http://${key}/\u001b[2J. If you used that address.`, code: 'wrong_address' });
    return true;
  });
  [key] = [...state.keys.keys()];
  const { status, text } = await doctor(pc, state.origin);
  assert.equal(status, 1);
  assert.ok(!text.includes(key) && !text.includes('\u001b'), text);
  assert.deepEqual(state.requests.filter((r) => r.key), []);
});

// The two faults a person cannot see from the server side.
test('doctor names an ended key and an entry that starts a copy that is gone', async (t) => {
  const { state, pc } = await connected(t);
  const file = path.join(pc.home, '.claude.json');
  const settings = JSON.parse(await fs.readFile(file, 'utf8'));
  settings.mcpServers.dropkiln.args[0] = path.join(pc.home, 'gone', 'cli.js');
  await fs.writeFile(file, JSON.stringify(settings));
  state.keys.clear();
  const { status, text } = await doctor(pc, state.origin, { opts: { json: true } });
  assert.equal(status, 1);
  const faults = JSON.parse(text).checks.filter((check) => check.status === 'fail').map((check) => check.check);
  assert.deepEqual(faults, ['connection', 'claude-code']);
});
