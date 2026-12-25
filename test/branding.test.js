// The branding block on the config endpoint: what it accepts, what it refuses, and the
// promise that an untouched instance keeps rendering exactly what it rendered before.
//
// The refusals matter more than the accepts. Every one of these values lands in HTML a
// viewer loads, and accentColor lands inside a <style> block, where a stray brace ends
// the rule and starts whatever the caller wrote next.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createConfigStore } from '../lib/config.js';
import {
  MAX_BRAND_URL_LEN,
  accentDark,
  brandingPatchFromFlags,
  dashboardBrandSlots,
  mdBrandSlots,
  parseAccentColor,
  parseBrandUrl,
  parseFooterText,
  updateBranding,
} from '../lib/branding.js';

function memStorage() {
  const files = new Map();
  return {
    files,
    async getBuffer(key) {
      const v = files.get(key);
      return v === undefined ? null : Buffer.from(v);
    },
    async put(key, body) {
      files.set(key, typeof body === 'string' ? body : body.toString('utf8'));
    },
  };
}

function contrastOn(fg, bg) {
  const lum = (hex) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const [a, b] = [lum(fg), lum(bg)].sort((x, y) => y - x);
  return (a + 0.05) / (b + 0.05);
}

async function rejects(fn, field) {
  await assert.rejects(fn, (err) => {
    assert.equal(err.status, 400, `expected 400, got ${err.status}`);
    assert.match(err.message, new RegExp(field.replace('.', '\\.')));
    return true;
  });
}

test('branding merges per field and leaves frame and md alone', async () => {
  const config = await createConfigStore(memStorage());
  await config.update({ branding: { productName: 'Dropkiln' } });
  const after = await config.update({ branding: { accentColor: '#0055ff' } });
  assert.equal(after.branding.productName, 'Dropkiln');
  assert.equal(after.branding.accentColor, '#0055ff');
  assert.equal(after.frame.enabled, true);
  assert.equal(after.md.font, 'system');
});

test('the update route refuses every bad branding value with a 400 naming the field', async () => {
  const config = await createConfigStore(memStorage());
  await rejects(() => config.update({ branding: { productName: '<b>hi</b>' } }), 'branding.productName');
  await rejects(() => config.update({ branding: { productName: 'x'.repeat(41) } }), 'branding.productName');
  await rejects(() => config.update({ branding: { productName: 42 } }), 'branding.productName');
  await rejects(() => config.update({ branding: { logoUrl: 'javascript:alert(1)' } }), 'branding.logoUrl');
  await rejects(() => config.update({ branding: { faviconUrl: '//evil.example.com/f.ico' } }), 'branding.faviconUrl');
  await rejects(() => config.update({ branding: { accentColor: 'red; } body { display: none' } }), 'branding.accentColor');
  await rejects(() => config.update({ branding: { footerText: 'x'.repeat(161) } }), 'branding.footerText');
  await rejects(() => config.update({ branding: { footerText: '<script>x</script>' } }), 'branding.footerText');
});

test('a bad value in a hand-edited config.json falls back to the default, field by field', async () => {
  const storage = memStorage();
  await storage.put('config.json', JSON.stringify({
    branding: { productName: 'Dropkiln', accentColor: 'not-a-color', logoUrl: 'javascript:alert(1)' },
  }));
  const config = await createConfigStore(storage);
  assert.equal(config.current.branding.productName, 'Dropkiln');
  assert.equal(config.current.branding.accentColor, '');
  assert.equal(config.current.branding.logoUrl, '');
});

// A brand asset is same-origin or inline. The chrome pages carry `img-src 'self' data:`, so an
// absolute URL used to be accepted here and then refused by the viewer's own browser, and on the
// 404 that meant no mark at all, because the logo replaces the built-in one.
test('brand URLs allow a same-origin path or an inline image, nothing remote', () => {
  assert.equal(parseBrandUrl('logoUrl', '/assets/l.png'), '/assets/l.png');
  assert.equal(parseBrandUrl('logoUrl', '/a/brand/logo.png'), '/a/brand/logo.png');
  assert.equal(parseBrandUrl('logoUrl', 'data:image/png;base64,AAAA'), 'data:image/png;base64,AAAA');
  assert.equal(parseBrandUrl('logoUrl', ''), '');
  for (const bad of [
    'https://cdn.example.com/l.png',
    'http://localhost:3013/l.png',
    'assets/l.png',
    '//cdn.example.com/l.png',
    'https://u:p@x.com/l.png',
    '/l.png"><script>',
  ]) {
    assert.throws(() => parseBrandUrl('logoUrl', bad), /logoUrl/, `accepted ${bad}`);
  }
});

