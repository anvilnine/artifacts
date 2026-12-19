// Optional browser regression check: run from the repo with Playwright and Chromium installed.
import { chromium } from 'playwright';
import AdmZip from 'adm-zip';
import {startServer, TEST_KEY} from '../test/helpers/server.js';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {execFileSync} from 'node:child_process';
const s=await startServer({ARTIFACTS_ADMIN_USERNAME:'local-admin', ARTIFACTS_ADMIN_PASSWORD:'local-password-123'});
let b;
try {
  b=await chromium.launch();
  const ctx=await b.newContext();
  for(const visibility of ['private','password','public']){
    const slug='browser-'+visibility;
    assert.equal((await s.api('POST','/api/artifacts',{slug,type:'html',visibility,password:visibility==='password'?'local-fixture-pass':undefined,content:'<p>'+slug+'</p>',frame:false})).status,201);
    assert.equal(execFileSync(process.execPath,['cli.js','source',slug,'--url',s.base,'--key',TEST_KEY],{encoding:'utf8'}),'<p>'+slug+'</p>');
  }
  const zip = new AdmZip();
  zip.addFile('index.html', Buffer.from('<p>private zip</p><img src="asset.svg">'));
  zip.addFile('asset.svg', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="2" height="2"/>'));
  assert.equal((await s.api('POST', '/api/artifacts/zip?slug=browser-zip', zip.toBuffer(), {
    'Content-Type': 'application/zip',
  })).status, 201);
  const apk = 'test/fixtures/app/sample.apk';
  assert.equal((await s.api('POST', '/api/artifacts/app?slug=sample&visibility=public', readFileSync(apk), {
    'Content-Type': 'application/octet-stream',
  })).status, 201);
  const p=await ctx.newPage(); await p.goto(s.base);
  await p.setViewportSize({ width: 320, height: 640 });
  await p.waitForSelector('#lockSubmit');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.route('**/api/artifacts', route => route.fulfill({ status: 503 }), { times: 1 });
  await p.locator('#lockUser').fill('local-admin'); await p.locator('#lockPass').fill('local-password-123'); await p.locator('#lockSubmit').click();
  await p.click('[data-reload]');
  await p.waitForSelector('[data-s="browser-private"]');
  await p.locator('input[name=view][value=list]').check();
  for(const visibility of ['private','password','public']){
    const slug='browser-'+visibility;
    const opened=ctx.waitForEvent('page');
    await p.locator(`[data-open="${slug}"]`).click();
    const tab=await opened;
    await tab.waitForURL('**/a/'+slug); await tab.locator('p',{hasText:slug}).waitFor();
    assert.equal(await tab.evaluate(()=>window.opener===null),true);
    await tab.close();
    console.log('opened '+visibility+' from dashboard; CLI source matched');
  }
  const opened = ctx.waitForEvent('page');
  await p.locator('[data-open="browser-zip"]').click();
  const site = await opened;
  await site.waitForURL('**/a/browser-zip/');
  const asset = site.frameLocator('iframe').locator('img[src="asset.svg"]');
  await asset.waitFor();
  assert.equal(await asset.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 2);
  assert.equal((await fetch(s.base+'/a/browser-private')).status,404);
  assert.equal((await fetch(s.base+'/a/browser-zip/asset.svg')).status,404);

  await p.setViewportSize({ width: 375, height: 812 });
  const list = p.locator('.tbl-wrap');
  assert.equal(await list.evaluate(el => el.scrollWidth <= el.clientWidth), true);
  await p.click('.bnav [data-new]');
  await p.click('[name=src][value=paste]');
  await p.fill('#content', '# Keep this draft');
  await p.fill('#slug', 'browser-private');
  await p.click('#publish');
  await p.waitForSelector('#slug[aria-invalid=true]');
  assert.equal(await p.inputValue('#content'), '# Keep this draft');
  await p.keyboard.press('Escape');

  await p.route('**/api/artifacts/sample', route =>
    route.request().method() === 'PATCH' ? route.fulfill({ status: 503 }) : route.continue());
  await p.click('.bnav [data-new]');
  await p.setInputFiles('#fileIn', apk);
  await p.click('[name=vis][value=password]');
  await p.fill('#password', 'test-build-password');
  await p.click('#publish');
  await p.click('#dAskOk');
  await p.waitForSelector('#tickets .err');
  assert.equal((await fetch(s.base + '/a/sample')).status, 404);
  console.log('mobile list fits, failed publish kept the draft, failed password change kept the build private');
} finally {await b?.close();await s.stop();}
