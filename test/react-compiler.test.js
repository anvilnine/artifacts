import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import test from 'node:test';
import { getReactPage } from '../lib/react-page.js';

test('the next queued page compiles after the React compiler dies mid-job', async () => {
  const children = channel('child_process');
  function stopFirst({ process: child }) {
    children.unsubscribe(stopFirst);
    child.once('spawn', () => child.kill('SIGKILL'));
  }
  children.subscribe(stopFirst);
  const lost = getReactPage('export default () => <p/>', 'first');
  const next = getReactPage("import Button from 'buttons'; export default () => <Button/>", 'second');
  await assert.rejects(lost, { status: 422, code: 'react_compiler_limit' });
  assert.ok((await next).imports.some(({ name }) => name === 'buttons'));
});
