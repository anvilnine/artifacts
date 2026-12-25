// Opening a gated file from the dashboard. A key leaves an unlock behind that signing out does not end.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the dashboard asks for a key only when files have an address of their own', async () => {
  const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const code = /(?:  const needsKey = [^\n]*\n[^]*?)?  async function openFile\([^]*?\n  \}\n/.exec(page)[0];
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

test('a link on the page asks at the click whether the file needs a key', async () => {
  const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const code = /  const needsKey = [^]*?  function openWithKey\([^]*?\n  \}\n/.exec(page)[0];
  const S = { artifactUrl: 'https://dash.test' }, file = { slug: 'plan', visibility: 'private' }, asked = [], shown = [], on = {};
  const window = { open: () => ({ location: { replace: (url) => shown.push(url) } }) };
  const run = new Function('S', 'window', 'location', 'mintLink', 'gated', 'canonicalLink', 'expired', 'toast', 'remember', `${code}; return openWithKey;`);
  run(S, window, new URL('https://dash.test/'), async () => { asked.push(S.artifactUrl); return `${S.artifactUrl}/a/plan?k=key`; }, (a) => a.visibility === 'private', () => `${S.artifactUrl}/a/plan`, () => false, assert.fail, () => {})({ addEventListener: (type, go) => { on[type] = go; } }, file);
  const click = async (type = 'click', button = 0) => {
    let stopped = false;
    on[type]({ type, button, preventDefault: () => { stopped = true; } });
    await new Promise(setImmediate);
    return stopped;
  };
  assert.equal(await click(), true);
  // The server came back with CONTENT_URL set, and then without it.
  S.artifactUrl = 'https://files.test';
  assert.equal(await click('auxclick', 1), true);
  S.artifactUrl = 'https://dash.test';
  await click();
  assert.deepEqual([shown, asked], [['https://dash.test/a/plan', 'https://files.test/a/plan?k=key', 'https://dash.test/a/plan'], ['https://files.test']]);
  assert.equal(await click('auxclick', 2), false);
  file.visibility = 'public';
  assert.equal(await click(), false);
});

test('an address without https:// still gives an answer', async () => {
  const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const code = /  const needsKey = [^]*?\n  (?=\/\/ Open in a new tab)/.exec(page)[0];
  const needsKey = new Function('S', 'location', 'gated', `${code}; return needsKey;`)({ artifactUrl: 'desk.example.test' }, new URL('https://desk.example.test/'), (a) => a.gated);
  assert.deepEqual([needsKey({ gated: true }), needsKey({ gated: false })], [true, false]);
});
