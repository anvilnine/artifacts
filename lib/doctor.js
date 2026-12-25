// `artifacts doctor [address]`: checks from this computer why publishing does not work, and says what
// to do. It only reads. It never prints a key, sends one only to the address it belongs to, and
// follows the same address and certificate rules as `artifacts connect`.
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { AGENTS, ENTRY, findProgram, MANUAL } from './agent-setup.js';
import { call, Unreachable } from './connect-cli.js';
import { KEY_IS_DEAD, openProfiles, parseAddress, PlainError, profilesDir } from './profiles.js';
import { safeLine } from './safe-text.js';

const SELF = '/api/auth/connect/self';
const NODE_NEEDED = 22;
// A hosted copy may be asleep and needs time to start.
const WAKE_MS = 75_000;
const SOON = 7 * 86_400_000;
const LOCAL = ['localhost', '127.0.0.1', '[::1]'];
const DEPLOY = 'https://github.com/anvilnine/artifacts/blob/main/docs/deploy.md';

const isLocal = (address) => URL.canParse(address) && LOCAL.includes(new URL(address).hostname);
const major = (version) => Number(/^v?(\d+)\./.exec(version)?.[1]);
const mb = (bytes) => `${Number((bytes / (1024 * 1024)).toFixed(1))} MB`;
const real = (file) => fs.realpath(file).catch(() => null);

// ---- What gets printed ----

function report(keys) {
  const checks = [];
  return {
    checks,
    // Text that came from a server. One that repeats a key is not shown at all.
    theirs: (text) => (keys.some((key) => String(text).includes(key)) ? '[hidden]' : safeLine(String(text).slice(0, 200))),
    ok: (check, name, detail) => checks.push({ check, name, status: 'ok', detail }),
    note: (check, name, detail, fix) => checks.push({ check, name, status: 'note', detail, ...(fix && { fix }) }),
    skip: (check, name, detail) => checks.push({ check, name, status: 'skip', detail }),
    fail: (check, name, detail, fix) => checks.push({ check, name, status: 'fail', detail, fix }),
  };
}

const LABELS = { ok: 'ok  ', note: 'note', skip: '--  ', fail: 'FAIL' };
// The order the lines are printed in.
const ORDER = ['node', 'address', 'certificate', 'server', 'base_url', 'connection', 'own_key', 'mcp', 'uploads', 'claude-code', 'codex', 'opencode', 'by_hand', 'path', 'doctor'];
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
  if (/^ERR_SSL|EPROTO/.test(code)) return ['certificate', 'Certificate', 'This address does not speak https.', 'put a proxy with a certificate in front of the server, or use the right port.'];
  if (['ENOTFOUND', 'EAI_AGAIN'].includes(code)) return ['server', 'Server', `No computer is found for the name ${host}.`, 'check the spelling of the address, then the DNS record of that name.'];
  if (code === 'ECONNREFUSED') return ['server', 'Server', `Nothing listens at ${address}.`, 'start the server, or correct the port in the address.'];
  if (/TIMEOUT|Timeout/i.test(code)) return ['server', 'Server', 'No answer came in time.', 'check that the server runs and that no firewall is between you and it, then run this again.'];
  return ['server', 'Server', `The server could not be reached${/^\w{1,40}$/.test(code) ? ` (${code})` : ''}.`, 'check the address and your network, then run this again.'];
}

