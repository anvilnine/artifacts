// A throwaway server with made-up files in it, for working on the design.
//
//   node scripts/preview.mjs                      # about 40 files, stays up until Ctrl+C
//   node scripts/preview.mjs --state empty|one|many
//   node scripts/preview.mjs --shots <folder>     # screenshot every view, dialog and visitor page
//   node scripts/preview.mjs --shots <folder> --only <text> # match names, ignoring case. Repeat or use commas.
//   node scripts/preview.mjs --shots <folder> --all-widths   # also at 820x1180 and 1920x1080
//
// Data goes under .tmp/ and is deleted on exit. --shots needs Chrome, or the Chromium that
// `npx playwright-core install chromium` downloads.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';

import AdmZip from 'adm-zip';

import { fixture, makeIpa } from '../test/helpers/app-builds.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
export const USER = 'preview';
export const PASSWORD = 'preview-password';
const KEY = 'preview-key-0123456789';
const STATES = ['empty', 'one', 'many'];
const VIEWPORTS = [
  { name: '390x844', width: 390, height: 844, phone: true },
  { name: '1440x900', width: 1440, height: 900, phone: false },
];
const MORE_VIEWPORTS = [
  { name: '820x1180', width: 820, height: 1180, phone: true },
  { name: '1920x1080', width: 1920, height: 1080, phone: false },
];
const THEMES = ['light', 'dark'];

// ---------------------------------------------------------------------------
// Server
// ---------------------------------------------------------------------------

export const freePort = () => new Promise((resolve, reject) => {
  const probe = net.createServer();
  probe.on('error', reject);
  probe.listen(0, () => {
    const { port } = probe.address();
    probe.close(() => resolve(port));
  });
});

// `watch` restarts the server when a page or stylesheet changes, so a reload shows the edit.
export async function startServer({ dataDir, port, admin = true, watch = false, onStart }) {
  const base = `http://localhost:${port}`;
  const flags = watch ? ['--watch-path=public', '--watch-path=shells', '--watch-preserve-output'] : [];
  const child = spawn(process.execPath, [...flags, 'server.js'], {
    cwd: ROOT,
    // Only what is listed here, so a CONTENT_URL or a storage backend in the shell cannot leak in.
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      BASE_URL: base,
      DATA_DIR: dataDir,
      STORAGE_BACKEND: 'local',
      ARTIFACTS_API_KEY: KEY,
      ...(admin ? { ARTIFACTS_ADMIN_USERNAME: USER, ARTIFACTS_ADMIN_PASSWORD: PASSWORD } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (d) => { output += d; });
  child.stderr.on('data', (d) => { output += d; });
  const stop = () => new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    child.once('exit', resolve);
    child.kill();
  });
  const server = { base, child, stop };
  onStart?.(server);
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) throw new Error(`server exited early:\n${output}`);
    try {
      if ((await fetch(`${base}/healthz`)).ok) break;
    } catch {}
    if (Date.now() > deadline) {
      await stop();
      throw new Error(`server did not start:\n${output}`);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return server;
}

// ---------------------------------------------------------------------------
// Made-up content
// ---------------------------------------------------------------------------

const page = (title, lead, points) => `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>body{font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px}h1{line-height:1.15}li{margin:6px 0}</style></head>
<body><h1>${title}</h1><p>${lead}</p><ul>${points.map((p) => `<li>${p}</li>`).join('')}</ul></body></html>`;

const markdown = (title) => `# ${title}

A short note with the usual pieces, so every style has something to show.

## Next steps

- Walk the route once before Friday
- Ask who has the **spare keys**
- Write down what *changed*

| Item | Owner | State |
| --- | --- | --- |
| Signs | Robin | done |
| Chairs | Sam | open |

> Keep it small. Ship it, then look again.

\`\`\`js
const ready = tasks.every((task) => task.done);
\`\`\`
`;

const component = (title, typed) => `import { useState } from 'react';

export default function App() {
  const [count, setCount] = useState(0);
  const step${typed ? ': number' : ''} = 1;
  return (
    <main className="mx-auto max-w-md p-8 text-center">
      <h1 className="text-2xl font-bold">${title}</h1>
      <p className="my-4">Pressed {count} times.</p>
      <button className="rounded-lg bg-indigo-700 px-4 py-2 text-white" onClick={() => setCount(count + step)}>Press</button>
    </main>
  );
}
`;

function pdf(title) {
  const stream = `BT /F1 28 Tf 60 760 Td (${title}) Tj 0 -40 Td /F1 14 Tf (A one page sample document.) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1').toString('base64');
}

function siteZip(title) {
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="style.css"><h1>${title}</h1><p>A small site with its own stylesheet and a second page.</p><p><a href="about.html">About</a></p>`));
  zip.addFile('about.html', Buffer.from('<!doctype html><h1>About</h1>'));
  zip.addFile('style.css', Buffer.from('body{font:16px/1.6 system-ui,sans-serif;max-width:640px;margin:48px auto;padding:0 20px}'));
  return zip.toBuffer();
}

// The smallest bytes the server accepts as each kind of desktop package.
function desktopBuild(type) {
  if (type === 'dmg') {
    const b = Buffer.alloc(1024);
    b.write('koly', 512);
    b.writeUInt32BE(512, 520);
    return b;
  }
  if (type === 'pkg') {
    const b = Buffer.alloc(64);
    b.write('xar!');
    b.writeUInt16BE(28, 4);
    b.writeUInt16BE(1, 6);
    b.writeBigUInt64BE(16n, 8);
    return b;
  }
  if (type === 'deb') {
    const b = Buffer.alloc(80, ' ');
    b.write('!<arch>\n');
    b.write('debian-binary', 8);
    b.write('`\n2.0\n', 66);
    return b;
  }
  const zip = new AdmZip();
  for (const name of ['AppxManifest.xml', 'AppxBlockMap.xml', '[Content_Types].xml']) zip.addFile(name, Buffer.from('<x/>'));
  return zip.toBuffer();
}