// An SVG runs script, and nothing on this branch sanitizes one. T2.2.3 and T2.6.10 both name it.
test('brand URLs refuse an inline SVG and every non-image data URI', () => {
  for (const bad of [
    'data:image/svg+xml;base64,AAAA',
    'data:image/svg+xml,<svg onload=alert(1)>',
    'data:text/html;base64,AAAA',
    'data:image/png,AAAA',
    'data:image/png;base64,AA*AA',
  ]) {
    assert.throws(() => parseBrandUrl('logoUrl', bad), /logoUrl/, `accepted ${bad}`);
  }
  for (const good of ['png', 'jpeg', 'webp', 'gif']) {
    assert.equal(
      parseBrandUrl('faviconUrl', `data:image/${good};base64,AAAA`),
      `data:image/${good};base64,AAAA`,
    );
  }
});

test('brand URLs hold a small inline image and refuse a big one', () => {
  const body = 'A'.repeat(MAX_BRAND_URL_LEN - 'data:image/png;base64,'.length);
  assert.equal(parseBrandUrl('logoUrl', `data:image/png;base64,${body}`).length, MAX_BRAND_URL_LEN);
  assert.throws(() => parseBrandUrl('logoUrl', `data:image/png;base64,${body}A`), /too long/);
});

test('accentColor takes hex and rgb/hsl functions, nothing else', () => {
  // Every value here has to clear the contrast floor as well as the shape check, so the #rgb
  // case is a dark blue rather than #fff.
  for (const good of ['#23a', '#2E16DF', '#2e16dfff', 'rgb(46, 22, 223)', 'rgba(46,22,223,1)', 'hsl(247 82% 48%)', 'hsl(247deg 82% 48% / 100%)']) {
    assert.equal(parseAccentColor(good), good, `refused ${good}`);
  }
  for (const bad of ['rebeccapurple', 'var(--x)', 'url(x)', '#12345', 'rgb(1,2,3);color:red', 'expression(1)']) {
    assert.throws(() => parseAccentColor(bad), /accentColor/, `accepted ${bad}`);
  }
});

// The old allowlist checked the characters inside the parentheses, not the shape. Every one of
// these returned a 200 and then voided the declaration it landed in: served with `rgb(--)` the
// unlock button computes the UA grey and the body loses its dot grid, because one bad layer
// takes the whole `background-image` down with it.
test('accentColor refuses a color function with the wrong argument shape', () => {
  for (const bad of ['rgb(--)', 'rgb(,,,,)', 'hsl(+)', 'rgba(1,2)', 'hsl(1/2/3/4/5)', 'rgb(1 2 3 4 5)', 'rgb()', 'rgba(1,2,3,4,5)']) {
    assert.throws(() => parseAccentColor(bad), /accentColor/, `accepted ${bad}`);
  }
});

// A see-through accent is invisible: every link, inline code span and blockquote rule computes to
// nothing, and color-mix multiplies the accent's own alpha, so the 8% glow off a 0.3 accent lands
// at 0.024 opacity.
test('accentColor has to be fully opaque', () => {
  for (const bad of ['#0000', '#00000000', 'rgba(0,0,0,0)', 'rgba(29,78,216,.3)', 'hsla(220,90%,50%,0.3)', 'hsl(220 90% 50% / 30%)']) {
    assert.throws(() => parseAccentColor(bad), /opaque/, `accepted ${bad}`);
  }
});

// The accent is link text and the fill under a white label on the light paper, so it has to read
// 4.5:1 on #FAF9FA. Orange #f0502a passed the old 3:1 rule and is the case a loosened check lets back.
test('accentColor has to read 4.5:1 on the light paper', () => {
  for (const tooLight of ['#fafafa', '#f0502a', 'rgb(255,255,255)', 'hsl(220 90% 70%)']) {
    assert.throws(() => parseAccentColor(tooLight), /accentColor reads .* on the light paper/, `accepted ${tooLight}`);
  }
  for (const good of ['#2E16DF', '#0055ff', '#1d4ed8', '#000000']) {
    assert.equal(parseAccentColor(good), good, `refused ${good}`);
  }
});

