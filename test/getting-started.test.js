import assert from 'node:assert/strict';
import test from 'node:test';

import { createStartStore, monthCounts, monthDue, tooOld } from '../lib/getting-started.js';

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

const DAY = 864e5;
const day = (n) => new Date(Date.UTC(2026, 0, 1) + n * DAY).toISOString();

test('the first month is said on one visit, the first after it, and only by a young server', () => {
  const records = [{ createdAt: day(0), type: 'html' }];
  const state = (more) => ({ month: { never: false }, lastVisitAt: day(31), seen: [], ...more });
  assert.ok(monthDue(records, state()));
  assert.equal(monthDue(records, state({ lastVisitAt: day(29) })), null);
  assert.equal(monthDue([], state()), null);
  // The visit that said it keeps it through a reload. The next one does not, nor after it was put away.
  assert.ok(monthDue(records, state({ month: { never: false, visit: day(31) } })));
  assert.equal(monthDue(records, state({ month: { never: false, visit: day(31) }, lastVisitAt: day(32) })), null);
  assert.equal(monthDue(records, state({ seen: ['month'] })), null);
  assert.equal(monthDue(records, state({ month: { never: true } })), null);
  assert.equal(tooOld([day(0)], Date.parse(day(61))), true);
  assert.equal(tooOld([day(0), null], Date.parse(day(59))), false);
});

test('only what happened in the first month is counted, also what is in Trash', () => {
  const records = [{ createdAt: day(0), type: 'html' }, { createdAt: day(29), type: 'md', trashedAt: day(30) }, { createdAt: day(31), type: 'pdf' }];
  const answers = [{ createdAt: day(5), decision: 'looks-good' }, { createdAt: day(6) }, { createdAt: day(45), decision: 'looks-good' }];
  const days = { from: Date.parse(day(0)), to: Date.parse(day(30)) };
  assert.deepEqual(monthCounts(records, answers, days), { files: 2, pages: true, answers: 2, yes: 1 });
  assert.equal(monthCounts([...records, { createdAt: day(2), type: 'pdf' }], [], days).pages, false);
});
