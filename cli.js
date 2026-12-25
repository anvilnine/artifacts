#!/usr/bin/env node
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseArgs } from 'node:util';

import AdmZip from 'adm-zip';

import { parseReleaseNotes } from './lib/app-build.js';
import { APP_TYPES, isAppType } from './lib/app-types.js';
import { sweepOrphans, SWEEP_MIN_AGE_MS } from './lib/artifact-files.js';
import { brandingPatchFromFlags } from './lib/branding.js';
import { previewReach } from './lib/social.js';
import { PREVIEW_MAX_BYTES, sniffImageType } from './lib/preview.js';
import { artifactExpired } from './lib/expiry.js';
import { createStorage } from './storage/index.js';

const USAGE = `Publish to a self-hosted Dropkiln instance.

Usage:
  artifacts --help
  artifacts --version
  artifacts publish <file> [--slug s] [--ttl days|never] [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--expires ISO] [--type html|jsx|tsx|md|bpmn|pdf|redirect|${APP_TYPES.join('|')}] [--frame on|off] [--visibility public|private|password] [--password pw] [--preview image] [--notes text]
  artifacts deploy <dir|zip> [--slug s] [--ttl days|never] [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--expires ISO] [--visibility public|private|password] [--password pw]
  artifacts deploy <dir|zip> --slug s --replace [--ttl days|never]
  artifacts update <slug> <file> [--title t] [--tags a,b] [--project p] [--description d] [--og-image url] [--type html|jsx|tsx|md|bpmn|pdf|redirect|${APP_TYPES.join('|')}] [--notes text]
  artifacts list [--tag t] [--project p]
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

App builds publish an install or download page. \`update\` with one swaps the build and keeps
the link. --notes shows testers what changed. An update without it clears the old notes.

Connection (flags override env):
  --url   server origin        [env: ARTIFACTS_URL]
  --key   API key              [env: ARTIFACTS_API_KEY]

The key can be a managed key (scoped) or the bootstrap ARTIFACTS_API_KEY.
Minting keys (keys create/list/revoke) requires the bootstrap admin key.`;

const EXT_TYPES = {
  '.html': 'html', '.htm': 'html', '.jsx': 'jsx', '.tsx': 'tsx', '.md': 'md', '.markdown': 'md',
  '.bpmn': 'bpmn', '.pdf': 'pdf',
  ...Object.fromEntries(APP_TYPES.map((type) => ['.' + type, type])),
};

// App builds go to their own endpoint as the raw file, with the other settings in the query
// string, the way a zip deploy does.
async function sendAppBuild(method, apiPath, file, bytes, type, settings) {
  // Checked before the upload, because the notes go up after it.
  let releaseNotes;
  try { releaseNotes = parseReleaseNotes(opts.notes ?? ''); } catch (err) { fail(err.message.replace('releaseNotes', '--notes')); }
  const params = new URLSearchParams({ type, filename: path.basename(file) });
  for (const [k, v] of Object.entries(settings)) if (v !== undefined && v !== '') params.set(k, v);
  const out = JSON.parse(await api(method, `${apiPath}?${params}`, {
    body: bytes,
    contentType: 'application/octet-stream',
  }));
  const app = out.app || {};
  const version = app.version ? ` ${app.version}${app.build && app.build !== app.version ? ` (${app.build})` : ''}` : '';
  console.log(out.url);
  console.error(`${app.name || out.slug}${version} · ${out.type}`);
  // In a body: long notes do not fit in a URL, and URLs end up in proxy logs.
  if (releaseNotes) await apiJson('PATCH', `/api/artifacts/${out.slug}`, { releaseNotes });
  return out;
}

const { values: opts, positionals } = parseOptions({
  options: {
    url: { type: 'string' },
    key: { type: 'string' },
    slug: { type: 'string' },
    title: { type: 'string' },
    tags: { type: 'string' },
    tag: { type: 'string' },
    project: { type: 'string' },
    description: { type: 'string' },
    'og-image': { type: 'string' },
    expires: { type: 'string' },
    ttl: { type: 'string' },
    replace: { type: 'boolean' },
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
    clear: { type: 'boolean' },
    help: { type: 'boolean', short: 'h' },
    version: { type: 'boolean' },
  },
  allowPositionals: true,
});

const [command, ...args] = positionals;

if (opts.help) {
  console.log(USAGE);
  process.exit(0);
}
if (opts.version) {
  const { version } = JSON.parse(await fs.readFile(new URL('./package.json', import.meta.url), 'utf8'));
  console.log(version);
  process.exit(0);
}
if (!command) {
  console.log(USAGE);
  process.exit(1);
}

