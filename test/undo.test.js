// Trash and turning off keep every address closed, and only an Undo (or turning on) in time reopens
// what was open before.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import AdmZip from 'adm-zip';

import { heldBack, UNDO_MS } from '../lib/undo.js';
import { fixture } from './helpers/app-builds.js';
import { startServer } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

test('what is held ends after ten minutes, and after a write that did not carry it', () => {
  const at = '2026-01-01T00:00:00.000Z';
  const meta = { updatedAt: at, held: { trash: { at, stamp: at } } };
  assert.ok(heldBack(meta, 'trash', Date.parse(at) + UNDO_MS - 1));
  assert.equal(heldBack(meta, 'trash', Date.parse(at) + UNDO_MS), null);
  assert.equal(heldBack({ ...meta, updatedAt: '2026-01-01T00:00:00.001Z' }, 'trash', Date.parse(at)), null);
});

const pdf = () => Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF').toString('base64');
const cookiesOf = (res) => res.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');

test('nothing of a file in Trash or turned off opens, also after a restart and on a second server', async (t) => {
  const DATA_DIR = await tmpDir('undo-');
  const running = [];
  const boot = async () => {
    const srv = await startServer({ DATA_DIR, ARTIFACTS_ADMIN_USERNAME: 'owner', ARTIFACTS_ADMIN_PASSWORD: 'owner-password-1' });
    running.push(srv);
    return srv;
  };
  const restart = async (srv) => {
    running.splice(running.indexOf(srv), 1);
    await srv.stop();
    return boot();
  };
  const stopAll = () => Promise.all(running.splice(0).map((srv) => srv.stop()));
  t.after(stopAll);
  let one = await boot();
  let two;

  const json = async (method, route, body, status) => {
    const res = await one.api(method, route, body);
    const out = await res.json();
    if (status) assert.equal(res.status, status, `${method} ${route}: ${JSON.stringify(out)}`);
    else assert.ok(res.ok, `${method} ${route}: ${JSON.stringify(out)}`);
    return out;
  };
  // A link handed out by one server is opened on whichever is asked, so only the path is kept.
  const pathOf = (url) => { const u = new URL(url); return u.pathname + u.search; };
  const get = (srv, route, cookie = '') => fetch(srv.base + route, { redirect: 'manual', headers: { cookie } });

  // ---- four private files, their sent links, the cookies they gave out and their pinned copies ----
  const addresses = []; // [what, path, cookie, pinned]
  const add = (what, route, cookie = '', pinned = false) => addresses.push({ what, route, cookie, pinned });
  const link = async (slug) => pathOf((await json('GET', `/api/artifacts/${slug}/link`)).url);
  const open = async (route) => cookiesOf(await get(one, route));
  const pinned = async (slug) => {
    const { revision } = await json('GET', `/api/artifacts/${slug}/versions`);
    const pin = await json('POST', `/api/artifacts/${slug}/pins`, { expectedRevision: revision, feedback: true }, 201);
    const route = pathOf(pin.url);
    const cookie = await open(route);
    add(`${slug} pinned link`, route, '', true);
    add(`${slug} pinned page`, route.split('?')[0], cookie, true);
    add(`${slug} pinned view`, `${route.split('?')[0]}/view`, cookie, true);
    return { id: pin.id, path: route.split('?')[0], cookie };
  };

  await json('POST', '/api/artifacts', { slug: 'note', type: 'html', content: '<p>note</p>' }, 201);
  await json('POST', '/api/artifacts', { slug: 'paper', type: 'pdf', content: pdf() }, 201);
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from('<link rel=stylesheet href=a.css>'));
  zip.addFile('a.css', Buffer.from('p{}'));
  assert.equal((await one.api('POST', '/api/artifacts/zip?slug=site', zip.toBuffer(), { 'Content-Type': 'application/zip' })).status, 201);
  assert.equal((await one.api('POST', '/api/artifacts/app?slug=build', fixture('sample.apk'))).status, 201);

  const sent = {};
  for (const slug of ['note', 'paper', 'site', 'build']) {
    sent[slug] = await link(slug);
    const cookie = await open(sent[slug]);
    add(`${slug} sent link`, sent[slug]);
    add(`${slug} cookie`, slug === 'site' ? '/a/site/' : `/a/${slug}`, cookie);
    if (slug === 'note') add('note raw', '/a/note?raw=1', cookie);
    if (slug === 'note') add('note source', '/a/note/source', cookie);
    if (slug === 'paper') add('paper file', '/a/paper/file.pdf', cookie);
    if (slug === 'site') add('site asset', '/a/site/a.css', cookie);
    if (slug === 'build') {
      const page = await (await get(one, '/a/build', cookie)).text();
      const token = /[?&]t=([\w.%-]+)/.exec(page)?.[1];
      assert.ok(token, 'the install page hands out a token');
      add('build file by install token', `/a/build/app.apk?t=${token}`);
      add('build file by cookie', '/a/build/app.apk', cookie);
    }
  }
  const copy = await pinned('note');
  const paperCopy = await pinned('paper');
  add('paper pinned file', `${paperCopy.path}/file.pdf`, paperCopy.cookie, true);

  const slugs = ['note', 'paper', 'site', 'build'];
  const opens = (status) => status === 200 || status === 302;
  const check = async (srv, expected, label) => {
    for (const a of addresses) {
      const { status } = await get(srv, a.route, a.cookie);
      assert.equal(opens(status), expected(a), `${label}: ${a.what} answered ${status}`);
    }
  };
  const all = () => true;
  const none = () => false;
  // Sent links and cookies work, pinned copies do not.
  const liveOnly = (a) => !a.pinned;
  // A second server on the same storage, started once the signing secret is there.
  two = await boot();
  await check(one, all, 'before');
  await check(two, all, 'before, second server');

  const answer = () => fetch(`${two.base}${copy.path}/feedback`, {
    method: 'POST', headers: { cookie: copy.cookie, 'Content-Type': 'application/json' }, body: '{"decision":"looks-good"}',
  });
  // The owner's own routes are closed for Trash too.
  const ownerClosed = async (srv) => {
    for (const route of ['source', 'link', 'qr', 'preview', 'pins', 'versions', 'page']) {
      const res = await srv.api('GET', `/api/artifacts/note/${route}`);
      assert.ok(res.status === 404 || res.status === 401, `trashed ${route} answered ${res.status}`);
    }
  };

  // ---- turned off: closed everywhere, then back within the time ----
  let off;
  for (const slug of slugs) off = await json('PATCH', `/api/artifacts/${slug}`, { disabled: true });
  await check(one, none, 'off');
  await check(two, none, 'off, second server');
  assert.equal((await answer()).status, 404);
  one = await restart(one);
  await check(one, none, 'off, after a restart');
  // A harmless change to a file that is off keeps what is held.
  await json('PATCH', '/api/artifacts/note', { title: 'Renamed title' });
  off = await json('PATCH', '/api/artifacts/note', { disabled: false });
  assert.equal(off.pinsRestored, 1);
  for (const slug of ['paper', 'site', 'build']) await json('PATCH', `/api/artifacts/${slug}`, { disabled: false });
  await check(two, all, 'turned on again');

  // ---- what only the owner is told: an answer not opened yet, and when the sent link ends ----
  const token = /data-token="([^"]+)"/.exec(await (await get(one, copy.path, copy.cookie)).text())?.[1];
  const sentAnswer = await fetch(`${one.base}${copy.path}/feedback`, {
    method: 'POST', headers: { cookie: copy.cookie, 'Content-Type': 'application/json', 'X-Answer-Token': token }, body: '{"decision":"needs-changes"}',
  });
  assert.equal(sentAnswer.status, 201);
  const login = await fetch(`${one.base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"username":"owner","password":"owner-password-1"}',
  });
  const owner = { cookie: cookiesOf(login), 'X-Artifacts-Csrf': (await login.json()).csrf };
  const told = async () => {
    const rows = await (await fetch(`${one.base}/api/artifacts`, { headers: owner })).json();
    const row = rows.find((a) => a.slug === 'note');
    return { unread: row.answers?.unread, linkEndsAt: row.linkEndsAt };
  };
  const known = await told();
  assert.equal(known.unread, 1);
  assert.ok(known.linkEndsAt, 'the sent link has an end');

  // ---- Trash: closed everywhere, then an Undo brings everything back ----
  const moved = {};
  for (const slug of slugs) moved[slug] = await json('POST', `/api/artifacts/${slug}/trash`);
  assert.equal(moved.note.pinsHeld, 1);
  assert.ok(Date.parse(moved.note.undoUntil) > Date.now());
  await check(one, none, 'Trash');
  await check(two, none, 'Trash, second server');
  await ownerClosed(one);
  await ownerClosed(two);
  assert.equal((await answer()).status, 404);
  one = await restart(one);
  await check(one, none, 'Trash, after a restart');

  const undo = (slug, at, srv = one) => srv.api('POST', `/api/trash/${slug}/restore?undo=1&trashedAt=${encodeURIComponent(at)}`);
  assert.equal((await one.api('POST', '/api/trash/note/restore?undo=1')).status, 409, 'an Undo must name its move');
  for (const slug of slugs) {
    const res = await undo(slug, moved[slug].trashedAt, two);
    assert.equal((await res.json()).linksRestored, true);
  }
  await check(one, all, 'after Undo');
  // The old links work again, so their end counts again, and the answer is still unread.
  assert.deepEqual(await told(), known);

  // ---- an old Undo that crosses a newer move changes nothing ----
  const again = await json('POST', '/api/artifacts/note/trash');
  assert.equal((await undo('note', moved.note.trashedAt)).status, 409);
  await check(two, (a) => !a.route.includes('note'), 'after a late Undo');
  // Both at once: whichever goes first, the newer move wins.
  assert.equal((await undo('note', again.trashedAt)).status, 200);
  const [move] = await Promise.all([one.api('POST', '/api/artifacts/note/trash'), undo('note', again.trashedAt)]);
  assert.equal(move.status, 200);
  await check(one, (a) => !a.route.includes('note'), 'after a move and a stale Undo at once');

  // ---- after ten minutes, and by a normal restore, the sent links stay dead ----
  // A sweep on the second server could put the old trash date back after the restore.
  await stopAll();
  const file = path.join(DATA_DIR, 'artifacts', 'note', 'meta.json');
  const meta = JSON.parse(await readFile(file, 'utf8'));
  const old = new Date(Date.parse(meta.trashedAt) - UNDO_MS).toISOString();
  meta.trashedAt = old;
  meta.held.trash.at = old;
  await writeFile(file, JSON.stringify(meta));
  one = await boot();
  const late = await (await undo('note', old)).json();
  assert.equal(late.linksRestored, false);
  assert.deepEqual(await told(), { unread: 1, linkEndsAt: undefined }, 'dead links have no end to tell of');
  await check(one, (a) => !a.route.includes('note'), 'after a late restore');
  assert.equal((await get(one, await link('note'))).status, 302, 'a new link opens it');

  two = await boot();
  await json('POST', '/api/artifacts/paper/trash');
  const plain = await json('POST', '/api/trash/paper/restore');
  assert.equal(plain.linksRestored, false);
  await check(two, (a) => !/note|paper/.test(a.route), 'after a normal restore');

  // ---- a new link while a file is off ends its pinned copy for good ----
  await json('POST', '/api/artifacts', { slug: 'last', type: 'html', content: '<p>last</p>' }, 201);
  addresses.length = 0;
  await pinned('last');
  await json('PATCH', '/api/artifacts/last', { disabled: true });
  await json('PATCH', '/api/artifacts/last', { rotateToken: true });
  await json('PATCH', '/api/artifacts/last', { disabled: false });
  await check(one, liveOnly, 'after a new link');

  // ---- a 1970 date only holds an address: it is no Trash, so nothing lists, restores or empties it ----
  await json('POST', '/api/artifacts/last/trash');
  // Stop both servers so pin cleanup cannot overwrite the date we write by hand.
  await stopAll();
  const record = path.join(DATA_DIR, 'artifacts', 'last', 'meta.json');
  const stored = JSON.parse(await readFile(record, 'utf8'));
  const held = '1970-01-01T00:00:00.000Z';
  await writeFile(record, JSON.stringify({ ...stored, trashedAt: held }));
  one = await boot();
  assert.ok(!(await json('GET', '/api/trash')).some((row) => row.slug === 'last'));
  assert.equal((await undo('last', held)).status, 404);
  assert.equal((await one.api('DELETE', `/api/trash/last?trashedAt=${held}`)).status, 404);
  const everything = new AdmZip(Buffer.from(await (await one.api('GET', '/api/export')).arrayBuffer()));
  assert.ok(!JSON.parse(everything.readAsText('files.json')).files.some((file) => file.slug === 'last'));
});