// A 1200x750 PNG that looks enough like a page: a coloured band and a few bars.
function picture(hue) {
  const [w, h] = [1200, 750];
  const colours = [[46, 22, 223], [255, 106, 26], [31, 122, 77], [180, 35, 24]];
  const accent = colours[hue % colours.length];
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const bar = y > 260 && x > 90 && y % 70 < 24 && x < 90 + 560 + ((y / 70) | 0) * 97 % 420;
      const colour = y < 180 ? accent : bar ? [199, 196, 221] : [250, 249, 250];
      raw.set(colour, y * (w * 3 + 1) + 1 + x * 3);
    }
  }
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(zlib.crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

const later = (days) => new Date(Date.now() + days * 864e5).toISOString();

// [slug, type, title, options]. `picture` uploads a preview image; `patch` is applied afterwards.
const FILES = [
  ['launch-checklist', 'html', 'Launch checklist', { project: 'Studio/Website', tags: ['launch', 'team'], picture: 0, frame: true }],
  ['landing-draft', 'html', 'Landing page draft', { project: 'Studio/Website', tags: ['draft'], visibility: 'private' }],
  ['style-notes', 'md', 'Style notes for the new site', { project: 'Studio/Website', tags: ['design'] }],
  ['colour-picker', 'jsx', 'Colour picker', { project: 'Studio/Website', tags: ['prototype'] }],
  ['old-homepage', 'zip', 'Old homepage', { project: 'Studio/Website', patch: { disabled: true } }],
  ['logo-sheet', 'html', 'Logo sheet', { project: 'Studio/Brand', picture: 1 }],
  ['voice-guide', 'md', 'How we write', { project: 'Studio/Brand', tags: ['team'], frame: true }],
  ['brand-book', 'pdf', 'Brand book', { project: 'Studio/Brand', visibility: 'password' }],
  ['studio-handbook', 'md', 'Studio handbook', { project: 'Studio', tags: ['team'], picture: 2 }],
  ['studio-rota', 'html', 'Weekend rota', { project: 'Studio', expiresAt: 3 }],
  ['intake-flow', 'bpmn', 'New client intake', { project: 'Studio', tags: ['process'] }],
  ['quarter-report', 'pdf', 'Quarterly report', { project: 'Northwind/Reports', tags: ['report'], picture: 3 }],
  ['visitor-numbers', 'html', 'Visitor numbers, spring', { project: 'Northwind/Reports', tags: ['report'], picture: 0 }],
  ['survey-results', 'md', 'Survey results', { project: 'Northwind/Reports', tags: ['report', 'draft'], visibility: 'private' }],
  ['stock-dashboard', 'tsx', 'Stock dashboard', { project: 'Northwind', tags: ['prototype'] }],
  ['returns-process', 'bpmn', 'Returns process', { project: 'Northwind', tags: ['process'] }],
  ['supplier-portal', 'redirect', 'Supplier portal', { project: 'Northwind', content: 'https://example.com/suppliers' }],
  ['delivery-map', 'zip', 'Delivery area map', { project: 'Northwind', picture: 1 }],
  ['northwind-offer', 'html', 'Offer for Northwind', { project: 'Northwind', visibility: 'password', expiresAt: 12 }],
  ['field-app-android', 'apk', 'Field notes for Android', { project: 'Northwind/Field app' }],
  ['field-app-ios', 'ipa', 'Field notes for iPhone', { project: 'Northwind/Field app' }],
  ['field-app-bundle', 'aab', 'Field notes bundle', { project: 'Northwind/Field app' }],
  ['desk-app-mac', 'dmg', 'Desk app for Mac', { project: 'Workshop/Desk app' }],
  ['desk-app-installer', 'pkg', 'Desk app installer', { project: 'Workshop/Desk app' }],
  ['desk-app-windows', 'msix', 'Desk app for Windows', { project: 'Workshop/Desk app' }],
  ['desk-app-linux', 'deb', 'Desk app for Linux', { project: 'Workshop/Desk app' }],
  ['timer-toy', 'jsx', 'Kitchen timer', { project: 'Workshop/Prototypes', tags: ['prototype'] }],
  ['shelf-planner', 'tsx', 'Shelf planner', { project: 'Workshop/Prototypes', tags: ['prototype'], picture: 2 }],
  ['cut-list', 'html', 'Cut list for the oak table', { project: 'Workshop', tags: ['build'] }],
  ['tool-inventory', 'md', 'Tool inventory', { project: 'Workshop' }],
  ['trail-map', 'html', 'Trail map', { project: 'Personal', tags: ['weekend'], picture: 3 }],
  ['recipe-box', 'md', 'Recipe box', { project: 'Personal', tags: ['weekend'], visibility: 'private' }],
  ['packing-list', 'md', 'Packing list', { project: 'Personal', expiresAt: 20 }],
  ['party-invite', 'html', 'Garden party invite', { project: 'Personal', expiresAt: -2 }],
  ['photo-wall', 'zip', 'Photo wall', { project: 'Personal', visibility: 'password' }],
  ['meeting-notes', 'md', 'Meeting notes', { tags: ['team'] }],
  ['scratch-page', 'html', 'Scratch page', {}],
  ['booking-link', 'redirect', 'Booking link', { content: 'https://example.com/book' }],
  ['very-long-name-for-a-page-that-tests-wrapping', 'html', 'A very long title that has to wrap across several lines on a narrow screen without pushing anything aside', { tags: ['a-rather-long-tag-name', 'draft', 'team'] }],
  ['poster-draft', 'html', 'Poster draft', { patch: { disabled: true } }],
  ['last-years-plan', 'md', 'Last year’s plan', { expiresAt: -30 }],
  ['to-the-trash', 'html', 'An idea we dropped', { trash: true }],
];

const EXTRA_PROJECTS = ['Studio/Archive', 'Workshop/Ideas'];

const caller = (base) => async (method, route, body, headers = {}) => {
  const binary = Buffer.isBuffer(body);
  const res = await fetch(base + route, {
    method,
    headers: { Authorization: `Bearer ${KEY}`, ...(body !== undefined && !binary ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body === undefined ? undefined : binary ? body : JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`${method} ${route}: ${res.status} ${await res.text()}`);
  return res.status === 204 ? null : res.json();
};

// A pinned link to the version there now.
async function pinOf(call, slug, fields) {
  const { revision } = await call('GET', `/api/artifacts/${slug}/versions`);
  return call('POST', `/api/artifacts/${slug}/pins`, { expectedRevision: revision, ...fields });
}

// Answers a pinned link the way its reader does: open it, then send from that page.
async function answer(link, body) {
  const cookieOf = (res) => res.headers.getSetCookie()[0].split(';')[0];
  const opened = await fetch(link, { redirect: 'manual' });
  const target = new URL(opened.headers.get('location'), link);
  const shown = await fetch(target, { headers: { Cookie: cookieOf(opened) } });
  const token = /data-token="([^"]+)"/.exec(await shown.text())[1];
  const sent = await fetch(`${target}/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json', Cookie: cookieOf(shown), 'X-Answer-Token': token }, body: JSON.stringify(body) });
  if (!sent.ok) throw new Error(`answer: ${sent.status} ${await sent.text()}`);
}

// The address of a pinned link whose date has passed, for the page its reader sees.
let endedLink;

export async function seed(base, state) {
  if (state === 'empty') return;
  const call = caller(base);
  const bpmn = await readFile(path.join(ROOT, 'test/fixtures/bpmn/order-pools.bpmn'), 'utf8');
  const inline = {
    html: (title) => page(title, 'A made-up page for looking at the design.', ['One thing to check', 'Another thing to check', 'A third, a little longer than the other two']),
    md: markdown,
    jsx: (title) => component(title, false),
    tsx: (title) => component(title, true),
    bpmn: () => bpmn,
    pdf,
  };
  for (const [slug, type, title, options] of state === 'one' ? FILES.slice(0, 1) : FILES) {
    const { picture: hue, patch, trash, content, expiresAt, ...fields } = options;
    // Public unless the list says otherwise, so the visitor pages have something to show.
    fields.visibility ??= 'public';
    if (expiresAt > 0) fields.expiresAt = later(expiresAt);
    if (fields.visibility === 'password') fields.password = PASSWORD;
    const query = () => new URLSearchParams(Object.entries({ slug, title, ...fields }).map(([k, v]) => [k, String(v)]));
    if (type === 'zip') await call('POST', `/api/artifacts/zip?${query()}`, siteZip(title), { 'Content-Type': 'application/zip' });
    else if (['apk', 'aab', 'ipa', 'dmg', 'pkg', 'msix', 'deb'].includes(type)) {
      const build = type === 'apk' || type === 'aab' ? fixture(`sample.${type}`) : type === 'ipa' ? makeIpa() : desktopBuild(type);
      // An app bundle needs Java on the server to be turned into something installable.
      await call('POST', `/api/artifacts/app?${query()}`, build, { 'Content-Type': 'application/octet-stream' })
        .catch((err) => { if (type !== 'aab') throw err; });
    } else await call('POST', '/api/artifacts', { slug, type, title, content: content ?? inline[type](title), ...fields });
    if (hue !== undefined) await call('PUT', `/api/artifacts/${slug}/preview`, picture(hue), { 'Content-Type': 'image/png' });
    if (patch) await call('PATCH', `/api/artifacts/${slug}`, patch);
    if (expiresAt < 0) await call('PATCH', `/api/artifacts/${slug}`, { expiresAt: later(expiresAt) });
    if (trash) await call('POST', `/api/artifacts/${slug}/trash`, {});
  }
  if (state !== 'many') return;
  for (const p of EXTRA_PROJECTS) await call('POST', '/api/projects', { path: p });

  // API keys are managed by a signed-in admin, not by a key.
  const login = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username: USER, password: PASSWORD }) });
  const session = { Authorization: '', Cookie: login.headers.getSetCookie().map((c) => c.split(';')[0]).join('; '), 'X-Artifacts-Csrf': (await login.json()).csrf };
  await call('POST', '/api/keys', { name: 'Laptop CLI', scopes: ['read', 'publish'] }, session);
  await call('POST', '/api/keys', { name: 'Build agent', scopes: ['publish'], expiresAt: later(60) }, session);

  // Two files with answers, made last so they lead the library. The first is opened by the shots,
  // which marks its answers as read. The second is never opened: its answer waits on the card.
  for (const [slug, title] of [['client-proposal', 'Proposal for a new client'], ['event-programme', 'Event programme']]) {
    await call('POST', '/api/artifacts', { slug, type: 'html', title, visibility: 'public', content: page(title, 'A made-up page that somebody was asked about.', ['The dates', 'The order of the day']) });
  }
  const pin = (slug, name, more) => pinOf(call, slug, { name, feedback: true, ...more });
  await answer((await pin('client-proposal', 'Rosa, spring')).url, { decision: 'needs-changes', name: 'Rosa', note: 'The second page reads well. Please move the dates to the top and make the total easier to find.' });
  await answer((await pin('event-programme', 'Ada')).url, { decision: 'looks-good', name: 'Ada' });
  await answer((await pin('client-proposal', 'Kim, spring')).url, { decision: 'looks-good', name: 'Kim' });
  endedLink = (await pin('client-proposal', 'Ben, first draft', { expiresAt: new Date(Date.now() + 1500).toISOString() })).url;
  await new Promise((r) => setTimeout(r, 1600));
}

// ---------------------------------------------------------------------------
// Screenshots
// ---------------------------------------------------------------------------

async function launch() {
  const { chromium } = await import('playwright-core');
  try {
    return await chromium.launch({ channel: 'chrome' });
  } catch {
    try {
      return await chromium.launch();
    } catch (err) {
      throw new Error(`no browser to take screenshots with. Install Chrome, or run: npx playwright-core install chromium\n${err.message}`);
    }
  }
}

const hash = (h) => async (p) => { await p.goto(`${p.base}/${h}`); };
const address = (url) => async (p) => { await p.goto(url()); };
const on = (h, ...steps) => async (p) => {
  await p.goto(`${p.base}/${h}`);
  await ready(p);
  for (const step of steps) await step(p);
};
const click = (selector) => (p) => p.locator(selector).filter({ visible: true }).first().click();
// The function bodies keep their braces: a dialog's promise settles only when the dialog closes.
const call = (fn) => (p) => p.evaluate(fn);
const wait = (selector) => (p) => p.locator(selector).filter({ visible: true }).first().waitFor();

const menuOf = (slug) => click(`[data-s="${slug}"] [data-file-menu]`);
const fileMenu = menuOf('launch-checklist');
const menuItem = (name) => (p) => p.locator('#menu').getByRole('menuitem', { name, exact: true }).click();
// A phone has no box to tick until one file is selected from its menu.
const pick = async (p) => {
  if (p.phone) {
    await fileMenu(p);
    await menuItem('Select')(p);
  } else await click('[data-s="launch-checklist"] .pick')(p);
  await click('[data-s="landing-draft"] .pick')(p);
};
// A phone keeps these behind "More".
const bulk = (button, item) => async (p) => {
  if (!p.phone) return click(button)(p);
  await click('#bMore')(p);
  await menuItem(item)(p);
};
const asList = async (p) => {
  if (!p.phone) return p.locator('input[name=view][value=list]').check({ force: true });
  await click('#filterBtn')(p);
  await p.locator('[data-sheet=view]').selectOption('list');
  await click('#dAskOk')(p);
};
const pasteNew = (text) => async (p) => {
  await click('[data-new]')(p);
  await p.locator('input[name=src][value=paste]').check({ force: true });
  await p.fill('#content', text);
};
const publish = click('#newForm [type=submit]');
const newFile = on('#library', click('[data-new]'));
const commands = on('#library', click('[data-commands]'), wait('#commandList [role=option]'));
// The request is lost on the way, so the dashboard cannot tell what became of it.
const lose = (method, url) => (p) => p.route(url, (route) => (route.request().method() === method ? route.abort() : route.continue()));
const UPLOADS = '**/api/uploads?**';
// A new version of the open file, typed in, with no answer from the server.
const lostVersion = async (p) => {
  await lose('PUT', '**/api/artifacts/launch-checklist')(p);
  await lose('GET', UPLOADS)(p);
  await click('#vFile [data-act=replace]')(p);
  await click('#dAsk .paste summary')(p);
  await p.fill('#dAsk textarea', '<!doctype html><title>Launch checklist</title><h1>Second try</h1>');
  await click('#dAskOk')(p);
  await wait('#dAsk .unconfirmed button')(p);
};
const newSource = (value) => (p) => p.locator(`input[name=src][value="${value}"]`).check({ force: true });
// Some actions sit in a section that is closed until asked for.
const act = (name) => async (p) => {
  await p.locator(`#vFile [data-act="${name}"]`).first().waitFor({ state: 'attached' });
  await p.evaluate(() => { for (const d of document.querySelectorAll('#vFile details')) d.open = true; });
  await click(`#vFile [data-act="${name}"]`)(p);
};

// [name, how to get there, the states it needs, 'phone' or 'desk' when only one has it].
// Every shot starts from a freshly loaded page.
const DASHBOARD = [
  ['library', hash('#library')],
  ['settings', hash('#settings')],
  ['connect', hash('#connect')],
  ['trash', hash('#trash')],
  ['dialog-new-upload', newFile],
  ['dialog-new-paste', on('#library', pasteNew('# Notes\n\nA pasted page.'))],
  ['dialog-new-link', on('#library', click('[data-new]'), newSource('link'))],
  ['dialog-new-options', on('#library', click('[data-new]'), click('#moreOpts > summary'))],
  ['menu-account', on('#library', click('#whoBtn, #whoBtn2'))],
  ['dialog-commands', commands],
  ['dialog-commands-file', async (p) => {
    await commands(p);
    await p.fill('#commandQuery', 'Launch checklist');
    await p.locator('#commandList [role=option]', { hasText: 'Launch checklist' }).first().waitFor();
    if (p.phone) await p.locator('#commandList [role=option]', { hasText: 'Launch checklist' }).first().click();
    else await p.keyboard.press('Tab');
    await p.locator('#commandList [role=option]', { hasText: 'Copy review link' }).waitFor();
  }, ['one', 'many']],
  // A review link opens without the password, so a password file asks first.
  ['dialog-review-password', on('#a/brand-book', click('#vFile [data-act=ask]'), wait('#dAsk[open]')), ['many']],
  ['dialog-commands-api-key', async (p) => {
    await commands(p);
    await p.fill('#commandQuery', 'New key');
    await p.locator('#commandList [role=option]', { hasText: 'New key' }).click();
    await wait('#commandKey')(p);
  }],
  ['library-list', on('#library', asList), ['one', 'many']],
  ['library-compact', on('#library', (p) => p.locator('input[name=view][value=compact]').check({ force: true })), ['many'], 'desk'],
  ['library-search', on('#library', (p) => p.fill('#search', 'report')), ['many']],
  ['library-no-match', on('#library', (p) => p.fill('#search', 'nothing has this name')), ['one', 'many']],
  ['library-selection', on('#library', pick), ['many']],
  ['card-answer', on('#library', (p) => p.fill('#search', 'Event programme'), wait('[data-s="event-programme"] .notes')), ['many']],
  ['project', hash('#project/Studio'), ['many']],
  ['project-nested', hash('#project/Northwind/Reports'), ['many']],
  ['project-empty', hash('#project/Studio/Archive'), ['many']],
  ['view-recent', hash('#recent'), ['many']],
  ['view-starred', hash('#starred'), ['many']],
  ['view-unfiled', hash('#unfiled'), ['many']],
  ['view-expiring', hash('#expiring'), ['many']],
  ['view-disabled', hash('#disabled'), ['many']],
  ['file-html', hash('#a/launch-checklist'), ['one', 'many']],
  ['file-password-pdf', hash('#a/brand-book'), ['many']],
  ['file-private', hash('#a/landing-draft'), ['many']],
  ['file-app', hash('#a/field-app-ios'), ['many']],
  ['file-redirect', hash('#a/supplier-portal'), ['many']],
  ['file-disabled-zip', hash('#a/old-homepage'), ['many']],
  ['file-expired', hash('#a/party-invite'), ['many']],
  ['file-missing', hash('#a/no-such-file'), ['one', 'many']],
  ['file-answers', on('#a/client-proposal', wait('#notesHead'), wait('#pinsHead')), ['many']],
  ['menu-file', on('#library', fileMenu), ['many']],
  ['menu-project', on('#project/Studio', click('#projMenuBtn')), ['many']],
  ['menu-tab', on('#project/Studio', click('#tabMenu')), ['many']],
  ['dialog-projects', on('#library', click('[data-projects]')), ['many']],
  ['dialog-preview', on('#library', fileMenu, menuItem('Preview')), ['many']],
  ['dialog-move', on('#library', fileMenu, menuItem('Move to…')), ['many']],
  // A phone makes a project from the project list, a computer from the sidebar.
  ['dialog-new-project', on('#library', async (p) => {
    if (p.phone) await click('[data-projects]')(p);
    await click('[data-newproj=""]')(p);
  }), ['many']],
  // Only a file with pinned links asks before it goes to Trash.
  ['dialog-confirm-trash', on('#library', menuOf('client-proposal'), menuItem('Move to Trash'), wait('#dAsk[open]')), ['many']],
  ['dialog-bulk-move', on('#library', pick, click('#bMove')), ['many']],
  ['dialog-bulk-tag', on('#library', pick, bulk('#bTag', 'Tag')), ['many']],
  ['dialog-bulk-access', on('#library', pick, bulk('#bVis', 'Who can open')), ['many']],
  ['dialog-qr', on('#a/launch-checklist', act('qr')), ['one', 'many']],
  ['dialog-embed', on('#a/launch-checklist', act('embed')), ['one', 'many']],
  ['dialog-duplicate', on('#a/launch-checklist', act('dup')), ['one', 'many']],
  ['dialog-replace', on('#a/launch-checklist', act('replace')), ['one', 'many']],
  ['dialog-rename-address', on('#a/launch-checklist', act('rename')), ['one', 'many']],
  ['dialog-repoint', on('#a/supplier-portal', act('retarget')), ['many']],
  ['dialog-new-build', on('#a/field-app-ios', act('rebuild')), ['many']],
  ['toast', on('#library', call(() => { toast('Copied.'); })), ['many']],
  ['publish-unconfirmed', on('#library', lose('POST', '**/api/artifacts'), lose('GET', UPLOADS), pasteNew('<!doctype html><title>Fresh page</title><h1>Fresh page</h1>'), publish, wait('#tickets [data-check]')), ['one', 'many']],
  ['version-live-changed', on('#a/launch-checklist', lostVersion, async (p) => {
    await p.route(UPLOADS, (route) => route.fulfill({ json: { state: 'newer', slug: 'launch-checklist' } }));
    await click('#dAsk .unconfirmed button')(p);
    await wait('#dAsk .changed')(p);
  }), ['one', 'many']],
  ['dialog-same-name', on('#library', click('[data-new]'), async (p) => {
    await p.setInputFiles('#fileIn', { name: 'launch-checklist.html', mimeType: 'text/html', buffer: Buffer.from('<!doctype html><title>Launch checklist</title><h1>A newer one</h1>') });
  }, publish, wait('#dAsk .live-file')), ['one', 'many']],
];

// A pinned link to a file of its own, opened on the answer sheet.
const clientSheet = async (p) => {
  const api = caller(p.base);
  const slug = 'harbor-poster';
  await api('POST', '/api/artifacts', { slug, type: 'html', title: 'Harbor poster', visibility: 'public', content: page('Harbor Nights', 'Open air cinema, every Friday.', ['Gates open at six']) });
  p.done = () => api('DELETE', `/api/artifacts/${slug}`);
  await p.goto((await pinOf(api, slug, { name: 'Sam, spring', feedback: true })).url);
  await click('#answerOpen')(p);
};

// Scenes that leave something behind on the server. They run after all the others, one at a time.
// "First" is said to an owner with an empty library, so the page is told that it has one.
const CHANGES = [
  ['result-first', on('#library', (p) => { p.done = () => caller(p.base)('DELETE', '/api/artifacts/fresh-page'); }, call(() => { START.info.seen = []; S.items = []; }), pasteNew('<!doctype html><title>Fresh page</title><h1>Fresh page</h1>'), publish, wait('#tickets [data-tcopy]'))],
  ['result-review-links', async (p) => {
    const api = caller(p.base);
    const slug = 'autumn-menu';
    await api('POST', '/api/artifacts', { slug, type: 'html', title: 'Autumn menu', visibility: 'public', content: page('Autumn menu', 'Made up.', ['Soup', 'Pie']) });
    await answer((await pinOf(api, slug, { name: 'Sam, autumn', feedback: true })).url, { decision: 'needs-changes', name: 'Sam', note: 'Add the prices, please.' });
    p.done = () => api('DELETE', `/api/artifacts/${slug}`);
    await on(`#a/${slug}`, click('#vFile [data-act=revise]'), click('#dAsk .paste summary'), (q) => q.fill('#dAsk textarea', page('Autumn menu', 'Made up, second round.', ['Soup', 'Pie', 'Cake'])), click('#dAskOk'), wait('#freshResult'))(p);
  }],
  ['first-link-message', on('#a/launch-checklist', call(() => { START.info.seen = []; offerFirst(bySlug('launch-checklist'), 'https://files.example.com/a/launch-checklist'); }), wait('.first-message'))],
  // What a client sees: the sheet as it opens, and what they can keep after sending.
  ['answer-sheet', (p) => clientSheet(p)],
  ['answer-sent', async (p) => {
    await clientSheet(p);
    await click('[data-decision=needs-changes]')(p);
    await p.fill('#answerNote', 'Please make it seven.');
    await click('#answerSend')(p);
    await wait('#receiptCopy')(p);
  }],
  ['connect-approve', async (p) => {
    // One request serves every size: looking it up does not use it up.
    connectCode ??= (await (await fetch(`${p.base}/api/auth/connect/start`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ client_id: 'artifacts-cli', code_challenge: createHash('sha256').update('preview').digest('base64url'), os: 'macos', label: 'quiet otter' }),
    })).json()).user_code;
    await p.goto(`${p.base}/connect`);
    await p.fill('#code', connectCode);
    await wait('#r-code')(p);
  }],
];
let connectCode;


