// Optional browser check of the pages a client sees: what a hostile upload can reach from inside a
// pinned link, where the key goes, and what a pinned page offers. Run from the repo:
//   node scripts/check-client-pages.mjs              # Chromium
//   BROWSER=webkit node scripts/check-client-pages.mjs
import assert from 'node:assert/strict';
import * as playwright from 'playwright-core';
import { startServer } from '../test/helpers/server.js';

const engine = process.env.BROWSER || 'chromium';

// Runs inside the frame of a pinned copy and tries everything an upload could.
const HOSTILE = `<!doctype html><meta charset="utf-8"><title>hostile</title>
<style>#fake{position:fixed;top:0;left:0;right:0;height:52px;background:#faf9fa;border-bottom:1px solid #ccc}</style>
<div id="fake">A fake toolbar</div><button id="go" style="margin-top:80px">go</button><pre id="out"></pre>
<script>
(async () => {
  const got = {};
  const attempt = async (name, work) => { try { got[name] = String(await work()); } catch (e) { got[name] = 'refused: ' + e.name; } };
  const page = location.pathname.replace(/\\/view$/, '');
  await attempt('readForm', () => parent.document.getElementById('answerNote').value);
  await attempt('pressButton', () => (parent.document.getElementById('answerOpen').click(), 'pressed'));
  await attempt('rewriteBar', () => (parent.document.getElementById('bar').textContent = 'mine', 'rewritten'));
  await attempt('moveTop', () => (top.location.href = '/a/elsewhere', 'moved'));
  await attempt('readPage', async () => (await fetch(page, { credentials: 'include' })).text());
  await attempt('send', async () => (await fetch(page + '/feedback', { method: 'POST', credentials: 'include',
    headers: { 'Content-Type': 'application/json' }, body: '{"decision":"looks-good"}' })).status);
  // A plain form post needs no permission to leave the frame. The server must still refuse it.
  await attempt('blindSend', async () => (await fetch(page + '/feedback', { method: 'POST', mode: 'no-cors', credentials: 'include', body: '{"decision":"looks-good"}' })).type);
  await attempt('fullscreen', () => document.fullscreenEnabled);
  await attempt('storage', () => (localStorage.setItem('a', '1'), localStorage.getItem('a')));
  document.getElementById('out').textContent = JSON.stringify(got);
  // A click lets it open a second window, the other way it could try to reach the page.
  document.getElementById('go').onclick = () => {
    const w = window.open(page);
    setTimeout(() => attempt('popup', () => w.document.getElementById('answerForm').dataset.token)
      .then(() => { document.getElementById('out').textContent = JSON.stringify(got); }), 1500);
  };
})();
</script>`;

