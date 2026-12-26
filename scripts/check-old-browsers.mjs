// Optional browser check of what a visitor on an older phone gets: the pages in a current browser with
// the newer features taken away. Run from the repo:
//   node scripts/check-old-browsers.mjs              # Chromium
//   BROWSER=webkit node scripts/check-old-browsers.mjs
import assert from 'node:assert/strict';
import * as playwright from 'playwright-core';
import { startServer } from '../test/helpers/server.js';

// Safari 15.4, Chrome 100 and Firefox 100 have none of these.
function takeAway() {
  delete HTMLElement.prototype.showPopover;
  delete HTMLElement.prototype.hidePopover;
  delete AbortSignal.timeout;
  if (HTMLScriptElement.supports) HTMLScriptElement.supports = () => false;
}
// The same in the markup and styles: an unknown selector drops its rule, as it does there.
const older = (html) => html
  .replaceAll(' popovertarget="menu"', '').replace('id="menu" popover>', 'id="menu">')
  .replaceAll(':popover-open', ':no-popover-open').replaceAll(':has(', ':no-has(')
  .replace('<script type="importmap"', '<script type="application/json"');

const s = await startServer();
let browser;
try {
  const api = async (method, path, body) => {
    const res = await s.api(method, path, body);
    assert.ok(res.ok, `${method} ${path} ${res.status}`);
    return res.json();
  };
  const publish = (slug, type, content) => api('POST', '/api/artifacts', { slug, type, content, visibility: 'public' });
  const pin = async (made) => (await api('POST', `/api/artifacts/${made.slug}/pins`, { expectedRevision: made.revision, feedback: true })).url;
  const md = await publish('notes', 'md', '# Notes');
  const react = await publish('counter', 'jsx', "import { useState } from 'react';\n"
    + 'export default function App() { const [n, set] = useState(0); return <button id="count" onClick={() => set(n + 1)}>Pressed {n}</button>; }');

  // A page handed over by this script has no address, so Chromium would keep it from the local server.
  const engine = process.env.BROWSER || 'chromium';
  browser = await playwright[engine].launch(engine === 'chromium' ? { args: ['--disable-features=LocalNetworkAccessChecks'] } : {});
  const open = async (url) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await context.addInitScript(takeAway);
    const page = await context.newPage();
    // A first visit takes the cookie. The redirect it goes through could not be rewritten.
    await page.goto(url);
    let rewritten = 0;
    await context.route(/\/a\//, async (route) => {
      if (!['document', 'fetch', 'xhr'].includes(route.request().resourceType()) || route.request().method() !== 'GET') return route.continue();
      const response = await route.fetch();
      if (!/html/.test(response.headers()['content-type'] || '')) return route.fulfill({ response });
      rewritten++;
      return route.fulfill({ response, body: older(await response.text()) });
    });
    if (process.env.DEBUG) { page.on('console', (m) => console.log('console', m.text())); page.on('pageerror', (e) => console.log('error', e.message)); }
    await page.reload();
    assert.ok(rewritten, 'the page was not the rewritten one');
    return page;
  };

  const page = await open(await pin(md));
  const menu = page.locator('#menu');
  assert.equal(await menu.isVisible(), false, 'the menu starts closed');
  assert.ok((await page.locator('#bar').boundingBox()).height < 80, 'the bar is one row');
  await page.click('#more');
  assert.equal(await menu.isVisible(), true);
  await page.keyboard.press('Escape');
  assert.equal(await menu.isVisible(), false, 'Escape closes it');
  await page.click('#more');
  await page.mouse.click(30, 700);
  await menu.waitFor({ state: 'hidden' });
  console.log('ok: the menu opens and closes without popovers');

  await page.click('#hide');
  const back = await page.locator('#reveal').boundingBox();
  assert.ok(back.width > 300 && (await page.locator('#frame').boundingBox()).y >= back.y + back.height, 'the hidden bar of a pinned copy keeps a row of its own');
  await page.click('#reveal');
  console.log('ok: a pinned copy hides its bar without :has');

  await page.click('#answerOpen');
  await page.click('.choice[data-decision="needs-changes"]');
  await page.evaluate(() => { window.Controller = AbortController; window.AbortController = undefined; });
  await page.click('#answerSend');
  await page.locator('#answerCopy').waitFor();
  assert.match(await page.textContent('#answerState'), /wasn’t sent/);
  assert.equal(await page.textContent('#answerCopy'), 'Copy my answer');
  await page.evaluate(() => { navigator.clipboard.writeText = async (text) => { window.copied = text; }; });
  await page.click('#answerCopy');
  assert.match(await page.evaluate(() => window.copied), /^.+\nVersion of .+\d{4}.*\nNeeds changes$/);
  console.log('ok: an answer that cannot go offers a copy, also a choice without words');
  await page.evaluate(() => { window.AbortController = window.Controller; });
  await page.click('#answerSend');
  await page.locator('#answerSent').waitFor();
  console.log('ok: an answer is sent without AbortSignal.timeout');

  for (const url of [react.url, await pin(react)]) {
    const counter = await open(url);
    const frame = counter.frameLocator('#frame');
    await frame.locator('#count', { hasText: 'Pressed 0' }).click();
    await frame.locator('#count', { hasText: 'Pressed 1' }).waitFor();
  }
  console.log('ok: a React page runs without import maps, live and pinned');
} finally {
  await browser?.close();
  await s.stop();
}
