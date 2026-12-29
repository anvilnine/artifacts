// A duplicate below the last visible result can change which file a person chooses.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('Find in Trash compares every match with the library once, including matches past the limit', async () => {
  const script = (name) => readFile(new URL('../public/dashboard/' + name, import.meta.url), 'utf8');
  const library = await script('library.js');
  const palette = await script('palette.js');
  const titles = /let twins = null;[^]*?function whichOf\([^]*?\n\}/.exec(library)[0];
  const options = /function trashRow\([^]*?\n\}\nfunction trashOptions\([^]*?\n\}/.exec(palette)[0];
  let reads = 0;
  const live = { slug: 'live', project: 'North/Team', get title() { reads++; return 'Other'; } };
  const make = new Function('S', 'titleOf', 'fileName', 'fmtDate', 'MAX_ROWS', titles + options + '; return { trashRow, trashOptions };');
  const { trashRow, trashOptions } = make({ items: [live] }, (a) => a.title, (a) => a.slug + '.md', () => '', 2);
  const first = { slug: 'one', project: 'South/Team', title: 'Plan' };
  const matches = [first, { slug: 'two', title: 'Other', project: 'South/Team' }, { slug: 'three', title: 'Notes' }, { ...first, slug: 'four', title: ' PLAN ' }];
  const rows = trashOptions(matches);
  assert.equal(reads, 1);
  assert.deepEqual(rows.map((r) => r.key), ['trash:one', 'trash:two', 'trash:three']);
  assert.equal(rows[0].sub, 'one.md');
  assert.equal(rows[0].which, true);
  assert.equal(rows[1].sub, 'South / Team ·\u00a0two.md');
  assert.equal(trashOptions([first])[0].which, false);
  assert.equal(trashRow(first).which, false);
});
