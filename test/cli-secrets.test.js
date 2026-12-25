// What the command line leaves out of a folder, and what it says when a secret file is named.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { startServer, TEST_KEY } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

test('deploy leaves hidden files out and warns about a secret name, publish warns for one named by hand', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const dir = await tmpDir();
  const site = path.join(dir, 'site');
  for (const [name, data] of Object.entries({ 'index.html': '<p>x</p>', '.claude/settings.json': '{}', '.env': 'TOKEN=1', 'passwords.csv': 'a,b' })) {
    await fs.mkdir(path.join(site, path.dirname(name)), { recursive: true });
    await fs.writeFile(path.join(site, name), data);
  }
  const script = fileURLToPath(new URL('../cli.js', import.meta.url));
  const cli = (...args) => promisify(execFile)(process.execPath, [script, ...args], { env: { HOME: dir, ARTIFACTS_URL: srv.base, ARTIFACTS_API_KEY: TEST_KEY } });
  const stored = async (slug) => (await fs.readdir(srv.dataDir, { recursive: true })).filter((name) => name.split(path.sep).includes(slug)).join('\n');

  const { stderr } = await cli('deploy', site, '--slug', 'cli-site');
  for (const name of ['.claude/', '.env', 'passwords.csv']) assert.ok(stderr.includes(name), name);
  assert.doesNotMatch(await stored('cli-site'), /claude|\.env/);
  assert.match(await stored('cli-site'), /passwords\.csv/);

  // --include-hidden sends the folder as before.
  await fs.rm(path.join(site, '.env'));
  await cli('deploy', site, '--slug', 'cli-all', '--include-hidden');
  assert.match(await stored('cli-all'), /settings\.json/);

  await fs.writeFile(path.join(dir, 'secrets.yml'), 'a: 1');
  const named = await cli('publish', path.join(dir, 'secrets.yml'), '--type', 'md');
  assert.match(named.stderr, /warning: secrets\.yml is a credential file/);
  assert.match(named.stdout, /\/a\//);
});
