// Unit tests for lib/write-queue.js. The queue is what serializes a read-modify-write per slug,
// and what it does with a storage call that never comes back. Nothing here boots server.js: the
// queue takes a function and a name, so a test can hand it a promise that never settles.
import test from 'node:test';
import assert from 'node:assert/strict';

import { StorageTimeoutError } from '../lib/errors.js';
import { createWriteQueue } from '../lib/write-queue.js';

const never = () => new Promise(() => {});

test('writes to one slug run one at a time', async () => {
  const queue = createWriteQueue({ ceilingMs: 1000 });
  const order = [];
  const first = queue.withMetaChain('s', async () => {
    order.push('first in');
    await new Promise((r) => setTimeout(r, 20));
    order.push('first out');
  });
  const second = queue.withMetaChain('s', async () => {
    order.push('second in');
  });
  await Promise.all([first, second]);
  assert.deepEqual(order, ['first in', 'first out', 'second in']);
});

// The item: before the ceiling, a put that never settled parked every later PATCH, PUT, DELETE
// and duplicate on that slug for the life of the process, and nothing logged it. The ceiling
// answers that caller and logs the slug. What it must not do is hand the slug over while the
// stalled write is still running, which the first version did: see the test below this one.
test('a write that has not come back answers 503, and the next write waits for it', async () => {
  const queue = createWriteQueue({ ceilingMs: 20 });
  let release;
  const stalled = queue.withMetaChain('s', () => new Promise((r) => { release = r; }));
  await assert.rejects(stalled, (err) => err instanceof StorageTimeoutError);
  let ran = false;
  const next = queue.withMetaChain('s', async () => { ran = true; });
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(ran, false, 'the next write ran while the stalled one was still in flight');
  release();
  await next;
  assert.equal(ran, true, 'the next write never ran after the stalled one came back');
});

// A meta write rewrites the whole record. The queue used to build its chain tail from the race
// rather than from the call, so the slug came free at the ceiling, a later write landed, and the
// stalled write then put back the snapshot it had read before the timeout. visibility,
// passwordHash and tokenEpoch all live in that snapshot, so a flip to private or a token
// rotation could come back undone with a 200 on it.
test('a write that timed out cannot revert a write that landed after it', async () => {
  const queue = createWriteQueue({ ceilingMs: 20 });
  let record = { visibility: 'public', tokenEpoch: 0 };
  let release;
  const stalled = queue.withMetaChain('s', async () => {
    const snapshot = { ...record };
    await new Promise((r) => { release = r; });
    record = { ...snapshot, note: 'the stalled write landed' };
  });
  await assert.rejects(stalled, (err) => err instanceof StorageTimeoutError);
  const rotate = queue.withMetaChain('s', async () => {
    record = { ...record, visibility: 'private', tokenEpoch: 1 };
  });
  release();
  await rotate;
  assert.equal(record.visibility, 'private');
  assert.equal(record.tokenEpoch, 1);
});

test('two slugs do not wait on each other', async () => {
  // A short ceiling: the hung write's timer would otherwise keep this file open for a second.
  const queue = createWriteQueue({ ceilingMs: 50 });
  let other = false;
  const hung = queue.withMetaChain('a', never);
  await queue.withMetaChain('b', async () => {
    other = true;
  });
  assert.equal(other, true);
  hung.catch(() => {});
});

// A rename and a copy hold both names. Two crossing renames must take the two chains in the
// same order or they wait on each other forever.
test('a write under two names takes them in a stable order', async () => {
  const queue = createWriteQueue({ ceilingMs: 1000 });
  const seen = [];
  await Promise.all([
    queue.withMetaChains(['b', 'a'], async () => {
      seen.push('one');
      await new Promise((r) => setTimeout(r, 10));
    }),
    queue.withMetaChains(['a', 'b'], async () => {
      seen.push('two');
    }),
  ]);
  assert.deepEqual(seen, ['one', 'two']);
});

// The two-name form used to cap every step, which started the outer slug's clock before the
// inner slug's queue wait. A rename standing behind two healthy writes on the second name was
// answered 503 without either of those writes going near the ceiling, and then landed anyway a
// moment after the caller had been told to retry.
test('a two-name write is not failed for waiting its turn on the second name', async () => {
  const queue = createWriteQueue({ ceilingMs: 60 });
  const busy = [
    queue.withMetaChain('b', () => new Promise((r) => setTimeout(r, 40))),
    queue.withMetaChain('b', () => new Promise((r) => setTimeout(r, 40))),
  ];
  assert.equal(await queue.withMetaChains(['a', 'b'], async () => 'renamed'), 'renamed');
  await Promise.all(busy);
});

// Only a stalled storage call travels down the queue. A 404 on a missing slug or a 409 on a
// taken one belongs to the caller that made it: the slug came free straight after, so the next
// writer runs and gets its own answer.
test('an ordinary failure does not travel down the queue', async () => {
  const queue = createWriteQueue({ ceilingMs: 1000 });
  const failed = queue.withMetaChain('s', async () => { throw new Error('slug "x" already exists'); });
  const behind = queue.withMetaChain('s', async () => 'ok');
  await assert.rejects(failed, /already exists/);
  assert.equal(await behind, 'ok');
});
