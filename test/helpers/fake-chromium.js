#!/usr/bin/env node
// Stands in for Chromium as PREVIEW_CHROMIUM in CI, so smoke.sh drives the whole automatic
// preview path (ticket route, render, store, refresh, stale drop) with no browser installed.
// It does with the render URL what a browser does: opens the ticket, keeps the cookie it sets
// and follows the redirect to the artifact. Along the way it tries the ticket with a forwarded
// header first and again after use, which must both be refused. Then it writes the PNG
// signature plus a report of what it saw to --screenshot, which smoke.sh reads back from
// GET /api/artifacts/:slug/preview. A page holding FAKE-RENDER-FAIL makes it exit 1, the way a
// crashed render would.
import fs from 'node:fs';

const args = process.argv.slice(2);
const url = args.at(-1);
const out = args.find((a) => a.startsWith('--screenshot='))?.slice('--screenshot='.length);
const own = new URL(url);
// The SSRF lock has to reach the browser: everything but this server's own port goes nowhere.
if (!args.some((a) => a.startsWith('--proxy-server=http://127.0.0.1:'))
  || !args.some((a) => a.startsWith(`--proxy-bypass-list=<-loopback>;${own.host}`))) {
  console.error('fake-chromium: the network lock flags are missing');
  process.exit(2);
}

const forwarded = await fetch(url, { redirect: 'manual', headers: { 'X-Forwarded-For': '203.0.113.9' } });
const first = await fetch(url, { redirect: 'manual' });
const reuse = await fetch(url, { redirect: 'manual' });
const cookie = first.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
const location = first.headers.get('location');
const page = location ? await fetch(new URL(location, url), { headers: cookie ? { cookie } : {} }) : null;
const body = page ? await page.text() : '';
if (body.includes('FAKE-RENDER-FAIL')) {
  console.error('fake-chromium: asked to fail');
  process.exit(1);
}
const report = `forwarded:${forwarded.status} ticket:${first.status} reuse:${reuse.status} page:${page?.status}\n`;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
fs.writeFileSync(out, Buffer.concat([png, Buffer.from(report + body.slice(0, 4000))]));
