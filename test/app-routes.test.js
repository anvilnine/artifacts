// App builds over HTTP: upload, the install page, the token that lets iOS's install daemon and
// Android download managers fetch a gated build with no cookie, and the doors that keep a build
// from being lost to a JSON publish.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { tmpDir } from './helpers/tmp.js';

import AdmZip from 'adm-zip';

import { parsePlist } from '../lib/plist.js';
import { startServer } from './helpers/server.js';
import { fixture, makeIpa } from './helpers/app-builds.js';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15';

// The server's BASE_URL is https so the Install button renders, while the test talks to it over
// plain http on localhost. Links it hands out are mapped back onto the real address.
function local(srv, url) {
  return url.replace('https://dk.test', srv.base);
}

test('app builds: upload, page, private install flow, replace and refusals', async (t) => {
  const srv = await startServer({ BASE_URL: 'https://dk.test' });
  t.after(() => srv.stop());
  // startServer polls BASE_URL-independent /healthz, so srv.base is the real address.

  // ---- upload ----
  const apk = await srv.api('POST', '/api/artifacts/app?slug=kiln-apk&visibility=public', fixture('sample.apk'));
  assert.equal(apk.status, 201);
  const apkOut = await apk.json();
  assert.equal(apkOut.type, 'apk');
  assert.equal(apkOut.app.version, '2.3.1');

  // The JSON publish path refuses an app type rather than taking base64 it was never built for.
  const json = await srv.api('POST', '/api/artifacts', { type: 'ipa', content: 'eA==' });
  assert.equal(json.status, 400);
  assert.match((await json.json()).error, /POST \/api\/artifacts\/app/);

  // A file that is not a build is a 400 with a reason.
  const junk = await srv.api('POST', '/api/artifacts/app', Buffer.from('hello'));
  assert.equal(junk.status, 400);
  assert.match((await junk.json()).error, /zip archives/);

  // ---- public APK: page and download ----
  const page = await fetch(`${srv.base}/a/kiln-apk`);
  assert.equal(page.status, 200);
  const html = await page.text();
  assert.match(html, /Kiln Demo/);
  assert.match(html, /href="\/a\/kiln-apk\/Kiln-Demo-2\.3\.1\.apk\?build=[0-9a-f]{12}" download/);
  // Never framed, even though frames default on.
  assert.doesNotMatch(html, /\?raw=1/);
  const dl = await fetch(`${srv.base}/a/kiln-apk/Kiln-Demo-2.3.1.apk`);
  assert.equal(dl.status, 200);
  assert.equal(dl.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(dl.headers.get('content-disposition'), 'attachment; filename="Kiln-Demo-2.3.1.apk"');
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), fixture('sample.apk'));
  assert.equal((await fetch(`${srv.base}/a/kiln-apk/app.apk`)).status, 200);
  assert.equal((await fetch(`${srv.base}/a/kiln-apk/manifest.plist`)).status, 404);
  assert.equal((await fetch(`${srv.base}/a/kiln-apk/other.bin`)).status, 404);

  // ---- private IPA: the install daemon's path, with no cookie anywhere ----
  const ipaBytes = makeIpa();
  const ipa = await srv.api('POST', '/api/artifacts/app?slug=kiln-ipa&visibility=private', ipaBytes);
  assert.equal(ipa.status, 201);
  const { url } = await ipa.json();

  const exchange = await fetch(local(srv, url), { redirect: 'manual' });
  assert.equal(exchange.status, 302);
  const cookie = exchange.headers.get('set-cookie').split(';')[0];
  const ipaRead = await fetch(`${srv.base}/a/kiln-ipa`, { headers: { Cookie: cookie, 'User-Agent': IPHONE } });
  const ipaPage = await ipaRead.text();
  assert.match(ipaPage, /<body class="p-ios /);
  const itms = ipaPage.match(/href="(itms-services:[^"]+)"/)[1].replace(/&amp;/g, '&');
  const manifestUrl = decodeURIComponent(itms.split('url=')[1]);
  assert.match(manifestUrl, /^https:\/\/dk\.test\/a\/kiln-ipa\/manifest\.plist\?t=/);

  const manifestRes = await fetch(local(srv, manifestUrl), { headers: { 'If-None-Match': '*' } });
  assert.equal(manifestRes.status, 200);
  assert.equal(manifestRes.headers.get('cache-control'), 'no-store');
  const manifest = parsePlist(Buffer.from(await manifestRes.arrayBuffer()));
  assert.equal(manifest.items[0].metadata['bundle-identifier'], 'com.example.kiln');
  const ipaUrl = manifest.items[0].assets[0].url;
  assert.match(ipaUrl, /^https:\/\/dk\.test\/a\/kiln-ipa\/Kiln-Demo-2\.3\.1\.ipa\?t=/);
  const ipaRes = await fetch(local(srv, ipaUrl));
  assert.equal(ipaRes.status, 200);
  assert.equal(ipaRes.headers.get('cache-control'), 'private, no-cache');
  assert.deepEqual(Buffer.from(await ipaRes.arrayBuffer()), ipaBytes);

  // Without a token or a cookie, a gated build answers like a missing slug.
  assert.equal((await fetch(`${srv.base}/a/kiln-ipa/app.ipa`)).status, 404);
  assert.equal((await fetch(`${srv.base}/a/kiln-ipa/app.ipa?t=forged.token`)).status, 404);
  // The install token opens the build's files and nothing else: not the page, not /source.
  const token = new URL(ipaUrl).searchParams.get('t');
  assert.equal((await fetch(`${srv.base}/a/kiln-ipa?t=${encodeURIComponent(token)}`)).status, 404);
  assert.equal((await fetch(`${srv.base}/a/kiln-ipa/source?t=${encodeURIComponent(token)}`)).status, 404);
  // A token for one slug does not open another.
  assert.equal((await fetch(`${srv.base}/a/kiln-apk/app.apk?t=${encodeURIComponent(token)}`)).status, 200); // public anyway
  const other = await srv.api('POST', '/api/artifacts/app?slug=kiln-ipa-2&visibility=private', makeIpa());
  assert.equal(other.status, 201);
  assert.equal((await fetch(`${srv.base}/a/kiln-ipa-2/app.ipa?t=${encodeURIComponent(token)}`)).status, 404);

  // Rotate link revokes install tokens with everything else.
  const rot = await srv.api('PATCH', '/api/artifacts/kiln-ipa', { rotateToken: true });
  assert.equal(rot.status, 200);
  assert.equal((await fetch(local(srv, ipaUrl))).status, 404);

  // ---- replace the build, keep the link ----
  const before = await (await srv.api('GET', '/api/artifacts')).json();
  const epochLink = (await (await srv.api('GET', '/api/artifacts/kiln-ipa/link')).json()).url;
  const rep = await srv.api('PUT', '/api/artifacts/kiln-ipa/app', fixture('sample.apk'));
  assert.equal(rep.status, 200);
  const after = await (await srv.api('GET', '/api/artifacts')).json();
  const row = after.find((a) => a.slug === 'kiln-ipa');
  assert.equal(row.type, 'apk');
  assert.equal(row.visibility, 'private');
  assert.equal(row.createdAt, before.find((a) => a.slug === 'kiln-ipa').createdAt);
  // The link handed out before the swap still opens the page.
  assert.equal((await fetch(local(srv, epochLink), { redirect: 'manual' })).status, 302);

  // A JSON replace with no type would turn the build into html; it is refused instead.
  const lossy = await srv.api('PUT', '/api/artifacts/kiln-ipa', { content: '<p>x</p>' });
  assert.equal(lossy.status, 400);
  assert.match((await lossy.json()).error, /PUT \/api\/artifacts\/kiln-ipa\/app/);

  // An open page finds out that its build was replaced from this header, also on a link that is gone.
  const seen = ipaRead.headers.get('x-artifact-build');
  assert.match(seen, /^[0-9a-f]{64}$/);
  const stale = await fetch(local(srv, epochLink), { redirect: 'manual' });
  const reopened = { headers: { Cookie: stale.headers.get('set-cookie').split(';')[0] } };
  for (const at of ['', '/Kiln-Demo-2.3.1.ipa']) {
    assert.match((await fetch(`${srv.base}/a/kiln-ipa${at}`, reopened)).headers.get('x-artifact-build'), new RegExp(`^(?!${seen})[0-9a-f]{64}$`));
  }
  assert.equal((await fetch(`${srv.base}/a/kiln-ipa/app.apk`)).headers.get('x-artifact-build'), null);

  // Recovering an IPA after an APK must return the original bytes without reviving its install token.
  const history = '/api/artifacts/kiln-ipa/versions';
  const { versions } = await (await srv.api('GET', history)).json();
  const restore = await srv.api('POST', history + '/' + versions[0].id + '/restore');
  assert.equal(restore.status, 200);
  const recovered = await srv.api('GET', '/api/artifacts/kiln-ipa/source');
  assert.deepEqual(Buffer.from(await recovered.arrayBuffer()), ipaBytes);
  assert.equal((await fetch(local(srv, ipaUrl))).status, 404);

  // Notes describe one build: a new build drops them, and restoring the old one brings them back.
  const setNotes = (slug, releaseNotes) => srv.api('PATCH', `/api/artifacts/${slug}`, { releaseNotes });
  const notesOf = async (slug) => (await (await srv.api('GET', '/api/artifacts')).json()).find((a) => a.slug === slug).app.releaseNotes;
  assert.equal((await setNotes('kiln-ipa', 'Fixed <b>login</b>\r\nFaster start')).status, 200);
  assert.equal((await setNotes('kiln-ipa', 'x'.repeat(4001))).status, 400);
  assert.equal(await notesOf('kiln-ipa'), 'Fixed <b>login</b>\nFaster start');
  assert.equal((await srv.api('PUT', '/api/artifacts/kiln-ipa/app', fixture('sample.apk'))).status, 200);
  assert.equal(await notesOf('kiln-ipa'), undefined);
  const withNotes = (await (await srv.api('GET', history)).json()).versions[0];
  assert.equal((await srv.api('POST', `${history}/${withNotes.id}/restore`)).status, 200);
  assert.equal(await notesOf('kiln-ipa'), 'Fixed <b>login</b>\nFaster start');
  const noted = await srv.api('PUT', '/api/artifacts/kiln-ipa/app?releaseNotes=Second+build', makeIpa());
  assert.equal(noted.status, 200);

  // A visitor's page shares a private build for no longer than their own access lasts.
  const short = await srv.api('PATCH', '/api/artifacts/kiln-ipa', { rotateToken: true, ttl: 1 });
  const opened = await fetch(local(srv, (await short.json()).url), { redirect: 'manual' });
  const visitor = opened.headers.get('set-cookie').split(';')[0];
  const shared = await (await fetch(`${srv.base}/a/kiln-ipa`, { headers: { Cookie: visitor } })).text();
  assert.match(shared, /Second build/);
  const key = shared.match(/data-url="[^"]*\?k=([^."]+)/)[1];
  const { exp } = JSON.parse(Buffer.from(key, 'base64url'));
  assert.ok(exp > Date.now() && exp <= Date.now() + 24 * 60 * 60 * 1000);

  // A build cannot replace a page.
  assert.equal((await srv.api('POST', '/api/artifacts', { slug: 'a-page', content: '<p>x</p>' })).status, 201);
  const overPage = await srv.api('PUT', '/api/artifacts/a-page/app', fixture('sample.apk'));
  assert.equal(overPage.status, 400);
  assert.equal((await setNotes('a-page', 'x')).status, 400);
  assert.equal((await srv.api('PUT', '/api/artifacts/nope-nope/app', fixture('sample.apk'))).status, 404);

  // On the checked route, a refused build leaves the file, its notes and its history alone.
  const guarded = (slug, build, route = 'app/installable') => srv.api('PUT', `/api/artifacts/${slug}/${route}?releaseNotes=New`, build);
  const state = async () => JSON.stringify([(await (await srv.api('GET', '/api/artifacts')).json()).find((a) => a.slug === 'kiln-ipa'), await (await srv.api('GET', history)).json()]);
  const kept = await state();
  const expired = makeIpa({ profile: { kind: 'adhoc', expiresAt: '2020-01-01T00:00:00Z' } });
  const refused = await guarded('kiln-ipa', expired);
  assert.equal(refused.status, 422);
  assert.equal((await refused.json()).reason, 'build_not_installable');
  assert.equal((await guarded('kiln-ipa', expired, 'app/installed')).status, 404);
  assert.equal((await guarded('kiln-ipa', expired, 'app/installable/')).status, 422);
  assert.equal(await state(), kept);
  assert.equal((await (await guarded('kiln-ipa', makeIpa())).json()).installCheck, 'no_known_blocker');
  assert.equal((await (await guarded('kiln-ipa', fixture('sample.apk'))).json()).installCheck, 'not_checked');
  assert.equal((await guarded('kiln-ipa', expired, 'app')).status, 200);

  // A copy brings the build and what was read from it.
  const dup = await srv.api('POST', '/api/artifacts/kiln-apk/duplicate', { slug: 'kiln-apk-copy' });
  assert.equal(dup.status, 201);
  const copy = (await (await srv.api('GET', '/api/artifacts')).json()).find((a) => a.slug === 'kiln-apk-copy');
  assert.equal(copy.app.id, 'com.example.kiln');
  assert.equal((await fetch(`${srv.base}/a/kiln-apk-copy/app.apk`)).status, 200);
});

test('app builds: APP_MAX_MB caps the body with a 413 that names the limit', async (t) => {
  const srv = await startServer({ APP_MAX_MB: '1' });
  t.after(() => srv.stop());
  const res = await srv.api('POST', '/api/artifacts/app', Buffer.alloc(2 * 1024 * 1024, 1));
  assert.equal(res.status, 413);
  assert.match((await res.json()).error, /limit on this request is 1 mb/i);
});

test('app builds: an AAB can publish a gated universal APK alongside the bundle', async (t) => {
  const dir = await tmpDir('dropkiln-bundletool-test-');
  t.after(() => rm(dir, { recursive: true, force: true }));
  const aab = fixture('sample.aab');
  const apk = fixture('sample.apk');
  const output = new AdmZip();
  output.addFile('universal.apk', apk);
  await writeFile(path.join(dir, 'bundletool.jar'), output.toBuffer());
  await writeFile(path.join(dir, 'test.p12'), 'test keystore');
  await writeFile(path.join(dir, 'password'), 'test password');
  await writeFile(path.join(dir, 'java'), `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const value = (flag) => args.find((arg) => arg.startsWith(flag + '='))?.slice(flag.length + 1);
if (!args.includes('build-apks') || value('--mode') !== 'universal' || value('--ks-key-alias') !== 'test') process.exit(1);
if (!fs.readFileSync(value('--bundle')).equals(Buffer.from('${aab.toString('base64')}', 'base64'))) process.exit(1);
fs.copyFileSync(args[args.indexOf('-jar') + 1], value('--output'));
`, { mode: 0o700 });

  const srv = await startServer({
    PATH: `${dir}${path.delimiter}${process.env.PATH}`,
    BUNDLETOOL_JAR: path.join(dir, 'bundletool.jar'),
    AAB_KEYSTORE: path.join(dir, 'test.p12'),
    AAB_KEY_ALIAS: 'test',
    AAB_KEYSTORE_PASSWORD_FILE: path.join(dir, 'password'),
  });
  t.after(() => srv.stop());

  const root = `${srv.base}/a/bundle`;
  const upload = await srv.api('POST', '/api/artifacts/app?slug=bundle&type=aab&visibility=private', aab);
  assert.equal(upload.status, 201);
  const { url, type } = await upload.json();
  assert.equal(type, 'aab');
  assert.equal((await fetch(`${root}/universal.apk`)).status, 404);
  const unlocked = await fetch(url, { redirect: 'manual' });
  const cookie = unlocked.headers.get('set-cookie').split(';')[0];
  const headers = { Cookie: cookie, 'User-Agent': 'Mozilla/5.0 (Android)' };
  const page = await (await fetch(root, { headers })).text();
  assert.match(page, /Download APK/);
  const apkUrl = page.match(/href="(\/a\/bundle\/universal\.apk\?t=[^"]+)"/)?.[1];
  assert.ok(apkUrl);
  const download = await fetch(`${srv.base}${apkUrl}`);
  assert.equal(download.headers.get('content-type'), 'application/vnd.android.package-archive');
  assert.equal(download.headers.get('cache-control'), 'private, no-cache');
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), apk);
  assert.deepEqual(Buffer.from(await (await fetch(`${root}/source`, { headers })).arrayBuffer()), aab);
  assert.deepEqual(Buffer.from(await (await fetch(`${root}/app.aab`, { headers })).arrayBuffer()), aab);

  const rejected = new AdmZip(aab);
  rejected.addFile('broken.txt', Buffer.from('invalid bundle'));
  const failed = await srv.api('PUT', '/api/artifacts/bundle/app', rejected.toBuffer());
  assert.equal(failed.status, 422);
  assert.deepEqual(Buffer.from(await (await fetch(`${srv.base}${apkUrl}`)).arrayBuffer()), apk);
  assert.deepEqual(Buffer.from(await (await fetch(`${root}/source`, { headers })).arrayBuffer()), aab);

  // A converter that cannot run is a 500 on its own, and a refusal with the check on.
  const guard = '/api/artifacts/bundle/app/installable';
  assert.equal((await srv.api('PUT', guard, rejected.toBuffer())).status, 422);
  await rm(path.join(dir, 'password'));
  assert.equal((await srv.api('PUT', '/api/artifacts/bundle/app', aab)).status, 500);
  const broken = await srv.api('PUT', guard, aab);
  assert.equal(broken.status, 422);
  assert.equal((await broken.json()).reason, 'build_not_installable');
  assert.deepEqual(Buffer.from(await (await fetch(`${srv.base}${apkUrl}`)).arrayBuffer()), apk);

  const copy = await srv.api('POST', '/api/artifacts/bundle/duplicate', { slug: 'bundle-copy', visibility: 'public' });
  assert.equal(copy.status, 201);
  assert.deepEqual(Buffer.from(await (await fetch(`${srv.base}/a/bundle-copy/universal.apk`)).arrayBuffer()), apk);
  assert.equal((await srv.api('PUT', '/api/artifacts/bundle/app', apk)).status, 200);
  assert.equal((await fetch(`${srv.base}${apkUrl}`)).status, 404);
  assert.equal((await fetch(`${root}/app.apk`, { headers })).status, 200);
});
