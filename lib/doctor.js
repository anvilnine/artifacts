// `artifacts doctor [address]`: checks from this computer why publishing does not work, and says what
// to do. It changes nothing. It never prints a key, sends one only to the address it belongs to, and
// follows the same address and certificate rules as `artifacts connect`.
//
// A server may be hostile, and people and agents do what a line with advice says. So nothing a server
// sends goes into such a line, and never into a command. Numbers and codes are checked and put into our
// own words. An address it names stands on a line of its own, marked as what the server says.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { constants, readFileSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGENTS, ENTRY, findProgram, MANUAL } from './agent-setup.js';
import { APP_TYPES } from './app-types.js';
import { isBinary, SOURCE_EXT } from './artifact-files.js';
import { call, checkBridge, Unreachable } from './connect-cli.js';
import { ERROR_CODES } from './error-codes.js';
import { KEY_IS_DEAD, openProfiles, PlainError, profilesDir, typedAddress } from './profiles.js';
import { safeLine } from './safe-text.js';

const SELF = '/api/auth/connect/self';
const NODE_NEEDED = 22;
// Everything together. A sleeping server may need more: the line then says to run it again.
const LIMIT_MS = 30_000;
const SOON = 7 * 86_400_000;
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
const DEPLOY = 'https://github.com/anvilnine/artifacts/blob/main/docs/deploy.md#update';
// Types an agent sends as text through MCP.
const TEXT_TYPES = Object.keys(SOURCE_EXT).filter((type) => !isBinary(type));
const TYPE_NAMES = [...Object.keys(SOURCE_EXT), 'zip'];

const isLocal = (address) => URL.canParse(address) && LOCAL.includes(new URL(address).hostname);
const major = (version) => Number(/^v?(\d+)\./.exec(version)?.[1]);
const count = (n) => Number.isSafeInteger(n) && n >= 0;
const mb = (bytes) => `${Number((bytes / (1024 * 1024)).toFixed(1))} MB`;
const real = (file) => fs.realpath(file).catch(() => null);
// One word of a command, quoted so that a shell reads it as it stands.
const word = (text) => (/^[\w./:@=-]+$/.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`);
const command = (...words) => `\`artifacts ${words.map(word).join(' ')}\``;

// A server's word for an address: an ordinary one or nothing. It is only ever shown, never run.
function claimed(text) {
  let url;
  try { url = new URL(text); } catch { return null; }
  const plain = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]{1,100})$/.test(url.hostname) && !url.username && !url.password;
  return plain && ['http:', 'https:'].includes(url.protocol) ? url.origin : null;
}

// Why a server refused, in our own words.
const SAID = {
  key_missing: 'got no key',
  key_invalid: 'does not know this key',
  key_ended: 'says this key has ended',
  scope_missing: 'says this key may not do that',
  not_connected: 'says this key was not made by artifacts connect',
  too_many_requests: 'is busy with too many requests',
  rate_limited: 'is busy with too many requests',
  server_error: 'has an error of its own',
  storage_timeout: 'could not reach its storage',
  storage_refused: 'may not write to its storage, or it is full',
};
function refusal({ status, code }) {
  if (Object.hasOwn(SAID, code)) return `The server ${SAID[code]}.`;
  return Object.hasOwn(ERROR_CODES, code) ? `The server refused, code ${code}.` : `The server refused (status ${Number(status)}).`;
}

// Runs each step inside one time limit, and says what it waits for when a step takes a while.
function deadline(io) {
  const end = Date.now() + io.limitMs;
  const left = () => Math.max(1, end - Date.now());
  const state = { late: null };
  state.wait = async (what, work) => {
    const giveUp = () => {
      state.late ??= what;
      return new Error('out of time');
    };
    if (Date.now() >= end) throw giveUp();
    const notice = setTimeout(() => io.err(`Waiting for ${what} ...`), io.noticeMs);
    let timer;
    try {
      return await Promise.race([work(left()), new Promise((_, reject) => { timer = setTimeout(() => reject(giveUp()), left()); })]);
    } catch (err) {
      if (Date.now() >= end) state.late ??= what;
      throw err;
    } finally {
      clearTimeout(notice);
      clearTimeout(timer);
    }
  };
  // One request to the server.
  state.ask = (address, method, route, options) => state.wait('the server to answer', (timeout) => call(address, method, route, { ...options, timeout }));
  return state;
}

// ---- What gets printed ----

function report(keys) {
  const checks = [];
  return {
    checks,
    // Something the server says, on a line of its own without advice. One that repeats a key is left out.
    says: (check, name, detail, value) => {
      if (value && !keys.some((key) => value.includes(key))) checks.push({ check, name, status: 'says', detail: `${detail} The server says: ${value}` });
    },
    ok: (check, name, detail) => checks.push({ check, name, status: 'ok', detail }),
    note: (check, name, detail, fix) => checks.push({ check, name, status: 'note', detail, ...(fix && { fix }) }),
    skip: (check, name, detail) => checks.push({ check, name, status: 'skip', detail }),
    fail: (check, name, detail, fix) => checks.push({ check, name, status: 'fail', detail, fix }),
  };
}

const LABELS = { ok: 'ok  ', note: 'note', says: '--  ', skip: '--  ', fail: 'FAIL' };
// The order the lines are printed in.
const ORDER = ['node', 'setting', 'address', 'certificate', 'server', 'base_url', 'connection', 'own_key', 'mcp', 'uploads', 'links', 'claude-code', 'codex', 'opencode', 'by_hand', 'path', 'time', 'doctor'];
// Control characters out, from any source, and every key in full length.
const clean = (text, keys) => keys.reduce((shown, key) => safeLine(shown, key), safeLine(text));
const line = ({ status, name, detail, fix }, keys) => clean(`${LABELS[status]}  ${name.padEnd(12)} ${detail}${fix ? ` Fix: ${fix}` : ''}`, keys);

