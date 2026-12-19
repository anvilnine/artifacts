// Preview images: the picture a dashboard card shows for an artifact.
//
// Two ways one gets there. A person uploads one (PUT /api/artifacts/:slug/preview), or, when the
// operator points PREVIEW_CHROMIUM at a Chromium binary, the server screenshots the artifact
// after each publish. Everything here is the part that needs no server and no browser: what
// counts as an image, where it is stored, how the binary is found and what it is run with. The
// one function that does start a browser, renderScreenshot, is kept small. CI drives it with
// test/helpers/fake-chromium.js in place of a browser.

import { spawn } from 'node:child_process';
import { accessSync, constants, rmSync, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';

// Big enough for a full-bleed 1200x750 PNG of a busy page, small enough that the list of cards
// on a dashboard does not turn into a 50 MB download.
export const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;

// The three raster types a preview may be, and the extension each is stored under. Never SVG:
// it is a document that can carry script, and a preview is served from the dashboard's origin.
export const PREVIEW_TYPES = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
};

// Types a headless browser can draw from their own page. pdf, redirect and app builds have
// nothing of their own to draw (a viewer, a Location header, an install page).
export const AUTO_PREVIEW_TYPES = new Set(['html', 'jsx', 'tsx', 'md', 'bpmn', 'zip']);

// A render that takes longer than this is killed. A page that is still loading after 20s would
// not have made a useful picture anyway.
export const RENDER_TIMEOUT_MS = 20_000;

// What PREVIEW_CHROMIUM=auto looks for on PATH, in this order.
export const CHROMIUM_NAMES = ['chromium', 'chromium-browser', 'google-chrome'];

export const PREVIEW_SIZE = { width: 1200, height: 750 };

// Every render works in a temp directory with this prefix (profile, HOME, the picture).
export const RENDER_DIR_PREFIX = 'dropkiln-preview-';

// The hosts a render may reach besides the server's own loopback port: the CDNs the artifact CSP
// (server.js ARTIFACT_CSP) and the viewer shells load from, so a picture looks like the page a
// viewer gets. PREVIEW_ALLOW_HOSTS replaces the list; set it empty for loopback only.
export const DEFAULT_PREVIEW_ALLOW_HOSTS = [
  'esm.sh',
  'cdn.tailwindcss.com',
  'cdn.jsdelivr.net',
  'unpkg.com',
  'cdnjs.cloudflare.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com',
];

// Hosts a type's shell cannot draw anything without: the jsx shell compiles with Babel from
// jsDelivr and imports React from esm.sh, the bpmn shell loads bpmn-js from jsDelivr. When the
// allowlist leaves one out, the render could only ever store a blank page or the shell's "did
// not load" message, so the type is not rendered at all and keeps the dashboard's drawn
// miniature. md and html only lose fonts or a mermaid diagram, and still render.
export const AUTO_PREVIEW_NEEDS = {
  jsx: ['cdn.jsdelivr.net', 'esm.sh'],
  tsx: ['cdn.jsdelivr.net', 'esm.sh'],
  bpmn: ['cdn.jsdelivr.net'],
};

export function shellCanRender(type, allowHosts) {
  return (AUTO_PREVIEW_NEEDS[type] || []).every((h) => allowHosts.includes(h));
}

const HOST_LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOST_RE = new RegExp(`^${HOST_LABEL}(?:\\.${HOST_LABEL})+$`);

// PREVIEW_ALLOW_HOSTS -> { hosts, rejected }. Exact DNS names only: a wildcard, a port, an IP
// literal or a single-label name (localhost, an internal short name) is refused, since each would
// hand the renderer back the network position the lock takes away.
export function parseAllowHosts(value) {
  if (value === undefined || value === null) return { hosts: [...DEFAULT_PREVIEW_ALLOW_HOSTS], rejected: [] };
  const hosts = [];
  const rejected = [];
  for (const raw of String(value).split(',')) {
    const host = raw.trim().toLowerCase();
    if (!host) continue;
    if (HOST_RE.test(host) && !/^[\d.]+$/.test(host)) {
      if (!hosts.includes(host)) hosts.push(host);
    } else {
      rejected.push(raw.trim());
    }
  }
  return { hosts, rejected };
}

// The image type the bytes say they are, or null. The Content-Type header is a claim; these are
// the magic numbers each format is required to start with.
export function sniffImageType(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return 'image/png';
  }
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg';
  if (buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') {
    return 'image/webp';
  }
  return null;
}

