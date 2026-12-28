import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('a slow rename keeps the visible tree and its expansion state together', async () => {
  const script = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const rename = /async function renameProject\([^]*?\n\}/.exec(script)[0];
  const S = { projectsApi: true, projects: new Map(), expanded: new Set(['A', 'A/Reports', 'Archive']) };
  const started = Promise.withResolvers();
  const loaded = Promise.withResolvers();
  const stubs = {
    S, api: async () => ({ ok: true, data: {} }),
    loadData: () => { started.resolve(); return loaded.promise; },
    under: (p, root) => p === root || p.startsWith(root + '/'),
    moveTabs() {}, saveExpanded() {}, renderAll() {},
  };
  const renameProject = new Function(...Object.keys(stubs), rename + '\nreturn renameProject;')(...Object.values(stubs));

  const done = renameProject('A', 'B');
  await started.promise;
  // The old rows are still on screen. Close A before the refresh finishes.
  assert.deepEqual(S.expanded, new Set(['A', 'A/Reports', 'Archive']));
  S.expanded.delete('A');
  loaded.resolve(true);
  assert.equal(await done, true);
  assert.deepEqual(S.expanded, new Set(['B/Reports', 'Archive']));
});
