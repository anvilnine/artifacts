// Filling a shell template. The cases that matter are the ones a chain of `.replace()` calls got
// wrong: a value that carries another slot's name, and a value that carries `$` patterns.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fillShell } from '../lib/shells.js';

test('a value naming another slot does not steal it', () => {
  // The bug this replaced: SOCIAL was filled first, so a description of "{{CONTENT}}" became the
  // target of the CONTENT substitution, which put the unescaped body inside a meta attribute and
  // left the real content slot in the page as literal text.
  const out = fillShell('<meta content="{{SOCIAL}}">{{CONTENT}}', {
    SOCIAL: 'desc={{CONTENT}}',
    CONTENT: '<h1>body</h1>',
  });
  assert.equal(out, '<meta content="desc={{CONTENT}}"><h1>body</h1>');
});

test('$ patterns in a value are inserted verbatim', () => {
  for (const value of ['$&', '$`', "$'", '$$', '$1']) {
    assert.equal(fillShell('[{{V}}]', { V: value }), `[${value}]`, `mangled ${value}`);
  }
});