// `image/PNG; charset=x` -> `image/png`.
export function mediaType(header) {
  return String(header || '').split(';')[0].trim().toLowerCase();
}

export function previewKey(slug, type) {
  return `${slug}/preview.${PREVIEW_TYPES[type]}`;
}

// The stored record, rebuilt from known fields only, so a hand-edited meta.json cannot push
// anything else into the list API through this field. Null when it does not describe a preview
// this build can serve.
export function cleanPreview(p) {
  if (!p || typeof p !== 'object' || !Object.hasOwn(PREVIEW_TYPES, p.type)) return null;
  return {
    type: p.type,
    size: Number.isFinite(p.size) ? p.size : 0,
    updatedAt: typeof p.updatedAt === 'string' ? p.updatedAt : null,
    source: p.source === 'auto' ? 'auto' : 'upload',
  };
}

function defaultIsExecutable(file) {
  try {
    accessSync(file, constants.X_OK);
    return statSync(file).isFile();
  } catch {
    return false;
  }
}

// Resolve PREVIEW_CHROMIUM to a binary, or null for "automatic previews are off".
//   unset, empty, 0, off, false -> off
//   auto                         -> the first of CHROMIUM_NAMES found on PATH
//   a bare name (chromium)       -> that name on PATH
//   a path                       -> that file, if it is executable
export function findChromium(setting, { pathEnv = process.env.PATH || '', isExecutable = defaultIsExecutable } = {}) {
  const value = String(setting ?? '').trim();
  if (!value || ['0', 'off', 'false', 'no'].includes(value.toLowerCase())) return null;
  const onPath = (name) => {
    for (const dir of pathEnv.split(path.delimiter)) {
      if (!dir) continue;
      const candidate = path.join(dir, name);
      if (isExecutable(candidate)) return candidate;
    }
    return null;
  };
  if (value.toLowerCase() === 'auto') {
    for (const name of CHROMIUM_NAMES) {
      const found = onPath(name);
      if (found) return found;
    }
    return null;
  }
  if (!value.includes('/') && !value.includes('\\')) return onPath(value);
  return isExecutable(value) ? value : null;
}

// The command line for one screenshot. A fresh profile directory per render, so no cookie, cache
// or storage from one artifact is there when the next one loads. The virtual time budget lets
// timers and the first round of script settle before the picture is taken, without a real wait.
// Chromium refuses to start as root with its sandbox on, which is how a container usually runs
// it, so the caller passes noSandbox there.
//
// The network lock. The page is untrusted and the browser sits where the server sits, so a page
// that navigates itself to 127.0.0.1:6379, a private address or 169.254.169.254 would hand the
// publisher a picture of it; CSP limits sub-resources, not navigation. So every request goes to
// a proxy that refuses everything (deadProxyPort), except the ones the bypass list names: the
// server's own host:port from `url`, and the exact hosts in allowHosts. `<-loopback>` removes
// Chromium's built-in loopback bypass, so localhost and other loopback ports hit the dead proxy
// too. The resolver rule is a second wall: a name that escapes the proxy somehow does not
// resolve. WebRTC is held to proxied UDP, which here means none. Everything that would phone
// home (network time, sync, component updates, crash reports, pings) is off as well.
export function chromiumArgs({
  url,
  out,
  profileDir,
  deadProxyPort,
  allowHosts = [],
  crashDir,
  noSandbox = false,
  size = PREVIEW_SIZE,
  virtualTime = true,
}) {
  const own = new URL(url);
  if (own.hostname !== '127.0.0.1') {
    throw new Error('a render only ever opens the server\'s own loopback address');
  }
  if (!Number.isInteger(deadProxyPort) || deadProxyPort <= 0) throw new Error('deadProxyPort is required');
  const bypass = ['<-loopback>', own.host, ...allowHosts];
  const resolve = ['MAP * ~NOTFOUND', 'EXCLUDE 127.0.0.1', ...allowHosts.map((h) => `EXCLUDE ${h}`)];
  return [
    '--headless',
    '--disable-gpu',
    '--hide-scrollbars',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-default-apps',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-client-side-phishing-detection',
    '--disable-domain-reliability',
    '--disable-breakpad',
    '--disable-crash-reporter',
    '--no-pings',
    '--metrics-recording-only',
    '--disable-features=NetworkTimeServiceQuerying,OptimizationHints,Translate,MediaRouter,AutofillServerCommunication',
    '--disable-dev-shm-usage',
    `--proxy-server=http://127.0.0.1:${deadProxyPort}`,
    `--proxy-bypass-list=${bypass.join(';')}`,
    `--host-resolver-rules=${resolve.join(', ')}`,
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    ...(crashDir ? [`--crash-dumps-dir=${crashDir}`] : []),
    ...(noSandbox ? ['--no-sandbox'] : []),
    `--user-data-dir=${profileDir}`,
    `--window-size=${size.width},${size.height}`,
    ...(virtualTime ? ['--virtual-time-budget=4000'] : []),
    `--screenshot=${out}`,
    // The DOM goes to stdout in the same run, so a shell's data-render-failed marker (set when
    // its viewer did not load) can be read without a DevTools connection.
    // Without a virtual time budget, dumping the DOM can exit before the screenshot.
    ...(virtualTime ? ['--dump-dom'] : []),
    url,
  ];
}

