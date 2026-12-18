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
