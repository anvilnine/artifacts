// The two pages a viewer lands on when there is nothing to show: the 404 card and the 410
// card. Both come out of shells/not-found.html, so the copy lives in one place and the
// branding slots fill the same way for each.
//
// The Accept split is the other half: a person following a link gets the card, a script or a
// sub-resource read keeps the one-line body it has always had.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { fillShell } from '../lib/shells.js';
import { notFoundBrandSlots } from '../lib/branding.js';
import { wantsHtmlPage, NOT_FOUND_COPY, EXPIRED_COPY, TROUBLE_COPY } from '../lib/status-page.js';

const here = dirname(fileURLToPath(import.meta.url));
const SHELL = readFileSync(join(here, '..', 'shells', 'not-found.html'), 'utf8');
const NONE = { productName: '', logoUrl: '', faviconUrl: '', accentColor: '', footerText: '' };

const render = (copy) => fillShell(SHELL, { ...notFoundBrandSlots(NONE), ...copy });

test('curl, fetch and a sub-resource read keep the plain body', () => {
  assert.equal(wantsHtmlPage('*/*'), false);
  assert.equal(wantsHtmlPage('image/avif,image/webp,*/*'), false);
  assert.equal(wantsHtmlPage('application/json'), false);
  assert.equal(wantsHtmlPage(undefined), false);
  assert.equal(wantsHtmlPage(''), false);
});

test('neither card ships an unfilled slot', () => {
  for (const copy of [NOT_FOUND_COPY, EXPIRED_COPY, TROUBLE_COPY]) {
    assert.doesNotMatch(render(copy), /\{\{[A-Z_]+\}\}/);
  }
});

test('both cards tell a crawler to stay away', () => {
  for (const copy of [NOT_FOUND_COPY, EXPIRED_COPY, TROUBLE_COPY]) {
    assert.match(render(copy), /name="robots" content="noindex, nofollow"/);
  }
});
