// Browser check of Dropkiln without sight, without a mouse and with big letters. CI runs it. From the repo:
//   node scripts/check-access.mjs              # all of it
//   node scripts/check-access.mjs sign-out     # the sections named
//   BROWSER=webkit node scripts/check-access.mjs
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import AdmZip from 'adm-zip';
import * as playwright from 'playwright-core';
import { startServer } from '../test/helpers/server.js';

const engine = process.env.BROWSER || 'chromium';
const ADMIN = { username: 'owner', password: 'owner-password-1234' };
const fixture = (name) => new URL('../test/fixtures/' + name, import.meta.url);
// One blank page, the least a viewer will draw.
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj 3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 200]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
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
async function signIn(page, hash = '', desk = server) {
  await page.goto(desk.base + '/' + hash);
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

// A dialog that closes gives its Back step back to the browser, which takes a moment. An address opened
// within it would be undone.
async function escape(page) {
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]') && !history.state?.dkOver && !backLeaving);
}

// In the forced colours of Windows, shadows and fills are gone. What is left in the page, run in it:
// the fields and buttons with no edge, and the chosen things that look like the ones beside them.
function unmarked() {
  const style = (el, part) => getComputedStyle(el, part);
  const shown = (el) => { const r = el.getBoundingClientRect(); return r.width > 2 && r.height > 2 && style(el).visibility !== 'hidden' && !el.closest('[hidden], [inert]'); };
  // A radio or a box nobody sees is drawn by what follows it.
  const face = (el) => (el.matches('input') && style(el).opacity === '0' ? el.nextElementSibling || el.closest('label') : el);
  const line = (s, side) => parseFloat(s[`border${side}Width`]) > 0 && s[`border${side}Style`] !== 'none';
  const marked = (el) => {
    const s = style(el);
    if (s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0) return true;
    if (el.matches('input, select, textarea')) return line(s, 'Bottom') || s.appearance !== 'none';
    return ['Top', 'Bottom', 'Left', 'Right'].every((side) => line(s, side)) || s.textDecorationLine.includes('underline');
  };
  const name = (el) => `${el.parentElement?.className || el.parentElement?.id} > ${el.tagName.toLowerCase()}${el.id ? '#' + el.id : ''}${[...el.classList].slice(0, 2).map((c) => '.' + c).join('')} "${(el.getAttribute('aria-label') || el.innerText || el.value || '').trim().slice(0, 24)}"`;
  const found = [];
  const scope = document.querySelector('dialog[open]') || document;
  for (const el of scope.querySelectorAll('button, input:not([type=hidden]):not([type=file]), select, textarea, summary, a.btn, a.main-btn, a.line-btn')) {
    // Rows of a menu, a list of choices or the navigation are read as a list, not one by one.
    if (el.closest('nav, [role=menu], [role=listbox], [role=tree], [role=tablist], .tree')) continue;
    // An option in a boxed group is seen by the box and its place in it.
    const box = el.closest('.seg');
    if (box && marked(box)) continue;
    const at = face(el);
    if (shown(at) && !marked(at)) found.push('no edge: ' + name(at));
  }
  // What tells a chosen thing from the next one: its fill, its edge, its weight or a sign before it.
  const looks = (el) => [el, el.querySelector('svg')].filter(Boolean).map((n) => {
    const s = style(n);
    return [s.backgroundColor, s.backgroundImage, s.color, s.borderTopStyle, s.borderTopWidth, s.borderTopColor, s.borderBottomWidth, s.borderBottomColor, s.outlineStyle, s.textDecorationLine, s.fontWeight, style(n, '::before').content].join();
  }).join() + [...el.querySelectorAll('svg')].map((n) => style(n).display).join();
  for (const el of scope.querySelectorAll('input:checked, [aria-pressed=true], [aria-selected=true], [aria-current=page], [role=tab][aria-selected=true]')) {
    const at = face(el);
    if (!shown(at) || (at === el && el.matches('input') && style(el).appearance !== 'none')) continue;
    const group = el.matches('input') ? [...scope.querySelectorAll(`input[name="${el.name}"]`)]
      : el.hasAttribute('aria-selected') ? [...(el.closest('[role=listbox], [role=tablist]') || el.parentElement).querySelectorAll('[role=option], [role=tab]')]
        : el.hasAttribute('aria-current') ? [...el.closest('nav').querySelectorAll('a')] : [...el.parentElement.children];
    // With the theme's colours let through, the fill has to be the system's own or it may not be seen.
    if (style(at).forcedColorAdjust === 'none') {
      const probe = document.body.appendChild(document.createElement('i'));
      probe.style.cssText = 'forced-color-adjust:none;background:Highlight';
      const highlight = style(probe).backgroundColor;
      probe.remove();
      if (style(at).backgroundColor !== highlight) found.push('chosen without the highlight: ' + name(at));
    }
    let same;
    if (el.hasAttribute('aria-pressed') && !group.some((n) => n !== el && n.hasAttribute('aria-pressed'))) {
      // A switch on its own is compared with itself, switched off.
      const on = looks(at);
      el.setAttribute('aria-pressed', 'false');
      same = looks(at) === on;
      el.setAttribute('aria-pressed', 'true');
    } else {
      const other = group.map(face).find((n) => n !== at && shown(n) && !n.matches(':checked, [aria-pressed=true], [aria-selected=true], [aria-current=page]'));
      same = !!other && looks(at) === looks(other);
    }
    if (same) found.push('chosen looks the same: ' + name(at));
  }
  return found;
}

