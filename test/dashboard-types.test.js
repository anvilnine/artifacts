// The empty dashboard names the formats this server takes, and no other.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('the empty dashboard names only the formats the server accepts', async () => {
  const script = await readFile(new URL('../public/dashboard/start.js', import.meta.url), 'utf8');
  const code = /function formatsText\(\) \{[^]*?\n\}\n/.exec(script)[0];
  const words = (types) => new Function('offers', 'APP_TYPES', `${code}; return formatsText();`)((type) => types.includes(type), new Set(['apk', 'dmg']));
  assert.equal(words(['html', 'md', 'tsx', 'zip']), 'HTML, Markdown, React or a zipped site');
  assert.equal(words(['dmg']), 'an app build');
  assert.equal(words(['redirect']), '');
});
