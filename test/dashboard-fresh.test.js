// The 30 s refresh and coming back to the tab: a file page whose file left the list must say so.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('a refresh redraws the open file page when its file was deleted elsewhere', async () => {
  const script = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const code = /function mergeRows\([^]*?\n\}\n/.exec(script)[0];
  const calls = [];
  const note = (name) => () => calls.push(name);
  const S = { route: { name: 'file', slug: 'plan' }, items: [{ slug: 'plan' }, { slug: 'notes' }], pendingDeletes: new Set(), sel: new Set(), shown: ['notes', 'plan'], cap: 240, rank: new Map(), rankSeq: 0 };
  const SOUGHT = { slug: '', at: 0, busy: false };
  const stubs = {
    S, SOUGHT, $: () => ({ dataset: {} }), isDesk: () => false, deskKey: () => '', unreadOf: () => 0, redraw: note('redraw'), held: () => false,
    fileElements: new Map(), heldGone: new Map(), markGone: note('markGone'), growWindow: note('growWindow'), firstArrivals: note('firstArrivals'),
    FRESH: {}, syncWhich: note('syncWhich'), deriveProjects: note('deriveProjects'), renderTree: note('renderTree'), syncViews: note('syncViews'),
    renderTabs: note('renderTabs'), renderHead: note('renderHead'), syncArrivals: note('syncArrivals'), syncBulk: note('syncBulk'), renderAll: note('renderAll'),
    renderLibrary: note('renderLibrary'), syncAnswers: note('syncAnswers'), renderStart: note('renderStart'), deskFiles: [],
  };
  const mergeRows = new Function(...Object.keys(stubs), `${code}; return mergeRows;`)(...Object.values(stubs));
  mergeRows([{ slug: 'notes' }, { slug: 'fresh' }]);
  assert.ok(calls.includes('renderAll'), 'the open page would keep showing a deleted file');
  assert.equal(SOUGHT.slug, 'plan', 'the page would read the whole library again to look for it');
  assert.deepEqual(S.items.map((a) => a.slug), ['notes', 'fresh'], 'a file published elsewhere would miss the sidebar and search');
});

async function dashboard(fetch, changeQueue = null) {
  const read = (name) => readFile(new URL(`../public/dashboard/${name}.js`, import.meta.url), 'utf8');
  const [base, library] = await Promise.all([read('base'), read('library')]);
  const api = /async function api\([^]*?\n\}/.exec(base)[0];
  const projects = library.slice(library.indexOf('const isShared ='), library.indexOf('const folderIcon ='));
  const refresh = library.slice(library.indexOf('async function lookAgain('), library.indexOf('function mergeRows('));
  const S = { loaded: true, cfg: {}, shared: new Set(), registry: new Set(), pendingDeletes: new Map() };
  const document = { body: { dataset: { state: 'app' } } };
  const noop = () => {};
  const stubs = {
    S, document, fetch, changeQueue, csrfHeader: noop, answerOf: (_, ask) => ask(), READ_WAIT: 45000, NO_CONNECTION: '',
    FRESH: { sequence: 0, list: 0, projects: 0, waiting: new Map() }, pathLabel: (p) => p,
    mergeRows: (rows) => { S.items = rows; }, sessionLost: () => { document.body.dataset.state = 'lock'; },
    offline: noop, deriveProjects: noop, renderTree: noop, renderTabs: noop, renderHead: noop,
  };
  const code = `let lineBusy = 0; ${api}\n${projects}\n${refresh}\nreturn { S, document, lookAgain, widens, api };`;
  return new Function(...Object.keys(stubs), code)(...Object.values(stubs));
}

test('a tag edit cannot hide a sharing warning on return', async () => {
  const { lookAgain, widens } = await dashboard(async (url) =>
    Response.json(url === '/api/projects' ? [{ path: 'Team', access: 'shared' }] : []), Promise.resolve());
  await lookAgain(true, true);
  assert.ok(widens([{ visibility: 'private' }], 'Team'));
});

test('a tab return overtakes a stalled poll and keeps the newer files and sharing rules', async () => {
  const list = Promise.withResolvers(), projects = Promise.withResolvers();
  const replies = {
    '/api/artifacts': [list.promise, Response.json([{ slug: 'new' }])],
    '/api/projects': [projects.promise, Response.json([{ path: 'Team', access: 'shared' }])],
  };
  const { S, lookAgain, widens } = await dashboard((url) => replies[url].shift());
  const poll = lookAgain(true);
  assert.equal(await lookAgain(true, true), true);
  list.resolve(Response.json([{ slug: 'old' }]));
  projects.resolve(Response.json([]));
  await poll;
  assert.deepEqual(S.items, [{ slug: 'new' }]);
  assert.ok(widens([{ visibility: 'private' }], 'Team'));
});

test('a projects-only 401 locks the dashboard even when the list succeeds', async () => {
  const { document, lookAgain } = await dashboard(async (url) =>
    Response.json([], { status: url === '/api/projects' ? 401 : 200 }));
  assert.equal(await lookAgain(true, true), false);
  assert.equal(document.body.dataset.state, 'lock');
});

test('a local edit invalidates the list tag even if the server later returns to the same state', async () => {
  const { S, lookAgain, api } = await dashboard(async (url) => url === '/api/artifacts'
    ? Response.json([{ slug: 'plan', title: 'Original' }], { headers: { ETag: '"same"' } })
    : Response.json([]));
  await lookAgain(true);
  await api('PATCH', '/api/artifacts/plan', { title: 'Edit' });
  S.items[0].title = 'Edit';
  await lookAgain(true, true);
  assert.equal(S.items[0].title, 'Original');
});
