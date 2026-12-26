// Optional browser check of /oauth/authorize: a hostile published page on the dashboard's own address,
// a frame and a link on another site, signing in from the page, and a person who allows a client. HTTP
// tests cannot show these, because it is the browser that keeps the pages apart.
//
//   node scripts/check-oauth-page.mjs                    # Chromium
//   node scripts/check-oauth-page.mjs --browser webkit
//   node scripts/check-oauth-page.mjs --shots <folder>   # and a picture of the main states
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';

import * as playwright from 'playwright-core';

import { startServer } from '../test/helpers/server.js';

const { values: opts } = parseArgs({ options: { shots: { type: 'string' }, browser: { type: 'string', default: 'chromium' } } });
const LOGIN = { username: 'preview', password: 'preview-password' };
const stops = [];
const listen = async (handler) => {
  const server = http.createServer(handler);
  await new Promise((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  stops.push(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); }));
  return server.address().port;
};

let browser;
try {
  browser = await playwright[opts.browser].launch();
  console.log(`${opts.browser} ${browser.version()}`);
  if (opts.shots) await mkdir(opts.shots, { recursive: true });
  const problems = [];
  const srv = await startServer({ MCP_OAUTH: '1', ARTIFACTS_ADMIN_USERNAME: LOGIN.username, ARTIFACTS_ADMIN_PASSWORD: LOGIN.password });
  stops.push(() => srv.stop());

  // The client: it waits for its answer on this computer.
  const answers = [];
  const back = await listen((req, res) => { if (req.url.startsWith('/callback')) answers.push(new URL(req.url, 'http://x').searchParams); res.end('You can close this page.'); });
  const verifier = randomBytes(32).toString('base64url');
  const link = (extra = {}) => `${srv.base}/oauth/authorize?${new URLSearchParams({
    response_type: 'code', client_id: 'https://claude.ai/oauth/claude-code-client-metadata', redirect_uri: `http://127.0.0.1:${back}/callback`, state: 'kept',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', scope: 'publish', resource: `${srv.base}/mcp`, ...extra,
  })}`;

  async function open({ signedIn = true, size = { width: 1440, height: 900 } } = {}) {
    const context = await browser.newContext({ viewport: size });
    if (signedIn) assert.equal((await context.request.post(`${srv.base}/api/auth/login`, { data: LOGIN })).status(), 200);
    const page = await context.newPage();
    page.on('pageerror', (err) => problems.push(`page error: ${err.message}`));
    page.on('console', (msg) => { if (/Content.Security.Policy/i.test(msg.text()) && !msg.text().includes('frame-ancestors')) problems.push(msg.text()); });
    return page;
  }
  const state = (page, name) => page.waitForSelector(`#main[data-state="${name}"]`, { timeout: 5000 });
  const shoot = (page, name) => opts.shots && page.screenshot({ path: path.join(opts.shots, `${name}.png`), fullPage: true });

  // --- a published page on the same address ---
  {
    const hostile = `<!doctype html><title>hostile</title><script>
      window.tryAll = async function (link) {
        const out = {};
        out.fetch = /<meta name="(artifacts-csrf|oauth-review)"/.test(await (await fetch(link)).text());
        out.decide = (await fetch('/api/auth/oauth/decide', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ handle: 'A'.repeat(22), decision: 'allow' }) })).status;
        const frame = document.createElement('iframe');
        frame.src = link;
        document.body.append(frame);
        await new Promise((done) => setTimeout(done, 1000));
        try { out.frame = Boolean(frame.contentDocument && frame.contentDocument.getElementById('main')); } catch (e) { out.frame = false; }
        const popup = window.open(link, 'approve');
        await new Promise((done) => setTimeout(done, 1500));
        try { out.popup = Boolean(popup.document.getElementById('main')); } catch (e) { out.popup = false; }
        return out;
      };
    </script>`;
    assert.equal((await srv.api('POST', '/api/artifacts', { slug: 'hostile', type: 'html', visibility: 'public', frame: false, content: hostile })).status, 201);
    const page = await open();
    await page.goto(`${srv.base}/a/hostile`);
    assert.deepEqual(await page.evaluate((to) => window.tryAll(to), link()), { fetch: false, decide: 401, frame: false, popup: false });
    await page.context().close();
    console.log('ok: a published page on the same address cannot read, frame, open and read, or answer the page');
  }

  // --- another site ---
  {
    const site = await listen((req, res) => res.setHeader('Content-Type', 'text/html').end(`<iframe src="${link().replaceAll('&', '&amp;')}"></iframe><a id="link" href="${link().replaceAll('&', '&amp;')}">go</a>`));
    const page = await open();
    await page.goto(`http://localhost:${site}/`);
    await page.waitForTimeout(500);
    for (const frame of page.frames().slice(1)) assert.equal(await frame.locator('#main').count().catch(() => 0), 0);
    // The browser holds the session back on the way in. The page then opens itself once more.
    await page.click('#link');
    await state(page, 'review');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'deny');
    await page.click('#allow'); // in the first moment, so it does not count
    assert.equal(answers.length, 0);
    await shoot(page, 'review-1440');
    await page.context().close();
    console.log('ok: another site cannot frame it, and a link from there still waits for the person');
  }

  // --- signed out, on a phone ---
  {
    const page = await open({ signedIn: false, size: { width: 390, height: 844 } });
    await page.goto(link());
    await state(page, 'signed-out');
    await shoot(page, 'signed-out-390');
    assert.equal((await page.context().request.post(`${srv.base}/api/auth/login`, { data: LOGIN })).status(), 200);
    await page.evaluate(() => dispatchEvent(new Event('focus')));
    await state(page, 'review');
    await shoot(page, 'review-390');
    await page.waitForTimeout(700);
    await page.click('#allow');
    await page.waitForURL(/\/callback\?/);
    const answer = answers.pop();
    assert.deepEqual([answer.get('state'), answer.get('iss')], ['kept', srv.base]);
    const res = await fetch(`${srv.base}/oauth/token`, { method: 'POST', body: new URLSearchParams({ grant_type: 'authorization_code', client_id: 'https://claude.ai/oauth/claude-code-client-metadata', code: answer.get('code'), code_verifier: verifier, redirect_uri: `http://127.0.0.1:${back}/callback`, resource: `${srv.base}/mcp` }) });
    assert.equal(res.status, 200);
    console.log('ok: a person signs in, allows it on a phone screen, and the client gets its token');

    // The list of keys as it is today shows the access and removes it.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${srv.base}/#connect`);
    await page.waitForSelector('[data-kremove]', { state: 'attached', timeout: 5000 });
    assert.match(await page.locator('li:has([data-kremove])').first().innerText(), /Claude Code/);
    await shoot(page, 'list-1440');

    await page.goto(link());
    await state(page, 'review');
    await page.waitForTimeout(700);
    await page.keyboard.press('Enter'); // Deny has the focus
    await page.waitForURL(/\/callback\?/);
    assert.equal(answers.pop().get('error'), 'access_denied');
    for (const [name, extra] of [['unknown', { client_id: 'https://evil.example/c.json' }], ['return', { redirect_uri: 'https://evil.example/callback' }]]) {
      await page.goto(link(extra));
      await state(page, name);
      await shoot(page, `${name}-1440`);
    }
    console.log('ok: the dashboard lists it, Enter denies, and a stranger gets no answer');
  }
  assert.deepEqual(problems, []);
  console.log('all checks passed');
} finally {
  await browser?.close();
  for (const stop of stops.reverse()) await stop();
}
