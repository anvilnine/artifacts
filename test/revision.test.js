import test from 'node:test';
import assert from 'node:assert/strict';
import { contentRevision } from '../lib/revision.js';
import { writeContent } from '../lib/versions.js';

test('revisions distinguish type conversions and binary edits beyond the source excerpt', () => {
  const text = 'é'.repeat(2048);
  const bytes = Buffer.from(text);
  assert.equal(contentRevision('md', text), contentRevision('md', bytes));
  assert.notEqual(contentRevision('html', bytes), contentRevision('md', bytes));
  const pdf = byte => Buffer.concat([bytes, Buffer.from([byte])]);
  assert.notEqual(contentRevision('pdf', pdf(0xfe)), contentRevision('pdf', pdf(0xff)));
});

test('a new version cannot overwrite content changed while the write waited', async () => {
  const meta = { slug: 'draft', type: 'html', versionLimit: 1 };
  let source = Buffer.from('first');
  const storage = { getBuffer: async () => source };
  const seen = contentRevision(meta.type, source);
  const waitForRoom = async (_, write) => {
    source = Buffer.from('another tab');
    await write();
  };
  const replace = async () => { source = Buffer.from('mine'); };
  await assert.rejects(writeContent(storage, meta, meta, replace, seen, waitForRoom), {
    status: 409, code: 'content_changed', currentRevision: contentRevision(meta.type, 'another tab'),
  });
  assert.equal(source.toString(), 'another tab');
});
