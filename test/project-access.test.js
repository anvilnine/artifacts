import test from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from './helpers/server.js';

test('shared unlocks stay in one project and follow the live epochs of all members', async (t) => {
  const s = await startServer();
  t.after(() => s.stop());
  const path = 'Photos/Trip';
  async function publish(slug, props = {}) {
    const response = await s.api('POST', '/api/artifacts', { slug, project: path, content: slug, ...props });
    assert.equal(response.status, 201);
    return (await response.json()).url;
  }
  const gallery = await publish('gallery');
  await publish('beach');
  await publish('city');
  await publish('nested', { project: path + '/Extra' });
  const visible = await publish('open', { visibility: 'public' });
  const mode = async (access) => {
    const saved = await s.api('PUT', '/api/projects/access', { path, access });
    assert.equal(saved.status, 200);
  };
  const unlock = async (url) => {
    const response = await fetch(url, { redirect: 'manual' });
    assert.equal(response.status, 302);
    return response.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
  };
  const view = async (cookie, slug = 'beach') =>
    (await fetch(s.base + '/a/' + slug + '/source', { headers: { cookie } })).status;
  const patch = async (slug, body) => {
    const response = await s.api('PATCH', '/api/artifacts/' + slug, body);
    assert.equal(response.status, 200);
    return (await response.json()).url;
  };
  assert.equal(await view(await unlock(gallery)), 404);
  await mode('shared');
  assert.equal((await fetch(visible)).headers.get('set-cookie'), null);
  let cookie = await unlock(gallery);
  assert.equal(await view(cookie), 200);
  assert.equal(await view(cookie, 'nested'), 404);
  assert.equal(await view(cookie, 'city'), 200);
  await patch('city', { rotateToken: true });
  assert.equal(await view(cookie), 404);
  assert.equal(await view(cookie, 'city'), 404);
  cookie = await unlock(gallery);
  await patch('beach', { rotateToken: true });
  assert.equal(await view(cookie), 404);
  cookie = await unlock(gallery);
  const fresh = await patch('gallery', { rotateToken: true });
  assert.equal(await view(cookie), 404);
  assert.equal((await fetch(gallery, { redirect: 'manual' })).status, 404);
  cookie = await unlock(fresh);
  await mode('separate');
  assert.equal(await view(cookie), 404);
  assert.equal(await view(cookie, 'gallery'), 200);
  await mode('shared');
  assert.equal(await view(cookie), 404);
  for (const [change, undo] of [
    [{ disabled: true }, { disabled: false }],
    [{ expiresAt: '2000-01-01' }, { expiresAt: null }],
    [{ project: 'Elsewhere' }, { project: path }],
    [{ visibility: 'public' }, { visibility: 'private' }],
  ]) {
    cookie = await unlock((await (await s.api('GET', '/api/artifacts/gallery/link')).json()).url);
    await patch('gallery', change);
    assert.equal(await view(cookie), 404);
    await patch('gallery', undo);
  }
  cookie = await unlock((await (await s.api('GET', '/api/artifacts/gallery/link')).json()).url);
  assert.equal((await s.api('DELETE', '/api/artifacts/gallery')).status, 200);
  assert.equal(await view(cookie), 404);
  await publish('gallery');
  assert.equal(await view(cookie), 404);
});
