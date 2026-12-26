// People back up the database file. After a clean stop it must hold everything.
import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile } from 'node:fs/promises';
import path from 'node:path';

import { startServer } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

test('a copy of the database file alone, taken after a stop, has every file', async (t) => {
  const [first, second] = [await tmpDir(), await tmpDir()];
  const env = { STORAGE_BACKEND: 'sqlite' };
  const old = await startServer({ ...env, SQLITE_PATH: path.join(first, 'artifacts.db') });
  await old.api('POST', '/api/artifacts', { slug: 'one', type: 'md', content: 'ONLY COPY' });
  await old.stop();
  await copyFile(path.join(first, 'artifacts.db'), path.join(second, 'artifacts.db'));
  const srv = await startServer({ ...env, SQLITE_PATH: path.join(second, 'artifacts.db') });
  t.after(() => srv.stop());
  assert.equal(await (await srv.api('GET', '/api/artifacts/one/source')).text(), 'ONLY COPY');
});