if (opts.replace && command !== 'deploy') fail('--replace requires deploy');
if (opts.ttl !== undefined) {
  if (!['publish', 'deploy', 'rotate'].includes(command)) fail('--ttl requires publish, deploy, or rotate');
  if (!opts.ttl) fail('--ttl requires a number of days or never');
}

const url = (opts.url || process.env.ARTIFACTS_URL || '').replace(/\/$/, '');
const key = opts.key || process.env.ARTIFACTS_API_KEY;

async function request(apiPath, options) {
  if (!url) fail('Pass --url or set ARTIFACTS_URL to the server address.');
  try {
    return await fetch(url + apiPath, options);
  } catch {
    fail(`Check ARTIFACTS_URL because the server at ${url} could not be reached.`);
  }
}

function failResponse(res, body) {
  if (res.status === 401) fail('Check ARTIFACTS_API_KEY because the server refused your key.');
  if (res.status === 403 && body.includes('requires \\"')) fail('This command needs an API key with permission to run it.');
  fail(`${res.status} ${res.statusText}: ${body.trim()}`);
}

async function api(method, apiPath, { body, contentType, auth = true } = {}) {
  if (auth && !key) fail('API key required: pass --key or set ARTIFACTS_API_KEY');
  const headers = {};
  if (auth) headers.authorization = `Bearer ${key}`;
  if (contentType) headers['content-type'] = contentType;
  const res = await request(apiPath, { method, headers, body });
  if (res.status === 401) failResponse(res, '');
  const text = await res.text();
  if (!res.ok) failResponse(res, text);
  return text;
}

async function apiJson(method, apiPath, body) {
  const text = await api(method, apiPath, {
    body: body === undefined ? undefined : JSON.stringify(body),
    contentType: body === undefined ? undefined : 'application/json',
  });
  return JSON.parse(text);
}

function isZip(bytes) {
  try {
    new AdmZip(bytes).getEntries();
    return true;
  } catch {
    return false;
  }
}

function fail(message) {
  console.error(`artifacts: ${message.replace(/[\r\n]+/g, ' ')}`);
  process.exit(1);
}

function parseOptions(options) {
  try {
    return parseArgs(options);
  } catch (err) {
    fail(err.message);
  }
}

function readInputError(err, file) {
  if (err.code === 'ENOENT' || err.code === 'ENOTDIR') fail(`No file called ${file} here.`);
  fail(`Can't read ${file}. Check the path and permissions.`);
}

function readInput(file) {
  return fs.readFile(file).catch((err) => readInputError(err, file));
}

function inferType(file) {
  if (opts.type) return opts.type;
  const type = EXT_TYPES[path.extname(file).toLowerCase()];
  if (!type) fail(`cannot infer type from "${file}": pass --type html|jsx|tsx|md|bpmn|pdf|redirect|${APP_TYPES.join('|')}`);
  return type;
}