// The first request: is it there, is it ours, and is this the address it believes it has?
// Returns { kind }, one of: current, old, down, other.
async function checkServer(address, strict, say, io) {
  const waking = setTimeout(() => io.err('Waiting for the server to answer. A sleeping one can take a minute.'), io.wakeNoticeMs);
  const secure = address.startsWith('https:');
  const certificate = () => (secure ? say.ok('certificate', 'Certificate', 'Trusted.') : say.skip('certificate', 'Certificate', 'Not used with http.'));
  try {
    const self = await call(address, 'GET', SELF, { timeout: WAKE_MS });
    certificate();
    if (self.code === 'key_missing') {
      say.ok('server', 'Server', 'Answers, and has artifacts connect.');
      say.ok('base_url', 'BASE_URL', isLocal(address) ? 'Matches this address. Links open only on this computer.' : 'Matches this address.');
      return { kind: 'current' };
    }
    if (self.code === 'wrong_address') {
      say.ok('server', 'Server', 'Answers, and has artifacts connect.');
      wrongAddress(address, /^This server answers at (https?:\/\/\S+?)\. If /.exec(self.json.error ?? '')?.[1], say);
      return { kind: 'current', elsewhere: true };
    }
    if (self.code === 'https_required') {
      say.ok('server', 'Server', 'Answers, and has artifacts connect.');
      say.fail('base_url', 'BASE_URL', 'BASE_URL on the server starts with http://, and connecting needs https.',
        strict ? `set BASE_URL=${address} on the server and restart it.` : 'give the server an https address, set BASE_URL to it and restart it.');
      return { kind: 'current', elsewhere: true };
    }
    const list = await call(address, 'GET', '/api/artifacts', { timeout: WAKE_MS });
    if (list.status === 401 && list.json.error === 'unauthorized') return { kind: 'old' };
    if (self.status === 404) {
      say.fail('server', 'Server', 'No Dropkiln dashboard answers at this address (404).',
        'use the address of your dashboard. The address inside a shared link can be another one.');
    } else if (self.status >= 500) {
      say.fail('server', 'Server', `The server or the proxy in front of it answers with an error (${self.status}).`,
        'look at the log of the server. A sleeping server may need another minute.');
    } else {
      say.fail('server', 'Server', `Something in front of the server answers instead of it (${self.status}), often a sign-in page.`,
        'let the paths /api, /mcp and /a through that sign-in or filter.');
    }
    return { kind: 'other' };
  } catch (err) {
    if (err instanceof Unreachable) {
      const [check, name, detail, fix] = unreachable(err, address);
      if (check === 'server') say.skip('certificate', 'Certificate', 'Not checked.');
      say.fail(check, name, detail, fix);
      return { kind: 'down' };
    }
    if (!(err instanceof PlainError)) throw err;
    certificate();
    // A server that moved sends the same path on to its new address. A sign-in page does not.
    let to = null;
    let moved = null;
    try {
      to = new URL(err.location, address);
      if (to.pathname === SELF) moved = parseAddress(to.origin);
    } catch { /* no address to name */ }
    if (moved && moved !== address) {
      say.fail('server', 'Server', `This address sends visitors on to ${say.theirs(moved)}.`, `run \`artifacts doctor ${say.theirs(moved)}\`.`);
    } else {
      say.fail('server', 'Server', `This address sends visitors to ${to && to.origin !== address ? say.theirs(to.origin) : 'another page'}, often a sign-in page.`,
        'let the paths /api, /mcp and /a through that sign-in, or use the exact address of your dashboard.');
    }
    return { kind: 'other' };
  } finally {
    clearTimeout(waking);
  }
}

// The server, or the proxy in front of it, has another idea of its address. `theirs` is its BASE_URL.
function wrongAddress(address, theirs, say) {
  let base = null;
  try { base = new URL(theirs); } catch { /* not said */ }
  if (!base) {
    say.fail('base_url', 'BASE_URL', 'The server does not see itself at this address.', `set BASE_URL=${address} on the server and restart it.`);
  } else if (base.origin === address) {
    say.fail('base_url', 'BASE_URL', 'BASE_URL is this address, but the server receives another Host header, so a proxy in front changes it.',
      'let the proxy pass the Host header on unchanged. In nginx: proxy_set_header Host $http_host;');
  } else if (isLocal(base.origin) && !isLocal(address)) {
    say.fail('base_url', 'BASE_URL', `BASE_URL is ${say.theirs(base.origin)}, so the links it gives out open only on the server's own computer.`,
      `set BASE_URL=${address} on the server and restart it.`);
  } else {
    say.fail('base_url', 'BASE_URL', `BASE_URL is ${say.theirs(base.origin)}, not ${address}.`,
      `run \`artifacts doctor ${say.theirs(base.origin)}\`. If that address is wrong, set BASE_URL=${address} on the server and restart it.`);
  }
}

// ---- The key and the saved connection ----

const connectFix = (address, strict, platform) => (strict && platform !== 'win32'
  ? `run \`artifacts connect ${address}\`.`
  : `make a key under Connect in the dashboard, then set ARTIFACTS_URL to ${address} and ARTIFACTS_API_KEY to the key.`);

