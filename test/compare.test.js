import test from 'node:test';
import assert from 'node:assert/strict';
import { compareText } from '../lib/compare.js';

const compare = (live, restored) => compareText(Buffer.from(live), Buffer.from(restored));

test('an edit beyond the preview excerpt shows with its line number and context', () => {
  const page = (end) => 'é same\n'.repeat(2000) + end + '\nlast\n';
  assert.deepEqual(compare(page('new'), page('old')), {
    cut: false,
    hunks: [{ line: 1998, lines: [' é same', ' é same', ' é same', '-new', '+old', ' last'] }],
  });
  // Two far edits must stay separate, and an inserted line must not shift the rest.
  const far = compare('a\n' + 'x\n'.repeat(5000) + 'z\n', 'a\nb\n' + 'x\n'.repeat(5000) + 'y\n');
  assert.deepEqual(far.hunks.map((h) => h.lines.filter((l) => l[0] !== ' ')), [['+b'], ['-z', '+y']]);
  assert.equal(far.cut, false);
});

test('one very long line shows where it differs', () => {
  const line = (word, n = 3_000_000) => 'é'.repeat(n) + word + 'ü'.repeat(n);
  const { hunks: [{ lines }], cut } = compare(line('new'), line('old'));
  assert.equal(cut, false);
  assert.match(lines[0], /^-….*énewü.*…$/);
  assert.match(lines[1], /^\+….*éoldü.*…$/);
  assert.ok(lines.join('').length < 1000);
  // A line inserted above must not hide the difference.
  const above = compare(line('new', 9000), 'intro\n' + line('old', 9000)).hunks[0].lines;
  assert.ok(above.some((l) => l.includes('intro')) && above.some((l) => l.includes('éoldü')), above.join('\n'));
});

test('each limit cuts the comparison without inventing changes', () => {
  const rows = (n, word) => Array.from({ length: n }, (_, i) => word + i).join('\n');
  const total = ({ hunks }) => hunks.reduce((n, h) => n + h.lines.length, 0);
  const rewrite = compare(rows(30_000, 'live '), rows(30_000, 'old '));
  assert.equal(rewrite.cut, true);
  assert.equal(total(rewrite), 400);
  // Past the input limit, an insertion at the top is still the only change found.
  const body = rows(200_000, 'line ');
  const shifted = compare('top\n' + body + '\nend', 'new\ntop\n' + body + '\nEND');
  assert.equal(shifted.cut, true);
  assert.deepEqual(shifted.hunks.flatMap((h) => h.lines).filter((l) => l[0] !== ' '), ['+new']);
});
