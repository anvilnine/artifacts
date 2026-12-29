import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('near the top of Cards only the visible Tab stop can extend the search window', async () => {
  const source = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const code = /function onScreen\(\)[^]*?\n\}/.exec(source)[0];
  const shown = ['first', 'second', 'below'];
  const box = (top) => ({ isConnected: true, getBoundingClientRect: () => ({ top, bottom: top + 220 }) });
  const fileElements = new Map(shown.map((slug, i) => [slug, box(i * 220)]));
  const retained = (top, stopSlug, list = false) => {
    const scope = { S: { shown }, fileElements, stopSlug, listShown: () => list, listWindows: () => list, scrollY: 80, innerHeight: 400,
      $: (id) => id === 'items' ? box(top) : { hidden: false } };
    return new Function(...Object.keys(scope), code + '; return onScreen().map(([slug]) => slug)')(...Object.values(scope));
  };

  assert.deepEqual(retained(0, 'second'), ['second']);
  assert.deepEqual(retained(10, 'below'), []);
  assert.deepEqual(retained(-1, 'second'), ['first', 'second']);
  assert.deepEqual(retained(0, 'second', true), ['first', 'second']);
});
