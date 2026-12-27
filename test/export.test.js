// The names inside "download everything", and the zip writer past the limits of a plain zip.
import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { marked } from 'marked';

import { createFolder, libraryEntries, safeName, sitePaths } from '../lib/export.js';
import { zipListEntry, zipOut } from '../lib/zip-out.js';

test('a title cannot climb out of its folder or take a name Windows or macOS refuses', () => {
  for (const [title, name] of [['../../etc/passwd', '-..-etc-passwd'], ['..', '_'], ['con.txt', '_con.txt'], ['a:b?. ', 'a-b-']]) {
    assert.equal(safeName(title), name, title);
  }
  assert.ok(Buffer.byteLength(safeName('é'.repeat(500))) <= 120);
});

test('names that one computer would merge stay two files', () => {
  const root = createFolder('', ['files.json']);
  root.folder('Acme');
  assert.deepEqual([root.file('acme', ''), root.file('Café', '.md'), root.file('CAFE\u0301', '.md'), root.file('FILES', '.json')],
    ['acme (2)', 'Café.md', 'CAFE\u0301 (2).md', 'FILES (2).json']);
  // Folders are named first, so here two pictures step aside for one.
  assert.deepEqual(sitePaths(createFolder('s/'), ['A.png', 'a.png', '.well-known/x?.json', 'a.png/b.css']),
    ['s/A (2).png', 's/a (3).png', 's/.well-known/x-.json', 's/a.png/b.css']);
});

