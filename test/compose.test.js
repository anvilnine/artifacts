// Docker Compose drops a setting it does not name, without a word. CONTENT_URL is one that keeps people safe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const read = (file) => readFile(new URL(`../${file}`, import.meta.url), 'utf8');
// Paths and the port belong to the container. The others need programs that the image does not have.
const LEFT_OUT = ['PORT', 'DATA_DIR', 'SQLITE_PATH', 'GIT_WORK_DIR', 'PREVIEW_CHROMIUM',
  'BUNDLETOOL_JAR', 'AAB_KEYSTORE', 'AAB_KEY_ALIAS', 'AAB_KEYSTORE_PASSWORD_FILE'];

test('docker-compose.yml passes on every documented setting', async () => {
  const [compose, guide, sample] = await Promise.all(['docker-compose.yml', 'docs/deploy.md', '.env.example'].map(read));
  const passed = new Set([...compose.matchAll(/^      ([A-Z][A-Z0-9_]+):/gm)].map(([, name]) => name));
  const documented = [...guide.matchAll(/^\| `([A-Z][A-Z0-9_]+)`/gm), ...sample.matchAll(/^(?:# )?([A-Z][A-Z0-9_]+)=/gm)].map(([, name]) => name);
  assert.deepEqual([...new Set(documented)].filter((name) => !passed.has(name) && !LEFT_OUT.includes(name)), []);
  assert.deepEqual(LEFT_OUT.filter((name) => passed.has(name)), []);
});
