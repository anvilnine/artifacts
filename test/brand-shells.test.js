// What each shell gets handed for its branding slots: contrast, escaping, and injection guards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  frameBrandSlots,
  jsxBrandSlots,
  passwordBrandSlots,
} from '../lib/branding.js';

const NONE = { productName: '', logoUrl: '', faviconUrl: '', accentColor: '', footerText: '' };
const brand = (over) => ({ ...NONE, ...over });

// #f0502a reads 5.46:1 against the hardcoded #0b0d0f label, so the default passes. #1d4ed8 reads
// 2.90:1 and #0b0d0f against itself reads 1.00:1, an invisible label on a perfectly valid accent.
test('the unlock button picks a label that reads on the accent', () => {
  assert.equal(passwordBrandSlots(NONE).BTN_FG, '#0b0d0f');
  assert.equal(passwordBrandSlots(brand({ accentColor: '#ffe600' })).BTN_FG, '#0b0d0f');
  assert.equal(passwordBrandSlots(brand({ accentColor: '#1d4ed8' })).BTN_FG, '#ffffff');
  assert.equal(passwordBrandSlots(brand({ accentColor: '#0b0d0f' })).BTN_FG, '#ffffff');
  assert.equal(passwordBrandSlots(brand({ accentColor: 'hsl(220 90% 30%)' })).BTN_FG, '#ffffff');
});

test('branding text is escaped on the way into the page', () => {
  const b = brand({ productName: 'A & B', footerText: 'x " y & z' });
  assert.match(frameBrandSlots(b).BRAND, /A &amp; B/);
  assert.match(passwordBrandSlots(b).FOOTER, /x &quot; y &amp; z/);
});

test('the jsx error label survives a quote in the product name', () => {
  // It lands inside a script, so it is JSON-quoted rather than HTML-escaped: an &amp; would
  // show up as literal text in the readout.
  assert.equal(jsxBrandSlots(brand({ productName: "O'Brien" })).ERROR_LABEL, '"O\'Brien error: "');
});
