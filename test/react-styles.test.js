// React pages get their Tailwind stylesheet at publish. Without one, the viewer builds it in the browser.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { startServer } from './helpers/server.js';
import { STYLE_LIMITS, stylesheetFits, stylesheetSize } from '../lib/tailwind-css.js';

const browserBuild = /<script async crossorigin="anonymous" src="[^"]*\/tailwind\.[0-9a-f]+\.js"><\/script>/;
const view = async (srv, slug) => (await fetch(`${srv.base}/a/${slug}?raw=1`)).text();

test('a stylesheet build that dies leaves the publish working and the page on the browser build', async (t) => {
  // Kill the compiler as it is handed the stylesheet job.
  const hook = `
    import { channel } from 'node:diagnostics_channel';
    channel('child_process').subscribe(({ process: child }) => child.once('spawn', () => {
      const send = child.send.bind(child);
      child.send = (message, ...rest) => {
        if (typeof message === 'object') process.kill(child.pid, 'SIGKILL');
        return send(message, ...rest);
      };
    }));
  `;
  const srv = await startServer({ NODE_OPTIONS: '--import=data:text/javascript,' + encodeURIComponent(hook) });
  t.after(() => srv.stop());
  for (const slug of ['styles-lost-1', 'styles-lost-2']) {
    const res = await srv.api('POST', '/api/artifacts', { slug, type: 'jsx', visibility: 'public', content: `export default () => <p className="p-4">${slug}</p>` });
    assert.equal(res.status, 201);
    const html = await view(srv, slug);
    assert.match(html, browserBuild);
    assert.doesNotMatch(html, /id="__tw"/);
  }
});

test('after a start, a stored stylesheet stays inside its style element and pages that may need more use the browser build', async (t) => {
  const DATA_DIR = await mkdtemp(path.join(os.tmpdir(), 'artifacts-styles-'));
  t.after(() => rm(DATA_DIR, { recursive: true, force: true }));
  const first = await startServer({ DATA_DIR });
  const publish = (slug, content) => first.api('POST', '/api/artifacts', { slug, type: 'jsx', visibility: 'public', content });
  assert.equal((await publish('styled', `export default () => <p className="after:content-['</style><b>x</b>'] p-4">styled</p>`)).status, 201);
  // Uses the Tailwind global, which only the browser build defines.
  assert.equal((await publish('configured', "const tw = window['tailwind'];\nexport default () => <p className=\"p-4\">{tw.version}</p>")).status, 201);
  // Puts a class name together while it runs.
  assert.equal((await publish('assembled', 'export default ({ c = "red" }) => <p className={`bg-${c}-500`}>assembled</p>')).status, 201);
  await first.stop();
  const again = await startServer({ DATA_DIR });
  t.after(() => again.stop());
  const styled = await view(again, 'styled');
  const head = styled.slice(styled.indexOf('<style id="__tw">'), styled.indexOf('<script type="importmap"'));
  assert.match(head, /\.p-4/);
  assert.equal(head.match(/<\/style/gi)?.length, 1);
  assert.doesNotMatch(styled, browserBuild);
  for (const slug of ['configured', 'assembled']) {
    const html = await view(again, slug);
    assert.match(html, browserBuild);
    assert.doesNotMatch(html, /id="__tw"/);
  }
});

test('the stylesheet caps count UTF-8 bytes, not characters', () => {
  // Two bytes each: under the caps in characters, over them in bytes.
  const wide = 'é'.repeat(STYLE_LIMITS.bytes / 2 + 1024);
  assert.equal(stylesheetSize(`export default () => <p>${wide}</p>`), false);
  assert.equal(stylesheetFits('.p-4{padding:1rem}', [wide]), false);
  assert.equal(stylesheetSize('export default () => <p className="p-4">é</p>'), true);
});
