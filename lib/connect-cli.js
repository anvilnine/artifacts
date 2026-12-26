// `artifacts connect <address>` and `artifacts disconnect <address>`. The person approves a short
// code in the browser, the server hands this process one key, and the key goes into one owner-only
// file (lib/profiles.js). Nothing here prints a key or any text the server wrote.
import { spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  addSkill, AGENTS, ENTRY, findProgram, inspect, MANUAL, removeSkill, setUp, takeDown,
} from './agent-setup.js';
import { randomComputerName } from './computer-names.js';
import { KEY_FORMAT, KEY_IS_DEAD, openProfiles, PlainError, profilesDir, typedAddress } from './profiles.js';

const API = '/api/auth/connect';
const SELF = `${API}/self`;
const OS_NAMES = { darwin: 'macos', linux: 'linux' };
const DAY = 86_400_000;
// A hosted copy may be asleep and needs time to start.
const WAKE_MS = 75_000;
// The sentence on the dashboard's Connect page (trySentence in public/dashboard/connect.js).
const ASK = 'Publish a page that says hello with Dropkiln.';

const wholeNumber = (value, min, max) => Number.isInteger(value) && value >= min && value <= max;
const pad = (name) => name.padEnd(13);
const day = (iso) => `${iso.slice(0, 10)}, ${iso.slice(11, 16)} UTC`;

// ---- Talking to the server ----

export class Unreachable extends PlainError {}

// Never follows a redirect and never reads more than a small answer. Returns only what the callers
// check field by field. An error keeps the network failure or the redirect target for `doctor`.
export async function call(origin, method, route, { body, key, timeout = 30_000, most = 16_384 } = {}) {
  let res;
  let text = '';
  try {
    res = await fetch(origin + route, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
      headers: { ...(body && { 'content-type': 'application/json' }), ...(key && { authorization: `Bearer ${key}` }) },
      body: body && JSON.stringify(body),
    });
    const decoder = new TextDecoder();
    for await (const chunk of res.body ?? []) {
      text += decoder.decode(chunk, { stream: true });
      if (text.length > most) throw new Error('too long');
    }
  } catch (cause) {
    throw Object.assign(new Unreachable(`${origin} could not be reached. Check the address and try again.`), { cause });
  }
  if (res.status >= 300 && res.status < 400) {
    const location = res.headers.get('location');
    throw Object.assign(new PlainError(`${origin} sends visitors to another address. Use the exact address of your dashboard.`), { location });
  }
  let json = null;
  try { json = JSON.parse(text); } catch { /* checked by status and field */ }
  if (json === null || typeof json !== 'object') json = {};
  const wait = Number(res.headers.get('retry-after'));
  return { status: res.status, json, code: typeof json.code === 'string' ? json.code : '', retryAfter: wholeNumber(wait, 1, 3600) ? wait : null };
}

function validGrant(json, origin, days, now) {
  const { key, id, scope, expiresAt } = json;
  if (!KEY_FORMAT.test(key) || typeof id !== 'string' || !/^[a-z0-9]{1,64}$/.test(id)) return false;
  if (scope !== 'publish' || json.origin !== origin) return false;
  if (expiresAt === null) return !days;
  if (typeof expiresAt !== 'string' || !/^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(expiresAt)) return false;
  const left = Date.parse(expiresAt) - now;
  return left > 0 && (!days || Math.abs(left - days * DAY) < DAY);
}

// ---- The approval ----

