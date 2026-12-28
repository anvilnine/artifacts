import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('a dialog releases its opener before restoring focus, but ignores a queued close after reopening', async () => {
  const source = await readFile(new URL('../public/dashboard/base.js', import.meta.url), 'utf8');
  const handlers = /qsa\('dialog'\)\.forEach[^]*?\n\}\);/.exec(source)[0];
  const dialog = new EventTarget();
  const opener = new WeakMap();
  const noop = () => {};
  new Function('qsa', 'opener', 'placeToasts', 'releaseBack', handlers)(() => [dialog], opener, noop, noop);

  const focused = [];
  const next = { isConnected: true, focus() { focused.push('next'); } };
  const trigger = { isConnected: true, focus() {
    focused.push('trigger');
    // A focus handler can immediately open the same dialog again.
    dialog.open = true;
    opener.set(dialog, next);
  } };
  dialog.open = true;
  opener.set(dialog, trigger);
  dialog.dispatchEvent(new Event('close'));
  assert.equal(opener.get(dialog), trigger);
  assert.deepEqual(focused, []);

  dialog.open = false;
  dialog.dispatchEvent(new Event('close'));
  assert.equal(opener.get(dialog), next);
  dialog.open = false;
  dialog.dispatchEvent(new Event('close'));
  assert.deepEqual(focused, ['trigger', 'next']);
  assert.equal(opener.has(dialog), false);

  trigger.isConnected = false;
  opener.set(dialog, trigger);
  dialog.dispatchEvent(new Event('close'));
  assert.equal(opener.has(dialog), false);
  assert.deepEqual(focused, ['trigger', 'next']);
});