// A dashboard that another service signs people in to, and that service: one button that posts a
// one-time ticket for whoever `person` names.
async function hostedDesk() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const desk = { person: 'owner-1' };
  let tickets = 0;
  const account = http.createServer((req, res) => {
    const iat = Math.floor(Date.now() / 1000);
    const payload = Buffer.from(JSON.stringify({ aud: desk.app.base, sub: desk.person, iat, exp: iat + 60, jti: 'ticket-number-' + ++tickets })).toString('base64url');
    const ticket = `${payload}.${sign(null, Buffer.from(payload), privateKey).toString('base64url')}`;
    res.writeHead(200, { 'Content-Type': 'text/html' }).end(`<form method="post" action="${desk.app.base}/api/auth/ticket"><input type="hidden" name="ticket" value="${ticket}"><button>Open</button></form>`);
  });
  await new Promise((done) => account.listen(0, '127.0.0.1', done));
  desk.url = `http://127.0.0.1:${account.address().port}/`;
  desk.app = await startServer({ HOSTED: '1', LOGIN_TICKET_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'pem' }), LOGIN_TICKET_URL: desk.url });
  // A ticket dated in the second the server started is refused.
  await new Promise((done) => setTimeout(done, 2100));
  desk.stop = async () => { account.close(); await desk.app.stop(); };
  return desk;
}
// From wherever the page is, to the account page and back with a ticket.
async function throughAccount(page) {
  await page.click('#lockLink');
  await page.click('button');
  await page.waitForSelector('body[data-state=app]');
  await page.waitForFunction(() => typeof S !== 'undefined' && S.loaded && DRAFTS.known);
}
const endSession = async (page) => {
  await page.context().clearCookies();
  await page.evaluate(() => loadData());
  await page.waitForSelector('body[data-state=lock]');
};
const keptHere = (page) => page.evaluate(() => Object.keys(sessionStorage).filter((k) => k.startsWith('dk-draft:')).map((k) => sessionStorage.getItem(k)).join('\n'));