async function askForKey(origin, { days, label, noBrowser, io }) {
  const verifier = randomBytes(32).toString('base64url');
  const waking = setTimeout(() => io.out('Waiting for the server to answer. A sleeping one can take a minute.'), io.wakeNoticeMs);
  let start;
  try {
    start = await call(origin, 'POST', `${API}/start`, {
      timeout: WAKE_MS,
      body: {
        client_id: 'artifacts-cli',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'),
        os: OS_NAMES[io.platform],
        label,
        scope: 'publish',
        ...(days && { expires_in_days: days }),
      },
    });
  } finally {
    clearTimeout(waking);
  }
  if (start.status === 404 || start.status === 405) {
    throw new PlainError('This server has no connect yet. Update it, or make a key on its Connect page.');
  }
  if (start.status === 429) throw new PlainError(`Too many tries. Wait ${start.retryAfter ?? 300} seconds and run the command again.`);
  if (start.status !== 200) {
    throw new PlainError({
      wrong_address: 'The server does not see itself at this address. Use the address its BASE_URL is set to. A proxy in front must pass on the Host header.',
      https_required: 'The server needs an https address for this.',
      unavailable: 'The server does not take new files right now, so it does not take new connections either. Its dashboard says why.',
    }[start.code] ?? `The server did not accept the request (${start.status}). Update it and this command, then try again.`);
  }
  const { device_code: deviceCode, user_code: userCode, verification_uri: page, expires_in: lifetime, interval } = start.json;
  if (!/^[\w-]{43}$/.test(deviceCode) || !/^[BCDFGHJKLMNPQRSTVWXZ]{4}-[BCDFGHJKLMNPQRSTVWXZ]{4}$/.test(userCode)
    || !wholeNumber(lifetime, 1, 600) || !wholeNumber(interval, 1, 60)) {
    throw new PlainError('The server sent an answer this command does not know. Check the address, and update both sides.');
  }
  if (page !== `${origin}/connect`) {
    throw new PlainError(`The server says its address is not ${origin}. Use the address its BASE_URL is set to.`);
  }
  const deadline = io.now() + lifetime * 1000;

  io.out('');
  io.out(`  Open  ${origin}/connect`);
  io.out(`  Code  ${userCode}`);
  io.out('');
  io.out(`The page calls this computer "${label}". Allow it only if the name and code match.`);
  if (!noBrowser && canOpenBrowser(io)) io.openBrowser(`${origin}/connect`);
  io.out(`Waiting for you, up to ${Math.round(lifetime / 60)} minutes. Ctrl+C stops.`);

  const again = 'Run the command again.';
  // The server may have made a key whose answer got lost on the way.
  let lost = false;
  const orphan = () => (lost ? ` If its Connect page lists a key named "${label}", remove it.` : '');
  let wait = interval;
  let misses = 0;
  for (;;) {
    if (io.now() + wait * 1000 >= deadline) throw new PlainError(`The code ran out. ${again}${orphan()}`);
    await io.sleep(wait * 1000);
    let answer;
    try {
      answer = await call(origin, 'POST', `${API}/exchange`, {
        body: { client_id: 'artifacts-cli', device_code: deviceCode, code_verifier: verifier },
      });
    } catch (err) {
      if (!(err instanceof Unreachable)) throw err;
    }
    if (!answer || (answer.status >= 500 && answer.code !== 'invalid_grant')) {
      lost = true;
      // A server that stays away must not keep anyone waiting.
      if (++misses === 4) throw new PlainError(`The server stopped answering. ${again}${orphan()}`);
      if (misses === 1) io.out('The server does not answer. Trying again.');
      wait *= 2;
      continue;
    }
    misses = 0;
    if (answer.status === 200) {
      if (validGrant(answer.json, origin, days, io.now())) return answer.json;
      if (KEY_FORMAT.test(answer.json.key)) await call(origin, 'DELETE', SELF, { key: answer.json.key }).catch(() => {});
      lost = true;
      throw new PlainError(`The server sent a key this command did not ask for, so nothing was set up.${orphan()}`);
    }
    if (answer.code === 'authorization_pending') continue;
    if (answer.status === 429 || answer.code === 'slow_down') {
      wait = Math.max(wait + 5, answer.retryAfter ?? 0);
      continue;
    }
    if (answer.code === 'access_denied') throw new PlainError('The request was denied. Nothing was set up.');
    if (answer.status >= 500) {
      lost = true;
      throw new PlainError(`The server could not save the key. ${again}${orphan()}`);
    }
    if (answer.code === 'expired_token') throw new PlainError(`The code ran out. ${again}${orphan()}`);
    throw new PlainError(`The server no longer knows this request. It may have restarted. ${again}${orphan()}`);
  }
}

function canOpenBrowser({ env, platform }) {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY || env.CI) return false;
  return platform === 'darwin' || Boolean(env.DISPLAY || env.WAYLAND_DISPLAY);
}

// ---- What the agents will start ----

