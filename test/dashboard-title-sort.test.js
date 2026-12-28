import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('each title sort uses the current browser locale for the entire list', async () => {
  const script = await readFile(new URL('../public/dashboard/library.js', import.meta.url), 'utf8');
  const code = script.slice(script.indexOf('// Order is decided'), script.indexOf('const byRank'));
  const S = { sort: 'title', items: ['Z 10', 'Å', 'Z 2'].map((slug) => ({ slug })) };
  let language = 'en', created = 0;
  const browser = {
    Collator: function (locale, options) {
      created++;
      return new Intl.Collator(locale ?? language, options);
    },
  };
  const resort = new Function('S', 'Intl', 'titleOf', code + '\nreturn resort;')(S, browser, (a) => a.slug);
  resort();
  assert.deepEqual([...S.rank.keys()], ['Å', 'Z 2', 'Z 10']);
  language = 'sv';
  resort();
  assert.deepEqual([...S.rank.keys()], ['Z 2', 'Z 10', 'Å']);
  assert.equal(created, 2);
});
