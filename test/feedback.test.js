import test from 'node:test';
import assert from 'node:assert/strict';
import { addFeedback, parseFeedback, readFeedback } from '../lib/feedback.js';

const memory = () => {
  const objects = new Map();
  return {
    getBuffer: async key => objects.get(key) || null,
    put: async (key, data) => { objects.set(key, Buffer.from(data)); },
    delete: async key => { objects.delete(key); },
  };
};
const key = n => String(n).padStart(32, '0');
const pin = id => ({ id, revision: 'r', createdAt: '2026-01-01T00:00:00.000Z' });

test('a response whose flush failed is stored by the retry, not mistaken for a saved one', async () => {
  const storage = memory();
  const response = parseFeedback({ key: key(1), note: 'fix the title' });
  storage.flush = async () => { throw new Error('push failed'); };
  await assert.rejects(addFeedback(storage, 'draft', pin('a'), response), /push failed/);
  assert.deepEqual(await readFeedback(storage, 'draft'), []);
  let pushed;
  storage.flush = async () => { pushed = await readFeedback(storage, 'draft'); };
  await addFeedback(storage, 'draft', pin('a'), response);
  assert.equal(pushed.length, 1);
});

test('a forwarded link cannot grow the store without end', async () => {
  const storage = memory();
  const send = (id, n, note) => addFeedback(storage, 'draft', pin(id), parseFeedback({ key: key(n), note }));
  for (let n = 0; n < 50; n++) await send('a', n, 'short');
  await assert.rejects(send('a', 50, 'short'), { status: 409 });
  await send('a', 0, 'short'); // a repeat still answers as stored
  let n = 0;
  await assert.rejects(async () => { for (; n < 500; n++) await send('p' + (n % 10), n, '漢'.repeat(2000)); }, { status: 409 });
  assert.ok(Buffer.byteLength(await storage.getBuffer('draft/versions/pins/feedback.json')) <= 256 * 1024);
});
