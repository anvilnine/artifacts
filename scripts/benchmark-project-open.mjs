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
  await page.goto(server.base);
  await page.fill('#lockUser', username);
  await page.fill('#lockPass', password);
  await page.click('#lockSubmit');
  await page.waitForSelector('#vEmpty');

  const file = (slug, project, tags = []) => ({
    slug, project, tags, type: 'html', visibility: 'private', updatedAt: '2026-01-01T00:00:00Z',
  });
  for (const view of ['grid', 'list']) {
    for (const size of [100, 500, 1000]) {
      files = Array.from({ length: size }, (_, i) =>
        file('report-' + i, 'Reports/Team ' + (i % 10), i < 2 ? ['weekly'] : []));
      files.splice(1, 0, file('overview', 'Reports', ['weekly']));
      files.push(file('other', 'Other', ['weekly']));
      await page.evaluate(view => {
        localStorage.setItem('dk-view', view);
        history.replaceState(null, '', '#project/Other');
      }, view);
      await page.reload();
      await page.waitForSelector('#items [data-s="other"]');
      const samples = await page.evaluate(async size => {
        const open = async path => {
          const link = document.querySelector('#tree a[data-drop="' + path + '"]');
          const changed = new Promise(resolve => addEventListener('hashchange', resolve, { once: true }));
          const start = performance.now();
          link.click();
          await changed;
          void document.body.offsetHeight;
          return performance.now() - start;
        };
        const times = { open: [], filter: [] };
        for (let i = 0; i < 9; i++) {
          if (i) await open('Other');
          const ms = await open('Reports');
          const visible = () => document.querySelectorAll('#items [data-s]:not([hidden])').length;
          if (visible() !== 1) throw Error('Expected just the direct file');
          const type = document.getElementById('fType');
          const start = performance.now();
          type.value = 'html';
          type.dispatchEvent(new Event('change', { bubbles: true }));
          void document.body.offsetHeight;
          if (i >= 2) {
            times.open.push(ms);
            times.filter.push(performance.now() - start);
          }
          if (visible() !== size + 1) throw Error('Expected all files under Reports');
          document.querySelector('[data-rmchip="0"]').click();
        }
        return times;
      }, size);
      const median = values => values.sort((a, b) => a - b)[3].toFixed(1);
      console.log(`${view}, ${size} nested files, median of 7 runs through layout: open ${median(samples.open)} ms, show all via filter ${median(samples.filter)} ms`);
    }

    await page.reload();
    await page.waitForSelector('#items [data-s="overview"]');
    const visible = () => page.locator('#items [data-s]:not([hidden])').evaluateAll(nodes => nodes.map(n => n.dataset.s));
    assert.deepEqual(await visible(), ['overview']);
    await page.selectOption('#fTag', 'weekly');
    assert.deepEqual(await visible(), ['report-0', 'overview', 'report-1']);
    await page.locator('[data-pick="report-0"]').click();
    await page.locator('[data-pick="report-1"]').click({ modifiers: ['Shift'] });
    assert.equal(await page.locator('#items [data-pick]:checked').count(), 3);
    await page.click('[data-rmchip="0"]');
    assert.deepEqual(await visible(), ['overview']);
    assert.equal(await page.locator('#items [data-pick]:checked').count(), 1);
    await page.fill('#search', 'report-99');
    await page.waitForSelector('#items [data-s="report-99"]');
    assert.equal((await visible()).length, 11);
    await page.fill('#search', '');
    await page.waitForSelector('#items [data-s="overview"]');
    assert.deepEqual(await visible(), ['overview']);
    assert.equal(await page.locator('#items [data-pick]:checked').count(), 0);
  }
} finally {
  await browser?.close();
  await server.stop();
}