// Returns { profile, mode } when the saved key works, and says so either way.
async function checkSaved({ address, saved, server, say, io }) {
  const here = saved.filter((profile) => profile.origin === address);
  const profile = here.find((p) => p.state === 'active' && p.key);
  const name = 'Connection';
  if (!profile) {
    if (here.length) {
      say.fail('connection', name, 'An earlier disconnect from this address is not finished, so its key is not used.',
        `run \`artifacts disconnect ${address}\`, then \`artifacts connect ${address}\`.`);
    }
    return {};
  }
  if (server.kind !== 'current' || server.elsewhere) {
    say.skip('connection', name, 'A key is saved for this address. It was not sent, because of the fault above.');
    return { profile };
  }
  const again = `run \`artifacts connect ${address}\`.`;
  let self;
  try {
    self = await call(address, 'GET', SELF, { key: profile.key, timeout: WAKE_MS });
  } catch {
    say.fail('connection', name, 'The server stopped answering.', 'run this again.');
    return { profile };
  }
  const { status, code, json } = self;
  if (status === 200 && json.id === profile.keyId && json.origin === address && json.scope === 'publish') {
    const ends = typeof json.expiresAt === 'string' ? Date.parse(json.expiresAt) : NaN;
    const detail = `The saved key works. It can publish and change files${Number.isNaN(ends) ? ' and has no end date' : `, until ${new Date(ends).toISOString().slice(0, 10)}`}.`;
    if (ends - io.now() < SOON) say.note('connection', name, detail, `for a new one, run \`artifacts disconnect ${address}\`, then \`artifacts connect ${address}\`.`);
    else say.ok('connection', name, detail);
    return { profile, works: true, mode: json.mode };
  }
  if (status === 401 && KEY_IS_DEAD.includes(code)) {
    say.fail('connection', name, code === 'key_ended' ? 'The saved key has ended.' : 'The server does not know the saved key. It was removed or is wrong.', again);
  } else if (status === 401 && code === 'key_missing') {
    say.fail('connection', name, 'The server got no key, so something in front of it removes the Authorization header.',
      'let the proxy pass the Authorization header on.');
  } else {
    say.fail('connection', name, `The server did not accept the saved connection (${status}).`,
      `run \`artifacts disconnect ${address}\`, then \`artifacts connect ${address}\`.`);
  }
  return { profile };
}

// A key from --key or ARTIFACTS_API_KEY. The other commands use it before the saved connection.
// The one in the environment goes to ARTIFACTS_URL and nowhere else: an address a page or a person
// suggests must not collect it.
async function checkOwnKey({ address, own, strict, savedWorks, server, say, io }) {
  const name = 'Your key';
  const { key, from, belongsTo } = own;
  const drop = from === '--key' ? 'leave --key out' : 'run `unset ARTIFACTS_API_KEY`';
  const replace = savedWorks ? `${drop}, so the saved connection is used.`
    : `make a key that can add and change files under Connect in the dashboard, then set ${from === '--key' ? '--key' : 'ARTIFACTS_API_KEY'} to it.`;
  if (from === 'ARTIFACTS_API_KEY' && belongsTo !== address) {
    if (belongsTo) {
      say.fail('own_key', name, `ARTIFACTS_API_KEY goes with ARTIFACTS_URL, which is ${say.theirs(belongsTo)}. It was not sent here.`,
        savedWorks ? 'run `unset ARTIFACTS_API_KEY ARTIFACTS_URL`.' : `run \`unset ARTIFACTS_API_KEY ARTIFACTS_URL\`, then ${connectFix(address, strict, io.platform)}`);
    } else {
      say.fail('own_key', name, 'ARTIFACTS_API_KEY is set and ARTIFACTS_URL is not, so it was not sent.',
        savedWorks ? 'run `unset ARTIFACTS_API_KEY`, so the saved connection is used.' : `if the key is for this server, run \`export ARTIFACTS_URL=${address}\`.`);
    }
    return {};
  }
  if (!strict || server.elsewhere || !['current', 'old'].includes(server.kind)) {
    say.skip('own_key', name, `${from} is set. It was not sent, because of the fault above.`);
    return {};
  }
  const config = await call(address, 'GET', '/api/config', { key, most: 8 * 1024 * 1024 }).catch(() => null);
  if (!config) {
    say.fail('own_key', name, 'The server stopped answering.', 'run this again.');
    return {};
  }
  if (config.status !== 200 || typeof config.json.baseUrl !== 'string') {
    const why = config.code === 'key_ended' ? 'has ended' : config.status === 401 ? 'is wrong: the server does not know it' : `was refused (${config.status})`;
    say.fail('own_key', name, `The key in ${from} ${why}.`, replace);
    return {};
  }
  // Publishing is the lowest scope that may read review notes. The name is one no file has.
  const probe = await call(address, 'GET', `/api/artifacts/doctor-${randomBytes(6).toString('hex')}/feedback`, { key }).catch(() => ({}));
  if (probe.status === 403) {
    say.fail('own_key', name, `The key in ${from} can only read, so it cannot publish.`, replace);
    return {};
  }
  say.ok('own_key', name, `The key in ${from} works and can publish. The other commands use it before a saved connection.`);
  return { works: true, config: config.json };
}

