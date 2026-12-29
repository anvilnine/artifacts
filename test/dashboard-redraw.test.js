import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
const titles = source.slice(source.indexOf('let twins = null;'), source.indexOf('function cardHtml('));
const refresh = source.slice(source.indexOf('function mergeRows('), source.indexOf('function syncArrivals('));

function desk(items, held) {
  const S = { items, route: { name: 'answers' }, pendingDeletes: new Set(), sel: new Set(), shown: items.map((a) => a.slug) };
  const calls = [];
  const row = () => ({ dataset: { which: '' }, hasAttribute: () => false, contains: () => false, replaceWith() {}, remove() {} });
  const fileElements = new Map(items.map((a) => [a.slug, row()]));
  const noop = () => {};
  const stubs = {
    S, FRESH: {}, fileElements, held, isDesk: () => true, deskKey: () => 'answers',
    heldGone: new Map(), markGone: noop, deskFiles: items, growWindow: noop,
    $: () => ({ dataset: { built: 'answers' } }),
    qs: (selector, el) => selector === '#items .inline-title'
      ? [...fileElements.values()].find((item) => item.editing) : el?.editing,
    document: { createElement: () => ({ content: { firstElementChild: row() } }) },
    titleOf: (a) => a.title, unreadOf: (a) => a.unread, listShown: () => true,
    rowHtml: (a) => calls.push(a.slug), wirePreviews: noop, syncStop: () => calls.push('tab'),
    renderLibrary: () => calls.push('library'), deriveProjects: noop, renderTree: noop, syncViews: noop,
    renderTabs: noop, renderHead: noop, syncArrivals: noop, syncBulk: noop, syncAnswers: noop, renderStart: noop,
  };
  const merge = new Function(...Object.keys(stubs), `${titles}\n${refresh}\nreturn mergeRows;`)(...Object.values(stubs));
  return { S, calls, fileElements, merge };
}

test('a held list updates changed rows and their new namesakes before restoring Tab once', () => {
  const files = [
    { slug: 'a', title: 'Draft', project: 'West' },
    { slug: 'b', title: 'Report', project: 'East' },
    { slug: 'c', title: 'Plan' },
    { slug: 'd', title: 'Editing' },
  ];
  const { calls, fileElements, merge } = desk(files, () => true);
  const editor = fileElements.get('d');
  editor.editing = true;
  merge([{ ...files[0], title: 'Report' }, files[1], { ...files[2], unread: 1 }, { ...files[3], unread: 2 }]);
  assert.deepEqual(calls, ['a', 'b', 'c', 'tab']);
  assert.equal(fileElements.get('d'), editor);
});

test('a new answer that reorders the library skips replacements of the old rows', () => {
  const files = [{ slug: 'a', title: 'Draft' }, { slug: 'b', title: 'Report' }];
  const { calls, merge } = desk(files, () => false);
  merge([{ ...files[0], title: 'Final' }, { ...files[1], unread: 1 }]);
  assert.deepEqual(calls, ['library']);
  assert.equal(files[0].title, 'Final');
});

test('an unfocused editor does not keep a stale title after new answers reorder the list', () => {
  const files = [{ slug: 'a', title: 'Draft', updatedAt: 'v1' }, { slug: 'b', title: 'Report' }];
  const { calls, fileElements, merge } = desk(files, () => false);
  fileElements.get('a').editing = true;
  merge([{ ...files[0], title: 'Renamed elsewhere', updatedAt: 'v2' }, { ...files[1], unread: 1 }]);
  assert.deepEqual(calls, ['library']);
  assert.equal(files[0].title, 'Renamed elsewhere');
});

test('a newly disabled button can lose focus as rows change, letting the answers reorder', () => {
  const files = [{ slug: 'a', title: 'Draft' }, { slug: 'b', title: 'Report' }];
  let focused = true;
  const { calls, fileElements, merge } = desk(files, () => focused);
  fileElements.get('a').editing = true;
  fileElements.get('b').replaceWith = () => { focused = false; };
  merge([{ ...files[0], title: 'Renamed elsewhere' }, { ...files[1], unread: 1, disabled: true }]);
  assert.deepEqual(calls, ['b', 'tab', 'library']);
});

test('a button losing focus lets a removed row leave the list before Select all', () => {
  const files = [{ slug: 'a', title: 'Draft' }, { slug: 'b', title: 'Report' }, { slug: 'c', title: 'Plan' }];
  let focused = true;
  const { S, fileElements, merge } = desk(files, () => focused);
  fileElements.get('a').replaceWith = () => { focused = false; };
  merge([{ ...files[0], disabled: true }, files[2]]);
  assert.deepEqual(S.shown, ['a', 'c']);
  assert.equal(fileElements.has('b'), false);
});
