// See it rebuilds an older version from the live text: it must never mix in a write made in between.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { compareText } from '../lib/compare.js';

const source = readFileSync(new URL('../public/dashboard/file.js', import.meta.url), 'utf8');
const code = /function rebuildText\([^]*?\n}\n[^]*?function rebuiltVersion\([^]*?\n}\n/.exec(source)[0];
const rebuiltVersion = new Function(`${code}; return rebuiltVersion;`)();

test('a version is rebuilt only from the live text its comparison was taken from', () => {
  const lines = Array.from({ length: 50 }, (_, i) => `line ${i}`);
  const live = lines.join('\n') + '\nEND-A\n';
  const saved = lines.slice(0, 25).concat('only in the saved version', lines.slice(25)).join('\n') + '\nEND-A\n';
  const c = { ok: true, data: { ...compareText(Buffer.from(live), Buffer.from(saved)), revision: 'r1' } };
  const size = Buffer.byteLength(saved);
  assert.equal(rebuiltVersion(size, c, { text: live, revision: 'r1' }), saved);
  // END-A became END-B after the comparison: same size, other revision.
  assert.equal(rebuiltVersion(size, c, { text: live.replace('END-A', 'END-B'), revision: 'r2' }), null);
});

const see = /async function seeVersion\([^]*?\n}\n/.exec(source)[0];
const makePreview = new Function('env', `
  const { api, liveSource, versionOf, busy, ask, qs, document, rebuiltVersion, LIVE_BYTES } = env;
  const S = { route: { slug: 'log' } }, fileApi = (_, path) => path;
  const TEXT_TYPES = new Set(['md']), PINNABLE = new Set(), fmtFull = () => '', $ = () => null;
  ${see}
  return id => seeVersion({ slug: 'log', type: 'md' }, id);
`);

const limit = 1536 * 1024;
const saved = 'a'.repeat(5000);
const excerpt = saved.slice(0, 4096);
const complete = { revision: 'r1', live: { size: saved.length }, hunks: [], cut: false };

function preview(compare, size = saved.length, live = saved) {
  const reads = [], shown = [];
  const open = makePreview({
    rebuiltVersion, LIVE_BYTES: limit,
    versionOf: () => ({ type: 'md', size }),
    busy: () => () => {},
    qs: () => shown.length,
    api: async (_, path) => path.endsWith('/compare') ? compare(path) : { ok: true, data: { excerpt } },
    liveSource: async () => { reads.push('source'); return { text: live, revision: 'r1' }; },
    document: { createElement: () => ({ append(child) { this.last = child; } }) },
    ask: ({ node }) => shown.push(node.last.textContent),
  });
  return { open, reads, shown };
}

test('See it keeps the excerpt without reading live text when the comparison cannot rebuild it', async () => {
  for (const result of [
    { ok: false },
    { ok: true, data: { ...complete, cut: true } },
    { ok: true, data: { ...complete, hunks: null } },
    { ok: true, data: { ...complete, live: { size: limit + 1 } } },
  ]) {
    const { open, reads, shown } = preview(() => result);
    await open('old');
    assert.deepEqual(reads, []);
    assert.deepEqual(shown, [excerpt]);
  }
});

test('a small version needs only its excerpt', async () => {
  const small = preview(() => assert.fail('unneeded comparison'), excerpt.length);
  await small.open('small');
  assert.deepEqual(small.reads, []);
  assert.deepEqual(small.shown, [excerpt]);
});

test('a saved version over the limit can still be rebuilt from live text at the limit', async () => {
  const large = 'first line\n' + ('a'.repeat(127) + '\n').repeat(limit / 128);
  const live = large.slice('first line\n'.length);
  const data = { ...compareText(Buffer.from(live), Buffer.from(large)), live: { size: limit }, revision: 'r1' };
  const old = preview(() => ({ ok: true, data }), large.length, live);
  await old.open('large');
  assert.ok(old.shown[0] === large);
});

test('a changed live revision leaves the excerpt intact', async () => {
  const changed = preview(() => ({ ok: true, data: { ...complete, revision: 'r2' } }));
  await changed.open('old');
  assert.deepEqual(changed.reads, ['source']);
  assert.deepEqual(changed.shown, [excerpt]);
});

test('a late comparison leaves the other preview open and skips its own source read', async () => {
  const pending = Promise.withResolvers();
  const { open, reads, shown } = preview(path => path === '/versions/old/compare' ? pending.promise : { ok: true, data: complete });
  const first = open('old');
  await open('older');
  pending.resolve({ ok: true, data: complete });
  await first;
  assert.deepEqual(shown, [saved]);
  assert.deepEqual(reads, ['source']);
});
