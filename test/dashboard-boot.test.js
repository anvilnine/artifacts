// What the dashboard says when the server does not answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const script = (name) => readFile(new URL('../public/dashboard/' + name, import.meta.url), 'utf8');
const cut = { ok: true, status: 200, json: async () => { throw new SyntaxError('cut'); } };

test('a good answer that was cut off is no answer, not an empty one', async () => {
  const code = /const READ_WAIT[^]*?\nasync function api\([^]*?\n\}\n/.exec(await script('base.js'))[0];
  const api = new Function('fetch', 'csrfHeader', 'sessionLost', `${code}; return api;`)(async () => cut, () => ({}), assert.fail);
  assert.equal((await api('GET', '/api/artifacts')).ok, false);
});

test('only an answer that says signed out shows the sign-in form', async () => {
  const code = /let checking = false;\nasync function checkSession\([^]*?\n\}\n/.exec(await script('boot.js'))[0];
  async function shown(fetch) {
    const seen = [];
    const run = new Function('fetch', 'S', 'CSRF', '$', 'showLock', 'showUnreachable', 'showApp', `let ELSEWHERE, SETUP; ${code}; return checkSession;`);
    await run(fetch, {}, 'token', () => ({}), () => seen.push('sign in'), () => seen.push('unreachable'), () => seen.push('app'))();
    return seen;
  }
  assert.deepEqual(await shown(async () => { throw new TypeError('dropped'); }), ['unreachable']);
  assert.deepEqual(await shown(async () => ({ ok: false, status: 500 })), ['unreachable']);
  assert.deepEqual(await shown(async () => cut), ['unreachable']);
  assert.deepEqual(await shown(async () => ({ ok: true, json: async () => ({ authenticated: false }) })), ['sign in']);
});

test('arriving at the answers opens the file of the one that waits, and only of one', async () => {
  const code = /function openOnlyAnswer\(\) \{[^]*?\n\}\n/.exec(await script('answers.js'))[0];
  const arrive = (route, ...unread) => {
    const S = { route: { name: route }, items: unread.map((n, i) => ({ slug: 'file-' + i, answers: { unread: n } })) };
    const location = { hash: '#' + route };
    const unreadOf = (a) => a.answers.unread;
    new Function('S', 'location', 'unreadOf', 'unreadTotal', `${code}; openOnlyAnswer();`)(S, location, unreadOf, () => S.items.reduce((n, a) => n + unreadOf(a), 0));
    return location.hash;
  };
  assert.equal(arrive('answers', 0, 1), '#a/file-1');
  assert.deepEqual([arrive('answers'), arrive('answers', 1, 1), arrive('answers', 2), arrive('library', 1)], ['#answers', '#answers', '#answers', '#library']);
});

test('only failed dashboard assets block sign-in when a proxy adds scripts', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const code = /addEventListener\('error', function[^]*?(?=<\/script>)/.exec(html)[0];
  const box = { hidden: true };
  const origin = 'https://example.org';
  const doc = { readyState: 'complete', baseURI: origin, getElementById: () => box };
  let fail;
  new Function('addEventListener', 'document', 'location', code)((_, fn) => { fail = fn; }, doc, { origin });
  fail({ target: { tagName: 'SCRIPT', src: 'https://stats.example.org/beacon.js', dataset: {} } });
  assert.equal(box.hidden, true);
  fail({ target: { tagName: 'SCRIPT', src: origin + '/dashboard/base.js', dataset: {} } });
  assert.equal(box.hidden, false);
});
