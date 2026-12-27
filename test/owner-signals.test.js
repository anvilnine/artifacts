import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { noteLinkEnd, standingYes, tallyAnswers } from '../lib/owner-signals.js';
import { startServer } from './helpers/server.js';

const ADMIN = { username: 'owner', password: 'owner-password-1234' };
const DAY = 24 * 60 * 60 * 1000;

async function signIn(srv) {
  const res = await fetch(`${srv.base}/api/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ADMIN),
  });
  const { csrf } = await res.json();
  const cookie = res.headers.get('set-cookie').split(';')[0];
  return (method, route, body) => fetch(`${srv.base}${route}`, {
    method, redirect: 'manual',
    headers: { Cookie: cookie, 'X-Artifacts-Csrf': csrf, ...(body !== undefined && { 'Content-Type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

// A reader with the pinned link: their cookie and the token the page carries.
async function reader(srv, slug, revision) {
  const made = await (await srv.api('POST', `/api/artifacts/${slug}/pins`, { expectedRevision: revision, feedback: true })).json();
  const link = new URL(made.url);
  const exchange = await fetch(`${srv.base}${link.pathname}${link.search}`, { redirect: 'manual' });
  const cookie = exchange.headers.get('set-cookie').split(';')[0];
  const page = await (await fetch(`${srv.base}${link.pathname}`, { headers: { Cookie: cookie } })).text();
  // The receipt reads the version by this id, which moved into the menu: once, and behind the three dots.
  assert.deepEqual(page.match(/id="pin(Date|End|Day)"/g).sort(), ['id="pinDate"', 'id="pinDay"', 'id="pinEnd"']);
  assert.ok(page.indexOf('id="menu"') < page.indexOf('id="pinDate"') && page.indexOf('id="pinDate"') < page.indexOf('</header>'));
  const token = /data-token="([^"]+)"/.exec(page)[1];
  return (body) => fetch(`${srv.base}${link.pathname}/feedback`, {
    method: 'POST', headers: { Cookie: cookie, 'X-Answer-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
}

test('a yes does not stand over an open request for changes to the same version', () => {
  const said = (at, decision, more) => ({ createdAt: at, decision, revision: 'r2', pinId: 'a', ...more });
  const stands = (list) => standingYes(list)?.createdAt ?? null;
  assert.equal(stands([said('2', 'looks-good'), said('1', 'needs-changes')]), '2', 'the same link said yes later');
  assert.equal(stands([said('1', 'needs-changes', { pinId: 'b', name: 'Tom' }), said('2', 'looks-good', { name: 'Priya' })]), null, 'somebody else still wants changes');
  assert.equal(stands([said('1', 'needs-changes', { pinId: 'b', revision: 'r1' }), said('2', 'looks-good')]), '2', 'that was about an earlier version');
  assert.equal(stands([said('1', 'looks-good'), said('2', undefined, { note: 'one more thing' })]), null, 'something was said after the yes');
});

test('answers and link ends reach the owner only, and move nothing else', async (t) => {
  const srv = await startServer({ ARTIFACTS_ADMIN_USERNAME: ADMIN.username, ARTIFACTS_ADMIN_PASSWORD: ADMIN.password, MAX_LIVE_FILES: '1' });
  t.after(() => srv.stop());
  const owner = await signIn(srv);
  const published = await (await owner('POST', '/api/artifacts', { slug: 'report', type: 'md', content: 'draft' })).json();
  const row = async (as = owner) => (await (await as('GET', '/api/artifacts')).json())[0];
  const record = async () => JSON.parse(await readFile(path.join(srv.dataDir, 'artifacts', 'report', 'meta.json'), 'utf8'));
  const key = async (scopes) => {
    const made = await (await srv.api('POST', '/api/keys', { name: scopes, scopes: [scopes] })).json();
    return (method, route) => fetch(`${srv.base}${route}`, { method, headers: { Authorization: `Bearer ${made.key}` } });
  };

  // The dashboard only showed the link of its own publish, so nothing was handed out yet.
  assert.equal((await row()).linkEndsAt, undefined);
  const before = await record();
  const served = async () => (await fetch(published.url, { redirect: 'manual' })).status;
  const link = await (await owner('GET', '/api/artifacts/report/link')).json();
  const open = await fetch(link.url, { redirect: 'manual' });
  const unlock = { Cookie: open.headers.get('set-cookie').split(';')[0] };
  const etag = async () => (await fetch(`${srv.base}/a/report`, { headers: unlock })).headers.get('etag');
  const tag = await etag();

  const send = await reader(srv, 'report', published.revision);
  assert.deepEqual(await (await send({ decision: 'looks-good' })).json(), { ok: true }, 'a visitor is told nothing about the owner');
  assert.equal((await send({ decision: 'needs-changes', note: 'Bigger total' })).status, 201);
  // The same answer again is one answer.
  assert.equal((await send({ decision: 'looks-good' })).status, 201);

  const seenByOwner = await row();
  assert.deepEqual([seenByOwner.answers.unread, seenByOwner.answers.yes, seenByOwner.answers.fresh], [2, 1, 1]);
  assert.ok(Math.abs(Date.parse(seenByOwner.linkEndsAt) - Date.now() - 30 * DAY) < 60_000);
  assert.equal((await record()).updatedAt, before.updatedAt);
  assert.equal(await etag(), tag);
  assert.equal(await served(), 302);
  assert.doesNotMatch(JSON.stringify((await record()).linkEnd), /\?k=|eyJ/);

  // Neither key learns them, from the list or from the answers.
  for (const scopes of ['read', 'publish']) {
    const as = await key(scopes);
    const theirs = await row(as);
    assert.equal(theirs.answers, undefined, scopes);
    assert.equal(theirs.linkEndsAt, undefined, scopes);
    assert.equal((await as('POST', '/api/artifacts/report/feedback/seen')).status, 401, scopes);
  }
  const agent = await (await (await key('publish'))('GET', '/api/artifacts/report/feedback')).json();
  assert.equal(agent.unread, undefined);
  assert.equal((await row()).answers.unread, 2, 'an agent reading is not the owner reading');

  // Reading marks them read, also on a full server, and a later answer counts again.
  const opened = await (await owner('GET', '/api/artifacts/report/feedback')).json();
  assert.equal(opened.unread, 2);
  assert.equal((await owner('POST', '/api/artifacts/report/feedback/seen', { read: opened.responses.at(-1).createdAt })).status, 200);
  assert.equal((await row()).answers, undefined);
  assert.equal((await send({ note: 'One more thing' })).status, 201);
  assert.equal((await row()).answers.unread, 1);
  assert.equal((await record()).updatedAt, before.updatedAt);

  // New links: the end of the old ones no longer counts.
  assert.equal((await owner('PATCH', '/api/artifacts/report', { rotateToken: true })).status, 200);
  assert.equal((await row()).linkEndsAt, undefined);
  // A key that changes the link gets one back, and that is handed out.
  assert.equal((await srv.api('PATCH', '/api/artifacts/report', { rotateToken: true, ttl: '3' })).status, 200);
  assert.ok(Date.parse((await row()).linkEndsAt) < Date.now() + 4 * DAY);
  // The dashboard says which of its links was copied.
  const until = new Date(Date.now() + 10 * DAY).toISOString();
  assert.equal((await owner('POST', '/api/artifacts/report/link/copied', { until })).status, 204);
  assert.equal((await row()).linkEndsAt, until);
  assert.equal((await owner('PATCH', '/api/artifacts/report', { visibility: 'public' })).status, 200);
  assert.equal((await row()).linkEndsAt, undefined);
});

test('a link end is written again only when it moved a day', () => {
  const meta = { visibility: 'private' };
  const now = Date.parse('2030-01-01T00:00:00.000Z');
  assert.equal(noteLinkEnd(meta, 'a:1', now + 30 * DAY, now), true);
  assert.equal(noteLinkEnd(meta, 'a:1', now + 30 * DAY + DAY - 1, now), false);
  assert.equal(noteLinkEnd(meta, 'a:1', now + DAY, now), false, 'a shorter link leaves the latest end');
  assert.equal(noteLinkEnd(meta, 'a:1', now + 31 * DAY, now), true);
  assert.equal(noteLinkEnd(meta, 'a:2', now + DAY, now), true, 'new links start over');
});

test('a record from an older version has nothing unread until a new answer', () => {
  const old = [{ createdAt: '2030-01-01T00:00:00.000Z' }, { createdAt: '2030-01-02T00:00:00.000Z' }];
  const meta = { feedbackCount: 2 };
  tallyAnswers(meta, old);
  assert.equal(meta.answers, undefined);
  tallyAnswers(meta, [...old, { createdAt: '2030-01-03T00:00:00.000Z', decision: 'looks-good' }], old);
  assert.deepEqual([meta.answers.unread, meta.answers.yes], [1, 1]);
});

test('a client is named only when everyone being reported typed the same name', () => {
  const at = (n) => `2030-01-0${n}T00:00:00.000Z`;
  const yes = (n, name) => ({ createdAt: at(n), decision: 'looks-good', ...(name && { name }) });
  const meta = { answers: {} };
  tallyAnswers(meta, [yes(1, 'Blue')]);
  assert.equal(meta.answers.by, 'Blue');
  tallyAnswers(meta, [yes(1, 'Blue'), yes(2, 'Amber')]);
  assert.equal(meta.answers.by, undefined, 'one of the two would be named for both');
});

test('the newest unread answer decides whether a card says changes are needed', () => {
  const at = (n) => `2030-01-0${n}T00:00:00.000Z`;
  const meta = { answers: {} };
  tallyAnswers(meta, [{ createdAt: at(1), decision: 'looks-good' }, { createdAt: at(2), decision: 'needs-changes' }]);
  assert.equal(meta.answers.no, true);
  tallyAnswers(meta, [{ createdAt: at(2), decision: 'needs-changes' }, { createdAt: at(3), decision: 'looks-good' }]);
  assert.equal(meta.answers.no, undefined, 'a later yes clears it');
});

test('counting unread answers avoids a full scan per answer and keeps the first tie', () => {
  let reads = 0;
  const list = Array.from({ length: 128 }, (_, i) => ({
    get createdAt() { reads++; return String(Math.min(i, 126)).padStart(3, '0'); },
    decision: i === 126 ? 'needs-changes' : 'looks-good',
  }));
  const meta = { answers: {} };
  tallyAnswers(meta, list);
  assert.equal(meta.answers.no, true);
  assert.ok(reads < list.length * 32, `read timestamps ${reads} times`);
});
