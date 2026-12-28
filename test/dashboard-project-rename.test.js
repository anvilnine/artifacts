import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('a project merge invalidates the old tree and keeps a folder closed during refresh', async () => {
  const read = (name) => readFile(new URL(`../public/dashboard/${name}.js`, import.meta.url), 'utf8');
  const [library, shell] = await Promise.all([read('library'), read('shell')]);
  const rename = /async function renameProject\([^]*?\n\}/.exec(library)[0];
  const render = /let treeProjects[^]*?function renderTree\([^]*?\n\}/.exec(shell)[0];
  const S = {
    projectsApi: true, loaded: true, items: [], projects: new Map([['A', {}], ['B', {}]]),
    shared: new Set(), expanded: new Set(['A', 'A/Reports', 'B', 'Archive']),
  };
  const started = Promise.withResolvers();
  const loaded = Promise.withResolvers();
  const tree = { contains: () => false };
  const link = { previousElementSibling: { matches: () => true, setAttribute() {} }, setAttribute() {} };
  let draws = 0;
  const stubs = {
    S, $: () => tree, document: {}, CSS: { escape: (x) => x },
    qs: (selector) => selector.startsWith('a[data-drop') ? link : null,
    treeBranch: () => String(++draws), pathLabel: String, leafOf: String,
    confirmDlg: async () => true, api: async () => ({ ok: true, data: {} }),
    loadData: () => { started.resolve(); return loaded.promise; },
    under: (p, root) => p === root || p.startsWith(root + '/'),
    moveTabs() {}, saveExpanded() {}, renderAll() {},
  };
  const { renameProject, renderTree } = new Function(...Object.keys(stubs),
    `${rename}\n${render}\nreturn { renameProject, renderTree };`)(...Object.values(stubs));

  renderTree();
  renderTree('Archive');
  assert.equal(draws, 1, 'an unchanged tree can reuse its rows');
  const done = renameProject('A', 'B');
  await started.promise;
  renderTree('Archive');
  assert.equal(draws, 2, 'the old rows reflect the wrong expanded paths during a merge');
  S.expanded.delete('B');
  loaded.resolve(true);
  assert.equal(await done, true);
  assert.deepEqual(S.expanded, new Set(['B/Reports', 'Archive']));
});

test('closing a project menu restores the link or button that opened it', async () => {
  const script = await readFile(new URL('../public/dashboard/base.js', import.meta.url), 'utf8');
  const menus = /let menuOpener = null;[^]*?function closeMenu\([^]*?\n\}/.exec(script)[0];
  const menu = { hidden: true, setAttribute() {}, style: {}, offsetWidth: 80, offsetHeight: 50 };
  const stubs = {
    $: () => menu, phone: { matches: false }, releaseBack() {}, qs: () => null,
    innerWidth: 800, innerHeight: 600,
  };
  const { openMenu, closeMenu } = new Function(...Object.keys(stubs),
    `${menus}\nreturn { openMenu, closeMenu };`)(...Object.values(stubs));

  for (const initial of [null, 'false']) {
    const attrs = new Map(initial === null ? [] : [['aria-expanded', initial]]);
    const opener = {
      getAttribute: (key) => attrs.get(key) ?? null,
      setAttribute: (key, value) => attrs.set(key, value),
      removeAttribute: (key) => attrs.delete(key),
      getBoundingClientRect: () => ({ left: 10, bottom: 30 }),
    };
    openMenu(opener, []);
    assert.equal(opener.getAttribute('aria-expanded'), 'true');
    closeMenu(true);
    assert.equal(opener.getAttribute('aria-expanded'), initial);
  }
});