// ---- The server ----

const TRUST = ['SELF_SIGNED_CERT_IN_CHAIN', 'DEPTH_ZERO_SELF_SIGNED_CERT', 'UNABLE_TO_VERIFY_LEAF_SIGNATURE', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY', 'UNABLE_TO_GET_ISSUER_CERT'];

// Why no answer came, as [check, name, detail, fix].
function unreachable(err, address) {
  const cause = err.cause?.cause ?? err.cause;
  const code = String(cause?.code ?? cause?.errors?.[0]?.code ?? cause?.name ?? '');
  const host = new URL(address).hostname;
  if (TRUST.includes(code)) {
    return ['certificate', 'Certificate', 'This computer does not trust the certificate of the server.',
      'give the server a certificate from a public authority. With an authority of your own, set NODE_EXTRA_CA_CERTS to its certificate file and use a key in ARTIFACTS_API_KEY with ARTIFACTS_URL, because artifacts connect may not work with it.'];
  }
  if (code === 'CERT_HAS_EXPIRED') return ['certificate', 'Certificate', 'The certificate of the server has expired.', 'renew the certificate on the server or on the proxy in front of it.'];
  if (code === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    return ['certificate', 'Certificate', `The certificate is for another name than ${host}.`, 'use the address the certificate names, or get a certificate for this one.'];
  }
  if (code === 'CERT_NOT_YET_VALID') return ['certificate', 'Certificate', 'The certificate is not valid yet.', 'set the right date and time on this computer and on the server.'];
  if (/^ERR_SSL|EPROTO/.test(code)) {
    const plain = `http://${new URL(address).host}`;
    return ['certificate', 'Certificate', 'This address does not speak https.',
      isLocal(address) ? `use http:// on this computer: run ${command('doctor', plain)}.` : 'ask the person who runs the server to set up https, or use the right port.'];
  }
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return ['server', 'Server', `No computer is found for the name ${host}.`, 'check the spelling of the address, then the DNS record of that name.'];
  if (code === 'ECONNREFUSED') return ['server', 'Server', `Nothing listens at ${address}.`, 'start the server, or correct the port in the address.'];
  if (/TIMEOUT|Timeout/i.test(code)) return ['server', 'Server', 'No answer came in time.', 'check that the server runs and that no firewall is between you and it, then run this again.'];
  return ['server', 'Server', `The server could not be reached${/^\w{1,40}$/.test(code) ? ` (${code})` : ''}.`, 'check the address and your network, then run this again.'];
}

// The first request: is it there, is it ours, and is this the address it believes it has?
// Returns { kind }, one of: current, old, down, other.
async function checkServer(address, strict, say, time) {
  const secure = address.startsWith('https:');
  const certificate = () => (secure ? say.ok('certificate', 'Certificate', 'Trusted.') : say.skip('certificate', 'Certificate', 'Not used with http.'));
  const current = () => say.ok('server', 'Server', 'Answers, and has artifacts connect.');
  try {
    const self = await time.ask(address, 'GET', SELF);
    certificate();
    if (self.code === 'key_missing') {
      current();
      say.ok('base_url', 'Own address', isLocal(address) ? 'The server knows this address. Links open only on this computer.' : 'The server knows this address.');
      return { kind: 'current' };
    }
    if (self.code === 'wrong_address') {
      current();
      wrongAddress(address, claimed(/^This server answers at (\S+?)\. If /.exec(self.json.error ?? '')?.[1]), say);
      return { kind: 'current', elsewhere: true };
    }
    if (self.code === 'https_required') {
      current();
      say.fail('base_url', 'Own address', 'The server calls itself by an http:// address, and connecting needs https.',
        strict ? `ask the person who runs the server to set BASE_URL=${word(address)} and restart it.` : 'give the server an https address, set BASE_URL to it and restart it.');
      return { kind: 'current', elsewhere: true };
    }
    const list = await time.ask(address, 'GET', '/api/artifacts');
    if (list.status === 401 && list.json.error === 'unauthorized') return { kind: 'old' };
    if (self.status === 404) {
      say.fail('server', 'Server', 'No Dropkiln dashboard answers at this address (404).',
        'use the address of your dashboard. The address inside a shared link can be another one.');
    } else if (self.status >= 500) {
      say.fail('server', 'Server', `The server, or something in front of it, answers with an error (${Number(self.status)}).`,
        'ask the person who runs the server to look at its log. A sleeping server may need another minute.');
    } else {
      say.fail('server', 'Server', `Something in front of the server answers instead of it (${Number(self.status)}), often a sign-in page.`,
        'ask the person who runs the server to let /api, /mcp and /a through that sign-in or filter.');
    }
    return { kind: 'other' };
  } catch (err) {
    // Out of time: the last line says so.
    if (time.late) return { kind: 'down' };
    if (err instanceof Unreachable) {
      const [check, name, detail, fix] = unreachable(err, address);
      if (check === 'server') say.skip('certificate', 'Certificate', 'Not checked.');
      say.fail(check, name, detail, fix);
      return { kind: 'down' };
    }
    if (!(err instanceof PlainError)) throw err;
    certificate();
    let to = null;
    try { to = claimed(new URL(err.location, address).href); } catch { /* no address to show */ }
    say.fail('server', 'Server', 'This address sends visitors on to another address.',
      'if that is a sign-in page, ask the person who runs the server to let /api, /mcp and /a through it. If your server has a new address, run doctor with the address you know for it.');
    say.says('server', 'Server', 'Where it sends them.', to === address ? null : to);
    return { kind: 'other' };
  }
}

// The server, or the proxy in front of it, has another idea of its address. `theirs` is the address
// it names, when that is an ordinary one.
function wrongAddress(address, theirs, say) {
  const set = `ask the person who runs the server to set BASE_URL=${word(address)} and restart it.`;
  if (theirs === address) {
    say.fail('base_url', 'Own address', 'Something in front of the server changes the address it receives, so it does not know itself by this one.',
      'ask the person who set up the server: the proxy has to pass the Host header on unchanged. In nginx: proxy_set_header Host $http_host;');
    return;
  }
  if (theirs && isLocal(theirs) && !isLocal(address)) {
    say.fail('base_url', 'Own address', "The server calls itself by an address on its own computer, so the links it gives out open only there.", set);
  } else {
    say.fail('base_url', 'Own address', 'The server calls itself by another address than this one.',
      `if this is not the address you know for your server, run doctor with that one. If it is, ${set}`);
  }
  say.says('base_url', 'Own address', 'Its own address.', theirs);
}

// ---- The key and the saved connection ----

// `can` says whether connect works here: not over plain http, on Windows or with an older server.
const connectFix = (address, can) => (can
  ? `run ${command('connect', address)}.`
  : 'make a key under Connect in that dashboard, then set ARTIFACTS_API_KEY to the key and ARTIFACTS_URL to the address of the server that made it.');
const canConnect = (strict, server, io) => strict && server.kind !== 'old' && io.platform !== 'win32';
// A paused server takes no new connection, and says so only when asked for one.
const PAUSED = 'If connect is refused, uploads may be paused: see the dashboard.';

// Returns { profile, works, mode, full }. Says what is wrong when the saved key does not work.
async function checkSaved({ address, saved, server, say, time, io }) {
  const here = saved.filter((profile) => profile.origin === address);
  const profile = here.find((p) => p.state === 'active' && p.key);
  const name = 'Connection';
  if (!profile) {
    if (here.length) {
      say.fail('connection', name, 'An earlier disconnect from this address is not finished, so its key is not used.',
        `run ${command('disconnect', address)}, then ${command('connect', address)}.`);
    }
    return {};
  }
  if (server.kind !== 'current' || server.elsewhere) {
    say.skip('connection', name, `A key is saved for this address. It was not sent, ${server.kind === 'old' ? 'because this server has no artifacts connect' : 'because of the fault marked FAIL'}.`);
    return { profile };
  }
  const again = `run ${command('connect', address)}. ${PAUSED}`;
  let self;
  try {
    self = await time.ask(address, 'GET', SELF, { key: profile.key });
  } catch {
    if (!time.late) say.fail('connection', name, 'The server stopped answering.', 'run this again.');
    return { profile };
  }
  const { status, code, json } = self;
  if (status === 200 && json.id === profile.keyId && json.origin === address && json.scope === 'publish') {
    const ends = typeof json.expiresAt === 'string' ? Date.parse(json.expiresAt) : NaN;
    const detail = `The saved key works. It can publish and change files${Number.isNaN(ends) ? ' and has no end date' : `, until ${new Date(ends).toISOString().slice(0, 10)}`}.`;
    if (ends - io.now() < SOON) say.note('connection', name, detail, `for a new one, run ${command('disconnect', address)}, then ${command('connect', address)}.`);
    else say.ok('connection', name, detail);
    return { profile, works: true, mode: json.mode, full: json.full };
  }
  if (status === 401 && KEY_IS_DEAD.includes(code)) {
    say.fail('connection', name, code === 'key_ended' ? 'The saved key has ended.' : 'The server does not know the saved key. It was removed or is wrong.', again);
  } else if (status === 401 && code === 'key_missing') {
    say.fail('connection', name, 'The server got no key, so something in front of it removes the Authorization header.',
      'ask the person who runs the server to let the Authorization header through.');
  } else {
    say.fail('connection', name, `The saved connection did not work. ${refusal(self)}`,
      `run ${command('disconnect', address)}, then ${command('connect', address)}. ${PAUSED}`);
  }
  return { profile };
}

// A key from --key or ARTIFACTS_API_KEY. The other commands use it before the saved connection.
// The one in the environment goes to ARTIFACTS_URL and nowhere else: an address a page or a person
// suggests must not collect it, and no line here suggests setting ARTIFACTS_URL to such an address.
async function checkOwnKey({ address, own, strict, savedWorks, server, say, time, io }) {
  const name = 'Your key';
  const { key, from, belongsTo, unreadable } = own;
  const drop = from === '--key' ? 'leave --key out' : 'run `unset ARTIFACTS_API_KEY`';
  const replace = savedWorks ? `${drop}, so the saved connection is used.`
    : `make a key that can add and change files under Connect in the dashboard, then set ${from === '--key' ? '--key' : 'ARTIFACTS_API_KEY'} to it.`;
  // The line about ARTIFACTS_URL says what is wrong with it.
  if (from === 'ARTIFACTS_API_KEY' && unreadable) {
    say.skip('own_key', name, 'ARTIFACTS_API_KEY is set. It was not sent, because of the fault marked FAIL.');
    return {};
  }
  if (from === 'ARTIFACTS_API_KEY' && belongsTo !== address) {
    const unset = 'run `unset ARTIFACTS_API_KEY ARTIFACTS_URL`';
    if (belongsTo) {
      say.fail('own_key', name, `ARTIFACTS_API_KEY goes with ARTIFACTS_URL, which is ${belongsTo}. It was not sent here.`,
        savedWorks ? `${unset}.` : `${unset}, then ${connectFix(address, canConnect(strict, server, io))}`);
    } else {
      say.fail('own_key', name, 'ARTIFACTS_API_KEY is set and ARTIFACTS_URL is not, so it was not sent.',
        savedWorks ? 'run `unset ARTIFACTS_API_KEY`, so the saved connection is used.' : 'set ARTIFACTS_URL to the address of the server that made this key.');
    }
    return {};
  }
  if (!strict || server.elsewhere || !['current', 'old'].includes(server.kind)) {
    say.skip('own_key', name, `${from} is set. It was not sent, because of the fault marked FAIL.`);
    return {};
  }
  let config;
  let probe;
  try {
    config = await time.ask(address, 'GET', '/api/config', { key, most: 8 * 1024 * 1024 });
    // Publishing is what it takes to change a file, also one that does not exist. The name is one no
    // file has, so nothing changes. This route answers the same on older servers.
    probe = await time.ask(address, 'PATCH', `/api/artifacts/doctor-${randomBytes(6).toString('hex')}`, { key, body: {} });
  } catch {
    if (!time.late) say.fail('own_key', name, 'The server stopped answering.', 'run this again.');
    return {};
  }
  if (config.status !== 200 || typeof config.json.baseUrl !== 'string') {
    say.fail('own_key', name, `The key in ${from} did not work. ${refusal(config)}`, replace);
    return {};
  }
  if (probe.status === 403) {
    say.fail('own_key', name, `The key in ${from} can only read, so it cannot publish.`, replace);
    return {};
  }
  const before = 'The other commands use it before a saved connection.';
  if (probe.status !== 404) {
    say.note('own_key', name, `The key in ${from} works. Not checked: whether it may publish. ${refusal(probe)} ${before}`);
  } else say.ok('own_key', name, `The key in ${from} works and can publish. ${before}`);
  return { works: true, config: config.json };
}

// ---- Agent access, uploads and room ----

const BLOCKED = 'ask the person who runs the server to let the address /mcp through whatever stands in front of it.';

// Returns the version the server names, when MCP works.
async function checkMcp({ address, key, say, time }) {
  const [{ Client }, { StreamableHTTPClientTransport }, { guardedFetch }] = await Promise.all([
    import('@modelcontextprotocol/sdk/client/index.js'),
    import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
    import('./mcp-stdio.js'),
  ]);
  let status = null;
  const watch = async (...args) => {
    const res = await fetch(...args);
    status = res.status;
    return res;
  };
  const client = new Client({ name: 'artifacts-doctor', version: '1' });
  try {
    const tools = await time.wait('the address for agents (/mcp) to answer', async (timeout) => {
      await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`), { fetch: guardedFetch({ origin: address, key }, watch) }), { timeout });
      return (await client.listTools(undefined, { timeout })).tools;
    });
    if (!['publish_artifact', 'update_artifact'].every((name) => tools.some((tool) => tool.name === name))) {
      say.fail('mcp', 'Agent access', 'Agents reach the server, but it offers them no way to publish.', 'ask the person who runs the server to update it.');
    } else say.ok('mcp', 'Agent access', `Agents can use it (${tools.length} tools).`);
    return client.getServerVersion()?.version;
  } catch {
    if (time.late) return;
    say.fail('mcp', 'Agent access', status && status !== 200
      ? `Agents cannot reach the server: something in front of it blocks the address /mcp (${Number(status)}).`
      : 'Agents cannot use the server: the address /mcp does not answer as it should.', BLOCKED);
  } finally {
    await Promise.race([client.close().catch(() => {}), new Promise((resolve) => { setTimeout(resolve, 2000).unref(); })]);
  }
}

// Without a key only whether something there asks for one.
async function probeMcp({ address, say, time }) {
  const answer = await time.ask(address, 'POST', '/mcp', { body: {} }).catch(() => null);
  if (time.late) return;
  if (answer?.status === 401) say.skip('mcp', 'Agent access', 'The address for agents answers. Listing its tools needs a working key.');
  else {
    say.fail('mcp', 'Agent access', answer
      ? `Agents cannot reach the server: something in front of it blocks the address /mcp (${Number(answer.status)}).`
      : 'Agents cannot reach the server at the address /mcp.', BLOCKED);
  }
}

const NOT_COUNTED = 'Open. Not checked: how much room is left. See Settings in the dashboard.';
const FULL = {
  files: ['No room for another file: the server is at its file limit.', 'move a file you no longer need to Trash in the dashboard.'],
  storage: ['No room left on the server.', 'delete files from Trash in the dashboard, or keep fewer earlier versions.'],
};

// Whether the next upload would be taken. `full` is what the server tells a connected key.
async function checkUploads({ address, mode, full, config, key, say, time }) {
  const name = 'Uploads';
  if (mode === 'no_uploads' || mode === 'closed') {
    say.fail('uploads', name, mode === 'closed' ? 'The server is closed: it takes no uploads and its links are off.' : 'Uploads are paused on this server.',
      'ask the owner to look at the dashboard, which says why. On your own server, set SERVICE_MODE=active and restart it.');
    return;
  }
  // Only the names of types this command knows are ever printed.
  const listed = config?.limits?.types;
  const types = Array.isArray(listed) ? TYPE_NAMES.filter((type) => listed.includes(type)) : null;
  if (types && !types.some((type) => TEXT_TYPES.includes(type))) {
    say.fail('uploads', name, `The server takes no text files, so agents cannot publish. It takes: ${types.join(', ')}.`,
      'ask the person who runs the server to allow html or md in ALLOWED_TYPES.');
    return;
  }
  const only = types && !['html', 'md'].every((type) => types.includes(type)) ? ` The server takes only: ${types.join(', ')}.` : '';
  const open = (detail) => (only ? say.note('uploads', name, `${detail}${only}`) : say.ok('uploads', name, detail));
  // Only a full key may ask for the numbers.
  const usage = await time.ask(address, 'GET', '/api/usage', { key, most: 1024 * 1024 }).catch(() => null);
  if (time.late) return;
  const room = usage?.status === 200 ? usage.json.limits : undefined;
  if (room === null) return open('Open, with no limit of room.');
  if (room) {
    const files = count(room.limitFiles) && count(room.files) ? `${room.files} of ${room.limitFiles} files` : null;
    const bytes = count(room.limitBytes) && count(room.bytes) ? `${mb(room.bytes)} of ${mb(room.limitBytes)} used` : null;
    if (files && room.files >= room.limitFiles) return say.fail('uploads', name, `${FULL.files[0]} ${files}.`, FULL.files[1]);
    if (bytes && room.bytes >= room.limitBytes) return say.fail('uploads', name, `${FULL.storage[0]} ${bytes}.`, FULL.storage[1]);
    const used = [bytes, files].filter(Boolean).join(', ');
    if (used) return open(`Open. ${used}.`);
  }
  if (Object.hasOwn(FULL, full)) return say.fail('uploads', name, ...FULL[full]);
  if (full === false) return open('Open, and no limit of room is reached.');
  return say.note('uploads', name, `${NOT_COUNTED}${only}`);
}

// Where the server says its links open. Only whether that name exists is asked.
async function checkLinks({ address, config, say, time }) {
  const theirs = claimed(config?.artifactUrl);
  if (!theirs || theirs === address) return;
  const name = 'Links';
  const fix = 'ask the person who runs the server to correct CONTENT_URL or BASE_URL.';
  if (isLocal(theirs) && !isLocal(address)) {
    say.fail('links', name, "The server's links point to its own computer, so they open only there.", fix);
  } else {
    const host = new URL(theirs).hostname;
    const unknown = !isLocal(theirs) && !/^[\d.]+$|^\[/.test(host)
      && await time.wait('the name of the address for files', () => lookup(host).then(() => false, (err) => err.code === 'ENOTFOUND')).catch(() => false);
    if (unknown) say.fail('links', name, "The server's links point to a name that does not exist, so they do not open.", fix);
    else say.ok('links', name, 'Links open at an address of their own. Not checked: whether it answers.');
  }
  say.says('links', name, 'Where links open.', theirs);
}

// ---- The agent entries ----

const nodeVersion = (file, env, timeout) => new Promise((resolve) => {
  execFile(file, ['--version'], { env, timeout }, (err, stdout) => resolve(err ? '' : stdout.trim()));
});

async function isProgram(file) {
  return fs.access(file, constants.X_OK).then(() => true, () => false);
}

// Is this file a copy of this program?
async function isThisProgram(file) {
  if (path.basename(file) !== 'cli.js' || !(await fs.stat(file).then((s) => s.isFile(), () => false))) return false;
  try {
    return JSON.parse(readFileSync(path.join(path.dirname(file), 'package.json'), 'utf8')).name === 'artifacts-host';
  } catch {
    return false;
  }
}

// What an entry that names our connection would do when the agent starts it. Only an entry that is
// exactly what connect writes is started. Returns { fault, fix } or {}.
async function entryFault({ entry, profile, store, started, time, io, agentName, mayStart }) {
  const { command: program, args } = entry;
  const [cli = '', mode, id, dir = profilesDir({ platform: io.platform, env: {}, home: io.home })] = args;
  const node = path.isAbsolute(program ?? '') ? program : await findProgram(String(program), io.env);
  if (!node || !(await isProgram(node))) return { fault: `starts a program that is not there any more: ${program}` };
  if (!(await real(cli))) return { fault: `starts a copy of artifacts that is not there any more: ${cli}` };
  if (!(await isThisProgram(await real(cli)))) return { fault: `does not start a copy of artifacts: ${cli}` };
  if (dir !== store.dir) return { fault: `looks for the saved connection in another folder: ${dir}` };
  if (!/^node(js)?$/.test(path.basename(node)) || args.length > 4 || mode !== 'mcp-stdio' || id !== profile.id) {
    return { fault: 'is not written the way connect writes it, so it was not started' };
  }
  const version = await time.wait(`the Node of the ${agentName} entry`, (timeout) => nodeVersion(node, io.env, timeout)).catch(() => null);
  if (version === null) return {};
  if (!(major(version) >= NODE_NEEDED)) return { fault: `starts ${node}, which is ${major(version) ? `Node ${major(version)}, too old` : 'not a Node that runs'}` };
  if (!mayStart) return { unstarted: true };
  // As the agent starts it: next to no environment, and what the entry adds. Only the certificate
  // setting is taken from the entry, because other settings can make Node run more code.
  const own = entry.env?.NODE_EXTRA_CA_CERTS;
  const env = typeof own === 'string' ? { NODE_EXTRA_CA_CERTS: own } : {};
  const run = (more) => {
    const params = { command: node, args, env: { ...env, ...more } };
    const known = JSON.stringify(params);
    if (!started.has(known)) started.set(known, time.wait(`the ${agentName} entry to start`, (timeout) => checkBridge(params, io, timeout)).catch(() => false));
    return started.get(known);
  };
  if (await run({})) return {};
  if (time.late) return {};
  const ca = io.env.NODE_EXTRA_CA_CERTS;
  if (ca && !own && await run({ NODE_EXTRA_CA_CERTS: ca })) {
    return { fault: 'starts, but does not get your NODE_EXTRA_CA_CERTS, so it cannot trust the server', fix: `give the "${ENTRY}" entry NODE_EXTRA_CA_CERTS in its env settings, or use a certificate from a public authority on the server.` };
  }
  return { fault: 'does not start, or cannot reach the server' };
}

async function checkAgents({ address, profile, saved, store, say, time, io, can, works, mcpWorks, ownWorks }) {
  const ctx = { env: io.env, home: io.home, programs: {} };
  for (const agent of AGENTS) ctx.programs[agent.id] = await findProgram(agent.program, io.env);
  const again = connectFix(address, can);
  const started = new Map();
  for (const agent of AGENTS) {
    const made = profile?.agents[agent.id];
    const present = Boolean(ctx.programs[agent.id]);
    if (!made && !present) continue;
    const check = agent.id;
    const name = agent.name;
    if (agent.unsupported?.(ctx)) {
      say.skip(check, name, 'Uses its own settings place, so its entry was not checked.');
      continue;
    }
    // connect made an entry for a program that is not here any more.
    const gone = () => say.note(check, name, `${agent.program} is not in PATH, so its entry was not checked. If you removed ${name}, nothing is wrong.`,
      `to clear this line, run ${command('disconnect', profile.origin, '--local-only')}, then ${command('connect', profile.origin)}.`);
    // Codex is asked for its entry, so without the program there is nothing to read.
    if (agent.id === 'codex' && !present) {
      gone();
      continue;
    }
    let entry;
    try {
      entry = await time.wait(`${name} to show its settings`, () => agent.read(ctx, made ? made.where : agent.where(ctx)));
    } catch {
      if (time.late) return;
      // Nothing says that this connection has an entry there.
      if (!made) say.note(check, name, `Could not be asked for its settings, so it was not checked.`);
      else say.fail(check, name, 'Its settings could not be read.', `update ${name} or correct its settings file, then run ${command('doctor', address)}.`);
      continue;
    }
    const id = entry?.args?.[1] === 'mcp-stdio' ? entry.args[2] : undefined;
    const free = `${agent.removeHint ? `run \`${agent.removeHint}\`` : `remove the "${ENTRY}" entry from its settings`}, then ${again}`;
    const owner = saved.find((p) => p.id === id);
    if (!entry) {
      if (made && !present) gone();
      else if (made) say.fail(check, name, `The "${ENTRY}" entry that connect added is gone.`, again);
      // With a key of their own and no connect, the person adds the entry by hand, so there is nothing to run.
      else if (profile || ownWorks) say.note(check, name, `Is on this computer and has no "${ENTRY}" entry.`, can ? again : undefined);
      continue;
    }
    if (!profile || id !== profile.id) {
      if (id && !owner) say.fail(check, name, `Its "${ENTRY}" entry names a saved connection that no longer exists.`, free);
      else if (made) {
        if (owner) {
          say.fail(check, name, `Its "${ENTRY}" entry belongs to ${owner.origin} now.`,
            `if ${address} is the server you want, run ${command('disconnect', owner.origin)}, which ends that connection for all your agents, then ${again}`);
        } else say.fail(check, name, `The "${ENTRY}" entry was changed and does not start this connection any more.`, free);
      } else if (owner) say.note(check, name, `Its "${ENTRY}" entry belongs to ${owner.origin}.`);
      else say.note(check, name, `Has a "${ENTRY}" entry that connect did not make. It was not checked.`);
      continue;
    }
    const { fault, fix, unstarted } = await entryFault({ entry, profile, store, started, time, io, agentName: name, mayStart: works && mcpWorks && !entry.off });
    if (time.late) return;
    if (fault) say.fail(check, name, `The "${ENTRY}" entry ${fault}.`, fix ?? again);
    else if (entry.off) say.note(check, name, `Set up, but turned off in ${name}.`, `turn "${ENTRY}" on in ${name}.`);
    else if (unstarted) say.skip(check, name, works ? 'Set up. Not started, because agents cannot use the server yet. See Agent access.' : 'Set up. Not started, because the saved connection does not work here yet.');
    else say.ok(check, name, 'Set up for this server. A session that was open before needs a restart.');
  }
  const byHand = [];
  for (const agent of MANUAL) if (await agent.found(ctx)) byHand.push(agent.name);
  if (byHand.length) say.skip('by_hand', 'By hand', `Entries in ${byHand.join(' and ')} are added by hand and are not checked.`);
}

// ---- The command itself ----

// A package manager may put a small script in PATH in place of a link.
async function startsThis(file, mine) {
  if (await real(file) === mine) return true;
  const handle = await fs.open(file).catch(() => null);
  if (!handle) return false;
  try {
    if (!(await handle.stat()).isFile()) return false;
    const head = Buffer.alloc(4096);
    const { bytesRead } = await handle.read(head, 0, head.length, 0);
    const text = head.toString('utf8', 0, bytesRead);
    if (!text.startsWith('#!')) return false;
    for (const [, quoted] of text.matchAll(/["']([^"'\n]*cli\.js)["']/g)) {
      if (await real(quoted.replace(/^\$\{?basedir\}?/, path.dirname(file))) === mine) return true;
    }
    return false;
  } finally {
    await handle.close();
  }
}

async function checkPath({ say, io }) {
  if (io.platform === 'win32') return;
  const found = [];
  for (const dir of (io.env.PATH || '').split(path.delimiter)) {
    const file = path.join(dir, 'artifacts');
    if (!path.isAbsolute(dir) || found.includes(file) || !(await isProgram(file)) || !(await fs.stat(file)).isFile()) continue;
    found.push(file);
  }
  const name = 'Command';
  if (!found.length) return say.note('path', name, 'No artifacts command is in PATH.', 'run `npm i -g github:anvilnine/artifacts`.');
  const mine = await real(io.cli);
  const others = [];
  for (const file of found) if (!(await startsThis(file, mine))) others.push(file);
  if (others[0] === found[0]) {
    return say.fail('path', name, `Typing artifacts starts ${found[0]}, which is not this command (${io.cli}).`,
      `remove or rename ${found[0]}, or put the folder of this command before ${path.dirname(found[0])} in PATH.`);
  }
  if (others.length) return say.note('path', name, `Another program named artifacts is later in PATH: ${others.join(', ')}.`);
  return say.ok('path', name, 'The artifacts in PATH is this command.');
}

// ---- All of it ----

// The address to check, and whether a key may be sent to it.
function chooseAddress(given, saved, say) {
  const name = 'Address';
  if (!given) {
    const origins = [...new Set(saved.map((profile) => profile.origin))];
    if (origins.length === 1) given = origins[0];
    else {
      say.fail('address', name, origins.length ? `This computer is connected to ${origins.join(' and ')}.` : 'No address was given and this computer is not connected.',
        'run `artifacts doctor` followed by the address of your server.');
      return {};
    }
  }
  try {
    const address = typedAddress(given);
    say.ok('address', name, address);
    return { address, strict: true };
  } catch (err) {
    // A plain http address elsewhere can still be looked at, without a key.
    const url = URL.canParse(given) ? new URL(given) : null;
    if (err.message.startsWith('Plain http') && url) {
      say.fail('address', name, `${url.origin} is plain http, so no key is sent to it.`,
        'use the https address of your server. If it has none, set one up first.');
      return { address: url.origin, strict: false };
    }
    say.fail('address', name, err.message.split(' Use only')[0], 'use only the address of your server, like https://desk.example.org');
    return {};
  }
}

// --url and ARTIFACTS_URL as the other commands read them: they add their own paths to the text.
function checkSetting(name, value, say) {
  if (!value) return null;
  const url = URL.canParse(value) ? new URL(value) : null;
  if (!['http:', 'https:'].includes(url?.protocol)) {
    say.fail('setting', 'Setting', `${name} must start with https://, or http:// for this computer.`, `correct ${name}.`);
    return null;
  }
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    say.fail('setting', 'Setting', `${name} holds more than the address of a server, and the other commands add their own paths to it.`,
      `set ${name} to scheme, host and port only, such as ${word(url.origin)}`);
  }
  return url.origin;
}

async function examine(args, opts, io, say, saved, store, storeFault, time) {
  if (major(io.nodeVersion) < NODE_NEEDED) {
    say.fail('node', 'Node', `Node ${io.nodeVersion} is too old.`, `install Node ${NODE_NEEDED} or newer, then run this again.`);
  } else say.ok('node', 'Node', io.nodeVersion);

  const own = opts.key ? { key: opts.key, from: '--key' }
    : io.env.ARTIFACTS_API_KEY ? { key: io.env.ARTIFACTS_API_KEY, from: 'ARTIFACTS_API_KEY' } : null;
  const envUrl = (io.env.ARTIFACTS_URL || '').replace(/\/$/, '');
  const fromFlag = checkSetting('--url', opts.url?.replace(/\/$/, ''), say);
  const fromEnv = checkSetting('ARTIFACTS_URL', envUrl, say);
  if (own) Object.assign(own, { belongsTo: fromEnv, unreadable: Boolean(envUrl) && !fromEnv });

  const { address, strict } = chooseAddress(args[0] ?? (opts.url ? fromFlag ?? opts.url : fromEnv ?? envUrl), saved, say);
  if (storeFault) say.fail('connection', 'Connection', storeFault, 'do what this line says, then run this again.');
  if (!address) {
    await checkPath({ say, io });
    return null;
  }

  const server = await checkServer(address, strict, say, time);
  const connection = strict && !storeFault ? await checkSaved({ address, saved, server, say, time, io }) : {};
  const mine = own ? await checkOwnKey({ address, own, strict, savedWorks: connection.works, server, say, time, io }) : {};

  if (server.kind === 'old') {
    const detail = 'Answers, but is an older version with no artifacts connect.';
    if (mine.works) say.note('server', 'Server', detail, `update the server: ${DEPLOY}`);
    else say.fail('server', 'Server', detail, `update the server (${DEPLOY}), or make a key under Connect in the dashboard and use it as ARTIFACTS_API_KEY with ARTIFACTS_URL.`);
    // Such a server says its address only to a key.
    if (mine.config) {
      const theirs = claimed(mine.config.baseUrl);
      if (theirs === address) say.ok('base_url', 'Own address', 'The server knows this address.');
      else wrongAddress(address, theirs, say);
    }
  }

  const usable = server.kind === 'current' || server.kind === 'old';
  const can = canConnect(strict, server, io);
  const hasSaved = saved.some((profile) => profile.origin === address);
  if (usable && !own && !hasSaved && !storeFault && !server.elsewhere) {
    const elsewhere = [...new Set(saved.map((profile) => profile.origin))];
    // connect leaves an entry of another connection alone, so that one has to go first.
    const holding = [...new Set(saved.filter((profile) => Object.keys(profile.agents).length).map((profile) => profile.origin))];
    if (elsewhere.length) {
      const first = holding.map((origin) => `run ${command('disconnect', origin)}, then `).join('');
      say.fail('connection', 'Connection', `The saved connection is for ${elsewhere.join(' and ')}, not for this address.`,
        `if this is the server you want, ${first}${connectFix(address, can)} ${PAUSED}`);
    } else say.fail('connection', 'Connection', 'No saved connection and no key for this address.', `${connectFix(address, can)}${can ? ` ${PAUSED}` : ''}`);
  }

  const key = connection.works ? connection.profile.key : mine.works ? own.key : null;
  if (usable && !server.elsewhere && strict) {
    if (key) {
      const version = await checkMcp({ address, key, say, time });
      const line = say.checks.find((c) => c.check === 'mcp' && c.status === 'ok');
      if (line && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version ?? '')) line.detail = `${line.detail} The server runs version ${version}; this command is ${io.version}.`;
      // What the server says about its settings: the dashboard asks the same.
      const config = mine.config ?? (await time.ask(address, 'GET', '/api/config', { key, most: 8 * 1024 * 1024 }).catch(() => null))?.json;
      await checkUploads({ address, key, mode: connection.works ? connection.mode : config?.limits?.mode, full: connection.full, config, say, time });
      await checkLinks({ address, config, say, time });
    } else {
      await probeMcp({ address, say, time });
      say.skip('uploads', 'Uploads', 'Not checked without a working key.');
    }
  } else {
    say.skip('mcp', 'Agent access', 'Not checked, because of the fault marked FAIL.');
  }

  if (io.platform !== 'win32' && !storeFault) {
    await checkAgents({ address, profile: connection.profile, saved, store, say, time, io, can, works: connection.works, mcpWorks: say.checks.some((c) => c.check === 'mcp' && c.status === 'ok'), ownWorks: mine.works });
  }
  await checkPath({ say, io });
  return address;
}

const realIo = () => ({
  env: process.env,
  platform: process.platform,
  home: os.homedir(),
  cli: fileURLToPath(new URL('../cli.js', import.meta.url)),
  nodeVersion: process.versions.node,
  out: (text) => console.log(text),
  err: (text) => console.error(text),
  now: Date.now,
  noticeMs: 3000,
  limitMs: LIMIT_MS,
});

// Returns the exit status: 0 when all is well, 1 when something needs doing.
export async function runDoctor(args, opts, overrides = {}) {
  const io = { ...realIo(), ...overrides };
  // This switch turns certificate checks off for the whole process.
  delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
  const extra = Object.keys(opts).find((name) => !['json', 'url', 'key'].includes(name));
  if (extra || args.length > 1) {
    io.err(`artifacts: ${extra ? `doctor does not take --${safeLine(extra)}` : 'usage: artifacts doctor [address of your server]'}`);
    return 1;
  }
  const store = io.platform === 'win32' ? null : openProfiles(profilesDir(io));
  let saved = [];
  let storeFault = null;
  try {
    saved = store ? await store.list() : [];
  } catch (err) {
    storeFault = err instanceof PlainError ? err.message : `The saved connections could not be read (${err.code ?? err.name}).`;
  }
  const keys = [opts.key, io.env.ARTIFACTS_API_KEY, ...saved.map((profile) => profile.key)].filter(Boolean);
  const say = report(keys);
  io.version ??= JSON.parse(await fs.readFile(new URL('../package.json', import.meta.url), 'utf8')).version;

  const time = deadline(io);
  let address = null;
  try {
    address = await examine(args, opts, io, say, saved, store, storeFault, time);
  } catch (err) {
    // A system error can name a path, never a key.
    if (!time.late) say.fail('doctor', 'Doctor', `Something went wrong on this computer (${err.code ?? err.name}).`, 'run this again, and report it if it stays.');
  }
  if (time.late) {
    say.fail('time', 'Time', `Stopped after ${Math.round(io.limitMs / 1000)} seconds while waiting for ${time.late}. The checks after that were not made.`,
      'run this again. A sleeping server can need a minute to wake.');
  }
  say.checks.sort((a, b) => ORDER.indexOf(a.check) - ORDER.indexOf(b.check));
  const faults = say.checks.filter((check) => check.status === 'fail').length;
  if (opts.json) {
    const shown = say.checks.map((check) => Object.fromEntries(Object.entries(check).map(([field, value]) => [field, clean(value, keys)])));
    io.out(JSON.stringify({ ok: !faults, address, checks: shown }));
  } else {
    for (const check of say.checks) io.out(line(check, keys));
    // A note can be something not checked, so then "all is well" would claim too much.
    const good = say.checks.some((check) => check.status === 'note') ? 'Nothing wrong found. Read the lines marked note.' : 'Every check passed. Publish a small file to be sure.';
    io.out(faults ? `${faults} ${faults === 1 ? 'thing needs' : 'things need'} doing.` : good);
  }
  return faults ? 1 : 0;
}
