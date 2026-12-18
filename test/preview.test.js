import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';

import { chromiumArgs, cleanPreview, findChromium, sniffImageType } from '../lib/preview.js';

const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
const JPEG = Buffer.from('ffd8ffe000104a4649460001', 'hex');
const WEBP = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBPVP8 ')]);

test('sniffImageType reads the magic bytes, not a claim', () => {
  assert.equal(sniffImageType(PNG), 'image/png');
  assert.equal(sniffImageType(JPEG), 'image/jpeg');
  assert.equal(sniffImageType(WEBP), 'image/webp');
  // SVG would run script on the dashboard origin if it were ever served back.
  assert.equal(sniffImageType(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>')), null);
  // A RIFF that is not WebP (a WAV) must not pass as an image.
  assert.equal(sniffImageType(Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WAVEfmt ')])), null);
  assert.equal(sniffImageType(PNG.subarray(0, 8)), null);
});

test('cleanPreview passes only known fields of a servable type', () => {
  const stored = { type: 'image/png', size: 10, updatedAt: 'x', source: 'auto', path: '../../etc' };
  assert.deepEqual(cleanPreview(stored), { type: 'image/png', size: 10, updatedAt: 'x', source: 'auto' });
  assert.equal(cleanPreview({ type: 'image/svg+xml', size: 1 }), null);
  assert.equal(cleanPreview({ type: 'toString' }), null);
});

test('findChromium: off, auto, a bare name, a path', () => {
  const bins = new Set(['/usr/bin/chromium-browser', '/opt/chrome/chrome', '/usr/local/bin/google-chrome']);
  const env = { pathEnv: ['/usr/local/bin', '/usr/bin'].join(path.delimiter), isExecutable: (f) => bins.has(f) };
  for (const off of [undefined, '', '0', 'off', 'false']) assert.equal(findChromium(off, env), null);
  // auto walks the names in order, not the PATH entries: chromium-browser beats google-chrome.
  assert.equal(findChromium('auto', env), '/usr/bin/chromium-browser');
  assert.equal(findChromium('google-chrome', env), '/usr/local/bin/google-chrome');
  assert.equal(findChromium('/opt/chrome/chrome', env), '/opt/chrome/chrome');
  assert.equal(findChromium('/opt/missing/chrome', env), null);
  assert.equal(findChromium('auto', { ...env, isExecutable: () => false }), null);
});

test('chromiumArgs: fresh profile, fixed size, URL last, sandbox only dropped on request', () => {
  const args = chromiumArgs({ url: 'http://127.0.0.1:3000/_preview/t', out: '/tmp/x/shot.png', profileDir: '/tmp/x/p' });
  assert.equal(args.at(-1), 'http://127.0.0.1:3000/_preview/t');
  assert.ok(args.includes('--user-data-dir=/tmp/x/p'));
  assert.ok(args.includes('--screenshot=/tmp/x/shot.png'));
  assert.ok(args.includes('--window-size=1200,750'));
  assert.ok(!args.includes('--no-sandbox'));
  assert.ok(chromiumArgs({ url: 'u', out: 'o', profileDir: 'p', noSandbox: true }).includes('--no-sandbox'));
});
