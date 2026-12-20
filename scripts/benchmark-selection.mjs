import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from '../test/helpers/server.js';

const username = 'local-admin';
const password = 'local-password-123';
const server = await startServer({ ARTIFACTS_ADMIN_USERNAME: username, ARTIFACTS_ADMIN_PASSWORD: password });
let browser;
try {
  browser = await chromium.launch();
  const page = await browser.newPage();
  let files = [];
  await page.route('**/api/artifacts', route => route.fulfill({ json: files }));
  await page.addInitScript(() => localStorage.setItem('dk-view', 'list'));
  await page.goto(server.base);
  await page.fill('#lockUser', username);
  await page.fill('#lockPass', password);
  await page.click('#lockSubmit');
  await page.waitForSelector('#vEmpty');
  for (const size of [100, 500, 1000, 2000, 3000]) {
    files = Array.from({ length: size }, (_, i) => ({
      slug: 'file-' + i, type: 'html', visibility: 'private',
      title: i === 0 ? 'Needle' : 'Report ' + i, updatedAt: '2026-01-01T00:00:00Z',
    }));
    await page.reload();
    await page.waitForSelector('[data-pickall]', { state: 'attached', timeout: 5000 });
    const timings = await page.evaluate(() => {
      const all = document.querySelector('[data-pickall]');
      const samples = { select: [], clear: [] };
      for (let i = 0; i < 9; i++) {
        for (const action of ['select', 'clear']) {
          const start = performance.now();
          all.click();
          void document.body.offsetHeight;
          if (i >= 2) samples[action].push(performance.now() - start);
          if (all.checked !== (action === 'select')) throw Error('Selection did not toggle');
        }
      }
      return samples;
    });
    const median = values => values.sort((a, b) => a - b)[3].toFixed(1);
    console.log(`${size} files, median of 7 clicks through layout: select ${median(timings.select)} ms, clear ${median(timings.clear)} ms`);
  }

  const picked = '#items .sel [data-pick]:checked';
  await page.locator('[data-pickall]').click();
  assert.equal(await page.locator(picked).count(), files.length);
  await page.fill('#search', 'needle');
  await page.waitForSelector('#items [data-s][hidden]', { state: 'attached' });
  assert.deepEqual(await page.locator(picked).evaluateAll(nodes => nodes.map(n => n.dataset.pick)), ['file-0']);
  await page.fill('#search', '');
  await page.waitForSelector('#items [data-s][hidden]', { state: 'detached' });
  assert.equal(await page.locator('[data-pickall]').evaluate(el => el.indeterminate), true);
  await page.locator('input[name=view][value=grid]').evaluate(el => el.click());
  await page.click('#bClear');
  const cards = page.locator('#items .card [data-pick]');
  await cards.nth(0).evaluate(el => el.click());
  await cards.nth(4).focus();
  await cards.nth(4).evaluate(el => el.dispatchEvent(new MouseEvent('click', { bubbles: true, shiftKey: true })));
  assert.equal(await page.locator(picked).count(), 5);
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#items .sel, #items [data-pick]:checked').count(), 0);
} finally {
  await browser?.close();
  await server.stop();
}
