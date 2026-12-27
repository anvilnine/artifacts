import assert from 'node:assert/strict';
import { channel } from 'node:diagnostics_channel';
import test from 'node:test';
import { startServer } from './helpers/server.js';
import { getReactPage } from '../lib/react-page.js';

const limit = { status: 422, code: 'react_compiler_limit' };

test('a lost compiler retries once, keeps the queue moving and leaves the revision uncached', async (t) => {
  const children = channel('child_process');
  let attempts = 0;
  function stop({ process: child }) {
    if (++attempts <= 2) child.once('spawn', () => child.kill('SIGKILL'));
  }
  children.subscribe(stop);
  t.after(() => children.unsubscribe(stop));
  const first = () => getReactPage('export default () => <p/>', 'first');
  const lost = first();
  const next = getReactPage("import Button from 'buttons'; export default () => <Button/>", 'second');
  await assert.rejects(lost, limit);
  assert.ok((await next).imports.some(({ name }) => name === 'buttons'));
  assert.ok((await first()).code);
});

test('a publish recovers when an idle compiler dies before the host notices', async (t) => {
  // Kill the idle child at the next send, before Node can observe the closed pipe.
  const hook = `
    import { channel } from 'node:diagnostics_channel';
    channel('child_process').subscribe(({ process: child }) => {
      child.once('message', () => {
        const send = child.send.bind(child);
        child.send = (...args) => {
          process.kill(child.pid, 'SIGKILL');
          return send(...args);
        };
      });
    });
  `;
  const srv = await startServer({ NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(hook) });
  t.after(() => srv.stop());
  for (const text of ['first', 'second']) {
    const res = await srv.api('POST', '/api/artifacts', { type: 'jsx', content: `export default () => <p>${text}</p>` });
    assert.equal(res.status, 201);
  }
});

test('deep JSX stays over the limit even after Babel warms up', async () => {
  for (let i = 0; i < 80; i++) await getReactPage(`export default () => <p>${i}</p>`, `warm-${i}`);
  const deep = 'export default () => ' + '<div>'.repeat(800) + 'x' + '</div>'.repeat(800);
  await assert.rejects(getReactPage(deep, 'deep'), limit);
});
