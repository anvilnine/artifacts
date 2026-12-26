// A one-time download address: it must work once, briefly, and only for the sign-in that asked.
import test from 'node:test';
import assert from 'node:assert/strict';

import { DOWNLOAD_TICKET_MS, issueDownloadTicket, takeDownloadTicket } from '../lib/download-ticket.js';
import { startServer } from './helpers/server.js';

const ADMIN = { username: 'dl-admin', password: 'dl-admin-password' };

test('a ticket stops working after its time', () => {
  const at = 1_000_000;
  const ticket = issueDownloadTicket('cookie', '/api/export', at);
  const take = (now) => takeDownloadTicket(ticket, { session: 'cookie', path: '/api/export', spent: new Map(), now });
  assert.equal(take(at + DOWNLOAD_TICKET_MS), false);
  assert.equal(take(at + DOWNLOAD_TICKET_MS - 1), true);
});

test('a download address works once, for its own file and its own sign-in', async (t) => {
  const srv = await startServer({ ARTIFACTS_ADMIN_USERNAME: ADMIN.username, ARTIFACTS_ADMIN_PASSWORD: ADMIN.password });
  t.after(() => srv.stop());
  assert.equal((await srv.api('POST', '/api/artifacts', { slug: 'off-file', content: '<p>mine</p>' })).status, 201);
  assert.equal((await srv.api('PATCH', '/api/artifacts/off-file', { disabled: true })).status, 200);

  const signIn = async () => {
    const res = await fetch(`${srv.base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(ADMIN) });
    const { csrf } = await res.json();
    return { Cookie: res.headers.get('set-cookie').split(';')[0], 'X-Artifacts-Csrf': csrf };
  };
  const post = (who, route, body) => fetch(srv.base + route, { method: 'POST', headers: { ...who, 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const address = async (who, body) => (await (await post(who, '/api/downloads', body)).json()).url;
  // A browser's download carries the cookie and no CSRF header.
  const get = (url, who) => fetch(srv.base + url, { headers: who ? { Cookie: who.Cookie } : {} });
  const mine = await signIn();
  const other = await signIn();

  const url = await address(mine, { what: 'file', slug: 'off-file' });
  assert.equal((await get(url, other)).status, 401, 'another sign-in used it');
  assert.equal((await get(url)).status, 401, 'no sign-in used it');
  assert.equal((await get(url.replace('/api/artifacts/off-file/source', '/api/export'), mine)).status, 401, 'it opened something else');
  const first = await get(url, mine);
  assert.equal(await first.text(), '<p>mine</p>');
  assert.match(first.headers.get('content-disposition'), /^attachment/);
  assert.equal((await get(url, mine)).status, 401, 'it worked twice');

  // "Sign out here" leaves the other sign-in alone. Signing out everywhere ends a waiting address.
  assert.equal((await post(mine, '/api/auth/logout', { here: true })).status, 200);
  const waiting = await address(other, { what: 'everything' });
  assert.equal((await post(other, '/api/auth/logout', {})).status, 200);
  assert.equal((await get(waiting, other)).status, 401, 'it outlived the sign-out');
});
