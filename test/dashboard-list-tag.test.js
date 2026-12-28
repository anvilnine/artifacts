// loadData asks for the list with the tag of the last one it took in: a 304 must give that list back as sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('a 304 gives back the list it names, a changed list replaces it', async () => {
  const read = (name) => readFile(new URL(`../public/dashboard/${name}.js`, import.meta.url), 'utf8');
  const [base, library] = await Promise.all([read('base'), read('library')]);
  const api = /async function api\([^]*?\n\}/.exec(base)[0];
  const load = library.slice(library.indexOf('let lastList = null;'), library.indexOf('// A list from the server replaces'));
  const server = { tag: 'W/"a"', rows: [{ slug: 'plan', title: 'Plan' }], asked: [] };
  const fetch = async (url, init) => {
    if (url !== '/api/artifacts') return new Response('[]', { status: 200 });
    const held = init.headers['If-None-Match'];
    server.asked.push(held);
    if (held === server.tag) return new Response(null, { status: 304, headers: { ETag: server.tag } });
    return new Response(JSON.stringify(server.rows), { status: 200, headers: { ETag: server.tag } });
  };
  const S = { projectsApi: false, tabs: new Map(), items: [] };
  const stubs = {
    S, fetch, csrfHeader: () => ({}), answerOf: (_, ask) => ask(), READ_WAIT: 45000, NO_CONNECTION: '',
    sessionLost: () => {}, toast: () => {}, takeRegistry: () => {}, locKey: () => '', FRESH: { waiting: new Set() },
    takeFiles: (rows) => { S.items = rows; },
  };
  const loadData = new Function(...Object.keys(stubs), `let lineBusy = 0; ${api}; ${load}; return loadData;`)(...Object.values(stubs));

  assert.equal(await loadData(), true);
  S.items[0].title = 'Edited here, not saved';
  assert.equal(await loadData(), true);
  assert.equal(server.asked[1], 'W/"a"', 'the second read would download the whole list again');
  assert.equal(S.items[0].title, 'Plan', 'a 304 would keep a change the server never took');

  server.tag = 'W/"b"';
  server.rows = [{ slug: 'plan', title: 'Renamed elsewhere' }];
  await loadData();
  await loadData();
  assert.deepEqual(server.asked.slice(2), ['W/"a"', 'W/"b"'], 'a changed list would not replace the tag');
  assert.equal(S.items[0].title, 'Renamed elsewhere', 'a 304 would give back the list from before the change');
});