// The pages a visitor sees. `agent` picks the phone an app page is drawn for.
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1';
const ANDROID = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Mobile Safari/537.36';
const VISITOR = [
  ['page-not-found', '/a/no-such-file', ['empty', 'one', 'many']],
  ['page-framed-html', '/a/launch-checklist', ['one', 'many']],
  ['page-password', '/a/brand-book'],
  ['page-expired', '/a/party-invite'],
  ['page-turned-off', '/a/poster-draft'],
  ['page-ended-link', () => endedLink],
  ['page-markdown', '/a/studio-handbook?raw=1'],
  ['page-markdown-framed', '/a/voice-guide'],
  ['page-jsx', '/a/colour-picker'],
  ['page-tsx', '/a/stock-dashboard'],
  ['page-bpmn', '/a/intake-flow'],
  ['page-pdf', '/a/quarter-report'],
  ['page-zip-site', '/a/delivery-map/'],
  ['page-app-ios', '/a/field-app-ios', undefined, IPHONE],
  ['page-app-android', '/a/field-app-android', undefined, ANDROID],
  ['page-app-desktop', '/a/desk-app-mac'],
];

async function ready(p) {
  await p.waitForLoadState('load');
  // The dashboard is ready when the list has arrived; `S` is its state.
  if (new URL(p.url()).pathname === '/') {
    await p.waitForFunction(() => document.body.dataset.state === 'lock' || (document.body.dataset.state === 'app' && S.loaded && S.cfg));
  }
}