// ---- MCP, uploads and room ----

async function checkMcp({ address, key, say }) {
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
  const through = 'let POST /mcp through the proxy, filter or sign-in in front of the server.';
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${address}/mcp`), { fetch: guardedFetch({ origin: address, key }, watch) }), { timeout: 30_000 });
    const { tools } = await client.listTools(undefined, { timeout: 30_000 });
    if (!['publish_artifact', 'update_artifact'].every((name) => tools.some((tool) => tool.name === name))) {
      say.fail('mcp', 'MCP', 'MCP answers, but has no publishing tools.', 'update the server.');
    } else say.ok('mcp', 'MCP', `Answers and lists ${tools.length} tools.`);
    return client.getServerVersion()?.version;
  } catch {
    say.fail('mcp', 'MCP', status && status !== 200 ? `POST /mcp answers with ${status}.` : 'POST /mcp does not answer the way MCP does.', through);
  } finally {
    await client.close().catch(() => {});
  }
}

// Without a key only whether something there asks for one.
async function probeMcp({ address, say }) {
  const answer = await call(address, 'POST', '/mcp', { body: {} }).catch(() => null);
  if (answer?.status === 401) say.skip('mcp', 'MCP', 'Answers. Listing its tools needs a working key.');
  else {
    say.fail('mcp', 'MCP', answer ? `POST /mcp answers with ${answer.status}.` : 'POST /mcp does not answer.',
      'let POST /mcp through the proxy, filter or sign-in in front of the server.');
  }
}

async function checkUploads({ address, mode, key, say }) {
  const paused = mode === 'no_uploads' || mode === 'closed';
  if (paused) {
    say.fail('uploads', 'Uploads', mode === 'closed' ? 'The server is closed: it takes no uploads and its links are off.' : 'Uploads are paused on this server.',
      'ask the owner to look at the dashboard, which says why. On your own server, set SERVICE_MODE=active and restart it.');
    return;
  }
  if (!mode) return say.skip('uploads', 'Uploads', 'This server does not say whether uploads are open.');
  // Only a full key may ask how much room is left.
  const usage = await call(address, 'GET', '/api/usage', { key, most: 1024 * 1024 }).catch(() => null);
  if (usage?.status !== 200) return say.ok('uploads', 'Uploads', 'Open. This key may not ask how much room is left: see Settings in the dashboard.');
  const room = usage.json.limits;
  if (!room) return say.ok('uploads', 'Uploads', 'Open, with no limit on room.');
  const used = [
    room.limitBytes && `${mb(room.bytes)} of ${mb(room.limitBytes)} used`,
    room.limitFiles && `${room.files} of ${room.limitFiles} files`,
  ].filter(Boolean).join(', ');
  if (room.limitFiles && room.files >= room.limitFiles) {
    return say.fail('uploads', 'Uploads', `No room for another file: ${used}.`, 'move a file you no longer need to Trash in the dashboard.');
  }
  if (room.limitBytes && room.bytes >= room.limitBytes) {
    return say.fail('uploads', 'Uploads', `No room left: ${used}.`, 'delete files from Trash in the dashboard, or keep fewer earlier versions.');
  }
  return say.ok('uploads', 'Uploads', `Open. ${used}.`);
}

// ---- The agent entries ----

const nodeVersion = (file, env) => new Promise((resolve) => {
  execFile(file, ['--version'], { env, timeout: 10_000 }, (err, stdout) => resolve(err ? '' : stdout.trim()));
});

async function isProgram(file) {
  return fs.access(file, constants.X_OK).then(() => true, () => false);
}

// What an entry that is ours would do when the agent starts it. Null when nothing is wrong.
async function entryFault({ entry, store, say, io }) {
  const { command, args } = entry;
  const [cli, , , dir = profilesDir({ platform: io.platform, env: {}, home: io.home })] = args;
  const node = path.isAbsolute(command ?? '') ? command : await findProgram(String(command), io.env);
  if (!node || !(await isProgram(node))) return `starts a program that is not there any more: ${command}`;
  if (!(await real(cli))) return `starts a copy of artifacts that is not there any more: ${cli}`;
  if (dir !== store.dir) return `looks for the saved connection in another folder: ${dir}`;
  if (/^node(js)?$/.test(path.basename(node))) {
    const version = await nodeVersion(node, io.env);
    if (major(version) < NODE_NEEDED) return `starts ${say.theirs(node)}, which is ${version ? `Node ${say.theirs(version)}, too old` : 'not a Node that runs'}`;
  }
  return null;
}

async function checkAgents({ address, profile, saved, store, say, io, strict }) {
  const ctx = { env: io.env, home: io.home, programs: {} };
  for (const agent of AGENTS) ctx.programs[agent.id] = await findProgram(agent.program, io.env);
  const again = connectFix(address, strict, io.platform);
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
    // Codex is asked for its entry, so without the program there is nothing to read.
    if (agent.id === 'codex' && !present) {
      say.fail(check, name, 'The codex command is not in PATH, so its entry was not checked.', 'put codex in PATH, then run this again.');
      continue;
    }
    let entry;
    try {
      entry = await agent.read(ctx, made ? made.where : agent.where(ctx));
    } catch {
      say.fail(check, name, 'Its settings could not be read.', `correct its settings file, then run \`artifacts doctor ${address}\`.`);
      continue;
    }
    const id = entry?.args?.[1] === 'mcp-stdio' ? entry.args[2] : undefined;
    const free = `${agent.removeHint ? `run \`${agent.removeHint}\`` : `remove the "${ENTRY}" entry from its settings`}, then ${again}`;
    const owner = saved.find((p) => p.id === id);
    if (!entry) {
      if (made) say.fail(check, name, `The "${ENTRY}" entry that connect added is gone.`, again);
      else if (profile) say.note(check, name, `Is on this computer and has no "${ENTRY}" entry.`, again);
      continue;
    }
    if (!profile || id !== profile.id) {
      if (id && !owner) say.fail(check, name, `Its "${ENTRY}" entry names a saved connection that no longer exists.`, free);
      else if (made) {
        say.fail(check, name, `The "${ENTRY}" entry was changed and does not start this connection any more.`,
          owner ? `run \`artifacts disconnect ${owner.origin}\`, then ${again}` : free);
      } else if (owner) say.note(check, name, `Its "${ENTRY}" entry belongs to ${say.theirs(owner.origin)}.`);
      else say.note(check, name, `Has a "${ENTRY}" entry that connect did not make. It was not checked.`);
      continue;
    }
    const fault = await entryFault({ entry, store, say, io });
    if (fault) say.fail(check, name, `The "${ENTRY}" entry ${fault}.`, again);
    else if (entry.off) say.note(check, name, `The entry is fine, but turned off in ${name}.`, `turn "${ENTRY}" on in ${name}.`);
    else say.ok(check, name, 'The entry starts this connection. Restart a session that was open before it was added.');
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
    const address = parseAddress(given);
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

