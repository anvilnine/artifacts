#!/usr/bin/env node
import { hash } from 'node:crypto';
import { writeSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';

import AdmZip from 'adm-zip';

import { parseReleaseNotes } from './lib/app-build.js';
import { APP_TYPES, isAppType } from './lib/app-types.js';
import { isBinary, sweepOrphans, SWEEP_MIN_AGE_MS } from './lib/artifact-files.js';
import { guessArtifactTitle } from './lib/artifact-title.js';
import { brandingPatchFromFlags } from './lib/branding.js';
import { previewReach } from './lib/social.js';
import { PREVIEW_MAX_BYTES, PREVIEW_TYPES, sniffImageType } from './lib/preview.js';
import { artifactExpired } from './lib/expiry.js';
import { IMAGE_MAX_BYTES, imageTooLarge, parseAlt } from './lib/image.js';
import { PDF_MAX_BYTES, pdfTooLarge } from './lib/pdf.js';
import { deployFiles } from './lib/local-files.js';
import { KEY_IS_DEAD, profilesDir, savedConnection } from './lib/profiles.js';
import { EXT_TYPES, fileUpload, isUpload, REVISION_CHECK_HEADER, takesBytes, uploadParams } from './lib/publish-files.js';
import { safeLine, safeText } from './lib/safe-text.js';
import { leftOutReason, secretInside } from './lib/secret-files.js';
import { createStorage } from './storage/index.js';

// Set once it is known, so that no answer that repeats it can bring it to the screen.
let key;
// Every command prints through these: most lines hold something a server wrote.
const console = {
  log: (...parts) => globalThis.console.log(...parts.map((part) => safeLine(part, key))),
  error: (...parts) => globalThis.console.error(...parts.map((part) => safeLine(part, key))),
  // For a text of several lines.
  block: (text) => globalThis.console.log(safeText(text, key)),
};

const USAGE = `Publish to a self-hosted Dropkiln instance.

Usage:
  artifacts --help
  artifacts --version
  artifacts connect <address> [--only agent] [--expires 30d] [--no-browser] [--dry-run]
  artifacts disconnect <address> [--local-only] [--dry-run]
  artifacts doctor [address] [--json]
  artifacts publish <file> [--slug s] [--ttl days|never] [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--expires ISO] [--alt words] [--type html|jsx|tsx|md|bpmn|pdf|image|redirect|${APP_TYPES.join('|')}] [--frame on|off] [--visibility public|private|password] [--password pw] [--preview image] [--notes text] [--require-installable] [--include-hidden]
  artifacts deploy <dir|zip> [--slug s] [--ttl days|never] [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--expires ISO] [--visibility public|private|password] [--password pw] [--include-hidden]
  artifacts deploy <dir|zip> --slug s --replace [--ttl days|never]
  artifacts deploy <dir|zip> --slug s --upsert [create options]
  artifacts update <slug> <file> [--expected-revision revision] [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--alt words] [--type html|jsx|tsx|md|bpmn|pdf|image|redirect|${APP_TYPES.join('|')}] [--notes text] [--require-installable]
  artifacts list [--tag t] [--project p [--descendants]] [--query text] [--limit n]
  artifacts rename <slug> <new-slug>
  artifacts disable <slug>
  artifacts enable <slug>
  artifacts frame <slug> <on|off|default>
  artifacts pdf <slug> <standard|presentation|minimal|download-on|download-off|default>
  artifacts visibility <slug> <public|private|password> [--password pw]
  artifacts rotate <slug> [--ttl days|never]
  artifacts expire <slug> <ISO-date|never>
  artifacts tag <slug> <a,b,c|none>
  artifacts project <slug> <name|none>
  artifacts project-access <name> shared|separate
  artifacts preview <slug> [image|--clear] [--description <d|none>] [--og-image <url|none>]
  artifacts delete <slug>
  artifacts source <slug> [-o file]
  artifacts qr <slug> [--png] [--scale n] [--margin n] [-o file]
  artifacts config [--frame-enabled true|false] [--frame-default true|false]
                   [--brand-name <text|none>] [--brand-logo <path|data-uri|none>]
                   [--brand-favicon <path|data-uri|none>] [--brand-accent <color|none>]
                   [--brand-footer <text|none>]
  artifacts keys list
  artifacts keys create <name> [--scopes read,publish,full] [--expires ISO]
  artifacts keys revoke <id>

Maintenance (runs on the server host against its own storage, not over HTTP):
  artifacts sweep [--apply] [--older-than <hours>]

connect lets Claude Code, Codex and OpenCode on this computer publish to your server. You allow it
once in the browser and never handle a key. disconnect undoes all of it.

deploy leaves hidden files, env and key files, and links out of the folder here and
names them on stderr. --include-hidden sends every file. publish and deploy warn when
a file looks like a secret.

doctor checks from this computer why publishing does not work, and says what to do. It changes
nothing and exits 1 when something needs doing.

The link of a password file asks for the password. --without-password on publish, deploy, update,
rename, visibility or rotate prints a link that opens the file without it. Give that link only to
someone who may skip the password.

--json on deploy, publish, update and delete prints one result or error. With or
without it, exit 3 means the server confirmed a missing artifact. --upsert creates only on that response.

App builds publish an install or download page. \`update\` with one swaps the build and keeps
the link. --notes shows testers what changed. An update without it clears the old notes.
--require-installable refuses an IPA or AAB that the server knows cannot install from its page
and leaves the current build up. APK and desktop files have no such check.

Connection (flags override env):
  --url   server origin        [env: ARTIFACTS_URL]
  --key   API key              [env: ARTIFACTS_API_KEY]

The key can be a managed key (scoped) or the bootstrap ARTIFACTS_API_KEY.
Minting keys (keys create/list/revoke) requires the bootstrap admin key.`;

// Only old ZIP and app routes need the password in the address.
async function uploadPassword(params, password) {
  if (!password) return;
  const { headers } = await uploadList();
  if (headers.get('X-Password-Header')?.toLowerCase() === 'x-artifact-password') {
    return { 'X-Artifact-Password': encodeURIComponent(password) };
  }
  params.set('password', password);
}

async function sendAppBuild(method, apiPath, file, bytes, type, settings) {
  // Checked before the upload, because the notes go up after it.
  let releaseNotes;
  try { releaseNotes = parseReleaseNotes(opts.notes ?? ''); } catch (err) { fail(err.message.replace('releaseNotes', '--notes')); }
  const { password, ...fields } = settings;
  const params = uploadParams({ type, filename: path.basename(file), ...fields });
  const extraHeaders = await uploadPassword(params, password);
  const out = confirmUpload(parse(await api(method, `${apiPath}${opts['require-installable'] ? '/installable' : ''}?${params}`, {
    body: bytes, extraHeaders,
    contentType: 'application/octet-stream',
  })), method === 'PUT' ? args[0] : settings.slug || undefined);
  const app = out.app || {};
  const version = app.version ? ` ${app.version}${app.build && app.build !== app.version ? ` (${app.build})` : ''}` : '';
  const link = await linkToPrint(out);
  if (!opts.json) console.log(link);
  if (!opts.json) console.error(`${app.name || out.slug}${version} · ${out.type}`);
  if (!opts.json && opts['require-installable']) {
    console.error(out.installCheck === 'not_checked'
      ? `warning: --require-installable has nothing to check in a .${out.type} file, so it was uploaded unchecked`
      : out.installCheck ? 'install check: no known blocker. Devices, the signature and the OS version were not checked.'
        : 'warning: the server did not say whether it checked this build');
  }
  // In a body: long notes do not fit in a URL, and URLs end up in proxy logs.
  if (releaseNotes) await apiJson('PATCH', `/api/artifacts/${out.slug}`, { releaseNotes });
  return out;
}

// Set once the server has stored an upload, for a failure in the notes or preview image after it.
let stored;

const parser = {
  options: {
    url: { type: 'string' },
    key: { type: 'string' },
    slug: { type: 'string' },
    title: { type: 'string' },
    tags: { type: 'string' },
    tag: { type: 'string' },
    project: { type: 'string' },
    query: { type: 'string' },
    limit: { type: 'string' },
    descendants: { type: 'boolean' },
    description: { type: 'string' },
    'og-image': { type: 'string' },
    expires: { type: 'string' },
    ttl: { type: 'string' },
    replace: { type: 'boolean' },
    upsert: { type: 'boolean' },
    json: { type: 'boolean' },
    'expected-revision': { type: 'string' },
    scopes: { type: 'string' },
    type: { type: 'string' },
    frame: { type: 'string' },
    visibility: { type: 'string' },
    password: { type: 'string' },
    'frame-enabled': { type: 'string' },
    'frame-default': { type: 'string' },
    'brand-name': { type: 'string' },
    'brand-logo': { type: 'string' },
    'brand-favicon': { type: 'string' },
    'brand-accent': { type: 'string' },
    'brand-footer': { type: 'string' },
    output: { type: 'string', short: 'o' },
    apply: { type: 'boolean' },
    'older-than': { type: 'string' },
    png: { type: 'boolean' },
    scale: { type: 'string' },
    margin: { type: 'string' },
    preview: { type: 'string' },
    notes: { type: 'string' },
    alt: { type: 'string' },
    'require-installable': { type: 'boolean' },
    'include-hidden': { type: 'boolean' },
    'without-password': { type: 'boolean' },
    clear: { type: 'boolean' },
    only: { type: 'string' },
    'no-browser': { type: 'boolean' },
    'dry-run': { type: 'boolean' },
    'local-only': { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean' },
  },
  allowPositionals: true,
};

let opts, positionals;
try {
  ({ values: opts, positionals } = parseArgs(parser));
} catch (err) {
  opts = { json: process.argv.slice(2).includes('--json') };
  fail(err.message);
}

const [command, ...args] = positionals;
// The commands that tell a missing file apart, with exit code 3.
const JSON_COMMANDS = ['publish', 'deploy', 'update', 'delete'];
if (opts.alt !== undefined && !['publish', 'update'].includes(command)) fail('--alt requires publish or update of a picture');
if (opts.json && !JSON_COMMANDS.includes(command) && command !== 'doctor') {
  fail('--json requires publish, deploy, update, delete or doctor');
}

if (opts.help) {
  console.block(opts.json ? JSON.stringify({ usage: USAGE }) : USAGE);
  process.exit(0);
}
if (opts.version) {
  const { version } = JSON.parse(await fs.readFile(new URL('./package.json', import.meta.url), 'utf8'));
  console.log(version);
  process.exit(0);
}
if (!command) {
  console.block(USAGE);
  process.exit(1);
}

// These use the saved connection only, never --key or ARTIFACTS_API_KEY.
if (['connect', 'disconnect', 'mcp-stdio'].includes(command)) {
  const { runConnect } = await import('./lib/connect-cli.js');
  process.exit(await runConnect(command, args, opts));
}
// It picks the key itself, so that no key reaches an address it does not belong to.
if (command === 'doctor') {
  const { runDoctor } = await import('./lib/doctor.js');
  process.exit(await runDoctor(args, opts));
}
// Otherwise `delete x --dry-run` would delete.
const connectOnly = ['only', 'no-browser', 'dry-run', 'local-only'].find((name) => opts[name] !== undefined);
if (connectOnly) fail(`--${connectOnly} requires connect or disconnect`);

const expectedRevision = opts['expected-revision'];
if (expectedRevision !== undefined && command !== 'update') fail('--expected-revision requires update of a single file');
if (opts.upsert && command !== 'deploy') fail('--upsert requires deploy');
if (opts.replace && opts.upsert) fail('choose either --replace or --upsert');
if (opts.replace && command !== 'deploy') fail('--replace requires deploy');
if (opts['require-installable'] && !['publish', 'update'].includes(command)) fail('--require-installable requires publish or update');
if (opts['include-hidden'] && !['publish', 'deploy'].includes(command)) fail('--include-hidden requires publish or deploy');
if (opts['without-password'] && !['publish', 'deploy', 'update', 'rename', 'visibility', 'rotate'].includes(command)) {
  fail('--without-password requires publish, deploy, update, rename, visibility, or rotate');
}
if (opts.ttl !== undefined) {
  if (!['publish', 'deploy', 'rotate'].includes(command)) fail('--ttl requires publish, deploy, or rotate');
  if (!opts.ttl) fail('--ttl requires a number of days or never');
}

let url = (opts.url || process.env.ARTIFACTS_URL || '').replace(/\/$/, '');
key = opts.key || process.env.ARTIFACTS_API_KEY;
// Without a key of its own, a command uses the connection `artifacts connect` saved for this address.
let saved = null;
if (!key && command !== 'sweep') {
  saved = await savedConnection(url).catch((err) => fail(err.message));
  if (saved) ({ origin: url, key } = saved);
  // This switch would send the saved key to a server with a false certificate, as connect never does.
  if (saved) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
}

async function request(apiPath, options) {
  if (!url) fail('Pass --url or set ARTIFACTS_URL to the server address.');
  try {
    // A saved key goes to its own server only.
    return await fetch(url + apiPath, saved ? { ...options, redirect: 'manual' } : options);
  } catch {
    fail(`Check ARTIFACTS_URL because the server at ${url} could not be reached.`);
  }
}

const installHint = (message) => message.replace('Send it to the /app route without /installable', 'Upload it without --require-installable');

function failResponse(res, body, exitCode = 1) {
  let detail;
  try { detail = JSON.parse(body); } catch {}
  let message = `${res.status} ${res.statusText}: ${installHint(detail?.error || body.trim())}`;
  if (res.status === 401) message = refusedKey(detail);
  const scope = res.status === 403 && /requires (".+" scope)/.exec(detail?.error)?.[1];
  if (scope) message = `This command needs an API key with ${scope}.`;
  fail(message, res.status, detail, exitCode);
}

// A 401 from this server says why. Without its code, something in front of the server answered.
function refusedKey(detail) {
  if (detail?.code === 'admin_required') {
    return `This command needs the admin key of the server.${saved ? ' Your saved connection is fine and stays.' : ''} Pass the admin key with --key, or do this in the dashboard.`;
  }
  if (!saved) return 'Check ARTIFACTS_API_KEY because the server refused your key.';
  return KEY_IS_DEAD.includes(detail?.code)
    ? `The saved connection to ${url} no longer works. Run: artifacts connect ${url}`
    : `Something in front of ${url} asks for a sign-in (401). Your saved connection was not used up. Tell the person who runs the server.`;
}

async function api(method, apiPath, { body, contentType, extraHeaders, auth = true, onHeaders, allowMissing = false } = {}) {
  if (auth && !key) fail('API key required: run artifacts connect, pass --key or set ARTIFACTS_API_KEY');
  const headers = { ...extraHeaders };
  if (auth) headers.authorization = `Bearer ${key}`;
  if (contentType) headers['content-type'] = contentType;
  const res = await request(apiPath, {
    method, headers, body, redirect: extraHeaders?.['X-Artifact-Password'] !== undefined || opts.upsert || opts.json ? 'manual' : 'follow',
  });
  const text = await res.text();
  if (!res.ok) {
    let detail;
    try { detail = JSON.parse(text); } catch {}
    // An older server or a proxy can return 404 without confirming a free address.
    const missing = res.status === 404 && detail?.code === 'artifact_not_found' && JSON_COMMANDS.includes(command);
    if (allowMissing && missing) return null;
    if (allowMissing && res.status === 404) {
      fail('404 without confirmation that the slug is free. Check the server URL and version before retrying --upsert.', 404, detail);
    }
    // An older server has no route for a checked build, so it stored nothing.
    if (res.status === 404 && (!detail?.code || detail.code === 'route_not_found') && opts['require-installable']) {
      fail('this server is too old to check --require-installable. Nothing was uploaded. Update the server, or upload without the option.', 404);
    }
    if (!opts.json) failResponse(res, text, missing ? 3 : 1);
    let message = saved && res.status === 401 ? refusedKey(detail) : detail?.error || `${res.status} ${res.statusText}`;
    if (detail?.code === 'build_not_installable') message = installHint(message);
    fail(message, res.status, detail, missing ? 3 : 1);
  }
  onHeaders?.(res.headers);
  return text;
}

// An answer that is not from this API must not pass for a stored upload. Its text stays out of the
// message, because it can hold a private link.
function confirmUpload(out, slug) {
  if (!isUpload(out, slug)) fail('The server did not confirm the upload. Check the server URL, then check the file before you retry.', 200);
  stored = out;
  const hidden = out.disabled ? 'disabled' : out.expired ? 'expired' : '';
  if (hidden) console.error(`warning: ${out.slug} is ${hidden}, so its link does not open`);
  return out;
}

async function apiJson(method, apiPath, body) {
  const text = await api(method, apiPath, {
    body: body === undefined ? undefined : JSON.stringify(body),
    contentType: body === undefined ? undefined : 'application/json',
  });
  return parse(text);
}

// Node's own message quotes the text, which can hold a private link.
function parse(text) {
  try { return JSON.parse(text); } catch { fail('The server answer is not complete JSON. Check the server URL.', 200); }
}

// Written before exit, also to a slow reader. process.exit drops what console.log still holds.
function printJson(value) {
  const safe = (name, part) => (typeof part === 'string' ? safeText(part, key) : part);
  let data = Buffer.from(safeText(JSON.stringify(value, safe), key) + '\n');
  while (data.length) {
    try {
      data = data.subarray(writeSync(1, data));
    } catch (err) {
      if (err.code !== 'EAGAIN') process.exit(1); // nobody reads the answer
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
}

// A pipe gets the file as it is. A screen gets it without the characters that would steer it.
function printFile(bytes) {
  process.stdout.write(process.stdout.isTTY ? safeText(bytes.toString('utf8'), key) : bytes);
}

function isZip(bytes) {
  try {
    new AdmZip(bytes).getEntries();
    return true;
  } catch {
    return false;
  }
}

function fail(message, status = null, detail, code = 1) {
  if (opts.json) {
    printJson({
      error: message, status, code: detail?.code, next_step: detail?.next_step, docs_url: detail?.docs_url,
      retry_after: detail?.retry_after, currentRevision: detail?.currentRevision,
      ...(stored && { stored: true, slug: stored.slug, url: stored.url }),
    });
    process.exit(code);
  }
  console.error(`artifacts: ${message}`);
  // Written for an agent ("tell the person"). A person at a terminal has read the message already.
  if (typeof detail?.next_step === 'string' && !process.stderr.isTTY) {
    const wait = Number.isFinite(detail.retry_after) ? ` (retry_after: ${detail.retry_after} seconds)` : '';
    console.error(`next: ${detail.next_step}${wait}`);
  }
  process.exit(code);
}

// A name as a shell takes it back.
const inShell = (name) => (/^[\w./-]+$/.test(name) && !name.startsWith('-') ? name : `'${name.replaceAll("'", "'\\''")}'`);

function readInputError(err, file) {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') fail(`No file called ${file} here.`);
  if (err.code === 'EISDIR') fail(`${file} is a folder. To publish it as a website, use: artifacts deploy ${inShell(file)}`);
  fail(`Can't read ${file}. Check the path and permissions.`);
}

function readInput(file) {
  return fs.readFile(file).catch((err) => readInputError(err, file));
}

function checkFile(file, type, bytes) {
  if (type === 'image' && bytes.length > IMAGE_MAX_BYTES) fail(imageTooLarge(file, bytes.length));
  if (type === 'pdf' && bytes.length > PDF_MAX_BYTES) fail(pdfTooLarge(file, bytes.length));
  if (['image', 'pdf'].includes(type) && !bytes.length) fail(`${file} is empty.`);
  if (opts.alt === undefined) return;
  if (type !== 'image') fail('--alt only applies to a picture');
  try { opts.alt = parseAlt(opts.alt); } catch (err) { fail(err.message); }
}

function inferType(file) {
  if (opts.type) return opts.type;
  if (path.extname(file).toLowerCase() === '.svg') fail(`An SVG can carry scripts, so it is not taken as a picture. Put it in a page: ${file}`);
  const type = EXT_TYPES[path.extname(file).toLowerCase()];
  const ext = path.extname(file).slice(1);
  if (!type && ext.toLowerCase() === 'zip') fail(`${file} is a ZIP. To publish it as a website, use: artifacts deploy ${inShell(file)}`);
  if (!type && ext) {
    fail(`${ext.toUpperCase()} files cannot be published. Use HTML, JSX, TSX, Markdown, BPMN, PDF, a PNG, JPEG, WebP or GIF picture, or an app build (${APP_TYPES.join(', ')}). If this is one of them under another name, say which with --type.`);
  }
  if (!type) fail(`cannot infer type from "${file}": pass --type html|jsx|tsx|md|bpmn|pdf|image|redirect|${APP_TYPES.join('|')}`);
  return type;
}

function need(count, hint) {
  if (args.length < count) fail(`usage: artifacts ${command} ${hint}`);
}

// A preview the server will never render is worth one line on the way out. The two reads are
// what it takes to know: the artifact's own type and frame setting, and the global frame pair
// that a per-item null falls back to. Both are read-scoped, and a failure here is not the
// operator's problem, so it stays quiet rather than turning a successful set into an error.
async function warnUnreachablePreview(slug) {
  try {
    const [items, cfg] = await Promise.all([
      apiJson('GET', '/api/artifacts'),
      apiJson('GET', '/api/config'),
    ]);
    const item = items.find((a) => a.slug === slug);
    if (!item) return;
    const framed = cfg.frame.enabled &&
      (typeof item.frame === 'boolean' ? item.frame : cfg.frame.default);
    const reach = previewReach({ type: item.type, framed, frameEnabled: cfg.frame.enabled });
    if (!reach.shows) console.error(`warning: ${reach.why}`);
  } catch {}
}

function fileSlug(file) {
  return path.basename(file, path.extname(file)).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

async function uploadList(file, type) {
  let headers;
  const hint = file && !opts.json && !opts.slug;
  const title = hint && (opts.title || guessArtifactTitle(type, '', path.basename(file)));
  // A custom title can be too long for a URL. Check the actual title before printing the hint.
  const query = hint ? new URLSearchParams({ fileSlug: fileSlug(file), fileType: type, titleHash: hash('sha256', title) }) : 'limit=1';
  const body = await api('GET', `/api/artifacts?${query}`, {
    onHeaders: (value) => { headers = value; },
  });
  return { headers, type, title, items: hint ? parse(body) : undefined };
}

async function sendFile(method, route, file, bytes, fields, headers) {
  if (opts.alt !== undefined && !takesBytes(headers, 'image')) fail('This server cannot confirm support for --alt. Nothing was uploaded.');
  const { params, ...upload } = fileUpload(path.basename(file), bytes, { ...fields, alt: opts.alt }, headers);
  return parse(await api(method, `${route}?${params}`, upload));
}

// Publishing a file a second time makes a second file. Say so, with the command that would have
// replaced the first. The dashboard takes the address from the file name, so that counts as well.
async function tellSameFile(made, file, { items, type, title }) {
  try {
    const named = fileSlug(file);
    // Not through api(), which ends the command on an error. The file is published already.
    if (!items) {
      const query = new URLSearchParams({ fileSlug: named, sameAs: made.slug });
      const res = await fetch(`${url}/api/artifacts?${query}`, { headers: { authorization: `Bearer ${key}` }, redirect: 'manual', signal: AbortSignal.timeout(5000) });
      items = await res.json();
      made = items.find((item) => item.slug === made.slug);
    } else {
      made = { ...made, type, title: title || made.slug };
    }
    const same = items.find((item) => item.slug !== made.slug && item.type === made.type && (item.slug === named || item.title === made.title)
      && /^[a-z0-9][a-z0-9-]{2,63}$/.test(item.slug));
    if (same) console.error(`This is a second file: "${same.slug}" has the same name. To change that one instead, use: artifacts update ${same.slug} ${inShell(file)}`);
  } catch { /* only a hint */ }
}

// Upload a PNG, JPEG or WebP as the artifact's preview image. The bytes are checked here too, so
// a wrong file fails before it is sent rather than as a 400 after the upload.
async function uploadPreviewImage(slug, file) {
  const bytes = await readInput(file);
  const type = sniffImageType(bytes);
  if (!Object.hasOwn(PREVIEW_TYPES, type ?? '')) fail(`${file} is not a PNG, JPEG or WebP image`);
  if (bytes.length > PREVIEW_MAX_BYTES) fail(`${file} is over the 2 MB preview limit`);
  await api('PUT', `/api/artifacts/${encodeURIComponent(slug)}/preview`, { body: bytes, contentType: type });
  console.error(`${slug} preview image set from ${file}`);
}

function parseBool(value, name) {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  fail(`${name} must be true or false`);
}

// The link to print. With --without-password, a password file's key link is asked for, added to
// `out` for --json, and printed in place of the plain address.
async function linkToPrint(out) {
  if (!opts['without-password']) return out.url;
  const ttl = opts.ttl ? `?ttl=${encodeURIComponent(opts.ttl)}` : '';
  const link = await apiJson('GET', `/api/artifacts/${encodeURIComponent(out.slug)}/link${ttl}`);
  if (!link.url_without_password) return out.url;
  out.url_without_password = link.url_without_password;
  out.url_without_password_note = link.url_without_password_note;
  if (!opts.json) console.error(link.url_without_password_note);
  return link.url_without_password;
}

// A file named by hand is sent, whatever it is. One that looks like a secret is said out loud.
function warnSecretFile(file, bytes, type) {
  if (opts['include-hidden']) return;
  const name = path.basename(file);
  const named = leftOutReason(name, false);
  const found = !named && !isAppType(type) && secretInside(bytes);
  const what = named ?? (found && `a file that holds ${found}`);
  if (what) console.error(`warning: ${name} is ${what}. It is published because you named it.`);
}

// A folder as a ZIP, without hidden, env and key files.
async function packFolder(target) {
  const dir = profilesDir({ platform: process.platform, env: process.env, home: os.homedir() });
  const { files, leftOut, looks } = await deployFiles(await fs.realpath(target), { closed: [dir] }).catch((err) => fail(`${target} cannot be read (${err.code ?? err.message}).`));
  const zip = new AdmZip();
  for (const file of files) zip.addFile(file.name, file.data);
  const list = (items) => items.slice(0, 50).map((item) => `${item.path} (${item.why})`).join(', ') + (items.length > 50 ? ` and ${items.length - 50} more` : '');
  if (leftOut.length) console.error(`Left out, not uploaded (${leftOut.length}): ${list(leftOut)}. --include-hidden sends every file.`);
  if (looks.length) console.error(`warning: uploaded, but this looks like a secret (${looks.length}): ${list(looks)}. If it is one, remove it and make a new one.`);
  return { bytes: zip.toBuffer(), leftOut };
}

// Delay JSON output until any notes and preview image have also succeeded.
let result;
try {
switch (command) {
  case 'publish': {
    need(1, '<file> [--slug s] [--title t] [--expires ISO] [--type t] [--frame on|off]');
    if (opts.frame !== undefined && !['on', 'off', 'default'].includes(opts.frame)) {
      fail('--frame must be on, off, or default');
    }
    if (opts.visibility !== undefined && !['public', 'private', 'password'].includes(opts.visibility)) {
      fail('--visibility must be public, private, or password');
    }
    const bytes = await readInput(args[0]);
    const publishType = inferType(args[0]);
    checkFile(args[0], publishType, bytes);
    warnSecretFile(args[0], bytes, publishType);
    if (isAppType(publishType)) {
      result = await sendAppBuild('POST', '/api/artifacts/app', args[0], bytes, publishType, {
        slug: opts.slug,
        title: opts.title,
        tags: opts.tags,
        project: opts.project,
        description: opts.description,
        ogImage: opts['og-image'],
        expiresAt: opts.expires,
        ttl: opts.ttl,
        visibility: opts.visibility,
        password: opts.password,
      });
      if (opts.preview) await uploadPreviewImage(result.slug, opts.preview);
      break;
    }
    if (opts.notes) fail('--notes only applies to app builds');
    if (opts['require-installable']) fail('--require-installable only applies to app builds');
    const list = isBinary(publishType) ? await uploadList(args[0], publishType) : {};
    const out = confirmUpload(await sendFile('POST', '/api/artifacts', args[0], bytes, {
      type: publishType,
      ttl: opts.ttl,
      ...(opts.slug && { slug: opts.slug }),
      ...(opts.title && { title: opts.title }),
      ...(opts.tags !== undefined && { tags: opts.tags }),
      ...(opts.project !== undefined && { project: opts.project }),
      ...(opts.description !== undefined && { description: opts.description }),
      ...(opts['og-image'] !== undefined && { ogImage: opts['og-image'] }),
      ...(opts.expires && { expiresAt: opts.expires }),
      ...(opts.frame && opts.frame !== 'default' && { frame: opts.frame === 'on' }),
      ...(opts.visibility !== undefined && { visibility: opts.visibility }),
      ...(opts.password !== undefined && { password: opts.password }),
    }, list.headers), opts.slug || undefined);
    result = out;
    const link = await linkToPrint(out);
    if (!opts.json) console.log(link);
    if (!opts.json && out.revision) console.error('revision:', out.revision);
    if (!opts.json && out.note) console.error(out.note);
    if (!opts.json) for (const warning of out.warnings ?? []) console.error(warning);
    if (!opts.json && !opts.slug) await tellSameFile(out, args[0], list);
    if (opts.preview) await uploadPreviewImage(out.slug, opts.preview);
    if (!isBinary(publishType) && (opts.description || opts['og-image'])) await warnUnreachablePreview(out.slug);
    break;
  }

  case 'deploy': {
    need(1, '<dir|zip> [--slug s [--replace|--upsert]] [--ttl days|never]');
    if ((opts.replace || opts.upsert) && !/^[a-z0-9][a-z0-9-]{2,63}$/.test(opts.slug || '')) {
      fail(`${opts.replace ? '--replace' : '--upsert'} requires a valid --slug`);
    }
    if (opts.upsert && opts.visibility !== undefined && !['public', 'private', 'password'].includes(opts.visibility)) {
      fail('--visibility must be public, private, or password');
    }
    if (opts.replace) {
      const extra = Object.keys(opts).find((k) => !['url', 'key', 'slug', 'replace', 'ttl', 'json', 'without-password', 'include-hidden'].includes(k));
      if (extra) fail(`--replace keeps existing settings. Omit --${extra}`);
    }
    const target = args[0];
    let zipBuffer;
    let leftOut = [];
    if (!(await fs.stat(target).catch((err) => readInputError(err, target))).isDirectory()) {
      zipBuffer = await readInput(target);
    } else if (opts['include-hidden']) {
      const zip = new AdmZip();
      zip.addLocalFolder(target);
      zipBuffer = zip.toBuffer();
    } else {
      ({ bytes: zipBuffer, leftOut } = await packFolder(target));
    }
    const params = new URLSearchParams({ filename: path.basename(target) });
    if (opts.slug && !opts.replace) params.set('slug', opts.slug);
    if (opts.ttl) params.set('ttl', opts.ttl);
    if (opts.title) params.set('title', opts.title);
    if (opts.tags) params.set('tags', opts.tags);
    if (opts.project) params.set('project', opts.project);
    if (opts.description) params.set('description', opts.description);
    if (opts['og-image']) params.set('ogImage', opts['og-image']);
    if (opts.expires) params.set('expiresAt', opts.expires);
    if (opts.visibility) params.set('visibility', opts.visibility);
    const upload = { body: zipBuffer, contentType: 'application/zip' };
    let response = null;
    if (opts.replace || opts.upsert) {
      const query = new URLSearchParams({ filename: path.basename(target), ...(opts.ttl && { ttl: opts.ttl }) });
      response = await api('PUT', `/api/artifacts/${opts.slug}/zip?${query}`, {
        ...upload, allowMissing: opts.upsert,
      });
    }
    if (response === null) {
      const extraHeaders = await uploadPassword(params, opts.password);
      response = await api('POST', `/api/artifacts/zip?${params}`, { ...upload, extraHeaders });
    }
    const out = confirmUpload(parse(response), opts.slug || undefined);
    if (!out.visibility && !opts.json) console.log(out.url);
    if (!out.visibility) fail('The server did not say who can open the site. Update the server.', 200);
    result = out;
    if (leftOut.length) out.leftOut = leftOut;
    const link = await linkToPrint(out);
    if (opts.json) break;
    // A file count appended to a captured ?k= URL becomes part of the token.
    if (out.visibility === 'public') console.log(`${out.url} (${out.files} files)`);
    else console.log(link);
    break;
  }

  case 'update': {
    need(2, '<slug> <file> [--title t] [--type t]');
    const bytes = await readInput(args[1]);
    const updateType = inferType(args[1]);
    checkFile(args[1], updateType, bytes);
    warnSecretFile(args[1], bytes, updateType);
    if (isAppType(updateType)) {
      if (expectedRevision !== undefined) fail('App builds do not support --expected-revision');
      result = await sendAppBuild('PUT', `/api/artifacts/${args[0]}/app`, args[1], bytes, updateType, {
        title: opts.title,
        tags: opts.tags,
        project: opts.project,
        description: opts.description,
        ogImage: opts['og-image'],
        visibility: opts.visibility,
        password: opts.password,
      });
      break;
    }
    if (opts.notes) fail('--notes only applies to app builds');
    if (opts['require-installable']) fail('--require-installable only applies to app builds');
    const { headers } = expectedRevision !== undefined || isBinary(updateType) ? await uploadList() : {};
    if (expectedRevision !== undefined && !headers.has(REVISION_CHECK_HEADER)) {
      fail('this server is too old to check --expected-revision. Nothing was changed. Update the server, or omit the option to overwrite.');
    }
    const out = confirmUpload(await sendFile('PUT', `/api/artifacts/${args[0]}`, args[1], bytes, {
      type: updateType,
      expectedRevision,
      ...(opts.title && { title: opts.title }),
      ...(opts.tags !== undefined && { tags: opts.tags }),
      ...(opts.project !== undefined && { project: opts.project }),
      ...(opts.description !== undefined && { description: opts.description }),
      ...(opts['og-image'] !== undefined && { ogImage: opts['og-image'] }),
      ...(opts.visibility !== undefined && { visibility: opts.visibility }),
      ...(opts.password !== undefined && { password: opts.password }),
    }, headers), args[0]);
    result = out;
    const link = await linkToPrint(out);
    if (!opts.json) console.log(link);
    if (!opts.json && out.revision) console.error('revision:', out.revision);
    if (!opts.json && out.note) console.error(out.note);
    if (!opts.json) for (const warning of out.warnings ?? []) console.error(warning);
    if (!isBinary(updateType) && (opts.description || opts['og-image'])) await warnUnreachablePreview(out.slug);
    break;
  }

  case 'list': {
    const params = new URLSearchParams();
    if (opts.tag) params.set('tag', opts.tag);
    if (opts.project) params.set('project', opts.project);
    if (opts.descendants) {
      if (!opts.project) fail('--descendants requires --project');
      params.set('descendants', '1');
    }
    if (opts.query !== undefined) {
      if (!opts.query.trim()) fail('--query requires search text');
      params.set('q', opts.query);
    }
    if (opts.limit !== undefined || opts.query) params.set('limit', opts.limit ?? '20');
    const qs = params.size ? `?${params}` : '';
    let more;
    const artifacts = parse(await api('GET', `/api/artifacts${qs}`, {
      onHeaders: headers => { more = headers.get('x-more-matches'); },
    }));
    // An older server ignores both options and returns every file.
    if (params.has('limit') && more === null) fail('this server does not support --query or --limit. Update it, or list without them.');
    for (const a of artifacts) {
      const frameFlag = a.frame === true ? 'frame:on' : a.frame === false ? 'frame:off' : null;
      const visFlag = a.visibility === 'private' ? 'private' : a.visibility === 'password' ? 'password' : null;
      // The row printed an expiry and never said whether it had passed, so an artifact
      // answering 410 listed the same as a live one, and a stored value that is not a string
      // printed as "expires [object Object]". Same rule the server serves by.
      const expired = artifactExpired(a);
      const expiry = expired ? 'expired' : typeof a.expiresAt === 'string' && `expires ${a.expiresAt}`;
      // One flag for both preview fields: the row has no width for a 300-char description or a
      // full image URL, and what a caller wants from a list is which artifacts still have none.
      const preview = a.description || a.ogImage ? 'preview' : null;
      const flags = [a.disabled && 'disabled', visFlag, frameFlag, preview, expiry].filter(Boolean);
      const project = a.project ? `@${a.project}` : '';
      const tags = a.tags?.length ? `#${a.tags.join(' #')}` : '';
      const meta = [project, tags].filter(Boolean).join(' ');
      console.log(
        `${a.slug}\t${a.type}\t${a.title || ''}${meta ? `\t${meta}` : ''}${flags.length ? `\t[${flags.join(', ')}]` : ''}`,
      );
    }
    if (more === 'true') console.log('More match. Narrow the search or raise --limit.');
    break;
  }

  case 'rename': {
    need(2, '<slug> <new-slug>');
    const out = await apiJson('PATCH', `/api/artifacts/${args[0]}`, { slug: args[1] });
    console.log(await linkToPrint(out));
    break;
  }

  case 'disable':
  case 'enable': {
    need(1, '<slug>');
    await apiJson('PATCH', `/api/artifacts/${args[0]}`, { disabled: command === 'disable' });
    console.log(`${args[0]} ${command}d`);
    break;
  }

  case 'pdf': {
    need(2, '<slug> <standard|presentation|minimal|download-on|download-off|default>');
    const modes = ['standard', 'presentation', 'minimal'];
    const setting = args[1];
    let value;
    if (setting === 'default') value = null;
    else if (setting === 'download-on') value = { download: true };
    else if (setting === 'download-off') value = { download: false };
    else if (modes.includes(setting)) value = { mode: setting };
    else fail(`pdf value must be ${modes.join(', ')}, download-on, download-off, or default`);
    await apiJson('PATCH', `/api/artifacts/${args[0]}`, { pdf: value });
    console.log(`${args[0]} pdf ${setting}`);
    break;
  }

  case 'frame': {
    need(2, '<slug> <on|off|default>');
    const map = { on: true, off: false, default: null };
    if (!Object.hasOwn(map, args[1])) fail('frame value must be on, off, or default');
    await apiJson('PATCH', `/api/artifacts/${args[0]}`, { frame: map[args[1]] });
    console.log(`${args[0]} frame ${args[1]}`);
    break;
  }

  case 'visibility': {
    need(2, '<slug> <public|private|password> [--password pw]');
    if (!['public', 'private', 'password'].includes(args[1])) {
      fail('visibility must be public, private, or password');
    }
    if (args[1] === 'password' && !opts.password) {
      fail('--password is required when setting visibility to password');
    }
    const out = await apiJson('PATCH', `/api/artifacts/${args[0]}`, {
      visibility: args[1],
      ...(opts.password !== undefined && { password: opts.password }),
    });
    console.log(await linkToPrint(out)); // tokened link for private, plain for password and public
    break;
  }

  case 'rotate': {
    need(1, '<slug> [--ttl days|never]');
    const out = await apiJson('PATCH', `/api/artifacts/${args[0]}`, { rotateToken: true, ttl: opts.ttl });
    console.log(await linkToPrint(out)); // every previously shared key link now 404s
    if (out.note) console.error(out.note);
    break;
  }

  case 'config': {
    const frame = {};
    if (opts['frame-enabled'] !== undefined) frame.enabled = parseBool(opts['frame-enabled'], '--frame-enabled');
    if (opts['frame-default'] !== undefined) frame.default = parseBool(opts['frame-default'], '--frame-default');
    // Both blocks go in one PUT. The server merges a partial branding object, so a run that
    // sets one field leaves the other four as they were, and `--brand-name none` clears it.
    const branding = brandingPatchFromFlags(opts);
    const patch = {
      ...(Object.keys(frame).length && { frame }),
      ...(Object.keys(branding).length && { branding }),
    };
    const out = Object.keys(patch).length
      ? await apiJson('PUT', '/api/config', patch)
      : await apiJson('GET', '/api/config');
    console.block(JSON.stringify(out, null, 2));
    break;
  }

  case 'expire': {
    need(2, '<slug> <ISO-date|never>');
    const expiresAt = args[1] === 'never' ? null : args[1];
    await apiJson('PATCH', `/api/artifacts/${args[0]}`, { expiresAt });
    console.log(expiresAt ? `${args[0]} expires ${expiresAt}` : `${args[0]} expiry cleared`);
    break;
  }

  case 'tag': {
    need(2, '<slug> <a,b,c|none>');
    const tags = args[1] === 'none' ? [] : args[1];
    await apiJson('PATCH', `/api/artifacts/${args[0]}`, { tags });
    console.log(args[1] === 'none' ? `${args[0]} tags cleared` : `${args[0]} tagged: ${args[1]}`);
    break;
  }

  case 'project-access': {
    need(2, '<name> shared|separate');
    const [project, access] = args;
    if (!['shared', 'separate'].includes(access)) fail('access must be shared or separate');
    await apiJson('PUT', '/api/projects/access', { path: project, access });
    console.log(`${project} access set to ${access}`);
    break;
  }

  case 'project': {
    need(2, '<slug> <name|none>');
    const project = args[1] === 'none' ? '' : args[1];
    await apiJson('PATCH', `/api/artifacts/${args[0]}`, { project });
    console.log(args[1] === 'none' ? `${args[0]} project cleared` : `${args[0]} → project ${args[1]}`);
    break;
  }

  // Both preview fields on one verb, because a link preview reads as one thing and setting the
  // image usually means editing the text beside it. Flags rather than positionals, so either
  // field can be set on its own; "none" clears it, the way tag and project take none.
  //
  // The preview image (the picture a dashboard card shows) rides on the same verb: a file after
  // the slug uploads it, --clear removes it.
  case 'preview': {
    need(1, '<slug> [image|--clear] [--description <d|none>] [--og-image <url|none>]');
    if (args[1] && opts.clear) fail('pass an image or --clear, not both');
    if (args[1]) await uploadPreviewImage(args[0], args[1]);
    if (opts.clear) {
      await apiJson('DELETE', `/api/artifacts/${encodeURIComponent(args[0])}/preview`);
      console.log(`${args[0]} preview image cleared`);
    }
    const patch = {
      ...(opts.description !== undefined && {
        description: opts.description === 'none' ? '' : opts.description,
      }),
      ...(opts['og-image'] !== undefined && {
        ogImage: opts['og-image'] === 'none' ? '' : opts['og-image'],
      }),
    };
    if (!Object.keys(patch).length) {
      if (args[1] || opts.clear) break;
      fail('preview needs an image, --clear, --description or --og-image');
    }
    await apiJson('PATCH', `/api/artifacts/${args[0]}`, patch);
    // Echoed under the flag name, not the API field name, so the line names what was typed.
    if ('description' in patch) {
      console.log(patch.description ? `${args[0]} description: ${patch.description}` : `${args[0]} description cleared`);
    }
    if ('ogImage' in patch) {
      console.log(patch.ogImage ? `${args[0]} og-image: ${patch.ogImage}` : `${args[0]} og-image cleared`);
    }
    // Setting a preview that nothing will ever render is the failure worth naming here, so the
    // warning follows a set and not a clear.
    if (patch.description || patch.ogImage) await warnUnreachablePreview(args[0]);
    break;
  }

  case 'delete': {
    need(1, '<slug>');
    result = await apiJson('DELETE', `/api/artifacts/${args[0]}`);
    if (!opts.json) console.log(`${args[0]} deleted`);
    break;
  }

  // The one-time cleanup for an install that has been converting artifacts since before the
  // server pruned the old type's files. Prints what it would remove and removes nothing;
  // --apply removes it, the way the destructive verbs above take an explicit argument rather
  // than acting on a bare slug. Safe to run more than once.
  case 'sweep': {
    const apply = Boolean(opts.apply);
    // Hours, because that is the unit the floor is written in. 0 turns it off, which is the only
    // way to sweep a store that cannot report a file age.
    let minAgeMs = SWEEP_MIN_AGE_MS;
    if (opts['older-than'] !== undefined) {
      const hours = Number(opts['older-than']);
      if (!Number.isFinite(hours) || hours < 0) fail('--older-than takes a number of hours (0 turns the age floor off)');
      minAgeMs = hours * 3_600_000;
    }
    const storage = await createStorage();
    const { found, removed, kept } = await sweepOrphans(storage, { apply, minAgeMs });
    if (!apply) {
      for (const key of found) console.log(`would remove ${key}`);
      const count = `${found.length} orphaned file${found.length === 1 ? '' : 's'}`;
      console.log(`${count} found; re-run with --apply to remove them`);
      break;
    }
    for (const key of removed) console.log(`removed ${key}`);
    for (const { key, why } of kept) console.log(`kept ${key}: ${why}`);
    console.log(`${removed.length} removed, ${kept.length} kept of ${found.length} orphaned file${found.length === 1 ? '' : 's'}`);
    break;
  }

  case 'keys': {
    const sub = args[0];
    if (sub === 'list') {
      const keys = await apiJson('GET', '/api/keys');
      for (const k of keys) {
        // A record missing the hash or the scopes the bearer path reads, or carrying an
        // expiresAt nothing can read. It answers 401 whatever you do with it, so say that
        // and nothing else: the dashboard drops the rest of the line for the same reason,
        // and "expires garbage" next to "always answers 401" reads like a working key with
        // an odd date on it.
        const flags = k.broken ? ['broken, always answers 401'] : [
          k.disabled && 'disabled',
          k.expiresAt && `expires ${k.expiresAt.slice(0, 10)}`,
          k.lastUsedAt ? `used ${k.lastUsedAt.slice(0, 10)}` : 'never used',
          // Only when there are any: most keys have none, and "0 redirects" on every line
          // hides the one line where the number is worth looking at.
          k.redirects && `${k.redirects} redirect${k.redirects === 1 ? '' : 's'}`,
        ].filter(Boolean);
        console.log(`${k.id}\t${k.name}\t${k.scopes.join('/')}\t${k.prefix}…\t[${flags.join(', ')}]`);
      }
    } else if (sub === 'create') {
      if (!args[1]) fail('usage: artifacts keys create <name> [--scopes read,publish,full] [--expires ISO]');
      const scopes = opts.scopes
        ? opts.scopes.split(',').map((s) => s.trim()).filter(Boolean)
        : undefined;
      const out = await apiJson('POST', '/api/keys', {
        name: args[1],
        ...(scopes && { scopes }),
        ...(opts.expires && { expiresAt: opts.expires }),
      });
      // The full token is printed once — store it now, it is not recoverable.
      console.log(out.key);
    } else if (sub === 'revoke') {
      if (!args[1]) fail('usage: artifacts keys revoke <id>');
      await apiJson('DELETE', `/api/keys/${args[1]}`);
      console.log(`${args[1]} revoked`);
    } else {
      fail('usage: artifacts keys <list|create|revoke>');
    }
    break;
  }

  case 'source': {
    need(1, '<slug> [-o file]');
    // Read as bytes, the way qr does: a pdf artifact's source is the file itself, and
    // decoding it as text would write a corrupt copy to -o.
    const slug = encodeURIComponent(args[0]);
    // With a key the API comes first: a zip site can hold a page of its own at /source.
    const signedIn = key && await request(`/api/artifacts/${slug}/source`, {
      headers: { Authorization: `Bearer ${key}` }, redirect: 'manual',
    });
    let res = signedIn;
    if (!signedIn?.ok) {
      const open = await request(`/a/${slug}/source`);
      // A source comes as plain text or as a file to save. Anything else is a page of the site.
      if (open.ok && !/^text\/plain/.test(open.headers.get('content-type') || '') && !/^attachment/.test(open.headers.get('content-disposition') || '')) {
        fail(`${args[0]} is a site. ${key ? 'This server or key does not give out its files. A ZIP needs server 1.9.0 and a read key.' : 'Pass a read key to download its files as a ZIP.'}`);
      }
      // When both refuse, the API says more.
      if (open.ok || !signedIn || signedIn.status < 400) res = open;
    }
    const body = Buffer.from(await res.arrayBuffer());
    if (!res.ok) failResponse(res, body.toString('utf8'));
    if (/\.zip$/i.test(opts.output || '') && !isZip(body)) fail(`${args[0]} did not come back as a ZIP, so ${opts.output} was not written.`);
    const revision = res.headers.get('X-Artifact-Revision');
    if (revision) console.error('revision:', revision);
    if (opts.output) {
      await fs.writeFile(opts.output, body);
      console.log(opts.output);
    } else {
      printFile(body);
    }
    break;
  }

  case 'qr': {
    need(1, '<slug> [--png] [--scale n] [--margin n] [-o file]');
    if (!key) fail('API key required: run artifacts connect, pass --key or set ARTIFACTS_API_KEY');
    // `-o out.png` means a PNG, the same way publish infers the type from the extension.
    const png = opts.png || /\.png$/i.test(opts.output || '');
    // A PNG on a terminal is noise, so refuse before spending the request.
    if (png && !opts.output) fail('--png needs -o <file>');
    const query = new URLSearchParams();
    if (png) query.set('format', 'png');
    if (opts.scale !== undefined) query.set('scale', opts.scale);
    if (opts.margin !== undefined) query.set('margin', opts.margin);
    const suffix = [...query].length ? `?${query}` : '';
    // The PNG is binary, so this path reads the body as bytes rather than going through api().
    const res = await request(`/api/artifacts/${args[0]}/qr${suffix}`, {
      headers: { authorization: `Bearer ${key}` },
    });
    const body = Buffer.from(await res.arrayBuffer());
    if (!res.ok) failResponse(res, body.toString('utf8'));
    if (opts.output) {
      await fs.writeFile(opts.output, body);
      console.log(opts.output);
    } else {
      printFile(body);
    }
    break;
  }

  default:
    fail(`Unknown command "${command}".`);
}
} catch (err) {
  fail(err.message);
}
if (opts.json) {
  if (command === 'delete' && result?.deleted !== args[0]) fail('The server did not confirm the deletion.', 200);
  printJson(result);
}
