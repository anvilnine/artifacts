// Optional browser check of the install page and the dashboard's build tools. Run from the repo
// with Playwright and Chromium installed. BROWSER=webkit runs it in WebKit. SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import AdmZip from 'adm-zip';
import * as playwright from 'playwright';
import { startServer } from '../test/helpers/server.js';
import { makeIpa } from '../test/helpers/app-builds.js';

const engine = process.env.BROWSER || 'chromium';
const shots = process.env.SHOTS;
const ANDROID = 'Mozilla/5.0 (Linux; Android 16) AppleWebKit/537.36';
const DAY = 864e5;
const inDays = (n) => new Date(Date.now() + n * DAY).toISOString();
const NOTES = 'Sign-in no longer fails after a password reset.\n\nAlso in this build:\n- Kiln schedules load twice as fast\n- <b>Dark mode</b> covers Settings\n- New empty state for firings\n- Fixed a crash when the camera is denied\n- Updated translations';

function build(size) {
  const zip = new AdmZip('test/fixtures/app/sample.apk');
  zip.addFile('assets/pad.bin', randomBytes(size));
  return zip.toBuffer();
}

const s = await startServer({ ARTIFACTS_ADMIN_USERNAME: 'local-admin', ARTIFACTS_ADMIN_PASSWORD: 'local-password-123' });
let browser;
try {
  const upload = async (method, path, bytes) => {
    const r = await s.api(method, path, bytes, { 'Content-Type': 'application/octet-stream' });
    assert.ok(r.ok, await r.clone().text());
    return r.json();
  };
  const first = build(3e6), second = build(1000);
  await upload('POST', '/api/artifacts/app?slug=kiln-beta&visibility=public&expiresAt=' + inDays(3), first);
  await s.api('PATCH', '/api/artifacts/kiln-beta', { releaseNotes: NOTES });
  const ios = await upload('POST', '/api/artifacts/app?slug=kiln-ios&visibility=private', makeIpa());

  browser = await playwright[engine].launch();
  const phone = await browser.newContext({
    userAgent: ANDROID, viewport: { width: 375, height: 812 }, deviceScaleFactor: 2, hasTouch: true,
    ...(engine === 'chromium' && { permissions: ['clipboard-read', 'clipboard-write'] }),
  });
  await phone.addInitScript(() => {
    navigator.share = async (data) => { window.sharedData = data; };
    const write = navigator.clipboard?.writeText.bind(navigator.clipboard);
    if (write) navigator.clipboard.writeText = (text) => { window.copied = text; return write(text); };
  });
  const p = await phone.newPage();
  const errors = [];
  p.on('pageerror', (e) => errors.push(e.message));
  const shot = async (page, name) => {
    if (!shots) return;
    await page.waitForTimeout(500); // let the opening animation settle
    await page.screenshot({ path: `${shots}/${name}.png` });
  };
  await p.goto(s.base + '/a/kiln-beta');
  assert.equal(await p.locator('#notes-text b').count(), 0);
  assert.match(await p.textContent('dl'), /Link expiresin 3 days · /);
  await shot(p, 'install-android');
  await p.click('text=Show more');
  assert.equal(await p.getAttribute('.notes button', 'aria-expanded'), 'true');
  await p.click('text=Show less');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  console.log('release notes stay plain text and expand');

  await p.click('[data-copy]');
  await p.locator('[data-copy]', { hasText: 'Copied' }).waitFor();
  const hash = await p.textContent('.hash');
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(await p.evaluate(() => window.copied), hash);
  await shot(p, 'copy-hash');
  await p.click('#share');
  assert.equal(await p.evaluate(() => window.sharedData.url), s.base + '/a/kiln-beta');
  console.log('SHA-256 copies in one tap and Share hands over the link');

  // A cancelled download saves nothing, remembers nothing, and can start again.
  const install = p.locator('#install');
  const label = await install.textContent();
  let downloads = 0;
  p.on('download', () => { downloads++; });
  if (engine === 'chromium') {
    const net = await phone.newCDPSession(p);
    const speed = (rate) => net.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: rate, uploadThroughput: -1 });
    await net.send('Network.enable');
    await speed(400000);
    await install.click();
    await p.waitForFunction(() => /· [1-9]\d?%/.test(document.getElementById('install').textContent));
    await shot(p, 'cancel-download');
    await p.click('text=Cancel download');
    assert.equal(await install.textContent(), label);
    assert.equal(await p.locator('text=Cancel download').count(), 0);
    assert.equal(await p.evaluate(() => document.activeElement.id), 'install');
    assert.equal(await p.evaluate(() => localStorage.length), 0);
    await speed(-1);
  }
  const saved = p.waitForEvent('download');
  await install.click();
  assert.deepEqual(readFileSync(await (await saved).path()), first);
  await p.waitForSelector('#install[data-state=sent]');
  assert.equal(downloads, 1);
  assert.equal(await p.locator('text=Cancel download').count(), 0);
  console.log('cancel stops a download, and the next one completes');

  await p.reload();
  assert.equal(await p.isVisible('#newer'), false);
  await upload('PUT', '/api/artifacts/kiln-beta/app?releaseNotes=Second+build', second);
  await p.reload();
  assert.match(await p.textContent('#newer'), /^New build availableYou last downloaded 2\.3\.1 \(42\) on /);
  await shot(p, 'new-build');
  const again = p.waitForEvent('download');
  await install.click();
  await again;
  await p.reload();
  assert.equal(await p.isVisible('#newer'), false);
  // A rollback is a change, not a newer build.
  await p.evaluate(() => {
    const key = 'dropkiln-build:/a/kiln-beta';
    localStorage.setItem(key, JSON.stringify({ ...JSON.parse(localStorage.getItem(key)), build: 'x', version: '2.10.0 (50)' }));
  });
  await p.reload();
  assert.match(await p.textContent('#newer'), /^This link now has an older build/);
  await p.evaluate(() => localStorage.setItem('dropkiln-build:/a/kiln-beta', 'junk'));
  await p.reload();
  assert.equal(await p.isVisible('#newer'), false);
  console.log('a new build is highlighted until it is downloaded');

  // A private link shared from the page opens for someone who was never given access.
  await p.goto(ios.url);
  await p.click('#share');
  const link = await p.evaluate(() => window.sharedData.url);
  const stranger = await browser.newContext();
  const guest = await stranger.newPage();
  assert.equal((await guest.goto(s.base + '/a/kiln-ios')).status(), 404);
  assert.equal((await guest.goto(link)).status(), 200);
  // A browser with no share sheet gets no Share button.
  await stranger.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'share', { value: undefined }); });
  assert.ok((await s.api('POST', '/api/artifacts', { slug: 'notes-page', type: 'html', visibility: 'public', content: '<p>Page</p>', frame: true, title: 'Quarterly results for the whole studio' })).ok);
  for (const slug of ['kiln-beta', 'notes-page']) {
    await guest.goto(s.base + '/a/' + slug);
    assert.equal(await guest.isVisible('#share'), false);
  }
  await stranger.close();
  console.log('Share on a private build sends a link that opens');

  await p.goto(s.base + '/a/notes-page');
  await p.click('#share');
  assert.equal(await p.evaluate(() => window.sharedData.url), s.base + '/a/notes-page');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await shot(p, 'frame');

  for (const [slug, changes] of [['gone', { expiresAt: '2020-01-01' }], ['off', { disabled: true }]]) {
    assert.ok((await s.api('POST', '/api/artifacts', { slug, type: 'html', content: '<p>x</p>' })).ok);
    assert.ok((await s.api('PATCH', '/api/artifacts/' + slug, changes)).ok);
  }
  await s.api('PATCH', '/api/artifacts/kiln-ios', { expiresAt: inDays(1.5) });
  const desk = await browser.newContext({ viewport: { width: 1280, height: 860 }, ...(engine === 'chromium' && { permissions: ['clipboard-read', 'clipboard-write'] }) });
  await desk.addInitScript(() => {
    navigator.share = async (data) => { window.sharedData = data; };
  });
  const d = await desk.newPage();
  d.on('pageerror', (e) => errors.push(e.message));
  await d.goto(s.base);
  await d.fill('#lockUser', 'local-admin');
  await d.fill('#lockPass', 'local-password-123');
  await d.click('#lockSubmit');
  await d.waitForSelector('[data-s="kiln-beta"]');
  assert.match(await d.textContent('[data-s="kiln-beta"] .tag-exp'), /^Expires in 3 days[A-Z\d]/);
  for (const slug of ['kiln-beta', 'kiln-ios', 'gone', 'off']) await d.check(`[data-pick="${slug}"]`);
  await shot(d, 'dashboard');
  if (engine === 'chromium') {
    await d.click('#bCopy');
    await d.locator('#toastMsg', { hasText: '2 links copied' }).waitFor();
    assert.match(await d.textContent('#toastMsg'), /2 disabled or expired files left out/);
    const text = await d.evaluate(() => navigator.clipboard.readText());
    const blocks = text.split('\n\n').map((b) => b.split('\n'));
    assert.deepEqual(blocks.map((b) => b[0]).sort(), ['Kiln Demo 2.3.1 (42)', 'Kiln Demo 2.3.1 (42)']);
    const priv = blocks.find((b) => b[1].includes('/kiln-ios'))[1];
    assert.equal((await fetch(priv, { redirect: 'manual' })).status, 302);
    await shot(d, 'copied-links');
    // A refused clipboard still leaves every link on screen to copy by hand.
    await d.evaluate(() => { navigator.clipboard.write = navigator.clipboard.writeText = async () => { throw new Error('denied'); }; });
    await d.click('#bCopy');
    await d.waitForSelector('#dAsk textarea');
    assert.equal((await d.inputValue('#dAsk textarea')).split('\n\n').length, 2);
    await d.click('#dAskOk');
  }
  await d.click('#bClear');
  await d.check('[data-pick="gone"]');
  await d.click('#bCopy');
  await d.locator('#toastMsg', { hasText: 'no working link' }).waitFor();
  await d.click('#bClear');
  console.log('selected links copy together, without the ones that do not open');

  await d.click('[data-file-menu="kiln-ios"]');
  await d.locator('#menu .mi', { hasText: 'Share' }).click();
  await d.waitForFunction(() => window.sharedData);
  assert.match(await d.evaluate(() => window.sharedData.url), /\/a\/kiln-ios\?k=/);

  await d.goto(s.base + '/#a/kiln-beta');
  assert.equal(await d.inputValue('[data-f=releaseNotes]'), 'Second build');
  await d.fill('[data-f=releaseNotes]', NOTES);
  await d.click('#detailForm [type=submit]');
  await d.locator('#toastMsg', { hasText: 'Changes saved' }).waitFor();
  await d.locator('[data-f=releaseNotes]').scrollIntoViewIfNeeded();
  await shot(d, 'details');
  const record = async (slug) => (await (await s.api('GET', '/api/artifacts')).json()).find((a) => a.slug === slug);
  assert.equal((await record('kiln-beta')).app.releaseNotes, NOTES);
  for (const [notes, expected] of [['Third build', 'Third build'], ['', undefined]]) {
    const chooser = d.waitForEvent('filechooser');
    await d.click('[data-act=rebuild]');
    await (await chooser).setFiles({ name: 'kiln.apk', mimeType: 'application/octet-stream', buffer: build(500) });
    await d.fill('#dAsk textarea', notes);
    if (notes) await shot(d, 'upload-build');
    await d.click('#dAskOk');
    await d.locator('#toastMsg', { hasText: 'is live at the same link' }).waitFor();
    assert.equal((await record('kiln-beta')).app.releaseNotes, expected);
    await d.click('#toastX');
  }
  await d.goto(s.base + '/#library');
  await d.click('[data-new]:visible');
  assert.equal(await d.isVisible('#releaseNotes'), false);
  await d.setInputFiles('#fileIn', { name: 'fresh.apk', mimeType: 'application/octet-stream', buffer: build(700) });
  await d.fill('#releaseNotes', '改'.repeat(4000));
  await d.click('#publish');
  await d.waitForSelector('#tickets [data-tcopy]');
  assert.equal((await record('fresh')).app.releaseNotes.length, 4000);
  await d.keyboard.press('Escape');
  console.log('release notes save from New, Details and Upload new build');

  await d.setViewportSize({ width: 375, height: 812 });
  await d.check('[data-pick="fresh"]');
  await shot(d, 'dashboard-phone');
  assert.equal(await d.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
} finally {
  await browser?.close();
  await s.stop();
}
