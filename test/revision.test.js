import test from 'node:test';
import assert from 'node:assert/strict';
import { contentRevision } from '../lib/revision.js';

test('revisions distinguish type conversions and binary edits beyond the source excerpt', () => {
  const text = 'é'.repeat(2048);
  const bytes = Buffer.from(text);
  assert.equal(contentRevision('md', text), contentRevision('md', bytes));
  assert.notEqual(contentRevision('html', bytes), contentRevision('md', bytes));
  const pdf = byte => Buffer.concat([bytes, Buffer.from([byte])]);
  assert.notEqual(contentRevision('pdf', pdf(0xfe)), contentRevision('pdf', pdf(0xff)));
});