// The dark theme paints accentDark(); if it stopped short of 4.5:1 on #201F37 links would vanish there.
test('accentDark lightens the accent until it reads 4.5:1 on the dark paper', () => {
  for (const accent of ['#2E16DF', '#000000', '#1d4ed8', 'hsl(0 100% 20%)']) {
    const dark = accentDark(accent);
    assert.match(dark, /^#[0-9a-f]{6}$/);
    assert.ok(contrastOn(dark, '#201F37') >= 4.5, `${accent} -> ${dark}`);
  }
});

// An accent an older build stored must not break boot. One that passed the old 3:1 rule keeps
// branding the viewer shells while the dashboard falls back; one that never passed is dropped.
test('a stored legacy accent stays on the shells, leaves the dashboard, and warns once', async () => {
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try {
    const storage = memStorage();
    await storage.put('config.json', JSON.stringify({ branding: { accentColor: '#f0502b' } }));
    const branding = (await createConfigStore(storage)).current.branding;
    assert.equal(branding.accentColor, '#f0502b');
    assert.match(mdBrandSlots(branding).LINK, /#f0502b/);
    assert.doesNotMatch(dashboardBrandSlots(branding).BRAND_STYLE, /f0502b/);
    await createConfigStore(storage);
    assert.equal(warnings.filter((w) => w.includes('#f0502b')).length, 1);
    await storage.put('config.json', JSON.stringify({ branding: { accentColor: '#fafafa' } }));
    assert.equal((await createConfigStore(storage)).current.branding.accentColor, '');
  } finally {
    console.warn = realWarn;
  }
});

// The dashboard draws --dk-accent-text on --dk-accent-tint (chips, selected rows); #0B5FFF failed there.
test('the dashboard accent text reads 4.5:1 on its own tint in both themes', () => {
  const css = dashboardBrandSlots({ accentColor: '#0B5FFF' }).BRAND_STYLE;
  const pairs = [...css.matchAll(/--dk-accent-text: (#[0-9a-fA-F]{6});[^}]*?--dk-accent-tint: (#[0-9a-fA-F]{6})/g)];
  assert.equal(pairs.length, 3); // light, the dark toggle, and prefers-color-scheme
  for (const [, text, tint] of pairs) assert.ok(contrastOn(text, tint) >= 4.5, `${text} on ${tint}`);
});

test('footerText collapses whitespace and refuses markup', () => {
  assert.equal(parseFooterText('  a\n  b  '), 'a b');
  assert.throws(() => parseFooterText('<a href=x>y</a>'), /footerText/);
});

// A dark brand colour used as a button fill would vanish into the dark paper without this.
test('the dashboard button fill reads 3:1 on dark paper and still carries a white label', () => {
  for (const accentColor of ['#000000', '#2E16DF', '#0B5FFF']) {
    const css = dashboardBrandSlots({ accentColor }).BRAND_STYLE;
    const fill = /\[data-theme="dark"\] \{ --dk-accent: (#[0-9a-f]{6});/.exec(css)[1];
    assert.ok(contrastOn(fill, '#201F37') >= 3 && contrastOn('#FFFFFF', fill) >= 4.5, `${accentColor} -> ${fill}`);
  }
});

// .env.example promises a valid BRAND_* var supplies the value and an invalid one is logged and
// ignored rather than stopping the boot. Nothing pinned that until now.
test('BRAND_ env vars supply the values, and a bad one warns and is ignored', async () => {
  const before = { ...process.env };
  const warnings = [];
  const realWarn = console.warn;
  console.warn = (msg) => warnings.push(String(msg));
  try {
    process.env.BRAND_PRODUCT_NAME = 'Dropkiln';
    process.env.BRAND_FOOTER_TEXT = 'Published with Dropkiln';
    process.env.BRAND_ACCENT_COLOR = 'rebeccapurple';
    const config = await createConfigStore(memStorage());
    assert.equal(config.current.branding.productName, 'Dropkiln');
    assert.equal(config.current.branding.footerText, 'Published with Dropkiln');
    assert.equal(config.current.branding.accentColor, '');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /BRAND_ACCENT_COLOR/);
  } finally {
    console.warn = realWarn;
    for (const key of ['BRAND_PRODUCT_NAME', 'BRAND_FOOTER_TEXT', 'BRAND_ACCENT_COLOR']) {
      if (before[key] === undefined) delete process.env[key];
      else process.env[key] = before[key];
    }
  }
});

// ---------------------------------------------------------------------------
// The two operator surfaces: the CLI's flags and the message the dashboard puts
// next to a field.
// ---------------------------------------------------------------------------

test('a flag nobody passed stays out of the patch, so the other four survive a save', () => {
  assert.deepEqual(brandingPatchFromFlags({}), {});
  assert.deepEqual(brandingPatchFromFlags({ 'brand-accent': '#0055ff' }), { accentColor: '#0055ff' });
  assert.deepEqual(brandingPatchFromFlags(undefined), {});
});


// A file that only says it is an image would be saved, then shown as a broken logo to every client.
test('a new inline image must be the kind it says it is', () => {
  const png = `data:image/png;base64,${Buffer.from('89504e470d0a1a0a', 'hex').toString('base64')}`;
  assert.equal(updateBranding({ logoUrl: png }, {}).logoUrl, png);
  assert.throws(() => updateBranding({ logoUrl: `data:image/png;base64,${Buffer.from('<html>').toString('base64')}` }, {}), /logoUrl is not a png/);
});
