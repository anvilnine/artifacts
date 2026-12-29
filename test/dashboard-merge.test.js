import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('a refresh keeps held places and removes later gaps in one pass over the matches', async () => {
  const script = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const code = /function mergeRows\([^]*?\n\}/.exec(script)[0];
  let passes = 0, held = true;
  class Matches extends Array {
    filter(fn) { passes++; return super.filter(fn); }
  }
  const rows = (...slugs) => slugs.map((slug) => ({ slug }));
  const S = {
    items: rows('a', 'b', 'c', 'd', 'e', 'f', 'hidden'), shown: new Matches('f', 'b', 'a', 'd', 'c', 'e'),
    sel: new Set(['b', 'c', 'e']), pendingDeletes: new Set(), route: { name: 'library' },
  };
  const heldGone = new Map(), marked = [], removed = [];
  const fileElements = new Map(['f', 'b', 'a'].map((slug) => [slug, { slug, remove: () => removed.push(slug) }]));
  const noop = () => {};
  const stubs = {
    S, fileElements, heldGone, held: () => held, markGone: (el) => marked.push(el.slug), deskFiles: S.items,
    isDesk: () => false, FRESH: {}, $: () => ({}), growWindow: noop, deriveProjects: noop, renderTree: noop,
    syncViews: noop, renderTabs: noop, renderHead: noop, syncArrivals: noop, syncBulk: noop, syncAnswers: noop, renderStart: noop,
  };
  const merge = new Function(...Object.keys(stubs), code + '\nreturn mergeRows;')(...Object.values(stubs));

  merge(rows('a', 'c', 'e', 'f'));
  assert.deepEqual([...S.shown], ['f', 'b', 'a', 'd', 'c', 'e']);
  assert.deepEqual([...heldGone.keys()], ['b', 'd']);
  assert.deepEqual(marked, ['b']);
  assert.deepEqual([...S.sel], ['c', 'e']);

  held = false;
  passes = 0;
  merge(rows('e', 'f'));
  assert.deepEqual([...S.shown], ['f', 'b', 'd', 'e']);
  assert.deepEqual([...S.sel], ['e']);
  assert.deepEqual(removed, ['a']);
  assert.ok(passes <= 1, 'each missing file would scan the whole list again');
});
