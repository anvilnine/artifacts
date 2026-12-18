// Preview images: the picture a dashboard card shows for an artifact.
//
// Two ways one gets there. A person uploads one (PUT /api/artifacts/:slug/preview), or, when the
// operator points PREVIEW_CHROMIUM at a Chromium binary, the server screenshots the artifact
// after each publish. Everything here is the part that needs no server and no browser: what
// counts as an image, where it is stored, how the binary is found and what it is run with. The
// one function that does start a browser, renderScreenshot, is kept small and is exercised by
// hand, since CI has no Chromium.

import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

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
// or storage from one artifact is there when the next one loads. Everything that would phone
// home (sync, component updates, background networking) is off. The virtual time budget lets
// timers and the first round of script settle before the picture is taken, without a real wait.
// Chromium refuses to start as root with its sandbox on, which is how a container usually runs
// it, so the caller passes noSandbox there.
export function chromiumArgs({ url, out, profileDir, noSandbox = false, size = PREVIEW_SIZE }) {
  return [
    '--headless',
    '--disable-gpu',
    '--hide-scrollbars',
    '--mute-audio',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-dev-shm-usage',
    ...(noSandbox ? ['--no-sandbox'] : []),
    `--user-data-dir=${profileDir}`,
    `--window-size=${size.width},${size.height}`,
    '--virtual-time-budget=4000',
    `--screenshot=${out}`,
    url,
  ];
}

function lastLine(text) {
  const lines = String(text).split('\n').map((l) => l.trim()).filter(Boolean);
  return lines.at(-1)?.slice(0, 300) || '';
}

// Run the browser once and return the PNG it wrote. Killed, with every process it started, when
// it runs past timeoutMs. The temp directory (profile and picture) is removed either way.
export async function renderScreenshot({ binary, url, timeoutMs = RENDER_TIMEOUT_MS, noSandbox = false }) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'dropkiln-preview-'));
  try {
    const out = path.join(dir, 'shot.png');
    const args = chromiumArgs({ url, out, profileDir: path.join(dir, 'profile'), noSandbox });
    await new Promise((resolve, reject) => {
      // Its own process group, so a timeout can take down the renderer and GPU children too.
      const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'], detached: true });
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
        reject(err);
      });
      child.on('exit', (code, signal) => {
        clearTimeout(timer);
        // Anything it left behind goes with it.
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {}
        if (timedOut) return reject(new Error(`timed out after ${timeoutMs / 1000}s`));
        if (code !== 0) return reject(new Error(`exited with ${code ?? signal}: ${lastLine(stderr)}`));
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