// The path that stays right after an update: package managers put Node in a folder named after its
// version and link to it from PATH.
async function bridgeCommand(io) {
  if (/[/\\](?:_npx|dlx-[^/\\]*|bunx-[^/\\]*)[/\\]/.test(io.cli)) {
    throw new PlainError('Your agents need this command to stay installed. Run: npm i -g github:anvilnine/artifacts');
  }
  const linked = await findProgram('node', io.env);
  const isSame = linked && !linked.includes('fnm_multishells') && await fs.realpath(linked) === await fs.realpath(io.node);
  return { command: isSame ? linked : io.node, args: [io.cli, 'mcp-stdio'] };
}

function entryFor(bridge, profile, store, io) {
  // Agents do not pass XDG_CONFIG_HOME on, so another folder than the usual one is named.
  const usual = profilesDir({ platform: io.platform, env: {}, home: io.home });
  return { command: bridge.command, args: [...bridge.args, profile.id, ...(store.dir === usual ? [] : [store.dir])] };
}

// Starts the bridge the way an agent does, with next to no environment, and asks for its tools. `env`
// is what the agent's entry adds to that.
export async function checkBridge({ command, args, env = {} }, io, timeout = 60_000) {
  const [{ Client }, { StdioClientTransport }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/stdio.js'),
  ]);
  const client = new Client({ name: 'artifacts-connect', version: '1' });
  try {
    const transport = new StdioClientTransport({ command, args, env: { HOME: io.home, PATH: io.env.PATH ?? '', ...env }, cwd: io.home, stderr: 'ignore' });
    await client.connect(transport, { timeout });
    const { tools } = await client.listTools(undefined, { timeout });
    return ['publish_artifact', 'update_artifact'].every((name) => tools.some((tool) => tool.name === name));
  } catch {
    return false;
  } finally {
    await client.close().catch(() => {});
  }
}

// ---- Undo, for `disconnect` and for a connect that failed ----

// Ends the key of a saved connection. `dead` only when this server itself said so: a proxy in front of
// it can answer anything, and the saved file is the only copy that can still end the key.
async function endKey({ origin, key, keyName }) {
  const byHand = `Remove "${keyName}" on its Connect page.`;
  let answer;
  try {
    answer = await call(origin, 'DELETE', SELF, { key, timeout: WAKE_MS });
  } catch (err) {
    return { dead: false, line: `STILL WORKS, because ${err instanceof Unreachable ? 'the server could not be reached' : 'another address answered for the server'}` };
  }
  const { status, code } = answer;
  if (status === 204 || (status === 401 && code === 'key_invalid')) return { dead: true, line: 'no longer works' };
  if (status === 401 && code === 'key_ended') return { dead: true, line: `no longer works, but the server still lists it. ${byHand}` };
  if (status === 403 && code === 'wrong_address') {
    // The server has another address now, and connected keys work only at the one they were made for.
    // Or only a proxy hides the address, and then the key does work: so it is tried once.
    const tried = await call(origin, 'GET', '/api/config', { key }).catch(() => ({}));
    if (tried.status === 401 && KEY_IS_DEAD.includes(tried.code)) {
      return { dead: true, line: `no longer works, because the server has a new address. It still lists the key. ${byHand}` };
    }
  }
  return { dead: false, line: `STILL WORKS, because the server did not confirm its end (${status})` };
}

// What is still open stays in the saved file, so the same command can finish later. Returns a line
// for each part, and whether everything is gone.
async function takeApart(store, profile, ctx, { localOnly = false } = {}) {
  const lines = [];
  // First: from here on the bridge refuses to start, whatever happens next.
  profile.state = 'removing';
  await store.save(profile);
  const wanted = { command: '', args: ['', 'mcp-stdio', profile.id] };
  for (const [id, { where, made }] of Object.entries(profile.agents)) {
    const agent = AGENTS.find((a) => a.id === id);
    const result = agent.program !== 'opencode' && !ctx.programs[id] ? 'stuck' : await takeDown(ctx, agent, where, wanted, made);
    // --local-only is the way out when an entry cannot be removed, as after its program is gone.
    if (result !== 'stuck' || localOnly) delete profile.agents[id];
    lines.push(`${pad(agent.name)}${{
      gone: 'entry removed',
      changed: 'entry left alone, because it is not ours any more',
      stuck: `entry NOT removed. Remove "${ENTRY}" there by hand${agent.removeHint ? `: ${agent.removeHint}` : ''}`,
    }[result]}`);
  }
  const others = (await store.list()).filter((p) => p.id !== profile.id).flatMap((p) => p.skills.map((s) => s.path));
  for (const skill of profile.skills) {
    if (others.includes(skill.path)) continue;
    if (await removeSkill(skill) === 'changed') lines.push(`${pad('Skill')}left alone, because you changed it: ${skill.path}`);
  }
  profile.skills = [];
  if (profile.key && !localOnly) {
    const { dead, line } = await endKey(profile);
    if (dead) profile.key = null;
    lines.push(`${pad('Key')}${line}`);
  } else if (profile.key) {
    lines.push(`${pad('Key')}may still work. Remove "${profile.keyName}" on the server's Connect page.`);
    profile.key = null;
  }
  const done = profile.key === null && !Object.keys(profile.agents).length;
  if (done) await store.remove(profile.id);
  else await store.save(profile);
  return { done, lines };
}

