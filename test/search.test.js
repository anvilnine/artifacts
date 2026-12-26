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

test('a word start may hold punctuation, and letters match across case', () => {
  const at = (title, n) => ({ slug: 's' + n, title, updatedAt: '2026-0' + n });
  const find = (q, ...titles) => searchArtifacts(titles.map(at), q).map(a => a.title);
  assert.deepEqual(find('q4-plan', 'Team q4-plan', 'Team xq4-plan'), ['Team q4-plan', 'Team xq4-plan']);
  assert.deepEqual(find('v2.1', 'Release v2.1 notes', 'rev2.1'), ['Release v2.1 notes', 'rev2.1']);
  assert.deepEqual(find('ΟΣ', 'ΟΣΑ'), ['ΟΣΑ']);
  assert.deepEqual(find('izmir', 'İzmir'), ['İzmir']);
  assert.equal(searchArtifacts([{ slug: 'a', title: 'Same' }, { slug: 'b', title: 'Same', updatedAt: '2026-01' }], 'same')[0].slug, 'b');
});

test('a title hit comes before a file name hit, and that before a project hit', () => {
  const items = [
    { slug: 'may-news', title: 'Newsletter, May', project: 'Harbour Bakery/Reports', updatedAt: '2026-09' },
    { slug: 'harbour-report-raw', title: 'Numbers', updatedAt: '2026-08' },
    { slug: 'monthly', title: 'Monthly report', project: 'Harbour Bakery', updatedAt: '2026-01' },
    { slug: 'sum', title: 'Report for Harbour', updatedAt: '2025-01' },
    { slug: 'last', type: 'pdf', title: 'Old scan', updatedAt: '2024-01' },
    { slug: 'other', title: 'last.pdf notes', updatedAt: '2026-10' },
  ];
  assert.deepEqual(searchArtifacts(items, 'harbour report').map((a) => a.slug), ['sum', 'monthly', 'harbour-report-raw', 'may-news']);
  assert.equal(searchArtifacts(items, 'last.pdf')[0].slug, 'last', 'an exact file name stays first');
});

test('every word must match a searchable field', () => {
  const draft = { slug: 'draft', project: 'Acme/Web', tags: ['green'], updatedAt: '2026-01' };
  const other = { ...draft, tags: [], target: 'https://green.example', hasPassword: true };
  assert.deepEqual(searchArtifacts([other, draft], 'web GREEN'), [draft]);
  assert.deepEqual(searchArtifacts([other], 'hasPassword'), []);
});
