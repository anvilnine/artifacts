import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import AdmZip from 'adm-zip';
import { fixture } from './helpers/app-builds.js';
import { startServer } from './helpers/server.js';

function site() {
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from('<p>private site</p>'));
  zip.addFile('assets/data.txt', Buffer.from('private data'));
  return zip.toBuffer();
}

const zipHeaders = { 'Content-Type': 'application/zip' };

// Each case has its own server, so four run at once.
describe('private access', { concurrency: 4 }, () => {
  test('only a live dashboard session can open private views without an unlock', async (t) => {
    const admin = { username: 'owner', password: 'test-owner-password' };
    const srv = await startServer({ ARTIFACTS_ADMIN_USERNAME: admin.username, ARTIFACTS_ADMIN_PASSWORD: admin.password });
    t.after(() => srv.stop());
    const login = await srv.api('POST', '/api/auth/login', admin);
    assert.equal(login.status, 200);
    const { csrf } = await login.json();
    const cookie = login.headers.get('set-cookie').split(';')[0];

    assert.equal((await srv.api('POST', '/api/artifacts/zip?slug=site', site(), zipHeaders)).status, 201);
    assert.equal((await srv.api('POST', '/api/artifacts/app?slug=build', fixture('sample.apk'))).status, 201);
    assert.equal((await srv.api('POST', '/api/artifacts', { slug: 'page', content: 'private page', frame: true })).status, 201);

    const view = (path, headers = {}) => fetch(srv.base + path, { headers, redirect: 'manual' });
    const missing = await (await view('/a/missing')).text();
    for (const path of ['/a/site/', '/a/site/?raw=1', '/a/site/assets/data.txt', '/a/page', '/a/page?raw=1',
      '/a/page/source', '/a/build', '/a/build/app.apk']) {
      for (const headers of [{}, { cookie: cookie + 'x' }]) {
        const locked = await view(path, headers);
        assert.equal(locked.status, 404, path);
        assert.equal(await locked.text(), missing, path);
      }
      const open = await view(path, { cookie });
      assert.equal(open.status, 200, path);
      assert.equal(open.headers.get('cache-control'), 'private, no-cache', path);
      if (path === '/a/page') assert.match(await open.text(), /<iframe/);
      if (path === '/a/page?raw=1') assert.equal(await open.text(), 'private page');
      if (path === '/a/site/assets/data.txt') assert.equal(await open.text(), 'private data');
    }

    assert.equal((await srv.api('PATCH', '/api/artifacts/site', { disabled: true })).status, 200);
    assert.equal((await view('/a/site/assets/data.txt', { cookie })).status, 404);
    assert.equal((await srv.api('PATCH', '/api/artifacts/page', { expiresAt: '2000-01-01T00:00:00Z' })).status, 200);
    assert.equal((await view('/a/page', { cookie })).status, 410);
    assert.equal((await view('/a/page')).status, 404);

    const logout = await fetch(srv.base + '/api/auth/logout', { method: 'POST', headers: { cookie, 'X-Artifacts-Csrf': csrf } });
    assert.equal(logout.status, 200);
    assert.equal((await view('/a/build', { cookie })).status, 404);
  });

  function expiry(url) {
    const body = new URL(url).searchParams.get('k').split('.')[0];
    return JSON.parse(Buffer.from(body, 'base64url')).exp;
  }

  test('publish, deploy and rotate respect the requested link lifetime and the server cap', async (t) => {
    const srv = await startServer({ CAP_TOKEN_MAX_TTL_DAYS: '90' });
    t.after(() => srv.stop());
    const start = Date.now();
    const checkLink = async (response, days) => {
      assert.ok(response.ok, String(response.status));
      const { url } = await response.json();
      const issued = expiry(url) - days * 86400000;
      assert.ok(issued >= start && issued <= Date.now(), `expected a ${days}-day link`);
      assert.equal((await fetch(url, { redirect: 'manual' })).status, 302);
      return url;
    };
    const route = '/api/artifacts/report';
    const original = await checkLink(await srv.api('POST', '/api/artifacts', { slug: 'report', content: 'x', ttl: '60' }), 60);
    await checkLink(await srv.api('POST', '/api/artifacts/zip?ttl=never', site(), zipHeaders), 90);
    await checkLink(await srv.api('POST', '/api/artifacts/app?ttl=3', fixture('sample.apk')), 3);

    const rotate = (ttl) => srv.api('PATCH', route, { rotateToken: true, ttl });
    assert.equal((await rotate('0')).status, 400);
    assert.equal((await rotate('bad')).status, 400);
    assert.equal((await fetch(original, { redirect: 'manual' })).status, 302, 'invalid TTL rotated the link');
    await checkLink(await rotate('150'), 90);
    assert.equal((await fetch(original, { redirect: 'manual' })).status, 404);
  });

  test('an uncapped never link is still revocable', async (t) => {
    const srv = await startServer({ CAP_TOKEN_MAX_TTL_DAYS: 'never' });
    t.after(() => srv.stop());
    const published = await srv.api('POST', '/api/artifacts', { slug: 'guide', content: 'guide', ttl: 'never' });
    assert.equal(published.status, 201);
    const { url } = await published.json();
    assert.equal(expiry(url), Number.MAX_SAFE_INTEGER);
    assert.equal((await fetch(url, { redirect: 'manual' })).status, 302);
    assert.equal((await srv.api('PATCH', '/api/artifacts/guide', { rotateToken: true })).status, 200);
    assert.equal((await fetch(url, { redirect: 'manual' })).status, 404);
  });

  test('changing visibility revokes the previous link and unlock, even after switching back', async (t) => {
    const s = await startServer();
    t.after(() => s.stop());
    const route = '/api/artifacts/notes';
    const { url } = await (await s.api('POST', '/api/artifacts', { slug: 'notes', content: 'private' })).json();
    const cookie = (await fetch(url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
    const check = async (status) => {
      assert.equal((await fetch(url, { redirect: 'manual' })).status, status);
      assert.equal((await fetch(s.base + '/a/notes/source', { headers: { cookie } })).status, 404);
    };
    assert.equal((await s.api('PATCH', route, { visibility: 'password', password: 'new-password' })).status, 200);
    await check(401);
    assert.equal((await s.api('PUT', route, { visibility: 'private', content: 'changed' })).status, 200);
    await check(404);
  });

  test('only an Undo of going public brings sent private links back, and none that were closed on purpose', async (t) => {
    const s = await startServer();
    t.after(() => s.stop());
    const route = '/api/artifacts/notes';
    const { url } = await (await s.api('POST', '/api/artifacts', { slug: 'notes', content: 'private' })).json();
    const set = async (body) => (await s.api('PATCH', route, body)).json();
    const status = async (link) => (await fetch(link, { redirect: 'manual' })).status;

    await set({ visibility: 'public' });
    assert.equal((await set({ visibility: 'private', undo: true })).linksRestored, true);
    assert.equal(await status(url), 302);

    await set({ visibility: 'public' });
    await set({ visibility: 'private' });
    assert.equal(await status(url), 404, 'private again by choice keeps the links ended');

    // Ended by the line above, so a later Undo must not reach back to them.
    const second = (await (await s.api('GET', route + '/link')).json()).url;
    await set({ visibility: 'public' });
    await set({ visibility: 'password', password: 'new-password' });
    await set({ visibility: 'public' });
    assert.equal((await set({ visibility: 'private', undo: true })).linksRestored, undefined);
    assert.equal(await status(second), 404, 'a password in between ends the hold');

    const third = (await (await s.api('GET', route + '/link')).json()).url;
    await set({ rotateToken: true });
    await set({ visibility: 'public' });
    await set({ visibility: 'private', undo: true });
    assert.equal(await status(third), 404, 'a changed link stays ended');
  });
});
