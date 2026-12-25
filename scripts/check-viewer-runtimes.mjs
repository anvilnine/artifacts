// Run with Chromium, then BROWSER=webkit to check the same pages in WebKit.
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as playwright from 'playwright-core';
import { contentRevision } from '../lib/revision.js';
import { startServer } from '../test/helpers/server.js';

const engine = process.env.BROWSER || 'chromium';
const server = await startServer((port) => ({ CONTENT_URL: `http://localhost:${port}` }));
const contentOrigin = server.base.replace('127.0.0.1', 'localhost');
const chartUrl = 'https://esm.sh/recharts@2.15.0?external=react,react-dom';
const diagram = '<bpmn:definitions xmlns:bpmn="http://www.omg.org/spec/BPMN/20100524/MODEL" id="defs">'
  + '<bpmn:process id="process"><bpmn:task id="task" name="A task"/></bpmn:process></bpmn:definitions>';
const legacySource = 'export default () => <p id="legacy">An older upload</p>';
const currentSource = `
  import { jsx } from 'react/jsx-runtime';
  import ReactDOM from 'react-dom/client';
  function App() {
    const [n, update] = useState<number>(0);
    return jsx('button', { id: 'counter', className: 'p-8', onClick: () => update(n + 1), children: n });
  }
  ReactDOM.createRoot(document.getElementById('root')).render(<App />);
`;

let browser;
try {
  const api = async (method, route, body) => {
    const response = await server.api(method, route, body);
    assert.ok(response.ok, `${method} ${route} ${response.status}`);
    return response.json();
  };
  const publish = (slug, type, content) =>
    api('POST', '/api/artifacts', { slug, type, content, visibility: 'public', frame: false });
  const pin = (slug, revision) => api('POST', `/api/artifacts/${slug}/pins`, { expectedRevision: revision });

  const timestamp = new Date().toISOString();
  // Give the current server the files an older release wrote. No publish warms its compiler cache.
  async function addLegacy(slug, type) {
    const directory = path.join(server.dataDir, 'artifacts', slug);
    await mkdir(directory, { recursive: true });
    await Promise.all([
      writeFile(path.join(directory, 'meta.json'), JSON.stringify({
        slug, title: 'Legacy', type, frame: false, createdAt: timestamp, updatedAt: timestamp,
      })),
      writeFile(path.join(directory, `source.${type}`), legacySource),
      writeFile(path.join(directory, 'index.html'),
        '<script src="https://cdn.jsdelivr.net/npm/@babel/standalone@7.29.21/babel.min.js"></script>'),
    ]);
  }
  await addLegacy('legacy', 'jsx');
  await addLegacy('older-live', 'tsx');
  const legacyPin = await pin('legacy', contentRevision('jsx', legacySource));
  await api('PUT', '/api/artifacts/legacy', { content: 'export default () => <p id="newer">An updated upload</p>' });
  const latest = await publish('counter', 'tsx', currentSource);
  const latestPin = await pin('counter', latest.revision);
  const bpm = await publish('diagram', 'bpmn', diagram);
  const withChart = await publish('chart', 'jsx', "import { BarChart } from 'recharts'; export default () => <BarChart />");
  const syntax = await publish('syntax', 'tsx', 'const first = 1;\nexport default () => <');
  assert.match(syntax.warnings[0], /^Line 2\./);
  assert.ok(withChart.warnings.some((warning) => warning.includes(chartUrl)));

  browser = await playwright[engine].launch();
  const context = await browser.newContext();
  const outside = [];
  let chartAvailable = false;
  await context.route(/^https?:\/\//, async (route) => {
    const url = route.request().url();
    if (new URL(url).origin === contentOrigin) return route.continue();
    outside.push(url);
    if (chartAvailable && url === chartUrl) {
      return route.fulfill({
        contentType: 'text/javascript',
        headers: { 'Access-Control-Allow-Origin': '*' },
        body: 'import React from "react"; export const BarChart = () => React.createElement("p", { id: "chart" }, "Chart");',
      });
    }
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  const counter = async (scope) => {
    const button = scope.locator('#counter');
    await button.click();
    assert.equal(await button.textContent(), '1');
    assert.equal(await button.evaluate((element) => getComputedStyle(element).paddingTop), '32px');
  };

  await page.goto(latest.url);
  await counter(page);
  await page.goto(latestPin.url);
  const frame = page.frameLocator('#frame');
  await counter(frame);
  assert.equal(await frame.locator('html').evaluate(() => window.origin), 'null');
  await page.goto(legacyPin.url);
  await frame.locator('#legacy').waitFor();
  await page.goto(contentOrigin + '/a/legacy');
  await page.locator('#newer').waitFor();

  await page.goto(contentOrigin + '/a/older-live');
  await page.locator('#legacy').waitFor();

  await page.goto(bpm.url);
  await page.locator('#canvas svg .djs-shape').waitFor();
  await page.locator('#zoomIn').click();
  await page.locator('#canvas a[href*="bpmn.io"]').waitFor();
  await page.goto(syntax.url);
  assert.match(await page.locator('[role=alert] pre').textContent(), /^Line 2\./);
  assert.deepEqual(outside, []);

  await page.goto(withChart.url);
  const retry = page.getByRole('button', { name: 'Try again' });
  await retry.waitFor();
  assert.ok(outside.length > 0 && outside.every((url) => url === chartUrl));
  chartAvailable = true;
  await retry.click();
  await page.locator('#chart').waitFor();
  console.log(`ok: ${engine} renders React, older uploads, sandboxed pins and BPMN with outside hosts blocked, and retries a chart`);
} finally {
  await browser?.close();
  await server.stop();
}
