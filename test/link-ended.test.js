// A link whose date passed says so to its holder. Every other miss must stay the same answer, or a
// stranger learns which files are there.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';

import { signSession } from '../lib/auth.js';
import { startServer } from './helpers/server.js';

const PAST = '2000-01-01T00:00:00.000Z';
const HTML = { Accept: 'text/html' };

async function setup(t) {
  const srv = await startServer();
  t.after(() => srv.stop());
  const stored = async (file) => JSON.parse(await readFile(path.join(srv.dataDir, 'artifacts', file), 'utf8'));
  const view = async (url, headers = HTML) => {
    const res = await fetch(url, { headers, redirect: 'manual' });
    const kept = [...res.headers].filter(([name]) => !['date', 'etag'].includes(name));
    return { status: res.status, headers: kept, body: await res.text() };
  };
  const make = async (slug) => {
    const res = await srv.api('POST', '/api/artifacts', { slug, content: `<p>${slug}</p>` });
    assert.equal(res.status, 201);
    return (await res.json()).url;
  };
  const gone = await view(`${srv.base}/a/never-there`);
  assert.equal(gone.status, 404);
  return { srv, stored, view, make, gone };
}

test('a private link past its date says it ended, and no other miss changed', async (t) => {
  const { srv, stored, view, make, gone } = await setup(t);
  const urls = {};
  for (const slug of ['report', 'other', 'binned', 'removed', 'rotated', 'lapsed']) urls[slug] = await make(slug);
  const { sessionSecret } = await stored('auth.json');
  const claims = (slug) => JSON.parse(Buffer.from(new URL(urls[slug]).searchParams.get('k').split('.')[0], 'base64url'));
  const ended = (slug, key = sessionSecret) => `${srv.base}/a/${slug}?k=${signSession({ ...claims(slug), exp: Date.parse(PAST) }, key)}`;

  const page = await view(ended('report'));
  assert.equal(page.status, 410);
  assert.match(page.body, /data-state="expired"|This link has ended/);
  assert.equal((await view(ended('report'), {})).status, 410);
  assert.doesNotMatch((await view(ended('report'), {})).body, /report/);

  // The file's own end closes a key that still has days left.
  assert.equal((await srv.api('PATCH', '/api/artifacts/lapsed', { expiresAt: PAST })).status, 200);
  assert.equal((await view(urls.lapsed)).status, 410);

  assert.equal((await srv.api('POST', '/api/artifacts/binned/trash', {})).status, 200);
  assert.equal((await srv.api('DELETE', '/api/artifacts/removed')).status, 200);
  assert.equal((await srv.api('PATCH', '/api/artifacts/rotated', { rotateToken: true })).status, 200);
  const misses = {
    'a wrong key': ended('report', 'not-the-secret'),
    'the key of another file': `${srv.base}/a/report?k=${new URL(ended('other')).searchParams.get('k')}`,
    'a changed link': ended('rotated'),
    'a file in Trash': ended('binned'),
    'a deleted file': ended('removed'),
    'no file at all': `${srv.base}/a/never-there?k=${new URL(ended('report')).searchParams.get('k')}`,
  };
  for (const [what, url] of Object.entries(misses)) assert.deepEqual(await view(url), gone, what);
});

test('a pinned link past its date says it ended, before and after its copy is removed', async (t) => {
  const { srv, stored, view, make, gone } = await setup(t);
  for (const slug of ['report', 'off', 'binned', 'rotated', 'removed']) await make(slug);
  const pin = async (slug) => {
    const revision = (await srv.api('GET', `/api/artifacts/${slug}/source`)).headers.get('x-artifact-revision');
    const res = await srv.api('POST', `/api/artifacts/${slug}/pins`, { expectedRevision: revision });
    assert.equal(res.status, 201);
    return res.json();
  };
  const lapse = async (slug, id) => {
    const meta = await stored(`${slug}/meta.json`);
    meta.pins.find((p) => p.id === id).expiresAt = PAST;
    await writeFile(path.join(srv.dataDir, 'artifacts', slug, 'meta.json'), JSON.stringify(meta));
  };
  const links = {};
  for (const slug of ['report', 'off', 'binned', 'rotated', 'removed']) {
    links[slug] = await pin(slug);
    await lapse(slug, links[slug].id);
  }
  const revoked = await pin('report');
  assert.equal((await srv.api('DELETE', `/api/artifacts/report/pins/${revoked.id}`)).status, 200);
  assert.equal((await view(links.report.url)).status, 410);
  // Making another copy removes the ended one. What is left still answers for its link.
  const open = await pin('report');
  assert.equal((await stored('report/meta.json')).pins.length, 1);
  assert.equal((await view(links.report.url)).status, 410);

  assert.equal((await srv.api('PATCH', '/api/artifacts/off', { disabled: true })).status, 200);
  assert.equal((await srv.api('POST', '/api/artifacts/binned/trash', {})).status, 200);
  assert.equal((await srv.api('PATCH', '/api/artifacts/rotated', { rotateToken: true })).status, 200);
  assert.equal((await srv.api('DELETE', '/api/artifacts/removed')).status, 200);
  const key = (link) => new URL(link.url).searchParams.get('k');
  const at = (link, k) => `${link.url.split('?')[0]}?k=${k}`;
  const misses = {
    'a wrong key': at(links.report, key(links.report) + 'x'),
    'the key of another link': at(links.report, key(open)),
    'a revoked link': revoked.url,
    'a file turned off': links.off.url,
    'a file in Trash': links.binned.url,
    'a changed link': links.rotated.url,
    'a deleted file': links.removed.url,
  };
  const card = await view(`${srv.base}/a/_pins/never-there/00000000-0000-0000-0000-000000000000`);
  assert.equal(card.body, gone.body);
  for (const [what, url] of Object.entries(misses)) assert.deepEqual(await view(url), card, what);
});

test('the owner is told about a link that ended, and not about one that was taken away', async (t) => {
  const { srv, stored, make } = await setup(t);
  await make('report');
  const revision = (await srv.api('GET', '/api/artifacts/report/source')).headers.get('x-artifact-revision');
  const pin = async (name) => (await srv.api('POST', '/api/artifacts/report/pins', { expectedRevision: revision, name })).json();
  const [late, taken] = [await pin('Acme, June'), await pin('Sent by mistake')];
  assert.equal((await srv.api('DELETE', `/api/artifacts/report/pins/${taken.id}`)).status, 200);
  const meta = await stored('report/meta.json');
  meta.pins.find((p) => p.id === late.id).expiresAt = new Date(Date.now() - 1000).toISOString();
  await writeFile(path.join(srv.dataDir, 'artifacts', 'report', 'meta.json'), JSON.stringify(meta));

  const list = async () => (await srv.api('GET', '/api/artifacts/report/pins')).json();
  assert.deepEqual((await list()).ended.map((e) => [e.name, e.url]), [['Acme, June', undefined]]);
  await pin('Another');
  assert.deepEqual((await list()).ended.map((e) => e.name), ['Acme, June'], 'also once its copy is removed');
  assert.equal((await srv.api('PATCH', '/api/artifacts/report', { rotateToken: true })).status, 200);
  assert.deepEqual((await list()).ended, []);
});
