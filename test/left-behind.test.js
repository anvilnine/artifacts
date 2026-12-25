import test from 'node:test';
import assert from 'node:assert/strict';

import { createLeftBehind, deadline, LEFT_BEHIND_MS } from '../lib/left-behind.js';
import { WRITE_CEILING_MS } from '../lib/write-queue.js';

test('work of another server counts as stopped only after a whole wait on both clocks', () => {
  let at = [0, 0]; // steady, wall
  const { stopped, mine } = createLeftBehind({ shared: true, now: () => at });
  const mark = { slug: 'one', renamingId: 'a' };
  assert.equal(stopped('one', mark), false);
  at = [1000, 10 * LEFT_BEHIND_MS]; // the wall clock was set forward
  assert.equal(stopped('one', mark), false);
  at = [LEFT_BEHIND_MS + 1, 10 * LEFT_BEHIND_MS];
  assert.equal(stopped('one', { ...mark, renamingId: 'b' }), false, 'a new mark starts a new wait');
  at = at.map((ms) => ms + LEFT_BEHIND_MS + 1);
  assert.equal(stopped('one', { ...mark, renamingId: 'b' }), true);

  mine(mark);
  assert.equal(stopped('two', mark), true, 'its own work');
  const inTime = deadline({ now: () => at });
  at = [at[0], at[1] + WRITE_CEILING_MS + 1]; // the machine slept
  assert.equal(stopped('two', mark), false, 'another server may have taken it over');
  assert.throws(inTime, { status: 503 });
});
