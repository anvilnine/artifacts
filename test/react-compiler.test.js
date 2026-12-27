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

test('deep JSX and deep parentheses stay over the publish limit after Babel warms up', async () => {
  // Views warm Babel in the same compiler without building a stylesheet for each page.
  for (let i = 0; i < 80; i++) await getReactPage(`export default () => <p>{${'('.repeat(40)}${i}${')'.repeat(40)}}</p>`, `warm-${i}`, async () => undefined);
  const jsx = 'export default () => ' + '<div>'.repeat(800) + 'x' + '</div>'.repeat(800);
  const parens = 'export default () => <p>{' + '('.repeat(400) + '1' + ')'.repeat(400) + '}</p>';
  await assert.rejects(getReactPage(jsx, 'deep-jsx'), limit);
  await assert.rejects(getReactPage(parens, 'deep-parens'), limit);
});

test('a view of a stored page skips the publish depth limit, whichever comes first', async () => {
  // 300 levels is under what a cold compiler handles and over the publish limit.
  const page = (n) => `export default () => ${'<div>'.repeat(300)}${n}${'</div>'.repeat(300)}`;
  const view = (n) => getReactPage(page(n), `stored-${n}`, async () => undefined);
  const publish = (n) => getReactPage(page(n), `stored-${n}`);
  assert.ok((await view(1)).code);
  await assert.rejects(publish(1), limit);
  await assert.rejects(publish(2), limit);
  assert.ok((await view(2)).code);
});

test('a publish checks depth even when a view cached the stored program of the same source', async () => {
  const deep = `export default () => ${'<div>'.repeat(300)}x${'</div>'.repeat(300)}`;
  // A stored program is parsed from the page's HTML, so it is a new object the compiler never measured.
  const program = JSON.parse(JSON.stringify(await getReactPage(deep, 'measure', async () => undefined)));
  assert.ok((await getReactPage(deep, 'stored', async () => program)).code);
  await assert.rejects(getReactPage(deep, 'stored'), limit);
  const [view, publish] = await Promise.allSettled([getReactPage(deep, 'pending', async () => program), getReactPage(deep, 'pending')]);
  assert.ok(view.value.code);
  assert.equal(publish.reason?.code, 'react_compiler_limit');
});

test('publishes after a view of a stored program share one measuring compile', async () => {
  const flat = 'export default () => <div>flat</div>';
  const program = JSON.parse(JSON.stringify(await getReactPage(flat, 'measure-flat', async () => undefined)));
  assert.ok((await getReactPage(flat, 'shared', async () => program)).code);
  // Five at once used to start four compiles and answer the fifth with 429.
  const results = await Promise.allSettled(Array.from({ length: 5 }, () => getReactPage(flat, 'shared')));
  assert.deepEqual(results.map((r) => r.status), Array(5).fill('fulfilled'));
  assert.ok((await getReactPage(flat, 'shared')).code);
});
