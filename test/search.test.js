import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchArtifacts } from '../lib/search.js';

test('rank all drafts before limiting, newest update first within each rank', () => {
  const items = [
    { slug: 'last', title: 'Decafé', updatedAt: '2026-06' },
    { slug: 'team-menu', title: 'Team Café', updatedAt: '2026-05' },
    { slug: 'first', title: 'Café menu', updatedAt: '2026-04' },
    { slug: 'old', title: 'Café', updatedAt: '2026-01' },
    { slug: 'new', title: 'CAFÉ', updatedAt: '2026-02' },
  ];
  assert.deepEqual(searchArtifacts(items, ' cafe\u0301 ').map(a => a.slug),
    ['new', 'old', 'first', 'team-menu', 'last']);
  assert.equal(searchArtifacts([...items, { slug: 'team', updatedAt: '2025-01' }], 'team')[0].slug, 'team');
});

test('every word must match a searchable field', () => {
  const draft = { slug: 'draft', project: 'Acme/Web', tags: ['green'], updatedAt: '2026-01' };
  const other = { ...draft, tags: [], target: 'https://green.example', hasPassword: true };
  assert.deepEqual(searchArtifacts([other, draft], 'web GREEN'), [draft]);
  assert.deepEqual(searchArtifacts([other], 'hasPassword'), []);
});
