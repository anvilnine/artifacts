import assert from 'node:assert/strict';
import test from 'node:test';
import { selectTests } from '../scripts/affected-tests.mjs';

test('a child process can load changed code that the test never imports', () => {
  const sources = {
    'test/routes.test.js': "import './helpers/start.js';",
    'test/helpers/start.js': "spawn(process.execPath, ['server.js']);",
    'server.js': "await import('./storage/local.js');",
    'storage/local.js': '',
    'test/direct.test.js': "import { run } from '../lib/run.js';",
    'lib/run.js': '',
  };
  const tests = ['test/routes.test.js', 'test/direct.test.js'];
  const select = (...files) => selectTests(files, tests, file => sources[file]);
  assert.deepEqual(select('storage/local.js').files, ['test/routes.test.js']);
  assert.deepEqual(select('lib/run.js').files, ['test/direct.test.js']);
  for (const file of ['test/helpers/start.js', 'lib/unseen.js', 'public/index.html']) {
    assert.equal(select('lib/run.js', file).full, file);
  }
});