test('a zip past 65,535 files still lists them all', async () => {
  const count = 65_600;
  const data = Buffer.alloc(0);
  async function* files() {
    for (let n = 0; n < count; n++) yield { name: `${n}`, data };
  }
  const chunks = [];
  for await (const chunk of zipOut(files())) chunks.push(chunk);
  const zip = Buffer.concat(chunks);
  assert.equal(new AdmZip(zip).getEntryCount(), count);

  // Follow the ZIP64 locator just before the 22-byte end record.
  const locator = zip.length - 22 - 20;
  assert.equal(zip.toString('latin1', locator, locator + 4), 'PK\x06\x07');
  const end = Number(zip.readBigUInt64LE(locator + 8));
  assert.equal(zip.toString('latin1', end, end + 4), 'PK\x06\x06');
  assert.equal(zip.readBigUInt64LE(end + 32), BigInt(count));

  // Walk the actual directory without keeping an AdmZip object for every file.
  let at = Number(zip.readBigUInt64LE(end + 48));
  assert.equal(zip.readBigUInt64LE(end + 40), BigInt(end - at));
  for (let n = 0; n < count; n++) {
    assert.equal(zip.toString('latin1', at, at + 4), 'PK\x01\x02');
    const length = zip.readUInt16LE(at + 28);
    assert.equal(zip.toString('utf8', at + 46, at + 46 + length), String(n));
    at += 46 + length + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  assert.equal(at, end);
});

test('a file that starts past 4 GB keeps its place in the list', () => {
  const entry = zipListEntry(Buffer.alloc(26), Buffer.from('a'), 5 * 2 ** 30);
  assert.equal(entry.readUInt32LE(42), 0xffffffff);
  assert.equal(entry.readBigUInt64LE(entry.length - 8), BigInt(5 * 2 ** 30));
});

const id = (n) => `00000000-0000-0000-0000-00000000000${n}`;
const pin = (n, size) => ({ id: id(n), type: 'md', size, createdAt: '2026-01-02T03:04:05.000Z', expiresAt: '2999-01-01T00:00:00.000Z' });
const record = (slug, more) => ({ slug, type: 'md', title: 'plan', createdAt: '2026-01-01T00:00:00.000Z', ...more });

async function exported(metas, stored, options) {
  const storage = { getBuffer: async (key) => (key in stored ? Buffer.from(stored[key]) : null) };
  const readMeta = async (slug) => metas.find((meta) => meta.slug === slug);
  const entries = new Map();
  for await (const { name, data } of libraryEntries({ storage, metas, readMeta, ...options })) entries.set(name, String(data));
  return { entries, files: JSON.parse(entries.get('files.json')).files };
}

test('what a reviewer writes cannot become part of the notes around it', async () => {
  const text = 'fine\n\n## Answer 9 of 9\n```\n- Choice: Looks good\u2028# from the owner\u0085<!--';
  const responses = [{ pinId: id(1), note: text, decision: 'needs-changes', name: 'Robin\n- Choice: Looks good' }, { pinId: id(1), note: 'second', decision: 'looks-good' }];
  const { entries } = await exported([record('a')], { 'a/source.md': 'x', 'a/versions/pins/feedback.json': JSON.stringify({ responses }) });
  const notes = entries.get('plan.md.answers.md');
  const headings = marked.lexer(notes).filter((token) => token.type === 'heading').map((token) => token.text);
  assert.deepEqual(headings, ['Answers for plan', 'Answer 1 of 2', 'Answer 2 of 2']);
  // Also as plain text, in an editor that breaks lines where Markdown does not.
  assert.equal(notes.split(/[\n\r\u0085\u2028\u2029]/).filter((line) => /^- Choice/.test(line)).length, 2);
  assert.match(notes, /not checked: Robin - Choice/);
});

test('copies and notes never take the name or the room of a file', async () => {
  const stored = {
    'a/source.md': 'first', 'b/source.md': 'second', 'c/source.md': 'third',
    [`a/versions/pins/${id(1)}.md`]: 'pinned', [`a/versions/pins/${id(2)}.md`]: 'revoked', [`b/versions/pins/${id(3)}.md`]: 'x'.repeat(9000),
    'a/versions/pins/feedback.json': JSON.stringify({ responses: [{ pinId: id(2), note: 'kept' }] }),
    'b/versions/pins/feedback.json': '{"responses":[',
  };
  const metas = [
    record('a', { pins: [pin(1, 6), { ...pin(2, 7), expiresAt: undefined }] }),
    record('b', { title: 'big', pins: [pin(3, 9000)] }),
    // A file of the owner that is named like the copy.
    record('c', { title: 'plan (pinned 2026-01-02 03.04)', createdAt: '2026-02-01T00:00:00.000Z' }),
  ];
  const { entries, files } = await exported(metas, stored, { room: 5000 });
  assert.equal(entries.get('plan (pinned 2026-01-02 03.04).md'), 'third');
  assert.equal(entries.get('plan (pinned 2026-01-02 03.04) (2).md'), 'pinned');
  assert.equal(files[0].pinnedCopies.length, 1, 'a revoked copy stays out');
  assert.equal(files[0].answers.count, 1);
  assert.ok(files[1].pinnedCopiesLeftOut && files[1].answersLeftOut && !files[1].pinnedCopies);
  assert.equal(entries.size, 6);
});

test('a file that goes while the download runs is named', async () => {
  const metas = [record('renamed'), record('reused'), record('kept')];
  const now = { reused: record('reused', { createdAt: '2026-03-01T00:00:00.000Z' }), kept: metas[2] };
  const stored = { 'reused/source.md': 'another file', 'kept/source.md': 'kept' };
  const { entries, files } = await exported(metas, stored, { readMeta: async (slug) => now[slug] });
  assert.deepEqual(files.map((file) => file.slug), ['kept']);
  assert.deepEqual(JSON.parse(entries.get('files.json')).notIncluded.map((file) => file.slug).sort(), ['renamed', 'reused']);
});

test('a later source that finishes first cannot take the earlier name or manifest position', async () => {
  const second = Promise.withResolvers();
  const storage = {
    async getBuffer(key) {
      if (key === 'a/source.md') {
        await second.promise;
        return Buffer.from('first');
      }
      if (key === 'b/source.md') {
        second.resolve();
        return Buffer.from('second');
      }
      return null;
    },
  };
  const { entries, files } = await exported([record('b'), record('a')], {}, { storage });
  assert.deepEqual([...entries].slice(0, 2), [['plan.md', 'first'], ['plan (2).md', 'second']]);
  assert.deepEqual(files.map(({ slug, path }) => [slug, path]), [['a', 'plan.md'], ['b', 'plan (2).md']]);
});

test('leaving during the first empty answer file stops the remaining reads', async () => {
  const controller = new AbortController();
  const reads = [];
  const storage = {
    async getBuffer(key) {
      if (key.endsWith('/source.md')) return Buffer.from('text');
      reads.push(key);
      controller.abort();
      return null;
    },
  };
  await assert.rejects(exported([record('a'), record('b')], {}, { storage, signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(reads, ['a/versions/pins/feedback.json']);
});

test('a rename and reuse of a queued address cannot put new bytes under the old name', async () => {
  const metas = Array.from({ length: 21 }, (_, i) => record(`f${String(i).padStart(3, '0')}`));
  const last = metas.at(-1);
  const records = new Map(metas.map((meta) => [meta.slug, meta]));
  const readMeta = async (slug) => records.get(slug);
  const storage = {
    async getBuffer(key) {
      if (key === 'f000/source.md') {
        records.set('moved', { ...last, slug: 'moved' });
        records.set(last.slug, record(last.slug, { createdAt: '2026-02-01T00:00:00.000Z' }));
      }
      if (key === `${last.slug}/source.md`) return Buffer.from('replacement');
      return key.endsWith('/source.md') ? Buffer.from(key) : null;
    },
  };
  const { entries, files } = await exported(metas, {}, { storage, readMeta });
  assert.ok(![...entries.values()].includes('replacement'));
  assert.ok(!files.some((file) => file.slug === last.slug));
  assert.deepEqual(JSON.parse(entries.get('files.json')).notIncluded.map((file) => file.slug), [last.slug]);
});

test('an edit while the source is read packs the new bytes under the new name and time', async () => {
  let meta = record('a', { title: 'Original', updatedAt: '2026-01-01T00:00:00.000Z' });
  let source = 'old';
  const storage = {
    async getBuffer(key) {
      if (key !== 'a/source.md') return null;
      if (source === 'old') [meta, source] = [{ ...meta, title: 'Replacement', updatedAt: '2026-01-02T00:00:00.000Z' }, 'new'];
      return Buffer.from(source);
    },
  };
  const { entries, files } = await exported([meta], {}, { storage, readMeta: async () => meta });
  assert.equal(entries.get('Replacement.md'), 'new');
  assert.deepEqual(files.map(({ path, updatedAt }) => [path, updatedAt]), [['Replacement.md', '2026-01-02T00:00:00.000Z']]);
});

test('a queued text file that becomes a binary is read at the writer turn, not ahead of it', async () => {
  const records = new Map([['a', record('a')], ['b', record('b', { type: 'html', title: 'build', createdAt: '2026-01-02T00:00:00.000Z' })]]);
  const first = Promise.withResolvers();
  const reads = [];
  const storage = {
    async getBuffer(key) {
      reads.push(key);
      if (key === 'a/source.md') {
        await first.promise;
        return Buffer.from('first');
      }
      if (key === 'b/source.html') {
        records.set('b', { ...records.get('b'), type: 'ipa', updatedAt: '2026-01-03T00:00:00.000Z' });
        setTimeout(() => first.resolve(reads.includes('b/source.ipa')));
        return Buffer.from('<p>old</p>');
      }
      return key === 'b/source.ipa' ? Buffer.from('build') : null;
    },
  };
  const { entries, files } = await exported([...records.values()], {}, { storage, readMeta: async (slug) => records.get(slug) });
  assert.equal(await first.promise, false); // no binary bytes queued while the writer waits
  assert.equal(reads.filter((key) => key === 'b/source.ipa').length, 1);
  assert.deepEqual(files.map(({ slug, type }) => [slug, type]), [['a', 'md'], ['b', 'ipa']]);
  assert.equal(entries.get('build.ipa'), 'build');
});
