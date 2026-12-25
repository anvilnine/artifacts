// Opening a gated file from the dashboard. A key leaves an unlock behind that signing out does not end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the dashboard asks for a key only when files have an address of their own', async () => {
  const script = await readFile(new URL('../public/dashboard/base.js', import.meta.url), 'utf8');
  const code = /(?:const needsKey = [^\n]*\n[^]*?)?async function openFile\([^]*?\n\}\n/.exec(script)[0];
  async function open(artifactUrl, known = artifactUrl) {
    const asked = [];
    let shown;
    const window = { open: () => ({ location: { replace: (url) => { shown = url; } } }) };
    const mintLink = async (a, open) => { asked.push(open); return `${artifactUrl}/a/${a.slug}?k=key`; };
    const run = new Function('S', 'window', 'location', 'mintLink', 'gated', 'canonicalLink', 'expired', 'toast', 'remember', `${code}; return openFile;`);
    await run({ artifactUrl: known }, window, new URL('https://dash.test/#library'), mintLink, () => true, (a) => `${artifactUrl}/a/${a.slug}`, () => false, assert.fail, () => {})({ slug: 'plan' });
    return [shown, asked];
  }
  assert.deepEqual(await open('https://dash.test'), ['https://dash.test/a/plan', []]);
  assert.deepEqual(await open('https://files.test'), ['https://files.test/a/plan?k=key', [true]]);
  assert.deepEqual(await open('https://files.test', null), ['https://files.test/a/plan?k=key', [true]], 'an address the page has not heard yet');
});

test('an address without https:// still gives an answer', async () => {
  const script = await readFile(new URL('../public/dashboard/base.js', import.meta.url), 'utf8');
  const code = /const needsKey = [^]*?\n(?=\/\/ Open in a new tab)/.exec(script)[0];
  const needsKey = new Function('S', 'location', 'gated', `${code}; return needsKey;`)({ artifactUrl: 'desk.example.test' }, new URL('https://desk.example.test/'), (a) => a.gated);
  assert.deepEqual([needsKey({ gated: true }), needsKey({ gated: false })], [true, false]);
});
