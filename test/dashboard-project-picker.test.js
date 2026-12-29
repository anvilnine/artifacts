import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the project picker keeps identical matches but replaces a different project or current marker', async () => {
  const script = await readFile(new URL('../public/dashboard/shell.js', import.meta.url), 'utf8');
  const picker = /function openProjectsSheet\([^]*?\n\}/.exec(script)[0];
  const input = { value: '', addEventListener(type, fn) { this[type] = fn; } };
  const list = { set innerHTML(html) { this.render = { html }; } };
  const S = {
    items: [], route: '#library',
    projects: new Map([['Café/Plan', { descendants: 1 }], ['Studio/Plan', { descendants: 2 }]]),
  };
  const stubs = {
    S, document: { createElement: () => ({}) }, qs: (tag) => tag === 'input' ? input : list,
    views: [], unreadTotal: () => 0, ask: () => {}, ic: () => '', esc: (s) => s, folderIcon: () => 'folder',
    projHash: (p) => '#' + p, pathLabel: (p) => p.replace('/', ' / '), locKey: (route) => route,
  };
  new Function(...Object.keys(stubs), picker + '\nopenProjectsSheet();')(...Object.values(stubs));
  function search(value) {
    input.value = value;
    input.input();
    return list.render;
  }
  const cafe = search('café');
  list.scrollTop = 80;
  assert.equal(search('CAFÉ / p'), cafe);
  assert.equal(list.scrollTop, 0);
  const studio = search('studio');
  assert.notEqual(studio, cafe);
  assert.match(studio.html, /Studio/);
  S.route = '#Studio/Plan';
  assert.notEqual(search('studio/plan'), studio);
  assert.doesNotMatch(search('missing').html, /Studio/);
  assert.match(search('').html, /Café.*Studio/);
});
