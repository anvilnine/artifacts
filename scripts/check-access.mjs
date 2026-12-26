// Browser check of Dropkiln without sight, without a mouse and with big letters. CI runs it. From the repo:
//   node scripts/check-access.mjs              # all of it
//   node scripts/check-access.mjs sign-out     # the sections named
//   BROWSER=webkit node scripts/check-access.mjs
import assert from 'node:assert/strict';
import * as playwright from 'playwright-core';
import { startServer } from '../test/helpers/server.js';

const engine = process.env.BROWSER || 'chromium';
const ADMIN = { username: 'owner', password: 'owner-password-1234' };
const DESK = { width: 1280, height: 800 };
const PHONE = { width: 390, height: 844 };

const server = await startServer({ ARTIFACTS_ADMIN_USERNAME: ADMIN.username, ARTIFACTS_ADMIN_PASSWORD: ADMIN.password, ANSWER_RATE_LIMIT: '1000' });
let browser;

const api = async (method, path, body, headers) => {
  const res = await server.api(method, path, body, headers);
  assert.ok(res.ok, `${method} ${path} ${res.status} ${res.ok ? '' : await res.text()}`);
  return res.json();
};
const publish = (slug, title, more = {}) => api('POST', '/api/artifacts', { slug, title, type: 'html', content: `<h1>${title}</h1>`, visibility: 'public', ...more });
const pin = async (made, more = {}) => api('POST', `/api/artifacts/${made.slug}/pins`, { expectedRevision: made.revision, feedback: true, ...more });
// An answer, sent the way the client's page sends it.
async function answer(link, body) {
  const opened = await fetch(link, { redirect: 'manual' });
  const cookie = opened.headers.get('set-cookie').split(';')[0];
  const page = new URL(link);
  const token = /data-token="([^"]+)"/.exec(await (await fetch(page.origin + page.pathname, { headers: { Cookie: cookie } })).text())[1];
  const sent = await fetch(page.origin + page.pathname + '/feedback', { method: 'POST', headers: { Cookie: cookie, 'X-Answer-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  assert.ok(sent.ok, `answer ${sent.status}`);
}

async function open(options = {}) {
  const context = await browser.newContext({ viewport: DESK, reducedMotion: 'reduce', ...options });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => { throw e; });
  return page;
}
async function signIn(page, hash = '') {
  await page.goto(server.base + '/' + hash);
  await page.fill('#lockUser', ADMIN.username);
  await page.fill('#lockPass', ADMIN.password);
  await page.click('#lockSubmit');
  await page.waitForSelector('body[data-state=app]');
  await page.waitForFunction(() => typeof S !== 'undefined' && S.loaded);
}
const focused = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return el && el !== document.body ? (el.getAttribute('aria-label') || el.innerText || el.value || el.id || el.tagName).replace(/\s+/g, ' ').trim() : '';
});

