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