const sections = {
  async 'new-version'() {
    const made = await publish('quick-version', 'First');
    const page = await open();
    const held = Promise.withResolvers();
    try {
      await page.route('**/api/artifacts/quick-version/versions', async (route) => {
        const response = await route.fetch();
        await held.promise;
        await route.fulfill({ response });
      }, { times: 1 });
      await signIn(page, '#a/quick-version');
      // The owner presses New version before the page receives the current revision.
      const button = page.locator('#vFile [data-act="replace"]').first();
      await button.click();
      assert.equal(await button.getAttribute('aria-busy'), 'true', 'a press on a slow line shows nothing');
      assert.match(await button.innerText(), /Opening/);
      await button.click({ force: true });
      held.resolve();
      await page.waitForSelector('#dAsk[open]');
      assert.equal(await page.locator('#vFile [aria-busy="true"]').count(), 0, 'New version still says that it is opening');
      await page.waitForFunction(() => FILE.versions?.revision);
      await page.setInputFiles('#dAsk .nv-drop input', { name: 'new.html', mimeType: 'text/html', buffer: Buffer.from('<p>Second</p>') });
      const sent = page.waitForResponse((r) => r.request().method() === 'PUT' && r.url().endsWith('/api/artifacts/quick-version'));
      await page.click('#dAskOk');
      const response = await sent;
      assert.equal(response.request().postDataJSON().expectedRevision, made.revision);
      assert.ok(response.ok(), await response.text());
      await page.waitForSelector('#dAsk[open]', { state: 'hidden' });
    } finally {
      held.resolve();
      await page.context().close();
    }
  },

  // From the email: the only answer's file opens, and the good news is still there to see.
  async yes() {
    const made = await publish('first-yes', 'First yes', { visibility: 'private' });
    await answer((await pin(made)).url, { decision: 'looks-good', name: 'Robin Client' });
    const page = await open();
    await signIn(page, '#answers');
    await page.waitForSelector('#vFile #notesHead');
    await page.waitForTimeout(500);
    const news = await page.evaluate(() => {
      const el = document.querySelector('#vFile .yes-news');
      const box = el?.getBoundingClientRect();
      return { text: el?.textContent, seen: !!box && box.top >= 0 && box.bottom <= innerHeight, focused: document.activeElement?.id };
    });
    assert.match(news.text, /Robin Client/, 'the good news left before it was seen');
    assert.deepEqual([news.seen, news.focused], [true, 'yesHead']);
    // The card says a yes, not a count.
    await page.click('#vFile [data-part=crumbs] a');
    assert.equal(await page.locator('.card[data-s=first-yes] .notes.yes').count(), 1);
    await page.context().close();
    await api('POST', `/api/artifacts/${made.slug}/trash`, {});
  },
  // A website from the New file dialog: its password never stands in an address, and what is chosen
  // for a newer one of the same name is really set.
  async website() {
    const site = (words) => {
      const zip = new AdmZip();
      zip.addFile('index.html', Buffer.from(`<!doctype html><title>Paper boats</title><p>${words}`));
      return { name: 'paper-boats.zip', mimeType: 'application/zip', buffer: zip.toBuffer() };
    };
    const page = await open();
    await signIn(page);
    const seen = [];
    page.on('request', (r) => { if (/^(POST|PUT|PATCH)$/.test(r.method()) && r.url().includes('/api/artifacts')) seen.push([r.method(), r.url(), r.headers()['x-artifact-password']]); });
    const send = async (words, vis) => {
      await page.evaluate(() => openNew({}));
      await page.setInputFiles('#fileIn', site(words));
      // Only a choice that was made counts, so from the other one to this.
      for (const v of ['public', vis]) await page.check(`#newForm input[name=vis][value=${v}]`, { force: true });
    };
    const done = async () => {
      await page.waitForSelector('#dDone [data-tcopy]');
      await page.evaluate(() => document.getElementById('dDone').close());
      await page.waitForFunction(() => !document.querySelector('dialog[open]') && !history.state?.dkOver && !backLeaving);
    };
    await send('First', 'password');
    await page.fill('#password', 'boat & päper');
    await page.click('#publish');
    await done();
    assert.deepEqual(seen.map(([method, , password]) => [method, password]), [['POST', encodeURIComponent('boat & päper')]]);
    assert.ok(!seen[0][1].includes('boat%20') && !seen[0][1].includes('boat+'), 'the password stands in the address');
    const { slug } = (await api('GET', '/api/artifacts')).find((a) => a.type === 'zip');
    const opens = async () => (await fetch(`${server.base}/a/${slug}/`, { redirect: 'manual' })).status;
    assert.equal((await api('GET', '/api/artifacts')).find((a) => a.slug === slug).visibility, 'password');

    // Public first, then a newer one that is to be private: at no moment do the new files stand open.
    await api('PATCH', `/api/artifacts/${slug}`, { visibility: 'public' });
    assert.equal(await opens(), 200);
    await page.evaluate(() => loadData(true));
    seen.length = 0;
    await send('Second', 'private');
    await page.fill('#title', 'Paper boats, May');
    await page.click('#publish');
    await page.click('#dAsk [data-way=first]');
    await done();
    assert.deepEqual(seen.map(([method]) => method), ['PATCH', 'PUT', 'PATCH']);
    const now = (await api('GET', '/api/artifacts')).find((a) => a.slug === slug);
    assert.deepEqual([now.visibility, now.title], ['private', 'Paper boats, May']);
    assert.notEqual(await opens(), 200);
    await page.context().close();
    await api('POST', `/api/artifacts/${slug}/trash`, {});
  },

  // What somebody typed survives a session that ended by itself, for that person only.
  async drafts() {
    // On a password server the page stays, so what was published or discarded must not come back.
    const here = await open();
    await signIn(here);
    const again = async () => {
      await endSession(here);
      await here.fill('#lockUser', ADMIN.username);
      await here.fill('#lockPass', ADMIN.password);
      await here.click('#lockSubmit');
      await here.waitForFunction(() => document.body.dataset.state === 'app' && S.loaded && DRAFTS.known);
    };
    await here.evaluate(() => openNew({ text: '# Published once' }));
    await here.click('#publish');
    await here.waitForSelector('#dDone [data-tcopy]');
    await here.evaluate(() => document.getElementById('dDone').close());
    await again();
    assert.equal(await keptHere(here), '', 'a published draft came back');
    await here.evaluate(() => openNew({ text: '# Let go' }));
    await here.evaluate(() => document.getElementById('dNew').close());
    await again();
    await here.click('#draftBar [data-draft-discard]');
    await here.click('#dAskOk');
    await again();
    assert.equal(await keptHere(here), '', 'a discarded draft came back');
    await here.context().close();

    const desk = await hostedDesk();
    try {
      const page = await open();
      await page.goto(desk.app.base);
      await throughAccount(page);
      const secret = 'Draft words that must not be lost';
      const paste = async (words) => {
        await page.evaluate(() => openNew({}));
        await page.click('#newForm input[name=src][value=paste]');
        await page.fill('#content', words);
      };
      await paste('# ' + secret);
      await page.context().clearCookies();
      await page.click('#publish');
      await page.waitForSelector('body[data-state=lock] #lockDraft:visible');
      assert.ok(!(await page.locator('#lock').innerText()).includes(secret), 'the locked page shows the draft');
      await throughAccount(page);
      // Offered, and never put back by itself.
      await page.waitForSelector('#draftBar [data-draft-resume]');
      assert.equal(await page.inputValue('#content'), '');
      await page.click('#draftBar [data-draft-resume]');
      assert.equal(await page.inputValue('#content'), '# ' + secret);
      await page.click('#publish');
      await page.waitForSelector('#dDone [data-tcopy]');
      assert.equal(await keptHere(page), '', 'the draft outlived its publishing');
      assert.equal(await page.locator('#draftBar [data-draft]').count(), 0);
      await page.evaluate(() => document.getElementById('dDone').close());

      // The same for a new version.
      const slug = await page.evaluate(() => S.items[0].slug);
      await page.evaluate((s) => { newVersion(bySlug(s)); }, slug);
      await page.click('#dAsk .paste summary');
      await page.fill('#dAsk .paste textarea', '# A second version');
      await endSession(page);
      await throughAccount(page);
      await page.click('#draftBar [data-draft-resume]');
      await page.waitForFunction(() => document.querySelector('#dAsk[open] .paste textarea')?.value === '# A second version');
      await page.click('#dAskOk');
      await page.waitForFunction(() => !document.getElementById('dAsk').open);
      assert.equal(await keptHere(page), '');

      // Too large to keep: said at once, with a way to copy it.
      await page.evaluate(() => openNew({}));
      await page.click('#newForm input[name=src][value=paste]');
      await page.evaluate(() => { const box = document.getElementById('content'); box.value = 'x'.repeat(12e6); box.dispatchEvent(new Event('input', { bubbles: true })); });
      assert.ok(await page.isVisible('#contentCopy'), 'a text that was not kept is not said');
      assert.equal(await keptHere(page), '');
      await page.evaluate(() => { document.getElementById('content').value = ''; keepNew(); document.getElementById('dNew').close(); });

      // Another account in this tab is shown nothing, and it goes.
      await paste('# ' + secret);
      await endSession(page);
      desk.person = 'owner-2';
      await throughAccount(page);
      assert.equal(await keptHere(page), '');
      assert.equal(await page.locator('#draftBar [data-draft]').count(), 0);
      await page.evaluate(() => openNew({}));
      assert.equal(await page.inputValue('#content'), '');

      // Signing out leaves nothing.
      await page.click('#newForm input[name=src][value=paste]');
      await page.fill('#content', secret);
      assert.ok((await keptHere(page)).includes(secret));
      await page.evaluate(() => { document.getElementById('dNew').close(); signOutHere(); });
      await page.waitForSelector('body[data-state=lock]');
      await page.waitForLoadState();
      assert.equal(await keptHere(page), '');
      assert.ok(await page.locator('#lockDraft').isHidden());
      await page.context().close();
    } finally {
      await desk.stop();
    }
  },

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

  // A reply that was lost must not turn a saved answer into "not sent" when the link ends.
  async 'lost-reply'() {
    for (const [slug, lost] of [['unheard', true], ['never-left', false]]) {
      const made = await publish(slug, slug, { visibility: 'private' });
      const link = await pin(made);
      const page = await open({ viewport: PHONE });
      await page.goto(link.url);
      await page.click('#answerOpen');
      await page.click('.choice[data-decision="needs-changes"]');
      await page.fill('#answerNote', 'The second price is wrong');
      if (lost) {
        // The server stores it, and the reply never arrives.
        await page.route('**/feedback', async (route) => { await route.fetch(); await route.abort(); });
        await page.click('#answerSend');
        await page.waitForSelector('#answerCopy:not([hidden])');
      }
      await api('DELETE', `/api/artifacts/${slug}/pins/${link.id}`);
      await page.evaluate(() => dispatchEvent(new Event('focus')));
      await page.waitForSelector('body.ended');
      const says = await page.innerText('#kept');
      assert.match(says, lost ? /may have arrived/ : /was not sent/);
      if (lost) assert.doesNotMatch(says, /was not sent/);
      // And after a reload, on the card the server sends.
      await page.reload();
      await page.waitForSelector('main[data-state=missing]');
      assert.equal(await page.locator('#maybe').isVisible(), lost);
      if (lost) assert.match(await page.inputValue('#maybeText'), /The second price is wrong/);
      await page.context().close();
    }
  },

  // The New file form says what a file needs, and offers only a place that holds something.
  async 'no-room'() {
    const small = await startServer({ ARTIFACTS_ADMIN_USERNAME: ADMIN.username, ARTIFACTS_ADMIN_PASSWORD: ADMIN.password, STORAGE_LIMIT_MB: '1' });
    try {
      const page = await open({ viewport: PHONE });
      await page.goto(small.base);
      await page.fill('#lockUser', ADMIN.username);
      await page.fill('#lockPass', ADMIN.password);
      await page.click('#lockSubmit');
      await page.waitForFunction(() => document.body.dataset.state === 'app' && S.loaded);
      const send = async (name, bytes) => {
        await page.evaluate(() => openNew({}));
        await page.setInputFiles('#fileIn', { name, mimeType: 'text/html', buffer: Buffer.from('<p>' + 'a'.repeat(bytes) + '</p>') });
        await page.click('#publish');
      };
      await send('first.html', 300_000);
      await page.waitForSelector('#dDone [data-tcopy]');
      await page.evaluate(() => document.getElementById('dDone').close());
      await send('second.html', 400_000);
      await page.waitForSelector('#dNew[open] #roomWay:visible');
      const says = await page.innerText('#fileErr');
      assert.match(says, /needs .+ You have .+ free/);
      assert.doesNotMatch(says, /Trash|versions/);
      await page.context().close();
    } finally {
      await small.stop();
    }
  },

  // A page that shows nothing is named once it is published; a page that might show something is not.
  async 'blank-page'() {
    const page = await open();
    await signIn(page);
    await page.evaluate(() => openNew({ text: '<!doctype html><title>White page</title><div id="root"></div>' }));
    await page.click('#publish');
    await page.waitForSelector('#dDone [data-tcopy]');
    assert.match(await page.innerText('#tickets'), /looks empty/);
    const doubts = ['<div id="root"></div><script src="app.js"></script>', '<img src="a.png">', '<body bgcolor="red"></body>', '<div style="height:9px;background:red"></div>',
      '<style>body{background:url(a.png)}</style>', '<hr>', '<ul><li></li></ul>', '<form></form>', '<meta http-equiv="refresh" content="0;url=/">', '<p>Hi</p>'];
    assert.deepEqual(await page.evaluate((all) => all.filter(looksBlank), doubts), []);
    await page.context().close();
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

  // With little height, the good news must leave the page usable and close with one press.
  async cheer() {
    const made = await publish('said-yes', 'Said yes', { visibility: 'private' });
    await answer((await pin(made)).url, { decision: 'looks-good', name: 'Robin Client' });
    const page = await open({ viewport: { width: 320, height: 256 } });
    await signIn(page);
    await page.waitForSelector('.cheer');
    const covered = await page.evaluate(() => {
      const card = document.querySelector('#items [data-s]');
      card.scrollIntoView({ block: 'center' });
      const r = card.getBoundingClientRect();
      return !!document.elementFromPoint(r.left + r.width / 2, innerHeight / 2)?.closest('.cheer');
    });
    assert.ok(!covered, 'the news lies over the file');
    await page.click('.cheer [aria-label=Dismiss]');
    assert.equal(await page.locator('.cheer').count(), 0);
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
        // Safari is helped a frame after the focus.
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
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

  async 'forced-colours'() {
    const made = await publish('seen-colours', 'Seen colours', { visibility: 'private' });
    await publish('binned', 'Binned');
    await api('POST', '/api/artifacts/binned/trash', {});
    await publish('asks-password', 'Asks password', { visibility: 'password', password: 'menu-password-1' });
    const link = (await pin(made, { name: 'For the client' })).url;
    await answer(link, { decision: 'needs-changes', note: 'Bigger prices' });
    await api('POST', '/api/artifacts', { slug: 'seen-diagram', type: 'bpmn', content: await readFile(fixture('bpmn/order-pools.bpmn'), 'utf8'), visibility: 'public' });
    await api('POST', '/api/artifacts/app?slug=seen-app&visibility=public', await readFile(fixture('app/sample.apk')), { 'Content-Type': 'application/octet-stream' });
    await api('POST', '/api/artifacts', { slug: 'seen-pdf', type: 'pdf', content: PDF.toString('base64'), visibility: 'public' });
    const bad = new Set();
    for (const [size, scheme] of [[DESK, 'dark'], [PHONE, 'light']]) {
      const page = await open({ viewport: size, forcedColors: 'active', colorScheme: scheme, hasTouch: size === PHONE });
      const look = async (where) => {
        await page.waitForTimeout(250);
        for (const what of await page.evaluate(unmarked)) bad.add(`${where}: ${what}`);
        if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/forced-${where.replace(/\W+/g, '-')}-${size.width}.png` });
      };
      await page.goto(server.base + '/');
      await page.waitForSelector('#lockUser');
      await look('sign in');
      await signIn(page);
      await page.waitForSelector('#items [data-s]');
      await look('library');
      await page.evaluate(() => { S.view = 'list'; renderAll(); });
      await look('library as a list');
      await page.evaluate(() => { S.view = 'grid'; renderAll(); toggleSelect(S.shown[0]); });
      await look('a file selected');
      await page.evaluate(() => clearSelection());
      await page.locator('[data-new]').filter({ visible: true }).first().click();
      await look('new file');
      await page.locator('#dNew input[name=src][value=paste]').check({ force: true });
      await look('new file, pasted');
      await escape(page);
      await page.locator('[data-commands]').filter({ visible: true }).first().click();
      await page.waitForSelector('#dCommands [role=option]');
      await look('search or run');
      await escape(page);
      for (const [hash, ready] of [['#a/seen-colours', '#pinsHead'], ['#settings', '#setNav a'], ['#settings/you', '#pwForm'], ['#settings/sharing', '#frameState'], ['#settings/brand', '#brandSave'], ['#settings/files', '#exportBtn'], ['#connect', '#vConnect .con'], ['#trash', '#trashList .trash-row'], ['#a/asks-password', '#accessHead']]) {
        await page.goto(`${server.base}/${hash}`);
        await page.waitForSelector(ready, { state: 'attached' });
        await page.waitForTimeout(500);
        await look(hash);
      }
      await page.evaluate(() => toast('Saved.'));
      await look('a message');
      await page.goto(server.base + '/connect');
      await page.waitForSelector('#code', { state: 'attached' });
      await look('the page for a terminal code');
      await page.goto(link);
      await page.waitForSelector('#answerOpen');
      await look('client page');
      await page.click('#answerOpen');
      await page.click('.choice[data-decision="looks-good"]');
      await look('answer sheet');
      await page.click('#answerSend');
      await page.waitForSelector('#answerSent:not([hidden])');
      await look('answer sent');
      await page.click('#answerDone');
      await page.click('#more');
      await look('client menu');
      // Signed out, as a visitor comes.
      await page.context().close();
      const visitor = await open({ viewport: size, forcedColors: 'active', colorScheme: scheme, hasTouch: size === PHONE, userAgent: 'Mozilla/5.0 (Linux; Android 14)' });
      for (const [slug, where] of [['asks-password', 'password page'], ['seen-diagram', 'diagram'], ['seen-pdf', 'PDF'], ['seen-app', 'app install page'], ['nothing-here', 'link that does not work']]) {
        await visitor.goto(`${server.base}/a/${slug}`);
        await visitor.waitForLoadState('load');
        await visitor.waitForTimeout(600);
        for (const what of await visitor.evaluate(unmarked)) bad.add(`${where}: ${what}`);
        if (process.env.SHOTS) await visitor.screenshot({ path: `${process.env.SHOTS}/forced-${where.replace(/\W+/g, '-')}-${size.width}.png` });
      }
      await visitor.context().close();
    }
    assert.deepEqual([...bad], []);
  },

  async 'connect-sign-in'() {
    const desk = await startServer({ MCP_OAUTH: '1', ARTIFACTS_ADMIN_USERNAME: ADMIN.username, ARTIFACTS_ADMIN_PASSWORD: ADMIN.password });
    const page = await open({ viewport: { width: 1440, height: 900 } });
    const shot = async (name) => {
      if (!process.env.SHOTS) return;
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: `${process.env.SHOTS}/connect-${name}.png`, fullPage: true });
    };
    const choose = (tool) => page.locator(`input[name=conTool][value=${tool}]`).press('Space');
    const onlyWay = async (ids) => {
      assert.deepEqual(await page.locator('#conSteps > li:visible').evaluateAll((nodes) => nodes.map((n) => n.id)), ['stepTool', ...ids]);
    };
    try {
      await signIn(page, '#connect', desk);
      await page.waitForFunction(() => S.cfg?.agentSignIn && typeof CON !== 'undefined' && CON.keys);
      await onlyWay(['stepRun']);
      await shot('claude-command-1440');
      await page.locator('#conSignInFromRun').press('Enter');
      await onlyWay(['stepSignIn']);
      assert.equal(await focused(page), 'Sign in from Claude Code');
      assert.equal(await page.locator('#conSignIn button:visible').count(), 1);
      assert.match(await page.locator('#conSignIn pre').innerText(), / && claude mcp login dropkiln$/);
      await shot('claude-sign-in-1440');
      await page.setViewportSize(PHONE);
      await shot('claude-sign-in-390');

      // The owner allows the client, then the client trades its code for access.
      const client_id = 'https://claude.ai/oauth/claude-code-client-metadata';
      const redirect_uri = 'http://localhost:53211/callback';
      const resource = desk.base + '/mcp';
      const code_verifier = randomBytes(32).toString('base64url');
      const code_challenge = createHash('sha256').update(code_verifier).digest('base64url');
      const query = new URLSearchParams({ client_id, redirect_uri, resource, code_challenge, code_challenge_method: 'S256', response_type: 'code', scope: 'publish', state: 'browser-check' });
      const review = await page.request.get(desk.base + '/oauth/authorize?' + query, {
        headers: { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' },
      });
      assert.equal(review.status(), 200);
      const handle = /name="oauth-review" content="([^"]+)"/.exec(await review.text())?.[1];
      assert.ok(handle, 'a signed-in owner sees the approval');
      const allowed = await page.request.post(desk.base + '/api/auth/oauth/decide', {
        data: { handle, decision: 'allow' },
        headers: { Origin: desk.base, 'X-Artifacts-Csrf': await page.evaluate(() => CSRF) },
      });
      assert.equal(allowed.status(), 200);
      const code = new URL((await allowed.json()).to).searchParams.get('code');
      const exchanged = await page.request.post(desk.base + '/oauth/token', {
        form: { grant_type: 'authorization_code', client_id, redirect_uri, resource, code, code_verifier },
      });
      assert.equal(exchanged.status(), 200);
      const { access_token } = await exchanged.json();
      await page.getByText('Claude Code is connected', { exact: true }).waitFor();
      assert.match(await page.locator('.klist .kname').innerText(), /^Claude Code\b/);
      await shot('claude-connected-390');

      const published = await page.request.post(resource, {
        headers: { Authorization: `Bearer ${access_token}`, Accept: 'application/json, text/event-stream' },
        data: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'publish_artifact', arguments: { content: '<h1>Hello</h1>', type: 'html' } } },
      });
      assert.equal(published.status(), 200);
      await page.locator('#conWait').getByRole('button', { name: 'Open', exact: true }).waitFor();

      await choose('codex');
      await onlyWay(['stepRun']);
      await page.locator('#conSignInFromRun').press('Enter');
      // Codex opens the sign-in by itself after `add`. A `login` here would ask twice.
      assert.match(await page.locator('#conSignIn pre').innerText(), /^codex mcp add dropkiln --url \S+\/mcp$/);
      await page.locator('#signInWays [data-con-way=key]').press('Enter');
      await onlyWay(['stepKey', 'stepUse']);
      assert.equal(await focused(page), 'Make a key');
      await page.locator('#conSignInFromKey').press('Enter');
      assert.equal(await focused(page), 'Sign in from Codex');

      await choose('t3');
      await onlyWay(['stepSignIn']);
      assert.match(await page.locator('#conSignIn').innerText(), /OAuth client ID\s+t3-code/);
      // At 400% zoom a 1280px viewport reflows to 320 CSS pixels.
      await page.setViewportSize({ width: 320, height: 800 });
      await page.emulateMedia({ colorScheme: 'dark' });
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await shot('t3-dark-320');
      await page.setViewportSize(PHONE);
      await shot('t3-dark-390');
      await page.emulateMedia({ forcedColors: 'active' });
      assert.deepEqual((await page.evaluate(unmarked)).filter((item) => item.includes('con-') || item.includes('signIn')), []);
      await shot('t3-forced-390');

      await choose('hermes');
      await onlyWay(['stepSignIn']);
      assert.match(await page.locator('#conSignIn pre').innerText(), /^hermes mcp add dropkiln .*\/mcp --auth oauth$/);
      assert.equal(await page.locator('#signInWays').isVisible(), false);
      await page.emulateMedia({ colorScheme: 'light', forcedColors: 'none' });
      await page.setViewportSize({ width: 1440, height: 900 });
      await shot('hermes-sign-in-1440');
    } finally {
      await page.context().close();
      await desk.stop();
    }

    const off = await open();
    try {
      await signIn(off, '#connect');
      await off.waitForFunction(() => S.cfg?.agentSignIn === false);
      assert.equal(await off.locator('#conHermes').isVisible(), false);
      assert.equal(await off.locator('#conSignInFromRun').isVisible(), false);
      await off.locator('#conByHand').press('Enter');
      assert.equal(await focused(off), 'Make a key');
      assert.equal(await off.locator('#conSignInFromKey').isVisible(), false);
      await off.locator('input[name=conTool][value=t3]').press('Space');
      assert.equal(await off.locator('#stepKey').isVisible(), true);
      assert.equal(await off.locator('#stepSignIn').isVisible(), false);
    } finally {
      await off.context().close();
    }
  },

  // A picture is only its name to somebody who cannot see it, so its owner is offered the words.
  async 'picture-words'() {
    const picture = { name: 'IMG_2041.png', mimeType: 'image/png', buffer: PNG };
    const page = await open({ viewport: PHONE, hasTouch: true });
    await signIn(page);
    // The way a drop or the upload button publishes: chosen, and gone.
    const send = async (files) => {
      await page.setInputFiles('#quickIn', files);
      await page.waitForSelector('#dDone[open] [data-tcopy]');
      await page.waitForTimeout(400);
    };
    await send([picture]);
    // Offered, not asked for: the focus is elsewhere.
    assert.notEqual(await page.evaluate(() => document.activeElement.id), 'wordsNow');
    await page.fill('#wordsNow', 'A violet dashboard with four cards');
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => S.items.some((a) => a.alt === 'A violet dashboard with four cards'));
    assert.equal(await page.locator('#wordsNow').count(), 0);
    await page.evaluate(() => document.getElementById('dDone').close());
    // Left empty, it stays below the links, so nothing moves under a finger, and goes with the sheet.
    await send([{ ...picture, name: 'second.png', buffer: Buffer.concat([PNG, Buffer.from(' ')]) }]);
    const top = async () => (await page.locator('#dDone [data-tcopy]').boundingBox()).y;
    const before = await top();
    assert.ok((await page.locator('#wordsNow').boundingBox()).y > before);
    await page.click('#dDone [data-tcopy]');
    assert.equal(await top(), before);
    await page.evaluate(() => document.getElementById('dDone').close());
    await page.waitForFunction(() => !document.getElementById('wordsNow'));
    // Several at once are told where, in one line.
    await send([{ ...picture, name: 'third.png' }, { ...picture, name: 'fourth.png' }]);
    assert.equal(await page.locator('#wordsNow').count(), 0);
    assert.match(await page.innerText('#tickets'), /under Details/);
    await page.context().close();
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