// How long one screenful may take to draw, and how long settling and the overflow check of one shot
// may take together. Navigation, the scene's waits and the screenshot keep Playwright's 10 s default.
const SCREEN_MS = 5_000;
const SETTLE_MS = 30_000;

// The GET requests the page has open: a picture or a source counts, whichever part of the page asked.
// A sent form is not one: a scene waits for its result, and an unread reply never counts as finished.
function openRequests(p) {
  const open = new Set();
  p.on('request', (r) => { if (r.method() === 'GET' && !['eventsource', 'websocket'].includes(r.resourceType())) open.add(r); });
  p.on('requestfinished', (r) => open.delete(r));
  p.on('requestfailed', (r) => open.delete(r));
  return open;
}

// Runs in the page: what on screen is still being drawn, or '' when nothing is.
async function unfinished() {
  const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
  await frame();
  await frame();
  if (document.fonts.status !== 'loaded') return 'fonts';
  // Cards waiting their turn to be read have asked for nothing yet.
  if (document.body.dataset.state === 'app' && (PREVIEWS.wanted.size || PREVIEWS.reading.size || lineBusy)) {
    const names = [...PREVIEWS.reading.values(), ...[...PREVIEWS.wanted].map((el) => el.dataset.pv || el.dataset.live)];
    return `previews in the line: ${names.join(', ') || 'the line is busy'}`;
  }
  const shown = (el) => {
    const r = el.getBoundingClientRect();
    return el.getClientRects().length && r.bottom >= 0 && r.right >= 0 && r.top < innerHeight && r.left < innerWidth
      && el.checkVisibility({ visibilityProperty: true });
  };
  const images = [...document.images];
  const img = images.find((i) => shown(i) && !(i.getAttribute('src') && i.complete));
  if (img) return `picture ${img.getAttribute('src') || img.dataset.pv || img.alt}`;
  // A frame stays see-through until it has loaded: `.lit` on a file's box, `.in` on a result's.
  const frames = [...document.querySelectorAll('.live:not(.lit) > iframe, .stage .page iframe:not(.in)')];
  if (frames.some(shown)) return 'a page in its frame';
  const decoded = Promise.all(images.filter((i) => i.complete && i.naturalWidth).map((i) => i.decode().catch(() => {})));
  let timer;
  const slow = new Promise((resolve) => { timer = setTimeout(resolve, 1000, 'decoding pictures'); });
  return Promise.race([decoded.then(() => ''), slow]).finally(() => clearTimeout(timer));
}