// True when a PNG is one flat colour: what a page that drew nothing (a jsx artifact whose CDN
// did not answer, a blank body) screenshots as. Decodes 8-bit greyscale, RGB, palette, grey+alpha
// and RGBA, non-interlaced, which is what Chromium writes; anything else answers false, so an
// unusual but real picture is never thrown away.
export function isFlatPng(buf) {
  if (!Buffer.isBuffer(buf) || sniffImageType(buf) !== 'image/png') return false;
  let pos = 8;
  let ihdr = null;
  const idat = [];
  while (pos + 8 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    const data = buf.subarray(pos + 8, pos + 8 + len);
    if (type === 'IHDR') ihdr = data;
    else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
    pos += 12 + len;
  }
  if (!ihdr || ihdr.length < 13 || !idat.length) return false;
  const width = ihdr.readUInt32BE(0);
  const height = ihdr.readUInt32BE(4);
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ihdr[9]];
  if (ihdr[8] !== 8 || !channels || ihdr[12] !== 0 || !width || !height) return false;
  let raw;
  try {
    raw = zlib.inflateSync(Buffer.concat(idat));
  } catch {
    return false;
  }
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return false;
  let prev = Buffer.alloc(stride);
  let first = null;
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const line = Buffer.from(raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? line[i - channels] : 0;
      const b = prev[i];
      const c = i >= channels ? prev[i - channels] : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) return false;
      line[i] = (line[i] + add) & 0xff;
    }
    first ??= line.subarray(0, channels);
    for (let i = 0; i < stride; i += channels) {
      if (line.compare(first, 0, channels, i, i + channels) !== 0) return false;
    }
    prev = line;
  }
  return true;
}

// The proxy every render's traffic is sent to: a loopback listener that drops each connection the
// moment it opens, so Chromium fails the request at once. Owned by this process rather than a
// port that is merely assumed closed (port 9 answers on a host that runs discard). Started on
// first use, unref'd so it never holds the process open.
let deadProxy = null;
export function deadProxyPort() {
  deadProxy ??= new Promise((resolve, reject) => {
    const server = net.createServer((socket) => socket.destroy());
    server.on('error', (err) => {
      deadProxy = null;
      reject(err);
    });
    server.listen(0, '127.0.0.1', () => {
      server.unref();
      resolve(server.address().port);
    });
  });
  return deadProxy;
}

// The process groups of renders still running, each with its temp directory. A render's
// browser is detached into its own group so a timeout can take all of it down, which also means
// it outlives this process unless someone kills it: the server calls killRenderers on exit and
// on SIGTERM/SIGINT. Synchronous, because an exit handler gets no second turn of the loop.
const liveRenderers = new Map();

export function killRenderers() {
  for (const [pid, dir] of liveRenderers) {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {}
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  liveRenderers.clear();
}

// Render directories a previous process left behind when it died mid-render. Anything older
// than twice the render timeout cannot belong to a live render, here or in another process
// sharing the temp directory.
export async function sweepRenderDirs({ tmp = os.tmpdir(), olderThanMs = 2 * RENDER_TIMEOUT_MS, now = Date.now() } = {}) {
  let names;
  try {
    names = await fs.readdir(tmp);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!name.startsWith(RENDER_DIR_PREFIX)) continue;
    const dir = path.join(tmp, name);
    try {
      const st = await fs.stat(dir);
      if (!st.isDirectory() || now - st.mtimeMs < olderThanMs) continue;
      await fs.rm(dir, { recursive: true, force: true });
      removed += 1;
    } catch {}
  }
  return removed;
}

