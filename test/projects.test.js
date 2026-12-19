// Project folder writes that HTTP reaches only with a lot of setup.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createProjectRegistry, createProjects } from '../lib/projects.js';

function setup(metas, registered = []) {
  const files = new Map([['projects.json', JSON.stringify({ paths: registered })]]);
  const storage = {
    async getBuffer(key) { return files.has(key) ? Buffer.from(files.get(key)) : null; },
    async put(key, body) { files.set(key, String(body)); },
  };
  const moved = [];
  const projects = createProjects({
    registry: createProjectRegistry(storage),
    artifacts: async () => metas,
    moveArtifact: async (slug) => { moved.push(slug); return true; },
  });
  return { projects, moved, files };
}

// A rename that would push a sub-project past 4 levels must refuse before moving anything.
test('a rename that would nest too deep moves nothing', async () => {
  const { projects, moved, files } = setup([{ slug: 'aaa', project: 'A/B/C/D', updatedAt: '2026-01-01T00:00:00Z' }]);
  const before = files.get('projects.json');
  await assert.rejects(() => projects.rename('A', 'X/Y'), (err) => err.status === 400);
  assert.deepEqual(moved, []);
  assert.equal(files.get('projects.json'), before);
});

test('a merge refuses paths that would move again on the next pass, before writing anything', async () => {
  const { projects, moved, files } = setup([
    { slug: 'first', project: 'Archive/Archive' },
    { slug: 'report', project: 'Archive/Archive/Archive/Q4' },
  ], ['Archive/Archive']);
  const before = files.get('projects.json');
  await assert.rejects(projects.rename('Archive/Archive', 'Archive', { merge: true }), (err) => err.status === 400);
  assert.deepEqual(moved, []);
  assert.equal(files.get('projects.json'), before);
});

// A publish landing under `from` mid-rename used to be left behind, and the retry answered 409.
test('a rename moves what arrives during it, and merge finishes into an existing target', async () => {
  const metas = [{ slug: 'aaa', project: 'Race/Deep' }];
  const files = new Map();
  const storage = {
    async getBuffer(key) { return files.has(key) ? Buffer.from(files.get(key)) : null; },
    async put(key, body) { files.set(key, String(body)); },
  };
  const projects = createProjects({
    registry: createProjectRegistry(storage),
    artifacts: async () => metas.map((m) => ({ ...m })),
    moveArtifact: async (slug, from, to) => {
      const m = metas.find((x) => x.slug === slug);
      m.project = to + m.project.slice(from.length);
      if (slug === 'aaa') metas.push({ slug: 'late', project: 'Race/Deep' }); // published mid-move
      return true;
    },
  });
  assert.deepEqual(await projects.rename('Race', 'Race2'), { from: 'Race', to: 'Race2', artifacts: 2 });
  assert.deepEqual(metas.map((m) => m.project), ['Race2/Deep', 'Race2/Deep']);
  metas.push({ slug: 'bbb', project: 'Race' });
  await assert.rejects(() => projects.rename('Race', 'Race2'), (err) => err.status === 409);
  assert.equal((await projects.rename('Race', 'Race2', { merge: true })).artifacts, 1);
});
