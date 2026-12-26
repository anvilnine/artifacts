// A cache in front of the server can drop `Range` from a player's request. The player then gets one
// long stream it cannot jump in, and Safari does not play it at all. So a player that asks without
// `Range` is sent to an address that caches pass on untouched.
import test from 'node:test';
import assert from 'node:assert/strict';

import AdmZip from 'adm-zip';

import { startServer } from './helpers/server.js';

test('a video player whose Range was dropped can still jump', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());

  const film = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from('<video src="clips/my%20film.mp4"></video>'));
  zip.addFile('clips/my film.mp4', film);
  zip.addFile('page.css', Buffer.from('body{}'));
  const made = await srv.api('POST', '/api/artifacts/zip?slug=film&visibility=private', zip.toBuffer(), { 'Content-Type': 'application/zip' });
  assert.equal(made.status, 201);
  const cookie = (await fetch((await made.json()).url, { redirect: 'manual' })).headers.get('set-cookie').split(';')[0];
  const ask = (path, headers = {}) => fetch(`${srv.base}${path}`, { redirect: 'manual', headers: { Cookie: cookie, ...headers } });
  const video = '/a/film/clips/my%20film.mp4';

  for (const player of [{ 'Sec-Fetch-Dest': 'video' }, { 'Sec-Fetch-Dest': 'audio' }, { 'User-Agent': 'AppleCoreMedia/1.0.0.22A (iPhone; U; CPU OS 18_0)' }]) {
    const sent = await ask(`${video}?v=2`, player);
    assert.equal(sent.status, 307, JSON.stringify(player));
    assert.equal(sent.headers.get('cache-control'), 'no-store');
    const to = sent.headers.get('location');
    assert.doesNotMatch(new URL(to, srv.base).pathname.split('/').pop(), /\./, 'caches keep files by their ending');

    const part = await ask(to, { ...player, Range: 'bytes=100-199' });
    assert.equal(part.status, 206);
    assert.equal(part.headers.get('content-type'), 'video/mp4');
    assert.equal(part.headers.get('content-range'), 'bytes 100-199/5000');
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), film.subarray(100, 200));

    // Whatever happens there, a player is never sent on a second time.
    assert.equal((await ask(to, player)).status, 200);
  }

  // Nothing changes for a player that kept its Range, a download, or another kind of file.
  assert.equal((await ask(video, { 'Sec-Fetch-Dest': 'video', Range: 'bytes=0-' })).status, 206);
  assert.equal((await ask(video)).status, 200);
  assert.equal((await ask('/a/film/page.css', { 'Sec-Fetch-Dest': 'video' })).status, 200);
  // The second address is as locked as the first, and exists only for sound and video.
  const locked = await fetch(`${srv.base}${video}/~play`, { redirect: 'manual' });
  assert.equal(locked.status, 404);
  assert.equal((await ask('/a/film/page.css/~play')).status, 404);
  assert.equal((await ask('/a/film/clips/gone.mp4/~play')).status, 404);
  assert.equal((await ask('/a/film/clips/gone.mp4', { 'Sec-Fetch-Dest': 'video' })).status, 404);
});