// A stalled page must not hang the run: `p.evaluate` has no time limit of its own.
function within(ms, message, promise) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message())), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

// One screenful: `first`, then the wait until nothing is on its way, seen twice in a row (an answer
// takes a frame to reach the page). One timer covers all of it. A wait it cuts off ends with the page.
function drawn(p, open, shot, first) {
  shot.waiting = 'the page to draw a frame';
  const wait = async () => {
    await first?.();
    shot.waiting = 'the page to draw a frame';
    for (let quiet = 0; quiet < 2;) {
      let waiting = await p.evaluate(unfinished);
      if (!waiting && open.size) waiting = `${open.size} open requests`;
      quiet = waiting ? 0 : quiet + 1;
      if (waiting) shot.waiting = waiting;
    }
  };
  return within(SCREEN_MS, () => {
    const url = [...open][0]?.url();
    return `not drawn after ${SCREEN_MS / 1000} s: ${shot.waiting}${url ? `, open ${url}` : ''}`;
  }, wait());
}

async function settle(p, name, open, shot) {
  const dashboard = new URL(p.url()).pathname === '/';
  if (!dashboard && ['page-jsx', 'page-tsx', 'page-bpmn', 'page-pdf'].includes(name)) {
    // These viewers render after load. The answer and connect scenes already wait for their result.
    await p.waitForLoadState('networkidle', { timeout: 10_000 }).catch(() => {});
  }
  let fullPage;
  await drawn(p, open, shot, async () => {
    if (dashboard) {
      shot.waiting = 'the dashboard to finish loading';
      // Draw cards below the fold and wait for debounced searches before measuring the page.
      await p.addStyleTag({ content: '.desk .sheet { content-visibility: visible !important; }' });
      await p.waitForFunction(() => document.body.dataset.state === 'lock' ||
        (!lineBusy && S.q === document.querySelector('#search').value));
    }
    // With a menu or dialog open, don't scroll: it would move the menu.
    fullPage = await p.evaluate(() => !document.querySelector('dialog[open], #menu:not([hidden])'));
  });
  // Previews ask for their picture as they come near the screen, so a long page is walked down.
  if (fullPage && await p.evaluate(() => [...document.querySelectorAll('img[data-pv], [data-live]')].some((el) => el.getClientRects().length))) {
    const { height } = p.viewportSize();
    for (let y = height; await p.evaluate((y) => y < document.documentElement.scrollHeight, y); y += height) {
      await drawn(p, open, shot, () => p.evaluate((y) => window.scrollTo(0, y), y));
    }
  }
  if (fullPage) await drawn(p, open, shot, () => p.evaluate(() => window.scrollTo(0, 0)));
  return { fullPage };
}

