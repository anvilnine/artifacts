import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

import { createEvents } from '../lib/events.js';
import { startServer } from './helpers/server.js';

const until = async (done) => { while (!done()) await new Promise((r) => setTimeout(r, 10)); };

// A receiver for events. `reply` answers each post, or leaves it open.
async function receiver(t, reply = (res) => res.end()) {
  const got = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    got.push({ path: req.url, type: req.headers['content-type'], body });
    reply(res);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { got, url: `http://127.0.0.1:${server.address().port}/hook` };
}

test('each answer is posted once, after the client has their reply, with nothing private in it', async (t) => {
  const open = [];
  const hook = await receiver(t, (res) => open.push(res)); // answers only when the test says so
  const srv = await startServer({ EVENTS_URL: hook.url });
  t.after(() => srv.stop());
  const file = await (await srv.api('POST', '/api/artifacts', { slug: 'secret-slug', type: 'md', title: 'Secret title', content: 'secret words' })).json();
  const made = await (await srv.api('POST', '/api/artifacts/secret-slug/pins', { expectedRevision: file.revision, feedback: true, name: 'Secret client' })).json();
  const link = new URL(made.url);
  const exchange = await fetch(`${srv.base}${link.pathname}${link.search}`, { redirect: 'manual' });
  const cookie = exchange.headers.get('set-cookie').split(';')[0];
  const token = /data-token="([^"]+)"/.exec(await (await fetch(`${srv.base}${link.pathname}`, { headers: { cookie } })).text())[1];
  const send = async (body) => (await fetch(`${srv.base}${link.pathname}/feedback`, {
    method: 'POST', headers: { cookie, 'X-Answer-Token': token, 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })).status;

  const yes = { decision: 'looks-good', note: 'Secret note', name: 'Secret Person' };
  assert.equal(await send(yes), 201); // the receiver has not answered, so nobody waited for it
  await until(() => hook.got.length === 1);
  assert.equal(await send(yes), 201); // sent again, so stored and posted once
  assert.equal(await send({ decision: 'needs-changes' }), 201);
  assert.equal(await send({ note: 'Secret note alone' }), 201);
  // One post at a time: the next only leaves when the one before it is answered.
  for (let posts = 1; posts < 3; posts++) {
    open.shift().end();
    await until(() => hook.got.length === posts + 1);
  }
  open.shift().end();

  assert.deepEqual(hook.got.map((p) => [p.type, JSON.parse(p.body)]), [
    ['application/json', { event: 'answer', decision: 'looks-good' }],
    ['application/json', { event: 'answer', decision: 'needs-changes' }],
    ['application/json', { event: 'answer' }],
  ]);
});

test('nothing is sent without an address', () => {
  let sent = 0;
  const send = createEvents(null, { send: async () => { sent++; } });
  send({ event: 'answer' });
  assert.equal(sent, 0);
});

test('a slow address, a dead one and a redirect each get two tries and one line in the log', async (t) => {
  const elsewhere = await receiver(t);
  const slow = await receiver(t, () => {});
  const moved = await receiver(t, (res) => res.writeHead(307, { location: elsewhere.url }).end());
  const addresses = { slow: slow.url, moved: moved.url, dead: 'http://127.0.0.1:1/hook?key=not-in-the-log' };
  for (const [name, url] of Object.entries(addresses)) {
    const lines = [];
    const again = [];
    let tries = 0;
    const send = createEvents(url, {
      timeoutMs: 100, log: (line) => lines.push(line), later: (work, ms) => again.push({ work, ms }),
      send: (...a) => { tries++; return fetch(...a); },
    });
    send({ event: 'answer' });
    await until(() => again.length === 1);
    assert.equal(again[0].ms, 60_000, name);
    again.shift().work();
    await until(() => lines.length === 1);
    assert.deepEqual([tries, again.length], [2, 0], name);
    assert.doesNotMatch(lines[0], /127\.0\.0\.1|not-in-the-log/, name);
  }
  assert.equal(elsewhere.got.length, 0, 'a redirect was followed');
});

test('many events at once make one connection at a time, and no more than 100 wait', async () => {
  const lines = [];
  let open = 0;
  let most = 0;
  let sent = 0;
  const send = createEvents('http://receiver.invalid/', {
    log: (line) => lines.push(line),
    send: async () => {
      most = Math.max(most, ++open);
      await null;
      open--;
      sent++;
      return new Response(null, { status: 204 });
    },
  });
  for (let i = 0; i < 300; i++) send({ event: 'answer' });
  await until(() => sent === 100);
  assert.deepEqual([most, lines.length], [1, 1]);
});

test('a queue that stays full says so once, and again only after it has drained', async () => {
  const lines = [];
  const open = []; // the post that waits for its reply
  const send = createEvents('http://receiver.invalid/', {
    log: (line) => lines.push(line),
    send: () => new Promise((r) => open.push(() => r(new Response(null, { status: 204 })))),
  });
  const event = { event: 'answer' };
  const reply = async () => { await until(() => open.length); open.shift()(); await new Promise((r) => setImmediate(r)); };
  for (let i = 0; i < 101; i++) send(event);
  // One place comes free at a time, and more arrives than it takes.
  for (let i = 0; i < 20; i++) { await reply(); send(event); send(event); }
  assert.equal(lines.length, 1);
  for (let i = 0; i < 100; i++) await reply();
  for (let i = 0; i < 101; i++) send(event);
  assert.equal(lines.length, 2);
});
