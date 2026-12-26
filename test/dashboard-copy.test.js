// Copy of a link that is still being made, on a slow line.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../public/dashboard/base.js', import.meta.url), 'utf8');
const code = /\nfunction copyText\([^]*?\n\}\n/.exec(source)[0];

test('a link on its way is copied from inside the press, says the wait, and says when it did not come', async () => {
  const seen = [];
  let later = () => {}, fail;
  const link = new Promise((resolve, reject) => { fail = reject; });
  const writeClipboard = (p) => { seen.push('write'); return p.then(() => true, () => false); };
  const copyText = new Function('pressed', 'writeClipboard', 'copying', 'markCopied', 'setTimeout', `${code}; return copyText;`)(
    'button', writeClipboard, () => { seen.push('Copying'); return () => seen.push('back'); },
    (btn, words) => seen.push(words || 'Copied'), (fn) => { later = fn; });
  const done = copyText(link);
  assert.deepEqual(seen, ['write'], 'Safari keeps the clipboard only inside the press');
  later();
  fail(new Error('dropped'));
  assert.equal(await done, false);
  assert.deepEqual(seen, ['write', 'Copying', 'back', 'Not copied']);
});

test('a second press on a copy under way does nothing', () => {
  const press = /\nlet pressed = null;\naddEventListener\('click'[^]*?\}, true\);\n/.exec(source)[0];
  let listener;
  new Function('addEventListener', press)((type, fn) => { listener = fn; });
  let stopped = false;
  const button = { hasAttribute: (name) => name === 'data-copying' };
  listener({ target: { closest: () => button }, preventDefault() {}, stopImmediatePropagation() { stopped = true; } });
  assert.equal(stopped, true);
});