const shotLabel = (name, viewport, theme) => `${name}.${viewport.name}.${theme}`;

function planShots({ state, setup, allWidths, only }) {
  const filters = [].concat(only ?? []).flatMap((text) => text.split(','))
    .map((text) => text.trim().toLowerCase()).filter(Boolean);
  if (only && !filters.length) throw new Error('--only filter is empty. Supply at least one name fragment.');
  const inState = (states) => !states || states.includes(state);
  const guests = [
    ['sign-in', hash('')],
    ['sign-in-wrong-password', on('', async (p) => {
      await p.fill('#lockUser', USER);
      await p.fill('#lockPass', 'not the password');
      await p.click('#lockSubmit');
      await p.waitForSelector('#lockError:not(:empty)');
    })],
    ...VISITOR.filter(([, , states]) => inState(states ?? ['many']))
      .map(([name, url, , agent]) => [name, typeof url === 'function' ? address(url) : hash(url.slice(1)), agent]),
  ];
  const viewports = allWidths ? [...VIEWPORTS, ...MORE_VIEWPORTS] : VIEWPORTS;
  const available = [];
  let matched = 0;
  const pairs = viewports.flatMap((viewport) => THEMES.map((theme) => {
    const matches = (name) => {
      const label = shotLabel(name, viewport, theme);
      available.push(label);
      if (only && !filters.some((text) => label.toLowerCase().includes(text))) return false;
      matched++;
      return true;
    };
    return {
      viewport,
      theme,
      guests: guests.filter(([name]) => matches(name)),
      firstRun: setup && matches('first-run-setup'),
      dashboard: DASHBOARD.filter(([name, , states, size]) =>
        inState(states) && (!size || (size === 'phone') === viewport.phone) && matches(name)),
      changes: state === 'many' ? CHANGES.filter(([name]) => matches(name)) : [],
    };
  }));
  return { pairs, available, matched };
}

