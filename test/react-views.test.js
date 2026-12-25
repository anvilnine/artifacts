// React pages from before compiled pages were stored are compiled at the first view after a start.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startServer } from './helpers/server.js';

test('eight old React pages opened at once after a start are all shown', async (t) => {
  const DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'artifacts-views-'));
  t.after(() => rm(DATA_DIR, { recursive: true, force: true }));
  const first = await startServer({ DATA_DIR });
  const slugs = Array.from({ length: 8 }, (_, i) => `old-${i}`);
  for (const slug of slugs) {
    assert.equal((await first.api('POST', '/api/artifacts', { slug, type: 'jsx', visibility: 'public', content: `export default () => <h1>Page ${slug}</h1>;` })).status, 201);
    const record = path.join(DATA_DIR, 'artifacts', slug, 'meta.json');
    const { reactProgramHash, ...old } = JSON.parse(await readFile(record, 'utf8'));
    assert.ok(reactProgramHash);
    await writeFile(record, JSON.stringify(old));
  }
  await first.stop();
  const again = await startServer({ DATA_DIR });
  t.after(() => again.stop());
  const pages = await Promise.all(slugs.map(async (slug) => (await fetch(`${again.base}/a/${slug}?raw=1`)).text()));
  pages.forEach((html, i) => {
    assert.match(html, new RegExp(`Page old-${i}`));
    assert.doesNotMatch(html, /compiler is busy/);
  });
});