// The API takes PDF bytes as base64 in the same field as text uploads.
function publishContent(bytes, type) {
  return bytes.toString(type === 'pdf' ? 'base64' : 'utf8');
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

// Upload a PNG, JPEG or WebP as the artifact's preview image. The bytes are checked here too, so
// a wrong file fails before it is sent rather than as a 400 after the upload.
async function uploadPreviewImage(slug, file) {
  const bytes = await readInput(file);
  const type = sniffImageType(bytes);
  if (!type) fail(`${file} is not a PNG, JPEG or WebP image`);
  if (bytes.length > PREVIEW_MAX_BYTES) fail(`${file} is over the 2 MB preview limit`);
  await api('PUT', `/api/artifacts/${encodeURIComponent(slug)}/preview`, { body: bytes, contentType: type });
  console.error(`${slug} preview image set from ${file}`);
}

function parseBool(value, name) {
  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  fail(`${name} must be true or false`);
}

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
    if (isAppType(publishType)) {
      await sendAppBuild('POST', '/api/artifacts/app', args[0], bytes, publishType, {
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
      }).then((out) => opts.preview && uploadPreviewImage(out.slug, opts.preview));
      break;
    }
    if (opts.notes) fail('--notes only applies to app builds');
    const query = new URLSearchParams({ filename: path.basename(args[0]) });
    const out = await apiJson('POST', `/api/artifacts?${query}`, {
      content: publishContent(bytes, publishType),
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
    });
    console.log(out.url);
    for (const warning of out.warnings ?? []) console.error(warning);
    if (opts.preview) await uploadPreviewImage(out.slug, opts.preview);
    if (opts.description || opts['og-image']) await warnUnreachablePreview(out.slug);
    break;
  }

  case 'deploy': {
    need(1, '<dir|zip> [--slug s [--replace]] [--ttl days|never]');
    if (opts.replace) {
      if (!opts.slug || !/^[a-z0-9][a-z0-9-]{2,63}$/.test(opts.slug)) fail('--replace requires a valid --slug');
      const extra = Object.keys(opts).find((k) => !['url', 'key', 'slug', 'replace', 'ttl'].includes(k));
      if (extra) fail(`--replace keeps existing settings. Omit --${extra}`);
    }
    const target = args[0];
    let zipBuffer;
    if ((await fs.stat(target).catch((err) => readInputError(err, target))).isDirectory()) {
      const zip = new AdmZip();
      zip.addLocalFolder(target);
      zipBuffer = zip.toBuffer();
    } else {
      zipBuffer = await readInput(target);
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
    if (opts.password) params.set('password', opts.password);
    const qs = params.size ? `?${params}` : '';
    const endpoint = opts.replace ? `/api/artifacts/${opts.slug}/zip` : '/api/artifacts/zip';
    const out = JSON.parse(await api(opts.replace ? 'PUT' : 'POST', endpoint + qs, {
      body: zipBuffer,
      contentType: 'application/zip',
    }));
    // A file count appended to a captured ?k= URL becomes part of the token.
    if (out.visibility === 'public') console.log(`${out.url} (${out.files} files)`);
    else console.log(out.url);
    break;
  }

  case 'update': {
    need(2, '<slug> <file> [--title t] [--type t]');
    const bytes = await readInput(args[1]);
    const updateType = inferType(args[1]);
    if (isAppType(updateType)) {
      await sendAppBuild('PUT', `/api/artifacts/${args[0]}/app`, args[1], bytes, updateType, {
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
    const query = new URLSearchParams({ filename: path.basename(args[1]) });
    const out = await apiJson('PUT', `/api/artifacts/${args[0]}?${query}`, {
      content: publishContent(bytes, updateType),
      type: updateType,
      ...(opts.title && { title: opts.title }),
      ...(opts.tags !== undefined && { tags: opts.tags }),
      ...(opts.project !== undefined && { project: opts.project }),
      ...(opts.description !== undefined && { description: opts.description }),
      ...(opts['og-image'] !== undefined && { ogImage: opts['og-image'] }),
      ...(opts.visibility !== undefined && { visibility: opts.visibility }),
      ...(opts.password !== undefined && { password: opts.password }),
    });
    console.log(out.url);
    for (const warning of out.warnings ?? []) console.error(warning);
    if (opts.description || opts['og-image']) await warnUnreachablePreview(out.slug);
    break;
  }

  case 'list': {
    const params = new URLSearchParams();
    if (opts.tag) params.set('tag', opts.tag);
    if (opts.project) params.set('project', opts.project);
    const qs = params.size ? `?${params}` : '';
    const artifacts = await apiJson('GET', `/api/artifacts${qs}`);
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
    break;
  }

  case 'rename': {
    need(2, '<slug> <new-slug>');
    const out = await apiJson('PATCH', `/api/artifacts/${args[0]}`, { slug: args[1] });
    console.log(out.url);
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
    console.log(out.url); // tokened link for private/password, bare for public
    break;
  }

  case 'rotate': {
    need(1, '<slug> [--ttl days|never]');
    const out = await apiJson('PATCH', `/api/artifacts/${args[0]}`, { rotateToken: true, ttl: opts.ttl });
    console.log(out.url); // fresh link; every previously shared link now 404s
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
    console.log(JSON.stringify(out, null, 2));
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
    await apiJson('DELETE', `/api/artifacts/${args[0]}`);
    console.log(`${args[0]} deleted`);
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
    if (opts.output) {
      await fs.writeFile(opts.output, body);
      console.log(opts.output);
    } else {
      process.stdout.write(body);
    }
    break;
  }

  case 'qr': {
    need(1, '<slug> [--png] [--scale n] [--margin n] [-o file]');
    if (!key) fail('API key required: pass --key or set ARTIFACTS_API_KEY');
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
      process.stdout.write(body.toString('utf8'));
    }
    break;
  }

  default:
    fail(`Unknown command "${command}".`);
}