// Takes the selected shots into `out`, and returns the sideways overflows and console errors it saw.
// `now` starts the clock the pages read, so two runs over the same data give the same dates.
export async function shoot({
  base, out, state, setupBase, now, only, allWidths,
  pairs = planShots({ state, setup: Boolean(setupBase), allWidths, only }).pairs,
}) {
  await mkdir(out, { recursive: true });
  const browser = await launch();
  const problems = [];
  const failed = [];
  let count = 0;
  try {
    const open = async (viewport, theme, origin, extra = {}) => {
      const context = await browser.newContext({
        viewport: { width: viewport.width, height: viewport.height },
        colorScheme: theme,
        reducedMotion: 'reduce',
        hasTouch: viewport.phone,
        isMobile: viewport.phone,
        timezoneId: 'UTC',
        locale: 'en-GB',
        ...extra,
      });
      await context.addInitScript(([t, user]) => {
        // Not in the sandboxed frames that draw a page: they have no storage to read.
        if (window !== window.top) return;
        // A shot that switches the view or the density must not change the next one.
        localStorage.clear();
        localStorage.setItem('dk-theme', t);
        localStorage.setItem('artifactTheme', t);
        // The signed-in name, which Recent and Starred are saved under.
        localStorage.setItem('dk-user', user);
        localStorage.setItem('dk-recent:' + user, JSON.stringify(['quarter-report', 'launch-checklist', 'trail-map']));
        localStorage.setItem('dk-stars:' + user, JSON.stringify(['studio-handbook', 'launch-checklist']));
      }, [theme, USER]);
      // Once per context: every call adds a script that each later load replays. The clock runs on
      // from `now`, because the dashboard holds its previews for a while by this clock.
      if (now) await context.clock.setSystemTime(now);
      return { context, origin, viewport, theme };
    };
    const owner = async (viewport, theme) => {
      const session = await open(viewport, theme, base);
      const login = await session.context.request.post(`${base}/api/auth/login`, { data: { username: USER, password: PASSWORD } });
      if (!login.ok()) throw new Error(`could not sign in: ${login.status()}`);
      return session;
    };
    const take = async ({ context, origin, viewport, theme }, name, go) => {
      const label = shotLabel(name, viewport, theme);
      const p = await context.newPage();
      p.base = origin;
      p.phone = viewport.phone;
      p.setDefaultTimeout(10_000);
      const requests = openRequests(p);
      const errors = new Set();
      p.on('pageerror', (err) => errors.add(err.message));
      p.on('console', (message) => {
        if (message.type() !== 'error') return;
        // A 401, 404 or 410 page reports its own status as a failed load.
        if (/Failed to load resource/.test(message.text()) && message.location().url === p.url()) return;
        // The clock's own script, refused by the sandboxed frames that draw a page.
        if (now && message.text() === "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set.") return;
        // A request that a scene dropped on purpose.
        if (/net::ERR_FAILED/.test(message.text())) return;
        if (name === 'sign-in-wrong-password' && /status of 401/.test(message.text())) return;
        errors.add(`${message.text()} ${message.location().url || ''}`.trim());
      });
      try {
        await go(p);
        await ready(p);
        const shot = { waiting: '' };
        const late = () => `settling and the overflow check took over ${SETTLE_MS / 1000} s${shot.waiting ? `, last waiting for ${shot.waiting}` : ''}`;
        const [frame, over] = await within(SETTLE_MS, late, (async () => {
          const settled = await settle(p, name, requests, shot);
          shot.waiting = 'the overflow check';
          return [settled, await p.evaluate((width) => {
            const boxes = [['page', document.documentElement], ...[...document.querySelectorAll('dialog[open] .dlg')].map((d) => ['dialog', d])];
            return boxes.map(([what, el]) => [what, el.scrollWidth - (what === 'page' ? width : el.clientWidth)]).filter(([, by]) => by > 1);
          }, viewport.width)];
        })());
        for (const [what, by] of over) problems.push(`${label}: ${what} overflows sideways by ${by}px`);
        // Off any card, so the last click leaves no hover behind.
        await p.mouse.move(0, 0);
        await p.screenshot({ path: path.join(out, `${label}.png`), ...frame, animations: 'disabled' });
        count++;
      } catch (err) {
        failed.push(`${label}: ${err.message.split('\n')[0]}`);
      }
      for (const e of errors) problems.push(`${label}: console: ${e}`);
      await p.close();
      await p.done?.();
    };
    // The size and theme pairs run side by side: these shots only read the data.
    await Promise.all(pairs.map(async ({ viewport, theme, guests, firstRun, dashboard }) => {
      let stranger;
      for (const [name, go, agent] of guests) {
        const session = agent
          ? await open(viewport, theme, base, { userAgent: agent })
          : (stranger ??= await open(viewport, theme, base));
        await take(session, name, go);
        if (agent) await session.context.close();
      }
      await stranger?.context.close();

      if (firstRun) {
        const first = await open(viewport, theme, setupBase);
        await take(first, 'first-run-setup', hash(''));
        await first.context.close();
      }

      if (dashboard.length) {
        const session = await owner(viewport, theme);
        for (const [name, go] of dashboard) await take(session, name, go);
        await session.context.close();
      }
    }));
    for (const { viewport, theme, changes } of pairs) {
      if (!changes.length) continue;
      const session = await owner(viewport, theme);
      for (const [name, go] of changes) await take(session, name, go);
      await session.context.close();
    }
  } finally {
    await browser.close();
  }
  return { count, problems, failed };
}

