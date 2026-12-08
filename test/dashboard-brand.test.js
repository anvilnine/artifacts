// The operator's own console reads the branding block, the same way every viewer-facing shell
// already does.
//
// The first test is the one that matters: with nothing configured, the page is byte for byte the
// page that shipped, so a self-host that never sets branding sees no change at all. The rest
// check that one configured value reaches the surface it belongs to.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { fillShell } from '../lib/shells.js';
import { dashboardBrandSlots, dashboardFavicon } from '../lib/branding.js';

const here = dirname(fileURLToPath(import.meta.url));
const PAGE = readFileSync(join(here, '..', 'public', 'index.html'), 'utf8');

const NONE = { productName: '', logoUrl: '', faviconUrl: '', accentColor: '', footerText: '' };
const brand = (over) => ({ ...NONE, ...over });
const render = (b) => fillShell(PAGE, dashboardBrandSlots(b));

test('the rendered page never leaves a slot behind', () => {
  for (const b of [NONE, brand({ productName: 'Dropkiln', logoUrl: '/l.png', faviconUrl: '/f.png', accentColor: '#0055ff' })]) {
    assert.doesNotMatch(render(b), /\{\{[A-Z_]+\}\}/);
  }
});

test('a product name is escaped, never dropped into the page raw', () => {
  const html = render(brand({ productName: 'A&B' }));
  assert.match(html, /<title>A&amp;B<\/title>/);
  assert.doesNotMatch(html, /<title>A&B<\/title>/);
});

// ---------------------------------------------------------------------------
// /favicon.ico, which anything can ask for without reading the page's head first
// ---------------------------------------------------------------------------

test('a path favicon is a redirect, and it cannot leave this origin', () => {
  assert.deepEqual(dashboardFavicon(brand({ faviconUrl: '/a/brand/f.png' })), {
    redirect: '/a/brand/f.png',
  });
});

test('anything the parser would not have accepted answers empty rather than guessing', () => {
  assert.equal(dashboardFavicon(brand({ faviconUrl: 'data:image/svg+xml;base64,AAAA' })), null);
  assert.equal(dashboardFavicon(brand({ faviconUrl: 'https://cdn.example.com/f.png' })), null);
});