// ---- The two commands ----

// Ends what an earlier run left open: keys from a run that was killed, and a disconnect from this
// address that never finished.
async function finishOld(store, ctx, io, origin) {
  const { profiles, damaged } = await store.recover();
  if (damaged) io.out('An earlier connect was cut off while it saved. If your server\'s Connect page lists a computer name you do not know, remove it.');
  for (const left of profiles) {
    const { done } = await takeApart(store, left, ctx);
    io.out(done
      ? `An earlier connect to ${left.origin} was cut off. Its key no longer works.`
      : `An earlier connect to ${left.origin} was cut off, and its key still works. To end it, run: artifacts disconnect ${left.origin}`);
  }
  for (const open of (await store.list()).filter((p) => p.origin === origin && p.state !== 'active')) {
    const { done, lines } = await takeApart(store, open, ctx);
    if (!done) throw new PlainError(`An earlier disconnect is not finished. ${lines.map((line) => line.replace(/ {2,}/, ' ')).join('. ')}. ${giveUp(origin)}`);
  }
}

const giveUp = (origin) => `If that cannot be solved, clean up only this computer: artifacts disconnect ${origin} --local-only`;

async function makeContext(io) {
  const programs = {};
  for (const agent of AGENTS) programs[agent.id] = await findProgram(agent.program, io.env);
  return { env: io.env, home: io.home, programs };
}

function chosen(only) {
  if (only === undefined) return () => true;
  const all = [...AGENTS, ...MANUAL].map((agent) => agent.id);
  const wanted = only.split(',').map((name) => name.trim());
  const unknown = wanted.some((name) => !all.includes(name));
  if (unknown) throw new PlainError(`--only takes one of: ${all.join(', ')}`);
  return (id) => wanted.includes(id);
}

