import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('a long List jump draws the target and leaves the rest of the gap for scrolling', async () => {
  const library = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const functions = ['reach', 'listRange', 'fillGap', 'pruneMissingRows'].map((name) => new RegExp('function ' + name + '\\([^]*?\\n\\}').exec(library)[0]);
  const shown = Array.from({ length: 10000 }, (_, i) => 'file-' + i);
  const S = { shown, cap: 240 };
  const row = { isConnected: true, getBoundingClientRect: () => ({ top: 0, bottom: 240 * 60 }) };
  const fileElements = new Map(shown.slice(0, S.cap).map((slug) => [slug, row]));
  const tab = {};
  const gap = {
    dataset: { from: S.cap, to: shown.length },
    before(slugs) {
      for (const slug of slugs) {
        assert.ok(!fileElements.has(slug), 'moved an existing row');
        fileElements.set(slug, row);
      }
    },
  };
  const stubs = {
    S, WINDOW: S.cap, fileElements, listTab: () => tab, listWindows: () => tab.windows,
    gapObserver: {}, qs: () => ({}), qsa: (selector) => selector === '[data-from]' ? [gap] : [...fileElements.values()],
    makeFiles: (slugs) => slugs,
    syncMore() {}, syncGaps() {}, placeGone() {}, syncSetSize() {}, syncStop() {},
    growWindow() { assert.fail('drew all the intervening files'); },
  };
  const reach = new Function(...Object.keys(stubs), functions.join('\n') + '\nreturn reach;')(...Object.values(stubs));

  // A refresh removed the last file that ArrowDown tried to draw.
  S.cap++;
  assert.ok(reach(shown.at(-1))?.isConnected);
  assert.equal(tab.windows.height, 60);
  assert.ok(!fileElements.has(shown[5000]));
  gap.dataset.to = shown.findLastIndex((slug) => !fileElements.has(slug)) + 1;
  assert.ok(reach(shown[5000])?.isConnected);
  assert.ok(!fileElements.has(shown[2500]));
  assert.ok(!fileElements.has(shown[7500]));
});

test('a refresh can remove undrawn files while a List jump is waiting', async () => {
  const library = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const code = library.slice(library.indexOf('const gapObserver ='), library.indexOf('// Rebuild just the spacers.'));
  const shown = ['first', 'removed', 'held', 'last'];
  const S = { shown, items: [{ slug: 'first' }, { slug: 'last' }], sel: new Set(['first', 'removed', 'last']) };
  const row = { isConnected: true };
  const fileElements = new Map([['first', row], ['last', row]]);
  const gap = {
    isConnected: true, dataset: { from: 1, to: 3 },
    getBoundingClientRect: () => ({ top: 0, bottom: 120, height: 120 }),
    before(slugs) { for (const slug of slugs) if (slug === 'held') fileElements.set(slug, row); },
  };
  const stubs = {
    S, fileElements, heldGone: new Map([['held', {}]]), deskFiles: shown.map((slug) => ({ slug })),
    moreObserver: {}, IntersectionObserver: class { constructor(callback) { this.trigger = callback; } },
    innerHeight: 70, $: () => ({}), listWindows: () => ({}), makeFiles: (slugs) => slugs,
    syncGaps() {}, syncSetSize() {}, syncStop() {}, syncBulk() {},
    scrollBy() { assert.fail('tried to scroll to a missing anchor'); },
  };
  const observer = new Function(...Object.keys(stubs), code + '\nreturn gapObserver;')(...Object.values(stubs));
  observer.trigger([{ target: gap, isIntersecting: true }]);
  assert.deepEqual(S.shown, ['first', 'held', 'last']);
  assert.deepEqual([...S.sel], ['first', 'last']);
  // Unchecking Select all clears the rows still shown. A file that comes back must stay unchecked.
  for (const slug of S.shown) S.sel.delete(slug);
  S.items.push({ slug: 'removed' });
  assert.equal(S.sel.size, 0);
});

test('a gap at the end of filtered results stays before rows marked as gone', async () => {
  const library = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const functions = ['syncGaps', 'placeGone'].map((name) => new RegExp('function ' + name + '\\([^]*?\\n\\}').exec(library)[0]);
  const kept = { isConnected: true }, gone = { isConnected: true };
  const children = [kept, gone];
  const files = {
    insertBefore(row, next) { children.splice(next ? children.indexOf(next) : children.length, 0, row); },
    append(row) { children.splice(children.indexOf(row), 1); children.push(row); },
    querySelector: () => children.find((row) => row.dataset?.from),
  };
  const windows = { height: 60 };
  const stubs = {
    S: { shown: ['kept', 'later'], cap: 1 }, fileElements: new Map([['kept', kept], ['gone', gone]]),
    listWindows: () => windows, heldGone: new Map([['gone', {}]]),
    qsa: () => [], gapObserver: { disconnect() {}, observe() {} },
    document: { createElement: () => ({ dataset: {}, style: {}, setAttribute() {} }) },
  };
  const sync = new Function(...Object.keys(stubs), functions.join('\n') + '\nreturn syncGaps;')(...Object.values(stubs));
  sync(files);
  assert.equal(children.at(-1), gone);
  assert.equal(children[1].dataset.from, 1);
});
