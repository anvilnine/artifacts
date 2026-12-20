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
  let projects = [];
  await page.route('**/api/projects', route => route.fulfill({ json: projects }));
  await page.goto(server.base);
  await page.fill('#lockUser', username);
  await page.fill('#lockPass', password);
  await page.click('#lockSubmit');
  await page.waitForSelector('#vEmpty');

  const root = page.locator('#tree [data-tog="Folder 0"]');
  for (const count of [10, 50, 100, 200]) {
    projects = Array.from({ length: count }, (_, i) =>
      ['', '/Part 10', '/Part 2', '/Part 2/Sub', '/Part 3'].map(s => ({ path: 'Folder ' + i + s }))
    ).flat();
    await page.reload();
    await root.waitFor();
    const timings = await page.evaluate(() => {
      const target = () => document.querySelector('#tree [data-tog="Folder 0"]');
      const samples = { expand: [], collapse: [] };
      void document.body.offsetHeight;
      for (let i = 0; i < 13; i++) {
        for (const action of ['expand', 'collapse']) {
          const button = target();
          const start = performance.now();
          button.click();
          void document.body.offsetHeight;
          if (i >= 2) samples[action].push(performance.now() - start);
          const open = action === 'expand';
          const toggle = target();
          if (toggle !== document.activeElement || toggle.ariaExpanded !== String(open) ||
              toggle.ariaLabel !== (open ? 'Collapse Folder 0' : 'Expand Folder 0')) throw Error('Incorrect toggle state');
          const kids = toggle.closest('li').querySelectorAll(':scope > ul [data-tog]');
          const names = Array.from(kids, el => el.dataset.tog);
          if (names.join(',') !== (open ? 'Folder 0/Part 2,Folder 0/Part 3,Folder 0/Part 10' : '')) throw Error('Incorrect child list');
        }
      }
      return samples;
    });
    const median = values => values.sort((a, b) => a - b)[5].toFixed(1);
    console.log(`${projects.length} projects, median of 11 clicks through layout: expand ${median(timings.expand)} ms, collapse ${median(timings.collapse)} ms`);
  }

  const sub = page.locator('#tree [data-drop="Folder 0/Part 2/Sub"]');
  await root.press('Enter');
  await page.click('#tree [data-tog="Folder 0/Part 2"]');
  await sub.waitFor();
  await root.click();
  assert.equal(await sub.count(), 0);
  await root.click();
  await sub.waitFor();
  await page.reload();
  await sub.click();
  await page.waitForSelector('#tree [aria-current="page"]');
  await root.click();
  await root.click();
  assert.equal(await sub.getAttribute('aria-current'), 'page');
} finally {
  await browser?.close();
  await server.stop();
}
