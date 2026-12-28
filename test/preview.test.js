import { test } from 'node:test';
import assert from 'node:assert/strict';

import zlib from 'node:zlib';

import {
  RENDER_TIMEOUT_MS, chromiumArgs, cleanPreview, createSerialQueue, isFlatPng, parseAllowHosts, renderWithFallback, sniffImageType,
} from '../lib/preview.js';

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

// The SSRF lock: everything but the server's own port and the allowlist goes to a dead proxy.
test('chromiumArgs sends every request but loopback-self and the allowlist to the dead proxy', () => {
  const args = chromiumArgs({
    url: 'http://127.0.0.1:3000/_preview/t', out: 'o', profileDir: 'p', deadProxyPort: 4100, allowHosts: ['esm.sh'],
  });
  assert.ok(args.includes('--proxy-server=http://127.0.0.1:4100'));
  assert.ok(args.includes('--proxy-bypass-list=<-loopback>;127.0.0.1:3000;esm.sh'));
  assert.ok(args.includes('--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE esm.sh'));
  assert.throws(() => chromiumArgs({ url: 'http://10.0.0.5/', out: 'o', profileDir: 'p', deadProxyPort: 4100 }));
});

// An allowlist entry that is a wildcard, IP or bare name would reopen the internal network.
test('parseAllowHosts keeps exact DNS names only', () => {
  assert.deepEqual(parseAllowHosts(''), { hosts: [], rejected: [] });
  const { hosts, rejected } = parseAllowHosts('CDN.example.com, *.example.com, 169.254.169.254, localhost, a.io:80');
  assert.deepEqual(hosts, ['cdn.example.com']);
  assert.equal(rejected.length, 4);
});

// A w x h RGB PNG from rows of pixels, every row written with the Sub filter (CRCs left zero).
function png(rows) {
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(rows[0].length, 0);
  ihdr.writeUInt32BE(rows.length, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const raw = Buffer.concat(rows.map((row) => Buffer.from([1, ...row.flatMap((px, i) => px.map((v, c) => (v - (i ? row[i - 1][c] : 0)) & 255))])));
  return Buffer.concat([PNG.subarray(0, 8), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

// A page that drew nothing screenshots as one colour; storing it would hide the drawn miniature.
test('isFlatPng spots a one-colour screenshot and keeps one with a single different pixel', () => {
  const white = [255, 255, 255];
  const flat = Array.from({ length: 3 }, () => [white, white, white, white]);
  assert.equal(isFlatPng(png(flat)), true);
  const dot = flat.map((row) => row.slice());
  dot[2][3] = [254, 255, 255];
  assert.equal(isFlatPng(png(dot)), false);
});

test('a stuck virtual clock gets one normal capture, other failures stop immediately', async () => {
  const calls = [];
  const result = await renderWithFallback('zip', async ({ virtualTime, timeoutMs }) => {
    calls.push({ virtualTime, timeoutMs });
    if (virtualTime) throw Object.assign(new Error('render timeout'), { code: 'ETIMEDOUT' });
    const args = chromiumArgs({ url: 'http://127.0.0.1:3000/_preview/t', virtualTime, deadProxyPort: 4100 });
    assert.ok(!args.some(arg => arg.startsWith('--virtual-time-budget') || arg === '--dump-dom'));
    return 'captured';
  });
  assert.equal(result, 'captured');
  assert.deepEqual(calls.map(c => c.virtualTime), [true, false]);
  assert.ok(calls[0].timeoutMs + calls[1].timeoutMs <= RENDER_TIMEOUT_MS);
  let attempts = 0;
  await assert.rejects(renderWithFallback('html', async () => {
    attempts++;
    throw new Error('viewer failed');
  }), /viewer failed/);
  assert.equal(attempts, 1);
  await assert.rejects(renderWithFallback('jsx', async ({ virtualTime }) => {
    assert.ok(virtualTime);
    throw Object.assign(new Error('viewer timeout'), { code: 'ETIMEDOUT' });
  }), /viewer timeout/);
});

test('a requested preview jumps the queue, runs once and keeps background renders moving', async () => {
  const q = createSerialQueue();
  const calls = [];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const busy = q.push('busy', async () => { calls.push('busy'); started.resolve(); await release.promise; });
  await started.promise;
  const add = (key, requested = false) => q.push(key, async () => { calls.push(key); return key; }, { requested });
  const a = add('a'), b = add('b'), c = add('c'), again = add('busy');
  // Repeated clicks must share the waiting job, never start a second render.
  assert.equal(add('c', true), c);
  assert.equal(add('c'), c);
  assert.equal(add('c', true), c);
  const failed = assert.rejects(q.push('fail', () => { calls.push('fail'); throw new Error('crash'); }, { requested: true }), /crash/);
  const d = add('d', true);
  release.resolve();
  await Promise.all([busy, a, b, c, again, failed, d]);
  assert.deepEqual(calls, ['busy', 'c', 'a', 'fail', 'b', 'd', 'busy']);
  assert.equal(await add('end'), 'end');
});

test('a click never makes a waiting preview render later', async () => {
  const q = createSerialQueue();
  const calls = [];
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const busy = q.push('busy', async () => { started.resolve(); await release.promise; });
  await started.promise;
  const jobs = ['A', 'B', 'C', 'D', 'E', 'F'].map((key) => q.push(key, async () => { calls.push(key); }));
  // A was first in line; clicking it after D, E and F must not push it behind them.
  for (const key of ['D', 'E', 'F', 'A']) assert.equal(q.push(key, () => assert.fail('duplicate'), { requested: true }), jobs['ABCDEF'.indexOf(key)]);
  release.resolve();
  await Promise.all([busy, ...jobs]);
  assert.deepEqual(calls, ['D', 'A', 'E', 'B', 'F', 'C']);
});

test('an update keeps its background turn even if the file was clicked first', async () => {
  const q = createSerialQueue();
  const calls = [];
  const add = (key, requested = false) => q.push(key, () => calls.push(key), { requested });
  const clicks = ['D', 'E', 'F', 'A'].map(key => add(key, true));
  assert.equal(add('A'), clicks[3]);
  await Promise.all([...clicks, add('B'), add('C')]);
  assert.deepEqual(calls, ['D', 'A', 'E', 'B', 'F', 'C']);
});