const sections = {
  // A shared computer: the next person learns nothing from a session that ended.
  async 'sign-out'() {
    for (const [slug, how] of [['quarterly-plan', 'lost'], ['salary-sheet', 'out']]) {
      const title = slug === 'quarterly-plan' ? 'Quarterly plan' : 'Salary sheet';
      const made = await publish(slug, title, { visibility: 'private' });
      await answer((await pin(made)).url, { decision: 'looks-good', name: 'Robin Client' });
      const page = await open();
      await signIn(page);
      await page.waitForSelector('.cheer');
      const told = () => page.evaluate(() => [document.title, document.body.innerText, document.getElementById('live').textContent].join('\n'));
      assert.match(await told(), new RegExp(title));
      // A press that is answered after the session ended must not speak of the file either.
      await page.evaluate((t) => setTimeout(() => { toast(t + ' was renamed.'); announce(t + ' is live.'); }, 1500), title);
      if (how === 'lost') {
        await page.context().clearCookies();
        await page.evaluate(() => loadData());
      } else {
        await page.evaluate((s) => { location.hash = '#a/' + s; }, slug);
        await page.waitForSelector('#vFile #notesHead');
        await page.evaluate(() => signOutHere());
      }
      await page.waitForSelector('body[data-state=lock] #lockPass');
      await page.waitForTimeout(1800);
      const left = await told();
      assert.doesNotMatch(left, new RegExp(`${title}|Robin Client`), how);
      // Signing out leaves nothing in the page at all, hidden or not, and no name in the address.
      if (how === 'out') assert.ok(!(await page.content()).includes(title) && !page.url().includes(slug), 'the file is still in the page');
      assert.ok(['lockUser', 'lockPass'].includes(await page.evaluate(() => document.activeElement.id)), 'the focus is on a field of the sign-in');
      await page.context().close();
    }
  },

  // Opening Trash, and every restore, once read the whole list out.
  async trash() {
    for (const slug of ['old-menu', 'old-flyer']) { await publish(slug, slug); await api('POST', `/api/artifacts/${slug}/trash`, {}); }
    const page = await open();
    await signIn(page, '#trash');
    await page.waitForSelector('#trashList .trash-row');
    assert.equal(await page.evaluate(() => document.getElementById('trashList').closest('[aria-live], [role=status], [role=log], [role=alert]')), null);
    await page.context().close();
  },

  // Several review links: every button says which one it is for.
  async 'link-names'() {
    const made = await publish('two-rounds', 'Two rounds', { visibility: 'private' });
    await pin(made, { name: 'For the client' });
    await pin(made, { name: 'For the printer', feedback: false });
    const page = await open();
    await signIn(page, '#a/two-rounds');
    await page.waitForSelector('#pinsHead');
    const names = await page.evaluate(() => [...document.querySelectorAll('#pinsHead ~ ul button')].map((b) => b.getAttribute('aria-label') || b.innerText.trim()));
    assert.equal(names.length, 8);
    assert.equal(new Set(names).size, names.length, names.join(' | '));
    await page.context().close();
  },

  // At 400% zoom the bars at the top and the bottom must not lie on what has the focus.
  async bars() {
    const made = await publish('big-letters', 'Big letters');
    await pin(made, { name: 'For the client' });
    const page = await open({ viewport: { width: 320, height: 256 } });
    await signIn(page);
    for (const hash of ['#a/big-letters', '#settings/you']) {
      await page.goto(`${server.base}/${hash}`);
      await page.waitForSelector(hash === '#a/big-letters' ? '#pinsHead' : '#pwForm');
      await page.waitForTimeout(500);
      const hidden = [];
      for (let i = 0; i < 60; i++) {
        await page.keyboard.press('Tab');
        const lost = await page.evaluate(() => {
          const el = document.activeElement;
          if (!el || el === document.body || el.closest('.topbar, .bnav, .skip')) return '';
          // A radio or box that is drawn by its label is seen where the label is.
          const r = (el.getClientRects().length && el.getBoundingClientRect().width > 1 ? el : el.closest('label') || el).getBoundingClientRect();
          const top = document.querySelector('.topbar').getBoundingClientRect().bottom;
          const bottom = document.querySelector('.bnav').getBoundingClientRect().top;
          return r.bottom <= top + 1 || r.top >= bottom - 1 ? (el.getAttribute('aria-label') || el.innerText || el.id || el.tagName).trim().slice(0, 40) : '';
        });
        if (lost) hidden.push(lost);
      }
      assert.deepEqual(hidden, [], `${hash}: covered`);
    }
    await page.context().close();
  },

  // "Copied" must be heard, not only seen: a button with the focus is mostly not read again.
  async copied() {
    const made = await publish('said-copied', 'Said copied');
    const link = (await pin(made)).url;
    const page = await open({ viewport: PHONE, permissions: engine === 'chromium' ? ['clipboard-write'] : [] });
    const said = (id) => page.waitForFunction((i) => /^Copied\.$/.test(document.getElementById(i).textContent.trim()), id);
    await page.goto(server.base + '/a/said-copied');
    await page.click('#more');
    await page.click('#copy');
    await said('copied');
    await page.goto(link);
    await page.click('#answerOpen');
    await page.click('.choice[data-decision="looks-good"]');
    await page.route('**/feedback', (route) => route.fulfill({ status: 409, json: {} }), { times: 1 });
    await page.click('#answerSend');
    await page.click('#answerCopy');
    await said('copySaid');
    await page.click('#answerSend');
    await page.click('#receiptCopy');
    await said('receiptState');
    await page.context().close();
  },

  // Somebody who chose bigger letters in the browser gets them on the password page too.
  async 'big-password'() {
    await publish('locked-menu', 'Locked menu', { visibility: 'password', password: 'menu-password-1' });
    const page = await open({ viewport: PHONE });
    await page.goto(server.base + '/a/locked-menu');
    await page.fill('input[type=password]', 'wrong');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => document.getElementById('error')?.textContent.trim());
    const sizes = () => page.evaluate(() => ['.field-label', '#error', '.show', 'input[type=password]'].map((s) => parseFloat(getComputedStyle(document.querySelector(s)).fontSize)));
    const usual = await sizes();
    await page.addStyleTag({ content: ':root { font-size: 32px; }' });
    assert.deepEqual(await sizes(), usual.map((n) => n * 2));
    await page.context().close();
  },

  // A page opened from Search or run is announced by its title taking the focus.
  async 'palette-focus'() {
    await publish('survey-results', 'Survey results');
    const page = await open();
    await signIn(page);
    const openFrom = async (words, row = words) => {
      await page.focus('.rail [data-commands]');
      await page.keyboard.press('Enter');
      await page.waitForSelector('#dCommands[open] [role=option]');
      await page.keyboard.type(words);
      await page.waitForFunction((w) => document.querySelector('#dCommands [role=option][aria-selected=true]')?.textContent.includes(w), row);
      await page.keyboard.press('Enter');
    };
    const onTitle = (words) => page.waitForFunction((w) => document.activeElement.tagName === 'H1' && document.activeElement.textContent.includes(w), words);
    await openFrom('Survey results');
    await onTitle('Survey results');
    await openFrom('Library', 'All files');
    await onTitle('Library');
    await page.context().close();
  },

  // Undo and Back leave the focus on the file they are about, not nowhere.
  async 'focus-back'() {
    for (let i = 0; i < 16; i++) await publish('card-' + i, 'Card ' + i);
    const page = await open();
    await signIn(page);
    const card = (slug) => page.locator(`#items [data-s="${slug}"] [data-stop]`);
    const onCard = (slug) => page.waitForFunction((s) => document.activeElement.matches('[data-stop]') && document.activeElement.closest('[data-s]').dataset.s === s, slug);

    await card('card-1').focus();
    await page.evaluate(() => trashFiles([bySlug('card-1')]));
    await card('card-1').waitFor({ state: 'detached' });
    await page.keyboard.press('Control+z');
    await onCard('card-1');

    await card('card-2').focus();
    const where = await page.evaluate(() => scrollY);
    assert.ok(where > 0, 'the list was scrolled');
    await page.keyboard.press('Enter');
    await page.waitForSelector('#vFile #dTitle');
    await page.goBack();
    await onCard('card-2');
    assert.ok(Math.abs(await page.evaluate(() => scrollY) - where) < 4, 'the place in the list is kept');
    await page.context().close();
  },

  // The list is one stop for Tab: its menu button must be within reach, and somebody has to say how to move.
  async 'library-keys'() {
    for (let i = 0; i < 3; i++) await publish('keys-' + i, 'Keys ' + i);
    const page = await open();
    await signIn(page);
    const tabToFile = async () => {
      for (let i = 0; i < 40; i++) {
        await page.keyboard.press('Tab');
        if (await page.evaluate(() => document.activeElement.matches('#items [data-s] [data-stop]'))) return;
      }
      assert.fail('Tab never reached a file');
    };
    const hints = () => page.locator('#items .keys-say').count();
    await page.click('#items [data-s] .ttl >> nth=0', { trial: true });
    await page.focus('#search');
    await tabToFile();
    assert.equal(await hints(), 1, 'the hint shows under the first file reached by keyboard');
    assert.equal(await page.evaluate(() => document.querySelector('#items [aria-describedby]').getAttribute('aria-describedby') && document.getElementById('filesKeys').textContent), await page.innerText('#items .keys-say'));
    await page.keyboard.press('Tab');
    assert.match(await focused(page), /^File menu for /);
    await page.keyboard.press('Tab');
    assert.ok(!(await page.evaluate(() => !!document.activeElement.closest('#items'))), 'the next Tab leaves the list');
    // Once for each browser.
    await page.reload();
    await page.waitForFunction(() => typeof S !== 'undefined' && S.loaded);
    await page.focus('#search');
    await tabToFile();
    assert.equal(await hints(), 0);
    await page.context().close();
    // Never for a mouse or a finger.
    const mouse = await open();
    await signIn(mouse);
    await mouse.click('#items [data-s] [data-file-menu] >> nth=0');
    await mouse.keyboard.press('Escape');
    assert.equal(await mouse.locator('#items .keys-say').count(), 0);
    await mouse.context().close();
  },

  // At 300% and 400% zoom, and on a phone on its side, the sheet opens with the first choice in sight.
  async 'small-sheet'() {
    const made = await publish('small-sheet', 'Small sheet');
    const link = (await pin(made)).url;
    for (const [width, height] of [[320, 256], [427, 266], [667, 320], [844, 390], [390, 844]]) {
      const page = await open({ viewport: { width, height } });
      await page.goto(link);
      await page.focus('#answerOpen');
      await page.keyboard.press('Enter');
      await page.waitForTimeout(300);
      const seen = await page.evaluate(() => {
        const panel = document.getElementById('answer').getBoundingClientRect();
        const foot = document.querySelector('.send-row');
        const floor = getComputedStyle(foot).position === 'sticky' ? foot.getBoundingClientRect().top : Math.min(panel.bottom, innerHeight);
        const at = document.activeElement.getBoundingClientRect();
        return { what: document.activeElement.textContent.trim(), over: Math.round(at.bottom - floor), above: Math.round(Math.max(panel.top, 0) - at.top) };
      });
      assert.deepEqual([seen.what, seen.over <= 0, seen.above <= 0], ['Looks good', true, true], `${width}x${height} ${JSON.stringify(seen)}`);
      // Scrolling the sheet to its end leaves the page behind it where it was.
      await page.mouse.move(width - 20, height - 20);
      await page.mouse.wheel(0, 4000);
      await page.waitForTimeout(150);
      assert.deepEqual(await page.evaluate(() => [scrollY, document.body.scrollTop, document.documentElement.scrollHeight <= innerHeight]), [0, 0, true], `${width}x${height}: the page moved`);
      await page.context().close();
    }
  },
};

const wanted = process.argv.slice(2).filter((n) => !n.startsWith('-'));
try {
  try {
    browser = await playwright[engine].launch(engine === 'chromium' ? { channel: 'chrome' } : {});
  } catch {
    browser = await playwright[engine].launch();
  }
  for (const [name, run] of Object.entries(sections)) {
    if (wanted.length && !wanted.includes(name)) continue;
    await run();
    console.log('ok:', name);
  }
} finally {
  await browser?.close();
  await server.stop();
}
