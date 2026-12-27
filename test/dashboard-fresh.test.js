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
