import assert from 'node:assert/strict';
import test from 'node:test';

import { createStartStore } from '../lib/getting-started.js';

test('concurrent visits count once an hour and keep the previous visit after a reload', async () => {
  let record;
  let writes = 0;
  const storage = {
    getBuffer: async () => record ?? null,
    put: async (key, value) => {
      record = Buffer.from(value);
      writes++;
    },
  };
  let now = Date.UTC(2026, 0, 1);
  const clock = () => now;
  const start = createStartStore(storage, clock);
  const [first] = await Promise.all([start({ visit: true }), start({ visit: true })]);
  assert.equal(writes, 1);
  now += 3_599_999;
  assert.deepEqual(await start({ visit: true }), first);
  assert.equal(writes, 1);

  await start({ hidden: true });
  await start({ hidden: true });
  assert.equal(writes, 2);
  now += 1;
  const reopened = createStartStore(storage, clock);
  const second = await reopened({ visit: true });
  assert.equal(second.hidden, true);
  assert.equal(second.previousVisitAt, first.lastVisitAt);
  assert.deepEqual(await reopened({ visit: true }), second);
  assert.equal(writes, 3);
  // A moment that was seen stays seen, or the first run would play again after a later change.
  await reopened({ seen: 'door' });
  await reopened({ hidden: false });
  assert.deepEqual((await createStartStore(storage, clock)()).seen, ['door']);
});
