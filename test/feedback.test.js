import assert from 'node:assert/strict';
import test from 'node:test';

import { createFeedback } from '../lib/feedback.js';

test('feedback accepts up to 4,000 characters and forwards only the selected fields', async () => {
  const sent = [];
  const feedback = createFeedback('https://feedback.example.com', {
    send: async (url, options) => {
      sent.push(JSON.parse(options.body));
      return new Response(null, { status: 204 });
    },
  });
  const text = '🛠'.repeat(4000);
  await assert.rejects(feedback({ kind: 'bug', text: '' }), { status: 400 });
  await assert.rejects(feedback({ kind: 'bug', text: text + 'x' }), { status: 400 });
  assert.equal((await feedback({
    kind: 'bug', text, key: 'private key', title: 'private title', address: 'private address',
    details: {
      version: '1.9.2', page: 'Library', lastError: 'Unavailable',
      browser: { name: 'nested' }, screen: 'x'.repeat(301), url: 'private link', content: 'private file',
    },
  })).status, 202);
  assert.deepEqual(sent, [{ kind: 'bug', text, details: { version: '1.9.2', page: 'Library', lastError: 'Unavailable' } }]);
});

test('feedback keeps a short receiver refusal and omits a long receiver reply', async () => {
  const error = 'This feedback receiver is full.';
  const feedback = createFeedback('https://feedback.example.com', {
    send: async (url, { body }) => Response.json({
      ok: false, error: JSON.parse(body).text === 'Short reply' ? error : 'x'.repeat(5000),
    }, { status: 429 }),
  });
  assert.deepEqual(await feedback({ kind: 'question', text: 'Short reply' }), { status: 502, error });
  const long = await feedback({ kind: 'question', text: 'Long reply' });
  assert.equal(long.status, 502);
  assert.doesNotMatch(long.error, /x{20}/);
});

test('feedback limits delivery attempts over a rolling hour', async () => {
  let stamp = 0;
  let sent = 0;
  const feedback = createFeedback('https://feedback.example.com', {
    now: () => stamp,
    send: async () => {
      sent++;
      return new Response(null, { status: 503 });
    },
  });
  const post = () => feedback({ kind: 'idea', text: 'A demo.' });
  for (let i = 0; i < 10; i++) assert.equal((await post()).status, 502);
  stamp = 3_599_000;
  const capped = await post();
  assert.equal(capped.status, 429);
  assert.equal(capped.retryAfter, 1);
  assert.equal(sent, 10);
  stamp = 3_600_000;
  assert.equal((await post()).status, 502);
  assert.equal(sent, 11);
});
