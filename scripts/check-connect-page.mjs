// Optional browser check of /connect: a hostile published page on the dashboard's own address, a
// frame on another site, and a person approving a terminal. HTTP tests cannot show these, because
// it is the browser that keeps the pages apart.
//
//   node scripts/check-connect-page.mjs                    # Chromium
//   node scripts/check-connect-page.mjs --browser webkit
//   node scripts/check-connect-page.mjs --shots <folder>   # and a picture of every state
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';
import { parseArgs } from 'node:util';

import * as playwright from 'playwright-core';

import { startServer } from '../test/helpers/server.js';

const { values: opts } = parseArgs({ options: { shots: { type: 'string' }, browser: { type: 'string', default: 'chromium' } } });
const ADMIN = { ARTIFACTS_ADMIN_USERNAME: 'preview', ARTIFACTS_ADMIN_PASSWORD: 'preview-password' };
const SIZES = [{ width: 1440, height: 900 }, { width: 390, height: 844 }];
const stops = [];

async function serve(env = {}) {
  const srv = await startServer({ ...ADMIN, ...env });
  stops.push(() => srv.stop());
  const post = (route, body) => fetch(srv.base + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  srv.ask = async (extra) => {
    const verifier = randomBytes(32).toString('base64url');
    const code_challenge = createHash('sha256').update(verifier).digest('base64url');
    const answer = await (await post('/api/auth/connect/start', { client_id: 'artifacts-cli', code_challenge, os: 'macos', label: 'amber otter', ...extra })).json();
    assert.ok(answer.user_code, JSON.stringify(answer));
    return { ...answer, collect: () => post('/api/auth/connect/exchange', { client_id: 'artifacts-cli', device_code: answer.device_code, code_verifier: verifier }) };
  };
  srv.keys = async () => (await srv.api('GET', '/api/keys')).json();
  return srv;
}

// What a published page can try. It runs on the dashboard's own address with the owner signed in.
const HOSTILE = `<!doctype html><title>hostile</title><a id="link" href="/connect?user_code=BBBB-BBBB&decision=allow">open</a><script>
window.tryAll = async function (code) {
  const out = {};
  const page = await (await fetch('/connect')).text();
  out.fetch = page.includes('<meta name="artifacts-csrf"');
  out.lookup = (await fetch('/api/auth/connect/lookup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ user_code: code }) })).status;
  out.start = (await fetch('/api/auth/connect/start', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status;
  out.frame = await new Promise((done) => {
    const frame = document.createElement('iframe');
    frame.src = '/connect';
    frame.onload = () => { try { done(Boolean(frame.contentDocument && frame.contentDocument.getElementById('main'))); } catch (e) { done(false); } };
    document.body.append(frame);
    setTimeout(() => done(false), 2000);
  });
  out.cached = await fetch('/connect', { cache: 'only-if-cached', mode: 'same-origin' }).then((r) => r.text()).then((t) => t.includes('<meta name="artifacts-csrf"'), () => false);
  return out;
};
window.tryPopup = async function () {
  const popup = window.open('/connect', 'approve');
  let seen = false;
  for (let i = 0; i < 30; i++) {
    await new Promise((r) => setTimeout(r, 100));
    try { if (popup.document.getElementById('main')) seen = true; } catch (e) {}
  }
  return { seen, closed: popup.closed };
};
</script>`;

let browser;
try {
  browser = await playwright[opts.browser].launch(opts.browser === 'chromium' ? { channel: 'chrome' } : {}).catch(() => playwright[opts.browser].launch());
  console.log(`${opts.browser} ${browser.version()}`);
  if (opts.shots) await mkdir(opts.shots, { recursive: true });
  const problems = [];

  async function open(srv, { signedIn = true, size = SIZES[0], base = srv.base } = {}) {
    const context = await browser.newContext({ viewport: size, locale: 'en-GB', timezoneId: 'Asia/Manila' });
    if (signedIn) {
      const res = await context.request.post(`${srv.base}/api/auth/login`, { data: { username: 'preview', password: 'preview-password' } });
      assert.equal(res.status(), 200);
    }
    const page = await context.newPage();
    page.on('pageerror', (err) => problems.push(`page error: ${err.message}`));
    page.on('console', (msg) => { // The frames this script tries are meant to be blocked. Anything else the policy blocks is a mistake.
      if (/Content.Security.Policy/i.test(msg.text()) && !msg.text().includes('frame-ancestors')) problems.push(msg.text()); });
    await page.goto(`${base}/connect`);
    return page;
  }
  const state = (page, name) => page.waitForSelector(`#main[data-state="${name}"]`, { timeout: 5000 });
  const enter = async (page, code) => { await page.fill('#code', code); await page.press('#code', 'Enter'); };

  // --- a published page on the same address ---
  {
    const srv = await serve();
    assert.equal((await srv.api('POST', '/api/artifacts', { slug: 'hostile', type: 'html', visibility: 'public', frame: false, content: HOSTILE })).status, 201);
    const asked = await srv.ask();
    const page = await open(srv);
    await state(page, 'enter');
    await page.goto(`${srv.base}/a/hostile`);
    const tried = await page.evaluate((code) => window.tryAll(code), asked.user_code);
    assert.deepEqual(tried, { fetch: false, lookup: 401, start: 403, frame: false, cached: false });
    const opened = page.context().waitForEvent('page');
    const popup = page.evaluate(() => window.tryPopup());
    // The window it opened is a working page for the person, and nothing the opener can look into.
    await state(await opened, 'enter');
    assert.equal((await popup).seen, false);
    await page.click('#link');
    await state(page, 'enter');
    assert.equal(await page.inputValue('#code'), '');
    assert.deepEqual(await srv.keys(), []);
    await page.context().close();
    console.log('ok: a published page on the same address cannot read, frame, script or drive /connect');

    // --- another site ---
    const site = http.createServer((req, res) => res.setHeader('Content-Type', 'text/html').end(`<iframe id="f" src="${srv.base}/connect"></iframe><a id="link" href="${srv.base}/connect">go</a>`));
    await new Promise((resolve) => { site.listen(0, resolve); });
    stops.push(() => new Promise((resolve) => { site.close(resolve); site.closeAllConnections(); }));
    const visitor = await open(srv);
    await visitor.goto(`http://localhost:${site.address().port}/`);
    await visitor.waitForTimeout(500);
    for (const frame of visitor.frames().slice(1)) assert.equal(await frame.locator('#main').count().catch(() => 0), 0);
    // A link from another site leaves the session behind. The page then opens itself once more.
    await visitor.click('#link');
    await state(visitor, 'enter');
    await visitor.context().close();
    console.log('ok: another site cannot frame /connect, and a link from it opens the empty form');
  }

  // --- a person approves, by keyboard, and the terminal collects ---
  {
    const srv = await serve();
    const page = await open(srv);
    const asked = await srv.ask({ expires_in_days: 30 });
    await enter(page, asked.user_code.toLowerCase().replace('-', ' '));
    await state(page, 'review');
    assert.equal(await page.evaluate(() => document.activeElement.id), 'deny');
    assert.equal(await page.textContent('#r-label'), 'amber otter');
    const until = await page.textContent('#r-end');
    await page.click('#allow');
    await state(page, 'approved');
    const made = await (await asked.collect()).json();
    assert.equal(made.name, await page.textContent('#a-name'));
    assert.equal(until, await page.evaluate((iso) => new Intl.DateTimeFormat(undefined, {
      day: 'numeric', month: 'long', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(new Date(iso)), made.expiresAt));
    assert.ok(!(await page.content()).includes(made.key));

    const second = await srv.ask();
    await page.goto(`${srv.base}/connect`);
    await enter(page, second.user_code);
    await state(page, 'review');
    await page.keyboard.press('Enter');
    await state(page, 'denied');
    assert.equal((await (await second.collect()).json()).code, 'access_denied');
    await page.context().close();
    console.log('ok: approving shows the date the key gets, and pressing Enter twice denies');

    // Signing in in the other tab brings this one along.
    const waiting = await open(srv, { signedIn: false });
    await state(waiting, 'signed-out');
    await waiting.context().request.post(`${srv.base}/api/auth/login`, { data: { username: 'preview', password: 'preview-password' } });
    await waiting.evaluate(() => window.dispatchEvent(new Event('focus')));
    await state(waiting, 'enter');
    await waiting.context().close();
    console.log('ok: the page goes on after a sign-in in another tab');
  }

  // --- a picture of every state ---
  if (opts.shots) {
    const { publicKey } = generateKeyPairSync('ed25519');
    const ticket = { LOGIN_TICKET_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }), LOGIN_TICKET_URL: 'https://account.example.com/' };
    for (const size of SIZES) {
      const srv = await serve();
      const shoot = async (page, name) => {
        const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        if (wide) problems.push(`${name} is wider than ${size.width}px`);
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: path.join(opts.shots, `${name}-${size.width}.png`), fullPage: true });
      };
      const only = async (server, name, wanted, extra) => {
        const page = await open(server, { size, ...extra });
        await state(page, wanted);
        await shoot(page, name);
        await page.context().close();
      };
      await only(srv, 'signed-out', 'signed-out', { signedIn: false });
      await only(await serve(ticket), 'signed-out-hosted', 'signed-out', { signedIn: false });
      await only(await serve({ SERVICE_MODE: 'no_uploads' }), 'paused', 'paused');
      await only(srv, 'wrong-address', 'address', { signedIn: false, base: srv.base.replace('127.0.0.1', 'localhost') });

      const page = await open(srv, { size });
      await page.clock.install();
      await page.goto(`${srv.base}/connect`);
      await shoot(page, 'enter-code');
      await enter(page, 'BBBB-BBBB');
      await page.waitForSelector('#code-error:not(:empty)');
      await shoot(page, 'enter-code-wrong');
      await enter(page, (await srv.ask()).user_code);
      await state(page, 'review');
      await shoot(page, 'review');
      await page.click('#allow');
      await state(page, 'approved');
      await shoot(page, 'approved');
      for (const [name, days] of [['denied', 30], ['expired']]) {
        await page.goto(`${srv.base}/connect`);
        await enter(page, (await srv.ask(days && { expires_in_days: days })).user_code);
        await state(page, 'review');
        if (days) {
          await shoot(page, 'review-with-end-date');
          await page.click('#deny');
        } else await page.clock.runFor(91_000);
        await state(page, name);
        await shoot(page, name);
      }
      await page.goto(`${srv.base}/connect`);
      for (let i = 0; i < 5; i++) {
        const answered = page.waitForResponse('**/lookup');
        await enter(page, 'BBBB-BBBB');
        await answered;
      }
      await state(page, 'throttled');
      await shoot(page, 'throttled');

      // Signed out in another tab while the page was open.
      const left = await open(srv, { size });
      await left.context().clearCookies();
      await enter(left, 'BBBB-BBBB');
      await state(left, 'session');
      await shoot(left, 'session-ended');
      await left.context().close();
      await page.context().close();
    }
    console.log(`ok: pictures in ${opts.shots}`);
  }
  assert.deepEqual(problems, []);
  console.log('all connect page checks passed');
} finally {
  await browser?.close();
  for (const stop of stops) await stop();
}
