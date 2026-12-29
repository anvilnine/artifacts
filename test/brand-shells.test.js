// What each shell gets handed for its branding slots: contrast, escaping, and injection guards.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  accentRoles,
  appBrandSlots,
  frameBrandSlots,
  jsxBrandSlots,
  notFoundBrandSlots,
  passwordBrandSlots,
} from '../lib/branding.js';

const NONE = { productName: '', logoUrl: '', faviconUrl: '', accentColor: '', footerText: '' };
const brand = (over) => ({ ...NONE, ...over });

test('only the hosted default mark can link out, without sending the private page address', () => {
  const marks = (b, hosted) => [
    frameBrandSlots(b, hosted).BRAND, passwordBrandSlots(b, hosted).SENDER,
    notFoundBrandSlots(b, hosted).SENDER, appBrandSlots(b, hosted).PUBLISHER,
  ];
  const custom = brand({ footerText: 'Studio' });
  assert.deepEqual(marks(custom, true), marks(custom, false));
  for (const mark of marks(NONE, false)) assert.doesNotMatch(mark, /href=/i);
  for (const mark of marks(NONE, true)) {
    assert.match(mark, /href="https:\/\/dropkiln\.com\/"/);
    assert.match(mark, /referrerpolicy="no-referrer"/i);
  }
});

// A label hardcoded to one color is invisible on some perfectly valid accent.
test('the main button picks a label that reads on the accent', () => {
  const label = (accentColor) => accentRoles(brand({ accentColor })).light.label;
  assert.equal(label('#ffe600'), '#0b0d0f');
  assert.equal(label('#1d4ed8'), '#ffffff');
  assert.equal(label('hsl(220 90% 30%)'), '#ffffff');
  // The dark theme lightens the accent, so its label is picked on its own.
  assert.equal(accentRoles(brand({ accentColor: '#0b0d0f' })).dark.label, '#0b0d0f');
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
