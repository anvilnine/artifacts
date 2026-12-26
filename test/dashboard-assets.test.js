// The dashboard's files go out without their comment lines.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { parse } from '@babel/parser';
import { lean } from '../lib/dashboard-assets.js';

test('leaving out comment lines changes no code', async () => {
  const dir = new URL('../public/dashboard/', import.meta.url);
  const code = (source) => parse(source, { tokens: true }).tokens
    .filter((token) => !String(token.type).startsWith('Comment')).map((token) => [token.type.label, token.value]);
  for (const name of (await readdir(dir)).filter((file) => file.endsWith('.js'))) {
    const source = await readFile(new URL(name, dir), 'utf8');
    assert.deepEqual(code(lean(source, 'js')), code(source), name);
  }
});
