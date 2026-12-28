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
    takeFiles: (rows) => { S.items = rows; }, offline: () => {},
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

test('a late background refresh cannot replace a fresh file or its project access on tab return', async () => {
  const script = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const load = script.slice(script.indexOf('let lastList = null;'), script.indexOf('// Where the person was'));
  const look = /async function lookAgain\([^]*?\n\}/.exec(script)[0];
  const S = { items: [], loaded: true, cfg: {}, projectsApi: true, pendingDeletes: new Set(), rank: new Map(), rankSeq: 0, sel: new Set() };
  const FRESH = { at: 0, busy: false, waiting: new Map() };
  const held = Promise.withResolvers();
  const started = Promise.withResolvers();
  let registry, title = 'Old', warning = 'No connection.';
  const stubs = {
    S, FRESH, document: { body: { dataset: { state: 'app' } } },
    api: async (_, path) => ({ ok: true, status: 200, data: path === '/api/artifacts'
      ? [{ slug: 'plan', title: 'New' }] : path === '/api/projects' ? [{ path: 'Team', access: 'shared' }] : [] }),
    fetch: async (path) => {
      if (path === '/api/artifacts') return Response.json([{ slug: 'plan', title }]);
      started.resolve();
      await held.promise;
      return Response.json([{ path: 'Team' }]);
    },
    takeRegistry: (rows) => { registry = rows; }, deriveProjects: () => {},
    mergeRows: (rows) => { S.items = rows; }, changeQueue: null, csrfHeader: () => ({}),
    unattended: () => false, qs: () => null, $: () => ({ hidden: true }), offline: (text) => { warning = text; },
  };
  const { loadData, lookAgain } = new Function(...Object.keys(stubs),
    `${load}\n${look}\nreturn { loadData, lookAgain };`)(...Object.values(stubs));
  const refresh = lookAgain();
  await started.promise;
  assert.equal(await loadData(), true);
  assert.equal(warning, '');
  held.resolve();
  await refresh;
  assert.equal(warning, '');
  assert.equal(S.items[0].title, 'New');
  assert.equal(registry[0].access, 'shared');
  assert.equal(FRESH.busy, false);
  title = 'Newer';
  FRESH.at = 0;
  await lookAgain();
  assert.equal(S.items[0].title, 'Newer', 'the next refresh still applies a change');
  assert.equal(registry[0].access, undefined);
});