async function connect(address, opts, io) {
  const origin = typedAddress(address);
  const days = opts.expires === undefined ? null : Number(/^([1-9]\d{0,2})d$/.exec(opts.expires)?.[1]);
  if (days !== null && !wholeNumber(days, 1, 365)) throw new PlainError('--expires takes a number of days from 1d to 365d, like 30d');
  const isChosen = chosen(opts.only);
  if (!OS_NAMES[io.platform]) {
    throw new PlainError('connect works on macOS and Linux for now. Make a key on the server\'s Connect page and paste the command it shows.');
  }
  const bridge = await bridgeCommand(io);
  const ctx = await makeContext(io);
  const store = openProfiles(profilesDir(io));

  const saved = await store.list();
  const pickSaved = (all) => all.find((p) => p.origin === origin && p.state === 'active');
  let profile = pickSaved(saved);
  const wanted = entryFor(bridge, profile ?? { id: store.newId() }, store, io);

  io.out(`Connect this computer to ${origin}`);
  io.out('');
  const agents = [];
  const manual = [];
  let blocked = 0;
  for (const agent of AGENTS) {
    if (!isChosen(agent.id)) continue;
    if (!ctx.programs[agent.id]) {
      if (opts.only) io.out(`  ${pad(agent.name)}not found on this computer`);
      continue;
    }
    if (agent.unsupported?.(ctx)) {
      io.out(`  ${pad(agent.name)}uses its own settings place. Steps for you at the end.`);
      manual.push(agent);
      continue;
    }
    const where = agent.where(ctx);
    const state = await inspect(ctx, agent, where, wanted, saved.map((p) => p.id));
    const say = {
      free: `adds "${ENTRY}"`,
      ours: 'already set up',
      old: `repairs "${ENTRY}"`,
      other: `"${ENTRY}" belongs to another connection. First run: artifacts disconnect ${saved.find((p) => p.agents[agent.id])?.origin ?? '<its address>'}`,
      taken: `the name "${ENTRY}" is taken, so it is left alone. To free it${agent.removeHint ? `: ${agent.removeHint}` : ', rename or remove it.'}`,
      unreadable: 'its settings could not be read, so it is left alone',
    };
    io.out(`  ${pad(agent.name)}${say[state]}`);
    if (['free', 'ours', 'old'].includes(state)) agents.push({ agent, where });
    else blocked++;
  }
  for (const agent of MANUAL) {
    if (!isChosen(agent.id) || !(await agent.found(ctx))) continue;
    io.out(`  ${pad(agent.name)}steps for you at the end`);
    manual.push(agent);
  }
  // Steps by hand are no reason to make a key when the agents themselves cannot use it.
  if (!agents.length && (blocked || (opts.only && !manual.length))) {
    throw new PlainError('Nothing was changed, because no agent can be set up.');
  }
  if (!agents.length && !manual.length) io.out('  No supported agent was found, so this connects only the artifacts command.');
  if (opts['dry-run']) {
    io.out('');
    io.out('Dry run: nothing was sent or changed.');
    return 0;
  }

  await store.prepare();
  const unlock = await store.lock();
  // Ctrl+C is safe at every point: the saved file always says what was started.
  let stopNote = 'Nothing was set up. If you had already allowed it, remove its key on the server\'s Connect page.';
  const removeStop = io.onStop(async () => { await unlock(); io.err(`Stopped. ${stopNote}`); });
  try {
    // Read again now that nobody else can write.
    await finishOld(store, ctx, io, origin);
    profile = pickSaved(await store.list());
    if (profile && profile.id !== wanted.args[2]) throw new PlainError('Another connect just finished. Run the command again.');
    let fresh = !profile;
    if (profile) {
      const self = await call(origin, 'GET', SELF, { key: profile.key, timeout: WAKE_MS });
      if (self.status === 200 && self.json.id === profile.keyId && self.json.origin === origin && self.json.scope === 'publish') {
        io.out('');
        io.out('This computer is already connected, so no new key was made.');
        if (self.json.mode !== 'active') io.out('The server does not take new files right now. Its dashboard says why.');
        stopNote = 'Run the same command again to finish.';
        if (days) io.out(`The key keeps its end date (${profile.expiresAt ? day(profile.expiresAt) : 'none'}). Disconnect first to change it.`);
      } else if (self.status === 401 && KEY_IS_DEAD.includes(self.code)) {
        io.out('');
        io.out('The old key no longer works, so this asks for a new one.');
        fresh = true;
      } else {
        throw new PlainError(self.code === 'wrong_address'
          ? `The server has a new address. Run: artifacts disconnect ${origin}. Then connect to the new one.`
          : `The server did not accept the saved connection (${self.status}), and did not say that its key has ended. Nothing was changed.`);
      }
    }
    if (fresh) {
      const label = io.label();
      const grant = await askForKey(origin, { days, label, noBrowser: opts['no-browser'], io });
      profile = {
        version: 1,
        id: profile?.id ?? wanted.args[2],
        origin,
        state: 'active',
        keyId: grant.id,
        keyName: typeof grant.name === 'string' && /^[\w .:()-]{1,100}$/.test(grant.name) ? grant.name : label,
        key: grant.key,
        expiresAt: grant.expiresAt,
        agents: profile?.agents ?? {},
        skills: profile?.skills ?? [],
      };
      try {
        await store.save(profile);
      } catch {
        const gone = await call(origin, 'DELETE', SELF, { key: grant.key }).then(({ status }) => status === 204, () => false);
        throw new PlainError(`The key could not be saved in ${store.dir}. ${gone
          ? 'It was removed again, so nothing was set up.'
          : `Remove "${profile.keyName}" on the server's Connect page.`}`);
      }
      stopNote = `It is half done. Run the same command again to finish, or: artifacts disconnect ${origin}`;
      io.out('');
      io.out(`Allowed. The key ${profile.expiresAt ? `works until ${day(profile.expiresAt)}` : 'has no end date'}.`);
    }

    const undoNew = async (why) => {
      if (!fresh) throw new PlainError(why);
      const { done, lines } = await takeApart(store, profile, ctx);
      throw new PlainError(done ? `${why} Everything was undone.` : `${why} This is left: ${lines.join('. ')}. Try: artifacts disconnect ${origin}`);
    };
    try {
      return await install({ store, profile, ctx, origin, wanted, agents, manual, io, undoNew });
    } catch (err) {
      if (err instanceof PlainError) throw err;
      return await undoNew(`Something went wrong on this computer (${err.code ?? err.name}).`);
    }
  } finally {
    removeStop();
    await unlock();
  }
}

// Everything after the key is saved: test it, add the entries and the skill, say how to undo it.
async function install({ store, profile, ctx, origin, wanted, agents, manual, io, undoNew }) {
  // Without an agent nothing starts the bridge, and the command itself needs no more than the key.
  if ((agents.length || manual.length) && !(await io.checkBridge(wanted, io))) {
    // Agents do not get this variable. When the test passes with it, the certificate is the reason.
    const ca = io.env.NODE_EXTRA_CA_CERTS;
    const onlyTheCertificate = ca && await io.checkBridge({ ...wanted, env: { NODE_EXTRA_CA_CERTS: ca } }, io);
    await undoNew(onlyTheCertificate
      ? 'Your agents do not get NODE_EXTRA_CA_CERTS, so they do not trust the certificate authority of your server, and connect cannot set them up. What works instead: a key from Connect in the dashboard with artifacts publish, or a certificate from a public authority on the server.'
      : 'The connection was made, but the test of it failed.');
  }

  let failed = 0;
  let working = 0;
  const skillRoots = new Set();
  io.out('');
  for (const { agent, where } of agents) {
    const before = profile.agents[agent.id];
    profile.agents[agent.id] = { where, made: before?.made ?? null };
    await store.save(profile);
    const result = await setUp(ctx, agent, where, wanted);
    if (result.ok) {
      profile.agents[agent.id].made ??= result.made ?? null;
      await store.save(profile);
      working++;
      skillRoots.add(agent.skills(ctx));
      const ready = result.off ? 'set up, but you turned it off there, so it stays off' : result.already ? 'ready' : 'ready. Start a new session to use it.';
      io.out(`  ${pad(agent.name)}${ready}${result.lost ? ' Options you had set on this entry are gone.' : ''}`);
      continue;
    }
    failed++;
    if (result.state === 'free' || result.state === 'taken') {
      delete profile.agents[agent.id];
      await store.save(profile);
    }
    io.out(`  ${pad(agent.name)}NOT set up. ${result.state === 'free' ? 'It did not accept the entry.' : `Change the command of "${ENTRY}" in its settings to: ${[wanted.command, ...wanted.args].join(' ')}`}`);
  }
  if (failed && !working && !manual.length) await undoNew('No agent could be set up.');

  const owned = (await store.list()).flatMap((p) => p.skills.map((s) => s.path));
  for (const root of skillRoots) {
    try {
      const skill = await addSkill(root, owned);
      if (skill && !profile.skills.some((s) => s.path === skill.path)) {
        profile.skills.push(skill);
        await store.save(profile);
      }
    } catch {
      io.out(`  ${pad('Skill')}not added in ${root}. The tools work without it.`);
    }
  }
  for (const agent of manual) {
    io.out('');
    io.out(`${agent.name}, by hand:`);
    for (const step of agent.steps(wanted)) io.out(`  ${step}`);
  }
  io.out('');
  if (agents.length || manual.length) {
    io.out('Now ask your agent:');
    io.out(`  ${ASK}`);
  }
  io.out('Or publish a file yourself:');
  io.out('  artifacts publish page.html');
  io.out('To undo all of this:');
  io.out(`  artifacts disconnect ${origin}`);
  return failed ? 1 : 0;
}

async function disconnect(address, opts, io) {
  const origin = typedAddress(address);
  const store = openProfiles(profilesDir(io));
  const find = async () => (await store.list()).filter((p) => p.origin === origin);
  const missing = async () => {
    const others = [...new Set((await store.list()).map((p) => p.origin))];
    return new PlainError(`This computer is not connected to ${origin}.${others.length ? ` It is connected to ${others.join(', ')}` : ''}`);
  };
  if (opts['dry-run'] || !(await store.exists())) {
    const profiles = await find();
    if (!profiles.length) throw await missing();
    io.out(`Would disconnect from ${origin}:`);
    for (const id of profiles.flatMap((p) => Object.keys(p.agents))) io.out(`  ${pad(AGENTS.find((a) => a.id === id).name)}remove "${ENTRY}"`);
    io.out(`  ${pad('Key')}${opts['local-only'] ? 'forget it here, the server keeps it' : 'remove it on the server'}`);
    return 0;
  }
  const unlock = await store.lock();
  const removeStop = io.onStop(async () => { await unlock(); io.err('Stopped halfway. Run the same command again to finish.'); });
  try {
    const { damaged } = await store.recover();
    const profiles = await find();
    if (damaged) io.out('An earlier connect was cut off while it saved. If your server\'s Connect page lists a computer name you do not know, remove it.');
    if (!profiles.length) throw await missing();
    const ctx = await makeContext(io);
    const results = [];
    for (const profile of profiles) results.push(await takeApart(store, profile, ctx, { localOnly: opts['local-only'] }));
    const done = results.every((result) => result.done);
    io.out(done ? `Disconnected from ${origin}` : `Not finished with ${origin}`);
    for (const line of results.flatMap((result) => result.lines)) io.out(`  ${line}`);
    io.out('');
    if (done) {
      io.out(`Restart open agent sessions. If you added "${ENTRY}" to a tool by hand, remove it there too.`);
      return 0;
    }
    const names = profiles.filter((p) => p.key).map((p) => `"${p.keyName}"`);
    if (names.length) io.out(`Run this again when the server answers. Or remove ${names.join(' and ')} on its Connect page, then run this again.`);
    else io.out('Run this again when that is done.');
    io.out(giveUp(origin));
    return 1;
  } finally {
    removeStop();
    await unlock();
  }
}

// ---- Entry point for cli.js ----

async function openBrowser(url) {
  // The address was built here, and no shell sees it.
  const program = process.platform === 'darwin' ? '/usr/bin/open' : await findProgram('xdg-open', process.env);
  if (!program) return;
  const child = spawn(program, [url], { stdio: 'ignore', detached: true });
  child.on('error', () => {});
  child.unref();
}

function onStop(tell) {
  const stop = async () => { await tell(); process.exit(130); };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  return () => { process.off('SIGINT', stop); process.off('SIGTERM', stop); };
}

const realIo = () => ({
  env: process.env,
  platform: process.platform,
  home: os.homedir(),
  node: process.execPath,
  cli: fileURLToPath(new URL('../cli.js', import.meta.url)),
  out: (line) => console.log(line),
  err: (line) => console.error(line),
  now: Date.now,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  label: randomComputerName,
  wakeNoticeMs: 3000,
  openBrowser,
  checkBridge,
  onStop,
});

const FLAGS = {
  connect: ['only', 'expires', 'dry-run', 'no-browser'],
  disconnect: ['dry-run', 'local-only'],
  'mcp-stdio': [],
};

// Returns the exit status.
export async function runConnect(command, args, opts, overrides = {}) {
  const io = { ...realIo(), ...overrides };
  // This switch turns certificate checks off for the whole process.
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  try {
    const extra = Object.keys(opts).find((name) => !FLAGS[command].includes(name));
    if (extra) throw new PlainError(`${command} does not take --${extra}`);
    if (command === 'mcp-stdio') {
      const { runBridge } = await import('./mcp-stdio.js');
      const { version } = JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8'));
      await runBridge(args[0] ?? '', args[1] ?? profilesDir(io), version);
      return 0;
    }
    if (args.length !== 1) throw new PlainError(`usage: artifacts ${command} <address of your server>`);
    return await (command === 'connect' ? connect : disconnect)(args[0], opts, io);
  } catch (err) {
    // A system error can name a path, never a key. Anything unplanned gets a plain sentence.
    io.err(`artifacts: ${err instanceof PlainError ? err.message : `something went wrong on this computer (${err.code ?? err.name}).`}`);
    return 1;
  }
}
