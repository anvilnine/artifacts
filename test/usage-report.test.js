import assert from 'node:assert/strict';
import test from 'node:test';

import { ApiError } from '../lib/errors.js';
import { createUsage, parseReportUrl } from '../lib/usage-report.js';

const NOW = Date.parse('2026-12-24T12:00:00Z');
const SECRETS = ['q4-layoffs', 'Q4 layoffs', 'Acme/HR', 'https://intranet.example.com/x', 'summary text', 'key_123'];
const METAS = [
  { slug: 'q4-layoffs', type: 'html', title: 'Q4 layoffs', project: 'Acme/HR', description: 'summary text', createdAt: '2026-12-24T01:00:00Z', updatedAt: 'a' },
  { slug: 'hop', type: 'redirect', target: 'https://intranet.example.com/x', keyId: 'key_123', createdAt: '2026-01-01T00:00:00Z', updatedAt: 'a' },
  { slug: 'site', type: 'zip', bytes: 20e6, createdAt: '2026-01-01T00:00:00Z', updatedAt: 'a' },
  { slug: 'old-site', type: 'zip', createdAt: '2026-01-01T00:00:00Z', updatedAt: 'a' },
  { slug: 'odd', type: 'Acme/HR', createdAt: '2026-01-01T00:00:00Z', updatedAt: 'a' },
];

function setup({ answer = 204, reportUrl = 'https://reports.example.com/v1/usage', listMetas = async () => METAS } = {}) {
  const objects = new Map();
  const sent = [];
  const usage = createUsage({
    storage: {
      getBuffer: async (key) => objects.get(key) ?? null,
      put: async (key, data) => { objects.set(key, Buffer.from(data)); },
      head: async (key) => ({ 'q4-layoffs/source.html': { size: 500 }, 'hop/source.url': { size: 30 } })[key] ?? null,
    },
    listMetas,
    version: '1.9.0', backend: 'local', reportUrl, now: () => NOW,
    send: async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response(null, { status: answer }); },
  });
  return { usage, sent, objects };
}

test('nothing is sent until an admin turns reports on, and turning them off forgets the ID', async () => {
  const { usage, sent, objects } = setup();
  await usage.sendReport();
  assert.equal(sent.length, 0);
  assert.equal(objects.size, 0);
  await usage.setEnabled(true);
  await usage.sendReport();
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body.installation, sent[1].body.installation);
  await usage.setEnabled(false);
  await usage.sendReport();
  assert.equal(sent.length, 2);
  await usage.setEnabled(true);
  assert.notEqual(sent[2].body.installation, sent[0].body.installation);
});

test('a report that was being counted does not go out after an admin turned reports off', async () => {
  let counting = () => {};
  const { usage, sent } = setup({ listMetas: async () => { await counting(); return METAS; } });
  await usage.setEnabled(true);
  counting = () => { counting = () => {}; return usage.setEnabled(false); };
  await usage.sendReport();
  assert.equal(sent.length, 1);
});

test('turning reports on is saved and said when the files cannot be counted', async () => {
  const { usage, sent } = setup({ listMetas: async () => { throw new Error('store is down'); } });
  await usage.setEnabled(true);
  const { report, reporting } = await usage.status({ partly: true });
  assert.deepEqual([report, reporting.enabled, reporting.lastError, sent.length], [null, true, 'the files could not be counted', 0]);
  await assert.rejects(usage.status(), /store is down/);
});

test('the size of a site that an older version replaced is not known', async () => {
  const site = { slug: 's', type: 'zip', bytes: 5, bytesOf: 'one', createdAt: '2026-01-01T00:00:00Z', updatedAt: 'a' };
  const { usage } = setup({ listMetas: async () => [{ ...site, siteId: 'one' }, { ...site, slug: 't', siteId: 'two' }] });
  const { bytes, unmeasured } = (await usage.status()).report;
  assert.deepEqual([bytes, unmeasured], [5, 1]);
});

test('a report holds counts and never what an artifact is called or where it points', async () => {
  const { usage, sent } = setup();
  usage.failed(new ApiError(400, 'zip uncompressed size exceeds 100 MB'));
  usage.failed(new Error('disk /data/q4-layoffs'));
  await usage.setEnabled(true);
  const { installation, ...counts } = sent[0].body;
  assert.deepEqual(counts, {
    schema: 1, version: '1.9.0', storage: 'local', artifacts: 5, publishedLast24h: 1,
    types: { html: 1, redirect: 1, zip: 2, other: 1 }, bytes: 20000530, unmeasured: 2,
    sizes: { under100KB: 2, under50MB: 1 }, failures: { tooLarge: 1, server: 1 },
  });
  for (const secret of SECRETS) assert.ok(!JSON.stringify(sent).includes(secret), secret);
  assert.deepEqual({ ...(await usage.status()).report }, sent[0].body); // the page shows what is sent
});

test('reports need an https address, and a refused report is said out loud', async () => {
  await assert.rejects(setup({ reportUrl: null }).usage.setEnabled(true), /USAGE_REPORT_URL/);
  assert.throws(() => parseReportUrl('http://reports.example.com'));
  assert.throws(() => parseReportUrl('https://user:pass@reports.example.com'));
  const { usage } = setup({ answer: 500 });
  await usage.setEnabled(true);
  assert.deepEqual((await usage.status()).reporting.lastError, 'the report address answered 500');
});
