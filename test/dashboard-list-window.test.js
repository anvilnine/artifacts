import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('a long List jump draws the target and leaves the rest of the gap for scrolling', async () => {
  const library = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const functions = ['reach', 'listRange', 'fillGap'].map((name) => new RegExp('function ' + name + '\\([^]*?\\n\\}').exec(library)[0]);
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
    gapObserver: {}, qs: () => ({}), qsa: () => [gap], makeFiles: (slugs) => slugs,
    syncMore() {}, syncGaps() {}, placeGone() {}, syncSetSize() {}, syncStop() {},
    growWindow() { assert.fail('drew all the intervening files'); },
  };
  const reach = new Function(...Object.keys(stubs), functions.join('\n') + '\nreturn reach;')(...Object.values(stubs));

  assert.ok(reach(shown.at(-1))?.isConnected);
  assert.ok(!fileElements.has(shown[5000]));
  gap.dataset.to = shown.findLastIndex((slug) => !fileElements.has(slug)) + 1;
  assert.ok(reach(shown[5000])?.isConnected);
  assert.ok(!fileElements.has(shown[2500]));
  assert.ok(!fileElements.has(shown[7500]));
});