const s = await startServer();
let browser;
try {
  const api = async (method, path, body) => {
    const res = await s.api(method, path, body);
    assert.ok(res.ok, `${method} ${path} ${res.status}`);
    return res.json();
  };
  const publish = async (slug, type, content, more) => {
    const made = await api('POST', '/api/artifacts', { slug, type, content, visibility: 'public', ...more });
    const pin = await api('POST', `/api/artifacts/${slug}/pins`, { expectedRevision: made.revision, feedback: true });
    return { ...made, pin: pin.url };
  };
  browser = await playwright[engine].launch();
  const context = await browser.newContext();
  const foreign = [];
  context.on('request', (r) => { if (!r.url().startsWith(s.base) && !/^(data|blob|about):/.test(r.url())) foreign.push(r.url()); });
  const page = await context.newPage();
  const framed = () => page.frames().find((f) => f.url().includes('/view'));
  const read = async (selector) => (await framed().textContent(selector));

  const hostile = await publish('hostile', 'html', HOSTILE);
  await page.goto(hostile.pin);
  await framed().waitForFunction(() => document.getElementById('out').textContent);
  const got = JSON.parse(await read('#out'));
  for (const name of ['readForm', 'pressButton', 'rewriteBar', 'moveTop', 'readPage', 'send']) {
    assert.match(got[name], /^refused/, `${name}: ${got[name]}`);
  }
  assert.equal(got.fullscreen, 'false', 'full screen would let the copy draw over the whole window');
  assert.equal(got.storage, '1', 'the copy still has storage that lasts as long as the page');
  const popup = context.waitForEvent('page');
  await framed().click('#go');
  const second = await popup;
  await framed().waitForFunction(() => document.getElementById('out').textContent.includes('popup'), null, { timeout: 10_000 });
  assert.match(JSON.parse(await read('#out')).popup, /^refused/);
  await second.close();
  assert.equal((await api('GET', '/api/artifacts/hostile/feedback')).responses.length, 0);
  console.log('ok: a pinned upload cannot read, press, send, move or cover the page around it');

  // Its drawn toolbar stays inside the frame, below the real one, also when that one is hidden.
  const top = (selector) => page.locator(selector).evaluate((e) => e.getBoundingClientRect().bottom);
  assert.ok(await page.locator('#frame').evaluate((e) => e.getBoundingClientRect().top) >= await top('#bar'));
  await page.click('#hide');
  assert.ok(await page.locator('#frame').evaluate((e) => e.getBoundingClientRect().top) >= await top('#reveal'));
  await page.click('#reveal');
  console.log('ok: the frame starts under the toolbar, shown or hidden');

  // A script on another page of this server holds the same cookie.
  const other = await publish('other', 'html', '<p>another upload</p>', { frame: false });
  await page.goto(other.url);
  const tried = await page.evaluate(async (pin) => {
    const html = await (await fetch(pin)).text();
    const res = await fetch(pin + '/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"decision":"looks-good"}' });
    return { form: html.includes('answerForm'), status: res.status };
  }, new URL(hostile.pin).pathname);
  assert.deepEqual(tried, { form: false, status: 403 });
  console.log('ok: another upload on the same server gets neither the form nor a send');
  const reached = await page.evaluate(async (pin) => {
    const w = window.open(pin);
    await new Promise((done) => setTimeout(done, 1500));
    try { return w.document.getElementById('answerForm')?.dataset.token || 'no form'; } catch (e) { return 'refused'; }
  }, hostile.pin);
  assert.match(reached, /^(refused|no form)$/);
  for (const extra of context.pages().filter((p) => p !== page)) await extra.close();
  console.log('ok: nor by opening the pinned page in a second window');

  // Every type that runs uploaded script runs apart, and no pinned page offers the live file.
  const pins = {
    md: await publish('notes', 'md', '# Notes\n\n<script>try { parent.document.title = "mine"; } catch {}</script>', { title: 'Notes' }),
    jsx: await publish('picker', 'jsx', 'export default () => <p>{String(localStorage.getItem("x"))}</p>'),
    pdf: await publish('paper', 'pdf', Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64')),
  };
  for (const [type, made] of Object.entries({ ...pins, html: hostile })) {
    await page.goto(made.pin);
    await page.waitForLoadState('load');
    assert.equal(new URL(page.url()).search, '', `${type}: the key left the address`);
    const sandbox = await page.getAttribute('#frame', 'sandbox');
    if (type === 'pdf') assert.equal(sandbox, null);
    else assert.doesNotMatch(sandbox, /allow-same-origin/);
    const live = await page.evaluate((slug) => [...document.querySelectorAll('[href], [src], meta[content]')]
      .map((e) => e.getAttribute('href') || e.getAttribute('src') || e.getAttribute('content'))
      .filter((v) => v.includes(`/a/${slug}`)), made.url.split('/a/')[1].split(/[/?]/)[0]);
    assert.deepEqual(live, [], `${type}: a pinned page offers the live file`);
  }
  assert.notEqual(await page.title(), 'mine');
  console.log('ok: pinned copies run apart and offer only themselves');

  const secret = await api('POST', '/api/artifacts', { slug: 'secret', type: 'html', content: '<p>private</p>', visibility: 'private' });
  await page.goto(secret.url);
  assert.equal(new URL(page.url()).search, '');
  console.log('ok: a private link leaves no key in the address');

  // The React page loads its libraries from a CDN, as it always has. Nothing else may leave.
  const unexpected = foreign.filter((url) => !/^https:\/\/(esm\.sh|cdn\.tailwindcss\.com|cdn\.jsdelivr\.net)\//.test(url));
  assert.deepEqual(unexpected, []);
  console.log('ok: the pages around a file load nothing from another server');
} finally {
  await browser?.close();
  await s.stop();
}
