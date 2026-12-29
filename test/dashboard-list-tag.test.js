// loadData asks for the list with the tag of the last one it took in: a 304 must give that list back as sent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

async function dashboard() {
  const read = (name) => readFile(new URL(`../public/dashboard/${name}.js`, import.meta.url), 'utf8');
  const [base, library] = await Promise.all([read('base'), read('library')]);
  const api = /async function api\([^]*?\n\}/.exec(base)[0];
  const load = library.slice(library.indexOf('let lastList = null;'), library.indexOf('// A list from the server replaces'));
  const look = /async function lookAgain\([^]*?\n\}/.exec(library)[0];
  const server = { tag: 'W/"a"', rows: [{ slug: 'plan', title: 'Plan' }], asked: [] };
  const fetch = async (url, init) => {
    if (url !== '/api/artifacts') return new Response('[]', { status: 200 });
    const held = init.headers['If-None-Match'];
    server.asked.push(held);
    if (held === server.tag) return new Response(null, { status: 304, headers: { ETag: server.tag } });
    return Response.json(server.rows, { headers: server.tag ? { ETag: server.tag } : {} });
  };
  const S = { cfg: {}, projectsApi: false, tabs: new Map(), items: [] };
  const stubs = {
    S, fetch, csrfHeader: () => ({}), answerOf: (_, ask) => ask(), READ_WAIT: 45000, NO_CONNECTION: '',
    sessionLost: () => {}, toast: () => {}, takeRegistry: () => {}, locKey: () => '', FRESH: { waiting: new Set() },
    takeFiles: (rows) => { S.items = rows; }, offline: () => {},
    mergeRows: (rows) => { S.items = rows; }, changeQueue: null, document: { body: { dataset: { state: 'app' } } },
    unattended: () => false, qs: () => null, $: () => ({ hidden: true }),
  };
  const actions = new Function(...Object.keys(stubs),
    `let lineBusy = 0; ${api}; ${load}; ${look}; return { loadData, lookAgain };`)(...Object.values(stubs));
  return { ...actions, server, S, FRESH: stubs.FRESH };
}

test('a 304 gives back the list it names, a changed list replaces it', async () => {
  const { S, server, loadData } = await dashboard();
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

test('tab returns and direct reads share only the confirmed list from this sign-in', async () => {
  const { S, FRESH, server, loadData, lookAgain } = await dashboard();
  await loadData();
  S.items[0].title = 'Unsaved';
  FRESH.at = 0;
  await lookAgain();
  assert.equal(server.asked[1], 'W/"a"');
  assert.equal(S.items[0].title, 'Plan');

  server.tag = 'W/"b"';
  server.rows[0].title = 'Changed elsewhere';
  await lookAgain(true);
  S.items[0].title = 'Unsaved again';
  await loadData();
  assert.equal(server.asked.at(-1), 'W/"b"');
  assert.equal(S.items[0].title, 'Changed elsewhere');

  server.tag = null;
  await lookAgain(true);
  server.tag = 'W/"c"';
  await lookAgain(true);
  assert.equal(server.asked.at(-1), undefined);
  S.loaded = false;
  await loadData();
  assert.equal(server.asked.at(-1), undefined);
});

test('a response without a file list cannot supply a tag for a tab refresh', async () => {
  const { S, server, loadData, lookAgain } = await dashboard();
  await loadData();
  server.tag = 'W/"b"';
  server.rows = {};
  await loadData();
  server.rows = [{ slug: 'report', title: 'Report' }];
  await lookAgain(true);
  assert.equal(server.asked.at(-1), undefined);
  assert.equal(S.items[0].title, 'Report');
});

test('a tab refresh belongs to the account that requested it', async () => {
  const { S, server, loadData, lookAgain } = await dashboard();
  S.user = 'first';
  await loadData();
  const oldRead = lookAgain(true);
  S.user = 'second';
  S.items = [{ slug: 'draft', title: 'Second' }];
  await oldRead;
  assert.equal(S.items[0].title, 'Second');
  server.rows = [{ slug: 'other', title: 'Other' }];
  await lookAgain(true);
  assert.equal(server.asked.at(-1), undefined);
  assert.equal(S.items[0].title, 'Other');
});

test('a direct refresh cannot replace the current list after the viewer changes', async () => {
  const { S, server, loadData } = await dashboard();
  S.user = 'first';
  await loadData();
  const oldRead = loadData();
  S.user = 'second';
  S.items = [{ slug: 'draft', title: 'Second' }];
  assert.equal(await oldRead, false);
  assert.equal(S.items[0].title, 'Second');
  server.rows = [{ slug: 'other', title: 'Other' }];
  await loadData();
  assert.equal(server.asked.at(-1), undefined);
  assert.equal(S.items[0].title, 'Other');
});

test('a late background refresh cannot replace a fresh file or its project access on tab return', async () => {
  const script = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const load = script.slice(script.indexOf('let lastList = null;'), script.indexOf('// Where the person was'));
  const look = /async function lookAgain\([^]*?\n\}/.exec(script)[0];
  const S = { items: [], loaded: true, cfg: {}, projectsApi: true, pendingDeletes: new Set(), rank: new Map(), rankSeq: 0, sel: new Set() };
  const FRESH = { at: 0, busy: false, waiting: new Map() };
  const held = Promise.withResolvers();
  const started = Promise.withResolvers();
  let registry, title = 'Old', warning = 'No connection.', sent;
  const stubs = {
    S, FRESH, document: { body: { dataset: { state: 'app' } } },
    api: async (_, path) => ({ ok: true, status: 200, data: path === '/api/artifacts'
      ? [{ slug: 'plan', title: 'New' }] : path === '/api/projects' ? [{ path: 'Team', access: 'shared' }] : [] }),
    fetch: async (path, { headers }) => {
      if (path === '/api/artifacts') {
        sent = headers['If-None-Match'];
        return Response.json([{ slug: 'plan', title }], { headers: { ETag: '"old"' } });
      }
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
  assert.equal(sent, undefined, 'a late refresh must not leave its tag behind');
  assert.equal(S.items[0].title, 'Newer', 'the next refresh still applies a change');
  assert.equal(registry[0].access, undefined);
});
