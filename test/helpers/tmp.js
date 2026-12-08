// Temp directories that delete themselves when the test file's process exits, pass or fail.
// node --test runs each file in its own process, so this covers every test in the file.
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const made = [];
process.on('exit', () => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

export async function tmpDir(prefix = 'artifacts-test-') {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  made.push(dir);
  return dir;
}
