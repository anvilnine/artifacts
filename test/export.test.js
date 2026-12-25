// The names inside "download everything", and the zip writer past the limits of a plain zip.
import test from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';

import { createFolder, safeName, sitePaths } from '../lib/export.js';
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
  async function* files() {
    for (let n = 0; n < 65_600; n++) yield { name: `${n}`, data: Buffer.alloc(0) };
  }
  const chunks = [];
  for await (const chunk of zipOut(files())) chunks.push(chunk);
  assert.equal(new AdmZip(Buffer.concat(chunks)).getEntries().length, 65_600);
});

test('a file that starts past 4 GB keeps its place in the list', () => {
  const entry = zipListEntry(Buffer.alloc(26), Buffer.from('a'), 5 * 2 ** 30);
  assert.equal(entry.readUInt32LE(42), 0xffffffff);
  assert.equal(entry.readBigUInt64LE(entry.length - 8), BigInt(5 * 2 ** 30));
});