function lastLine(text) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.at(-1)?.slice(0, 300) || '';
}

// Only standalone pages can use the screenshot-only retry. Viewer shells need the DOM
// to tell us when a required script failed to load.
export async function renderWithFallback(type, capture) {
  if (type !== 'html' && type !== 'zip') {
    return capture({ virtualTime: true, timeoutMs: RENDER_TIMEOUT_MS });
  }
  const fallbackMs = 8000;
  try {
    return await capture({ virtualTime: true, timeoutMs: RENDER_TIMEOUT_MS - fallbackMs });
  } catch (err) {
    if (err.code !== 'ETIMEDOUT') throw err;
    return capture({ virtualTime: false, timeoutMs: fallbackMs });
  }
}

// Run the browser once and return the PNG it wrote. Killed, with every process it started, when
// it runs past timeoutMs. The temp directory (profile, HOME and picture) is removed either way.
export async function renderScreenshot({
  binary,
  url,
  allowHosts = [],
  timeoutMs = RENDER_TIMEOUT_MS,
  virtualTime = true,
  noSandbox = false,
}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), RENDER_DIR_PREFIX));
  try {
    const out = path.join(dir, 'shot.png');
    let dom = '';
    const args = chromiumArgs({
      url,
      out,
      virtualTime,
      profileDir: path.join(dir, 'profile'),
      crashDir: path.join(dir, 'crash'),
      deadProxyPort: await deadProxyPort(),
      allowHosts,
      noSandbox,
    });
    // HOME and the XDG dirs point into the temp directory, so nothing the browser writes on its
    // own account (crashpad settings, font caches, a stray config dir) lands in the server's HOME.
    const env = {
      ...process.env,
      HOME: dir,
      XDG_CONFIG_HOME: path.join(dir, 'config'),
      XDG_CACHE_HOME: path.join(dir, 'cache'),
      XDG_DATA_HOME: path.join(dir, 'data'),
    };
    await new Promise((resolve, reject) => {
      // Its own process group, so a timeout can take down the renderer and GPU children too.
      const child = spawn(binary, args, { stdio: ['ignore', 'pipe', 'pipe'], detached: true, env });
      if (child.pid) liveRenderers.set(child.pid, dir);
      // Only the opening <html> tag matters, but stdout is read to the end so a big page cannot
      // fill the pipe and stall the browser.
      child.stdout.on('data', (d) => {
        if (dom.length < 8000) dom += d;
      });
      const killGroup = () => {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      };
      let stderr = '';
      let timedOut = false;
      child.stderr.on('data', (d) => {
        if (stderr.length < 8000) stderr += d;
      });
      const timer = setTimeout(() => {
        timedOut = true;
        killGroup();
      }, timeoutMs);
      child.on('error', (err) => {
        clearTimeout(timer);
        liveRenderers.delete(child.pid);
        reject(err);
      });
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        // Anything it left behind goes with it.
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {}
        liveRenderers.delete(child.pid);
        if (timedOut) {
          const error = new Error(`timed out after ${timeoutMs / 1000}s`);
          error.code = 'ETIMEDOUT';
          return reject(error);
        }
        if (code !== 0) return reject(new Error(`exited with ${code ?? signal}: ${lastLine(stderr)}`));
        if (/^\s*(?:<!doctype[^>]*>\s*)?<html\b[^>]*\sdata-render-failed\b/i.test(dom)) {
          return reject(new Error('the page reported that its viewer did not load'));
        }
        resolve();
      });
    });
    try {
      return await fs.readFile(out);
    } catch {
      throw new Error('the browser exited without writing a screenshot');
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

// One render at a time, in arrival order. A slug that is already waiting is not queued twice:
// the waiting run will read the latest content when it starts. Once a run has started, a new
// push queues a fresh one, since the content may have changed under it.
export function createSerialQueue() {
  const waiting = new Map();
  let tail = Promise.resolve();
  return {
    push(key, task) {
      if (waiting.has(key)) return waiting.get(key);
      const run = tail.then(() => {
        waiting.delete(key);
        return task();
      });
      tail = run.catch(() => {});
      waiting.set(key, run);
      return run;
    },
  };
}
