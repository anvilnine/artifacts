// Another name is right for a taken address only. After any other refusal it would leave a second copy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('an upload is sent again under another name only when its name is taken', async () => {
  const script = await readFile(new URL('../public/dashboard/publish.js', import.meta.url), 'utf8');
  const code = /async function publishSpec\([^]*?\n\}\n/.exec(script)[0];
  async function slugsSent(refusal) {
    const sent = [];
    const sendSpec = async (spec, slug) => (sent.push(slug), sent.length > 1 ? { ok: true, status: 201, data: {} } : { ok: false, status: 409, data: refusal });
    const publishSpec = new Function('sendSpec', 'bySlug', 'PUBLISHED_NOW', 'replaceInstead', `${code}; return publishSpec;`)(sendSpec, () => undefined, new Set(), assert.fail);
    await publishSpec({ slug: 'plan', autoSlug: true });
    return sent;
  }
  for (const refusal of [{}, { code: 'no_room_files' }, { code: 'record_damaged' }, { code: 'rename_unfinished' }, { code: 'content_changed' }]) {
    assert.deepEqual(await slugsSent(refusal), ['plan'], JSON.stringify(refusal));
  }
  const [first, second, ...more] = await slugsSent({ code: 'name_taken' });
  assert.deepEqual([first, more], ['plan', []]);
  assert.match(second, /^plan-[a-z0-9]+$/);
});
