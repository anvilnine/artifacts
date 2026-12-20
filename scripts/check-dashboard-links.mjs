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
  const ctx=await b.newContext({hasTouch:true});
  for(const visibility of ['private','password','public']){
    const slug='browser-'+visibility;
    assert.equal((await s.api('POST','/api/artifacts',{slug,type:'html',visibility,password:visibility==='password'?'local-fixture-pass':undefined,content:'<p>'+slug+'</p>',frame:false})).status,201);
    assert.equal(execFileSync(process.execPath,['cli.js','source',slug,'--url',s.base,'--key',TEST_KEY],{encoding:'utf8'}),'<p>'+slug+'</p>');
  }
  assert.equal((await s.api('POST','/api/artifacts',{slug:'browser-redirect',type:'redirect',visibility:'public',content:s.base+'/a/browser-public'})).status,201);
  for (const [slug, changes] of [['expired', {expiresAt:'2020-01-01'}], ['disabled', {disabled:true}]]) {
    assert.equal((await s.api('POST','/api/artifacts',{slug,type:'html',content:'<p>Unavailable</p>'})).status,201);
    assert.ok((await s.api('PATCH','/api/artifacts/'+slug,changes)).ok);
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
  for (const path of ['Acme/Reports', 'Studio']) {
    assert.equal((await s.api('POST', '/api/projects', { path })).status, 201);
  }
  const p=await ctx.newPage(); await p.goto(s.base);
  await p.setViewportSize({ width: 320, height: 640 });
  await p.waitForSelector('#lockSubmit');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.route('**/api/artifacts', route => route.fulfill({ status: 503 }), { times: 1 });
  await p.locator('#lockUser').fill('local-admin'); await p.locator('#lockPass').fill('local-password-123'); await p.locator('#lockSubmit').click();
  await p.click('[data-reload]');
  await p.waitForSelector('[data-s="browser-private"]');
  const tabLinks = () => p.locator('#tabs a').evaluateAll(links => links.map(link => link.hash));
  const current = hash => p.waitForSelector(`#tabs a[href="${hash}"][aria-current]`);
  const acme = '#project/Acme', reports = acme + '/Reports', studio = '#project/Studio';
  assert.deepEqual(await tabLinks(), ['#library']);
  await p.fill('#search', 'browser');
  await p.selectOption('#fType', 'html');
  await p.press(`#tree a[href="${acme}"]`, 'Enter');
  await current(acme);
  assert.equal(await p.inputValue('#search'), '');
  assert.equal(await p.locator('#chips button').count(), 0);
  await p.click(`#items a[href="${reports}"]`);
  await current(reports);
  await p.click(`#libCrumbs a[href="${acme}"]`);
  await current(acme);
  await p.goBack();
  await current(reports);
  await p.press('#railToggle', 'Enter');
  await p.click('.rail [data-projects]');
  await p.fill('#dAsk input[type=search]', 'stud');
  await p.keyboard.press('Enter');
  await current(studio);
  await p.press('#railToggle', 'Enter');
  assert.deepEqual(await tabLinks(), ['#library', acme, reports, studio]);
  await p.press(`#tabs a[href="${reports}"] + button`, 'Enter');
  assert.deepEqual(await tabLinks(), ['#library', acme, studio]);
  await current(studio);
  await p.press(`#tabs a[href="${studio}"] + button`, 'Enter');
  await current(acme);
  assert.equal(await p.evaluate(() => document.activeElement.hash), acme);
  assert.equal(await p.locator(`#tree a[href="${studio}"]`).count(), 1);
  await p.press('#tabs a[href="#library"]', 'Enter');
  await current('#library');
  assert.equal(await p.evaluate(() => document.activeElement.hash), '#library');
  assert.equal(await p.inputValue('#search'), 'browser');
  assert.equal(await p.locator('#chips [data-rmchip="0"]').count(), 1);
  await p.click('#density');
  await p.press('[data-s="browser-private"] .ttl', 'Space');
  await p.locator('#inspectBody pre', {hasText:'<p>browser-private</p>'}).waitFor();
  assert.equal(await p.locator('#inspectBody pre *').count(), 0);
  const visible = await p.locator('.card:not([hidden])').evaluateAll(cards => cards.map(c => c.dataset.s));
  await p.keyboard.press('ArrowRight');
  assert.equal(await p.getAttribute('#inspect', 'data-slug'), visible[(visible.indexOf('browser-private') + 1) % visible.length]);
  await p.keyboard.press('ArrowLeft');
  assert.equal(await p.getAttribute('#inspect', 'data-slug'), 'browser-private');
  await p.keyboard.press('Escape');
  await p.waitForSelector('#inspect', { state:'hidden' });
  await p.click('#density');
  await p.click('#chips [data-rmchip=all]');
  await p.fill('#search', '');
  await p.waitForSelector('[data-s="sample"]');
  for (const view of ['grid', 'list']) {
    await p.locator(`input[name=view][value=${view}]`).check();
    for (const slug of ['expired', 'disabled']) assert.ok(await p.locator(`[data-open="${slug}"]`).isDisabled());
    for (const kind of ['private', 'password', 'public', 'redirect']) {
      const slug = 'browser-' + kind;
      const target = kind === 'redirect' ? 'browser-public' : slug;
      const opened = ctx.waitForEvent('page');
      const button = p.locator(`[data-open="${slug}"]`);
      if (view === 'grid') await button.press('Enter');
      else await button.click();
      const tab = await opened;
      await tab.waitForURL('**/a/' + target);
      await tab.locator('p', {hasText:target}).waitFor();
      assert.equal(await tab.evaluate(() => window.opener === null), true);
      await tab.close();
      assert.equal(new URL(p.url()).hash, '#library');
    }
    console.log(view + ' opens all four link kinds in isolated tabs and blocks unavailable files');
  }
  await p.click('[data-inspect="browser-public"]');
  await p.locator('#inspectBody pre', {hasText:'<p>browser-public</p>'}).waitFor();
  await p.keyboard.press('Escape');
  await p.waitForSelector('#inspect', {state:'hidden'});
  console.log('inspector showed inert HTML in both views and browsed filtered files');
  await p.evaluate(() => { window.savedOpen = window.open; window.open = () => null; });
  await p.click('[data-open="browser-private"]');
  await p.waitForSelector('#toast.on.err');
  await p.click('#toastX');
  assert.equal(new URL(p.url()).hash, '#library');
  await p.evaluate(() => { window.open = window.savedOpen; });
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
  await p.locator('input[name=view][value=grid]').check();
  await p.tap('[data-s="browser-public"] .ttl');
  await p.waitForSelector('#vFile:not([hidden])');
  await p.goBack();
  await current('#library');
  await p.tap('[data-inspect="browser-private"]');
  await p.tap('#inspectDetails');
  await p.waitForSelector('#vFile:not([hidden])');
  await p.goBack();
  await current('#library');
  const touched = ctx.waitForEvent('page');
  await p.tap('[data-open="browser-public"]');
  const mobileTab = await touched;
  await mobileTab.waitForURL('**/a/browser-public');
  await mobileTab.close();
  await p.locator('input[name=view][value=list]').check();
  await p.click('#tabProjects');
  await p.click('.plist a[href="#unfiled"]');
  await p.waitForSelector('#tabs a[href="#unfiled"][aria-current]');
  assert.deepEqual(await tabLinks(), ['#library', acme, '#unfiled']);
  await p.click('#tabs a[href="#library"]');
  await p.waitForSelector('#tabs a[href="#library"][aria-current]');
  console.log('project tabs follow history, keep filters and return keyboard focus after close');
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

  await p.keyboard.press('Escape');
  await p.setViewportSize({ width: 1280, height: 800 });
  await p.click(`#tree a[href="${reports}"]`);
  await current(reports);
  await p.click(`#libCrumbs a[href="${acme}"]`);
  await current(acme);
  await p.click('#projMenuBtn');
  await p.locator('#menu .mi', { hasText: 'Rename' }).click();
  await p.fill('#dAskBody input', 'Archive');
  await p.click('#dAskOk');
  await current('#project/Archive');
  await p.goBack();
  await current('#project/Archive/Reports');
  assert.equal(new URL(p.url()).hash, '#project/Archive/Reports');
  assert.deepEqual(await tabLinks(), ['#library', '#project/Archive', '#unfiled', '#project/Archive/Reports']);
  await p.press('#railToggle', 'Enter');
  await p.reload();
  await current('#project/Archive/Reports');
  assert.ok(await p.isVisible('.rail [data-projects]'));
  assert.deepEqual(await tabLinks(), ['#library', '#project/Archive/Reports']);
  console.log('Back follows a renamed parent, reload keeps the rail preference and direct link');
} finally {await b?.close();await s.stop();}