async function examine(args, opts, io, say, saved, store, storeFault) {
  if (major(io.nodeVersion) < NODE_NEEDED) {
    say.fail('node', 'Node', `Node ${io.nodeVersion} is too old.`, `install Node ${NODE_NEEDED} or newer, then run this again.`);
  } else say.ok('node', 'Node', io.nodeVersion);

  const own = opts.key ? { key: opts.key, from: '--key' }
    : io.env.ARTIFACTS_API_KEY ? { key: io.env.ARTIFACTS_API_KEY, from: 'ARTIFACTS_API_KEY' } : null;
  const envUrl = (io.env.ARTIFACTS_URL || '').replace(/\/+$/, '');
  if (own && URL.canParse(envUrl)) own.belongsTo = new URL(envUrl).origin;

  const { address, strict } = chooseAddress(args[0] ?? (opts.url || envUrl), saved, say);
  if (storeFault) say.fail('connection', 'Connection', storeFault, 'do what this line says, then run this again.');
  if (!address) {
    await checkPath({ say, io });
    return null;
  }

  const server = await checkServer(address, strict, say, io);
  const connection = strict && !storeFault ? await checkSaved({ address, saved, server, say, io }) : {};
  const mine = own ? await checkOwnKey({ address, own, strict, savedWorks: connection.works, server, say, io }) : {};

  if (server.kind === 'old') {
    const detail = 'Answers, but is an older version with no artifacts connect.';
    if (mine.works) say.note('server', 'Server', detail, `update the server: ${DEPLOY}`);
    else say.fail('server', 'Server', detail, `update the server (${DEPLOY}), or make a key under Connect in the dashboard and use it as ARTIFACTS_API_KEY with ARTIFACTS_URL.`);
    // Such a server says its address only to a key.
    if (mine.config) {
      const base = mine.config.baseUrl;
      if (URL.canParse(base) && new URL(base).origin === address) say.ok('base_url', 'BASE_URL', 'Matches this address.');
      else wrongAddress(address, base, say);
    }
  }

  const usable = server.kind === 'current' || server.kind === 'old';
  const hasSaved = saved.some((profile) => profile.origin === address);
  if (usable && !own && !hasSaved && !storeFault && !server.elsewhere) {
    const elsewhere = [...new Set(saved.map((profile) => profile.origin))];
    // connect leaves an entry of another connection alone, so that one has to go first.
    const holding = [...new Set(saved.filter((profile) => Object.keys(profile.agents).length).map((profile) => profile.origin))];
    if (elsewhere.length) {
      const first = holding.map((origin) => `run \`artifacts disconnect ${origin}\`, then `).join('');
      say.fail('connection', 'Connection', `The saved connection is for ${elsewhere.join(' and ')}, not for this address.`,
        `if this is the server you want, ${first}${connectFix(address, strict, io.platform)}`);
    } else say.fail('connection', 'Connection', 'No saved connection and no key for this address.', connectFix(address, strict, io.platform));
  }

  const key = connection.works ? connection.profile.key : mine.works ? own.key : null;
  if (usable && !server.elsewhere && strict) {
    if (key) {
      const version = await checkMcp({ address, key, say });
      const known = /^\d+\.\d+\.\d+[\w.+-]{0,20}$/.test(version ?? '') ? say.theirs(version) : null;
      const line = say.checks.find((c) => c.check === 'server');
      if (known && line) line.detail = `${line.detail} It runs version ${known}; this command is ${io.version}.`;
      await checkUploads({ address, key, mode: connection.works ? connection.mode : mine.config.limits?.mode, say });
    } else {
      await probeMcp({ address, say });
      say.skip('uploads', 'Uploads', 'Not checked without a working key.');
    }
  } else {
    say.skip('mcp', 'MCP', 'Not checked, because of the fault above.');
  }

  if (io.platform !== 'win32' && !storeFault) await checkAgents({ address, profile: connection.profile, saved, store, say, io, strict });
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
  wakeNoticeMs: 3000,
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

  let address = null;
  try {
    address = await examine(args, opts, io, say, saved, store, storeFault);
  } catch (err) {
    // A system error can name a path, never a key.
    say.fail('doctor', 'Doctor', `Something went wrong on this computer (${err.code ?? err.name}).`, 'run this again, and report it if it stays.');
  }
  say.checks.sort((a, b) => ORDER.indexOf(a.check) - ORDER.indexOf(b.check));
  const faults = say.checks.filter((check) => check.status === 'fail').length;
  if (opts.json) {
    const shown = say.checks.map((check) => Object.fromEntries(Object.entries(check).map(([field, value]) => [field, clean(value, keys)])));
    io.out(JSON.stringify({ ok: !faults, address, checks: shown }));
  } else {
    for (const check of say.checks) io.out(line(check, keys));
    io.out(faults ? `${faults} ${faults === 1 ? 'thing needs' : 'things need'} doing.` : 'All is well.');
  }
  return faults ? 1 : 0;
}
