import test from 'node:test';
import assert from 'node:assert/strict';
import { addFeedback, parseFeedback, readFeedback } from '../lib/review-notes.js';

const memory = () => {
  const objects = new Map();
  return {
    getBuffer: async key => objects.get(key) || null,
    put: async (key, data) => { objects.set(key, Buffer.from(data)); },
    delete: async key => { objects.delete(key); },
  };
};
const pin = id => ({ id, revision: 'r', createdAt: '2026-01-01T00:00:00.000Z' });

test('a forwarded link cannot grow the store without end', async () => {
  const storage = memory();
  const send = (id, n, note) => addFeedback(storage, 'draft', pin(id), parseFeedback({ note }), 'browser-' + n);
  for (let n = 0; n < 50; n++) await send('a', n, 'short');
  await assert.rejects(send('a', 50, 'short'), { status: 409 });
  await send('a', 0, 'short'); // a repeat still answers as stored
  const fill = async id => { for (let n = 0; n < 50; n++) await send(id, n, '漢'.repeat(2000)); };
  await assert.rejects(fill('b'), { status: 409 });
  await send('c', 0, 'another link still has room');
  await assert.rejects(async () => { for (let i = 0; i < 20; i++) await fill('p' + i).catch(e => { if (i > 9) throw e; }); }, { status: 409 });
  assert.ok(Buffer.byteLength(await storage.getBuffer('draft/versions/pins/feedback.json')) <= 1024 * 1024);
});

test('a note keeps its text and loses what no screen shows', () => {
  const tags = [...'hidden'].map(c => String.fromCodePoint(0xe0000 + c.codePointAt(0))).join('');
  assert.equal(parseFeedback({ note: `a\tb\r\nc${tags}\u0000\u001b[1m é 漢 👩‍💻` }).note, 'a\tb\nc[1m é 漢 👩‍💻');
  assert.throws(() => parseFeedback({ note: tags }), { status: 400 });
});

test('a failed count tells the reviewer only that the note was not saved', async () => {
  const write = async () => { throw Object.assign(new Error('storage'), { status: 409, code: 'usage_unavailable' }); };
  await assert.rejects(addFeedback(memory(), 'draft', pin('a'), { note: 'hello' }, 'browser', { write }), err => {
    assert.doesNotMatch(err.message, /storage/i);
    return err.status === 409 && err.code !== 'usage_unavailable';
  });
});

test('a typed name is one clean line of 60 characters at most', () => {
  const { name } = parseFeedback({ decision: 'looks-good', name: ' \u202eAna\u0007\n' + 'x'.repeat(80) });
  assert.equal(name, 'Ana ' + 'x'.repeat(56));
  assert.throws(() => parseFeedback({ decision: 'looks-good', name: ['Ana'] }), { status: 400 });
});