// ---------------------------------------------------------------------------
// Command line
// ---------------------------------------------------------------------------

async function main() {
  const { values } = parseArgs({ options: {
    state: { type: 'string', default: 'many' },
    shots: { type: 'string' },
    only: { type: 'string', multiple: true },
    'all-widths': { type: 'boolean' },
  } });
  if (!STATES.includes(values.state)) throw new Error(`--state is one of ${STATES.join(', ')}`);
  if (values.only && !values.shots) throw new Error('--only requires --shots');
  const plan = values.shots ? planShots({ state: values.state, setup: true, allWidths: values['all-widths'], only: values.only }) : null;
  if (values.only) {
    if (!plan.matched) {
      console.error(`No screenshots matched --only. Available names:\n${plan.available.join('\n')}`);
      process.exitCode = 1;
      return;
    }
    console.log(`Matched ${plan.matched} of ${plan.available.length} screenshots.`);
  }
  await mkdir(path.join(ROOT, '.tmp'), { recursive: true });
  const dataDir = await mkdtemp(path.join(ROOT, '.tmp', 'preview-'));
  const servers = [];
  let cleaningUp;
  const cleanUp = () => cleaningUp ??= (async () => {
    await Promise.all(servers.map((s) => s.stop()));
    await rm(dataDir, { recursive: true, force: true });
  })();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.once(signal, () => cleanUp().then(() => process.exit(0)));
  const start = async (options) => {
    const port = await freePort();
    if (cleaningUp) throw new Error('Preview is stopping');
    return startServer({ ...options, port, onStart: (server) => servers.push(server) });
  };
  try {
    let server;
    if (!plan || plan.pairs.some(({ guests, dashboard, changes }) => guests.length || dashboard.length || changes.length)) {
      server = await start({
        dataDir: path.join(dataDir, 'data'),
        watch: !plan,
      });
      await seed(server.base, values.state);
    }
    if (!plan) {
      console.log(`Dashboard  ${server.base}\nSign in    ${USER} / ${PASSWORD}\nAPI key    ${KEY}\n`);
      console.log(`Password-protected files use the password ${PASSWORD}.\nEdits under public/ and shells/ restart the server: reload the browser. Ctrl+C stops and deletes the data.`);
      return;
    }
    let setup;
    if (plan.pairs.some(({ firstRun }) => firstRun)) {
      setup = await start({ dataDir: path.join(dataDir, 'setup'), admin: false });
    }
    const out = path.resolve(values.shots);
    const { count, problems, failed } = await shoot({ base: server?.base, setupBase: setup?.base, out, pairs: plan.pairs });
    console.log(problems.length ? `\nSideways overflow and console errors (${problems.length}):\n${problems.join('\n')}` : '\nNo sideways overflow and no console errors.');
    if (failed.length) console.log(`\nShots that could not be taken (${failed.length}):\n${failed.join('\n')}`);
    console.log(`\n${count} screenshots in ${out}`);
    if (failed.length) process.exitCode = 1;
    await cleanUp();
  } catch (err) {
    await cleanUp();
    throw err;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
