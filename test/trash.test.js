import test from 'node:test';
import assert from 'node:assert/strict';
import { purgeTrash } from '../lib/trash.js';

test('the 30-day purge spares restored files, newer copies and unreadable dates', async () => {
  const due = '2026-01-01T00:00:00.000Z';
  const recent = '2026-01-01T00:00:00.001Z';
  const rows = [
    { slug: 'due', trashedAt: due },
    { slug: 'recent', trashedAt: recent },
    { slug: 'restored', trashedAt: due },
    { slug: 'reused', trashedAt: due },
    { slug: 'malformed', trashedAt: '2020' },
  ];
  const stored = new Map(rows.map(row => [row.slug, row]));
  const removed = [];
  await purgeTrash({
    listTrash: async () => rows,
    withMetaChain: async (slug, run) => {
      // The owner changes two files while the purge waits for their writes.
      if (slug === 'restored') stored.set(slug, { slug });
      if (slug === 'reused') stored.set(slug, { slug, trashedAt: recent });
      await run();
    },
    readStoredMeta: async slug => stored.get(slug),
    removeArtifact: async slug => removed.push(slug),
  }, Date.parse('2026-01-31T00:00:00.000Z'));
  assert.deepEqual(removed, ['due']);
});
