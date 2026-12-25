import { test } from 'node:test';
import assert from 'node:assert/strict';
import { withStorageShim } from '../lib/pin-frame.js';

// Anything before the doctype would draw a pinned page in quirks mode.
test('the storage stand-in goes after the doctype and before the page scripts', () => {
  const page = '\uFEFF<!-- sent by a tool -->\n<!DOCTYPE html><html><script>localStorage.a</script>';
  const out = withStorageShim(page);
  assert.match(out, /^\uFEFF<!-- sent by a tool -->\n<!DOCTYPE html><script>/);
  assert.ok(out.indexOf('memory()') < out.indexOf('localStorage.a'));
  assert.match(withStorageShim('<h1>no doctype</h1>'), /^<script>/);
});
