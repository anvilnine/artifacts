// The empty dashboard names the formats this server takes, and no other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the empty dashboard names only the formats the server accepts', async () => {
  const page = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const code = /  const offers = [^]*?(?=  function offerTypes)/.exec(page)[0];
  const words = (types) => new Function('S', 'APP_TYPES', `${code}; return offeredWords();`)({ limits: { types } }, ['apk', 'aab', 'ipa', 'dmg']);
  assert.equal(words(null), /id="emTypes">([^<]*)</.exec(page)[1], 'without a limit the text of the page stays');
  assert.equal(words(['html', 'md', 'tsx', 'zip']), 'HTML, Markdown, React or a zipped site');
  assert.equal(words(['dmg']), 'an app build');
  assert.equal(words(['redirect']), 'Links only');
});
