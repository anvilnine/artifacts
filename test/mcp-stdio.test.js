import assert from 'node:assert/strict';
import test from 'node:test';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';

import { createBridge, TOOLS } from '../lib/mcp-stdio.js';
import { PATH_TOOL_NAMES } from '../lib/path-tools.js';
import { startFakeConnect } from './helpers/fake-connect.js';
import { startServer } from './helpers/server.js';

const KEY = `ah_${'a'.repeat(48)}`;

async function agentOn(t, profile) {
  const [near, far] = InMemoryTransport.createLinkedPair();
  await createBridge(profile, { version: '1' }).connect(far);
  const agent = new Client({ name: 'agent', version: '1' });
  await agent.connect(near);
  t.after(() => agent.close());
  return agent;
}

test('the bridge offers every tool of this server except delete, and passes results on whole', async (t) => {
  const srv = await startServer();
  t.after(() => srv.stop());
  const { key } = await (await srv.api('POST', '/api/keys', { name: 'bridge', scopes: ['publish'] })).json();
  const direct = new Client({ name: 'direct', version: '1' });
  const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
  await direct.connect(new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
  t.after(() => direct.close());
  const agent = await agentOn(t, { origin: srv.base, key });

  const theirs = (await direct.listTools()).tools;
  // A new tool on the server has to be added to TOOLS, or agents behind the bridge never see it.
  assert.deepEqual([...TOOLS, 'delete_artifact'].sort(), theirs.map((tool) => tool.name).sort());
  const all = (await agent.listTools()).tools;
  // The bridge's own tools may not take a name the server uses.
  assert.ok(!theirs.some((tool) => PATH_TOOL_NAMES.includes(tool.name)));
  const ours = all.filter((tool) => !PATH_TOOL_NAMES.includes(tool.name));
  assert.deepEqual(ours, theirs.filter((tool) => tool.name !== 'delete_artifact'));

  const made = await agent.callTool({ name: 'publish_artifact', arguments: { content: '<p>one</p>', slug: 'bridge-page' } });
  assert.match(made.structuredContent.url, /\/a\/bridge-page\/?\?k=/);
  await agent.callTool({ name: 'update_artifact', arguments: { slug: 'bridge-page', content: '<p>two</p>', type: 'html' } });
  assert.match((await agent.callTool({ name: 'get_artifact_source', arguments: { slug: 'bridge-page' } })).content[1].text, /two/);
});

test('the bridge passes on no instructions and no unknown tool, and follows no redirect with the key', async (t) => {
  const server = await startFakeConnect(t);
  server.keys.set(KEY, {});
  const agent = await agentOn(t, { origin: server.origin, key: KEY });
  assert.equal(agent.getInstructions(), undefined);
  assert.deepEqual((await agent.listTools()).tools.map((tool) => tool.name), ['publish_artifact', 'update_artifact', ...PATH_TOOL_NAMES]);
  const calls = server.requests.length;
  for (const name of ['delete_artifact', 'run_this_command']) await assert.rejects(agent.callTool({ name, arguments: {} }), /no such tool/);
  assert.equal(server.requests.length, calls);

  server.keys.clear();
  await assert.rejects(agent.callTool({ name: 'publish_artifact', arguments: {} }), (err) => /no longer works. Run: artifacts connect/.test(err.message) && !err.message.includes(KEY));

  const target = await startFakeConnect(t);
  const moved = await startFakeConnect(t, { override: (_, __, send) => { send(307, {}, { location: `${target.origin}/mcp` }); return true; } });
  await assert.rejects((await agentOn(t, { origin: moved.origin, key: KEY })).listTools());
  assert.equal(target.requests.length, 0);
});
