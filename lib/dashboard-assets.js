// The dashboard is public/index.html plus the files it names under /dashboard/. Both are read once,
// at boot, and each file is renamed after its content, so a browser never needs to ask about it again.
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { brotliCompress, constants, gzip } from 'node:zlib';

const pack = { br: promisify(brotliCompress), gzip: promisify(gzip) };
const OPTIONS = { br: { params: { [constants.BROTLI_PARAM_QUALITY]: 9 } }, gzip: { level: 9 } };
// Made on the first request that takes it, then kept: a start does not wait for it.
export function packed(asset, encoding) {
  asset[encoding] ??= pack[encoding](asset.body, OPTIONS[encoding]);
  return asset[encoding];
}

const TYPES = { css: 'text/css; charset=utf-8', js: 'text/javascript; charset=utf-8' };
const REFERENCE = /\/dashboard\/([a-z-]+)\.(css|js)(?=")/g;
// Code the server imports and the page runs too: one source, served without its `export` words.
const SHARED = { 'search.js': '../lib/search.js' };

export async function loadDashboard(publicDir) {
  const page = await fs.readFile(path.join(publicDir, 'index.html'), 'utf8');
  const assets = new Map();
  const names = new Map();
  for (const [reference, name, ext] of page.matchAll(REFERENCE)) {
    const shared = SHARED[`${name}.${ext}`];
    const body = shared
      ? Buffer.from((await fs.readFile(path.join(publicDir, shared), 'utf8')).replace(/^export /gm, ''))
      : await fs.readFile(path.join(publicDir, 'dashboard', `${name}.${ext}`));
    const file = `${name}.${crypto.createHash('sha256').update(body).digest('hex').slice(0, 12)}.${ext}`;
    assets.set(file, { body, type: TYPES[ext] });
    names.set(reference, `/dashboard/${file}`);
  }
  return { html: page.replace(REFERENCE, (reference) => names.get(reference)), assets };
}
