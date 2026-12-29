import assert from 'node:assert/strict';
import { test } from 'node:test';
import { copyAs, findFiles, parseQuery, readAddress } from '../lib/palette-query.js';

const now = new Date(2026, 11, 24, 15, 0).getTime(); // a Thursday
const at = (day, hour = 12) => new Date(2026, 11, day, hour).toISOString();
const files = [
  { slug: 'invoice', title: 'Invoice', type: 'pdf', project: 'Studio/Billing', visibility: 'public', createdAt: at(16), updatedAt: at(23) },
  { slug: 'old-invoice', title: 'Old invoice', type: 'pdf', project: 'Studio2', visibility: 'private', createdAt: at(2), updatedAt: at(2) },
  { slug: 'beta', title: 'Beta', type: 'apk', visibility: 'private', createdAt: at(20), updatedAt: at(20), expiresAt: at(25, 23) },
  { slug: 'nightly', title: 'Nightly', type: 'ipa', visibility: 'public', createdAt: at(20), updatedAt: at(20), expiresAt: at(25, 23) },
  { slug: 'private-notes', title: 'Private notes', type: 'md', visibility: 'public', tags: ['launch'], createdAt: at(1), updatedAt: at(1), expiresAt: at(1, 13) },
];
const o = { now, projects: ['Studio', 'Studio/Billing', 'Studio2'], starred: () => false };
const find = (text) => { const r = findFiles(files, parseQuery(text, o)); return [...r.named, ...r.understood].map((a) => a.slug).sort(); };

test('filters narrow by key and a project never takes in its namesake', () => {
  assert.deepEqual(find('type:pdf project:studio'), ['invoice']);
  assert.deepEqual(find('type:pdf type:md'), ['invoice', 'old-invoice', 'private-notes']);
  assert.deepEqual(find('expires:7d'), ['beta', 'nightly']);
  assert.deepEqual(find('is:expired'), ['private-notes']);
  assert.deepEqual(find('project:"Studio / Billing" inv'), ['invoice']);
  assert.deepEqual(find('ends:7d'), find('expires:7d'));
  assert.deepEqual(find('is:ended'), find('is:expired'));
});

test('project filters match whole paths under each root and keep file order', () => {
  const projects = ['West/Café', 'East/Café', 'East/Caféteria'];
  const items = [
    { slug: 'deep', project: 'East/Café/Print/Proofs' },
    { slug: 'longer', project: 'East/Caféteria' },
    { slug: 'unfiled' },
    { slug: 'other', project: 'North/Café' },
    { slug: 'direct', project: 'West/Café' },
    { slug: 'child', project: 'East/Café/Web' },
  ];
  const matches = (text) => findFiles(items, parseQuery(text, { ...o, projects })).named.map((a) => a.slug);
  assert.deepEqual(matches('project:"  CAFE\u0301  "'), ['deep', 'direct', 'child']);
  assert.deepEqual(matches('project:caf'), ['deep', 'longer', 'direct', 'child']);
  assert.deepEqual(matches('project:"East / Café"'), ['deep', 'child']);
});

// Clients have such names, and a sign must not cut the filter in two.
test('a project named like a client is found by its name', () => {
  const names = ["O'Brien", 'Smith & Sons', 'Smith, Jones (UK)', 'A+B'];
  const own = names.map((project, i) => ({ slug: `f${i}`, title: 'x', type: 'md', project }));
  for (const [i, name] of names.entries()) {
    const found = findFiles(own, parseQuery(`project:"${name}"`, { ...o, projects: names }));
    assert.deepEqual([...found.named, ...found.understood].map((a) => a.slug), [`f${i}`], name);
  }
});

test('a filter that cannot be read finds nothing instead of everything', () => {
  for (const text of ['type:exe', 'expires:2026-02-31', 'project:nowhere', 'is:constructor']) {
    assert.equal(parseQuery(text, o).problems.length, 1, text);
    assert.deepEqual(find(text), [], text);
  }
});

test('plain sentences become the same filters', () => {
  assert.deepEqual(find('PDFs shared last week'), ['invoice']);
  assert.deepEqual(find('private builds expiring tomorrow'), ['beta']);
  assert.deepEqual(find('private builds ending tomorrow'), ['beta']);
  assert.deepEqual(find('builds in the last 7 days'), ['beta', 'nightly']);
  assert.deepEqual(find('files tagged launch'), ['private-notes']);
  assert.deepEqual(find('pdfs in studio'), ['invoice']);
});

test('a negative is not read as its opposite, and ending leaves out what has ended', () => {
  assert.equal(parseQuery('files not public', o).natural.length, 0);
  assert.deepEqual(find('expired this month'), ['private-notes']);
  assert.deepEqual(find('expires this month'), ['beta', 'nightly']);
});

test('a file named with a filter word is still found by its name', () => {
  assert.deepEqual(find('private notes'), ['private-notes']);
});

test('only addresses of this server name a file, and the key stays out of the answer', () => {
  const homes = ['https://drop.example/base'];
  assert.deepEqual(readAddress('https://drop.example/base/a/invoice?k=secret', homes), { kind: 'file', slug: 'invoice' });
  assert.deepEqual(readAddress('https://drop.example/base/a/_pins/invoice/abc', homes), { kind: 'file', slug: 'invoice' });
  assert.equal(readAddress('https://drop.example.evil/base/a/invoice', homes).kind, 'web');
  assert.equal(readAddress('https://drop.example/basement/a/invoice', homes).kind, 'web');
  assert.equal(readAddress('see https://drop.example/base/a/invoice', homes), null);
});

test('a title cannot break out of the copied markup', () => {
  const title = '"><script>x</script> [a](b)';
  assert.doesNotMatch(copyAs('html', { title, url: 'https://d.example/a/x' }), /<script|"><s/);
  assert.doesNotMatch(copyAs('iframe', { title, embed: 'https://d.example/a/x?raw=1' }), /<script/);
  assert.equal(copyAs('markdown', { title: 'a](http://evil) [b', url: 'https://d.example/a/x' }), '[a\\](http://evil) \\[b](https://d.example/a/x)');
});
