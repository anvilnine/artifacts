// The local bridge an agent starts: MCP on stdin and stdout, the server's POST /mcp behind it. It
// reads the key from the saved connection and adds it here, so the agent never has one to leak.
// It also has two tools of its own (lib/path-tools.js), which upload from this computer's disk.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  CallToolRequestSchema, ErrorCode, ListResourcesRequestSchema, ListToolsRequestSchema, McpError,
  ReadResourceRequestSchema, ResultSchema,
} from '@modelcontextprotocol/sdk/types.js';

import { callPathTool, PATH_TOOL_NAMES, PATH_TOOLS } from './path-tools.js';
import { KEY_IS_DEAD, openProfiles, PlainError } from './profiles.js';

// Only what this version knows. A connected key may not delete, so delete_artifact is not offered.
export const TOOLS = [
  'publish_artifact', 'update_artifact', 'rename_artifact', 'set_artifact_expiry', 'set_artifact_tags',
  'set_artifact_project', 'set_artifact_visibility', 'set_artifact_frame', 'disable_artifact',
  'enable_artifact', 'list_artifacts', 'get_artifact_card', 'get_artifact_source',
  'pin_artifact', 'get_artifact_feedback', 'rotate_artifact_link',
];
const RESOURCES = ['ui://dropkiln/artifacts.html'];
const MAX_BYTES = 64 * 1024 * 1024;
// A hosted copy may be asleep at the first call.
const TIMEOUT_MS = 180_000;

// Every request goes to this one address or nowhere: no redirect, no event stream, no sign-in
// discovery. Nothing the server writes in an error reaches the agent from here.
export function guardedFetch(profile, fetchImpl = fetch) {
  const target = `${profile.origin}/mcp`;
  return async (url, init = {}) => {
    if (String(url) !== target) throw new PlainError('The bridge talks only to its own server.');
    if (init.method !== 'POST') return new Response(null, { status: 405 });
    const headers = new Headers(init.headers);
    headers.set('authorization', `Bearer ${profile.key}`);
    let res;
    try {
      res = await fetchImpl(target, { ...init, headers, redirect: 'manual' });
    } catch (err) {
      if (init.signal?.aborted) throw err;
      throw new PlainError(`${profile.origin} could not be reached.`);
    }
    if (!res.ok) {
      const code = await refusalCode(res);
      if (res.status === 401 && KEY_IS_DEAD.includes(code)) throw new PlainError(`The key for ${profile.origin} no longer works. Run: artifacts connect ${profile.origin}`);
      if (res.status === 401) throw new PlainError(`Something in front of ${profile.origin} asks for a sign-in (401). Tell the person who runs it.`);
      if (res.status === 413) throw new PlainError('That is too large for the server.');
      if (res.status === 429) throw new PlainError('The server is busy. Try again in a minute.');
      throw new PlainError(`${profile.origin} answered with an error (${res.status}).`);
    }
    if (!res.body) return res;
    let size = 0;
    const limited = res.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        size += chunk.byteLength;
        if (size > MAX_BYTES) controller.error(new PlainError('The answer was too large.'));
        else controller.enqueue(chunk);
      },
    }));
    return new Response(limited, { status: res.status, headers: res.headers });
  };
}

// The `code` of a refusal by our own server, or null.
async function refusalCode(res) {
  let text = '';
  const decoder = new TextDecoder();
  const reader = res.body?.getReader();
  try {
    for (let part = await reader.read(); !part.done && text.length < 16_384; part = await reader.read()) text += decoder.decode(part.value, { stream: true });
    return JSON.parse(text).code;
  } catch {
    return null;
  } finally {
    reader?.cancel().catch(() => {});
  }
}

// `cwd` is the folder the agent started this in. `closed` are folders that are never published from.
export function createBridge(profile, { version, fetchImpl, cwd = process.cwd(), closed = [], timeoutMs } = {}) {
  let upstream = null;
  const connect = () => {
    upstream ??= (async () => {
      const client = new Client({ name: 'artifacts-cli', version });
      await client.connect(new StreamableHTTPClientTransport(new URL(`${profile.origin}/mcp`), {
        fetch: guardedFetch(profile, fetchImpl),
      }), { timeout: TIMEOUT_MS });
      return client;
    })().catch((err) => { upstream = null; throw err; });
    return upstream;
  };
  const forward = async (request, signal) => {
    try {
      return await (await connect()).request({ method: request.method, params: request.params }, ResultSchema, { signal, timeout: TIMEOUT_MS });
    } catch (err) {
      if (err instanceof McpError && err.code !== ErrorCode.RequestTimeout && err.code !== ErrorCode.ConnectionClosed) {
        throw new McpError(err.code, 'The server refused this request.');
      }
      throw new McpError(ErrorCode.InternalError, err instanceof PlainError ? err.message : `${profile.origin} did not answer.`);
    }
  };

  // The server's own name and instructions stay behind: an agent treats those as orders.
  const server = new Server({ name: 'dropkiln', version }, { capabilities: { tools: {}, resources: {} } });
  server.setRequestHandler(ListToolsRequestSchema, async (request, { signal }) => {
    const result = await forward(request, signal);
    const tools = (Array.isArray(result.tools) ? result.tools : []).filter((tool) => TOOLS.includes(tool?.name));
    // Offered beside the server's own publish tool, with the same card.
    const publish = tools.find((tool) => tool.name === 'publish_artifact');
    if (publish && !request.params?.cursor) tools.push(...PATH_TOOLS.map((tool) => ({ ...tool, ...(publish._meta && { _meta: publish._meta }) })));
    return { ...result, tools };
  });
  // The folders the client names, when it can.
  const roots = async () => {
    if (!server.getClientCapabilities()?.roots) return [];
    return server.listRoots(undefined, { timeout: 5000 }).then((result) => result.roots, () => []);
  };
  // One path call at a time, so that many of them cannot fill the memory together.
  let turn = Promise.resolve();
  const inTurn = (work) => {
    const next = turn.then(work);
    turn = next.catch(() => {});
    return next;
  };
  server.setRequestHandler(CallToolRequestSchema, async (request, { signal }) => {
    const { name, arguments: args } = request.params;
    if (PATH_TOOL_NAMES.includes(name)) {
      const card = (slug, stop) => forward({ method: 'tools/call', params: { name: 'get_artifact_card', arguments: { slug } } }, stop).catch(() => null);
      return inTurn(() => callPathTool(name, args, { profile, fetchImpl, cwd, roots, closed, signal, timeoutMs, card }));
    }
    // An older MCP server silently drops arguments missing from its schema.
    if (args?.alt !== undefined && ['publish_artifact', 'update_artifact'].includes(name)) {
      const { tools } = await forward({ method: 'tools/list', params: {} }, signal);
      if (!tools?.find((tool) => tool.name === name)?.inputSchema?.properties?.alt) {
        throw new McpError(ErrorCode.InvalidParams, 'This server does not support alt. Nothing was uploaded.');
      }
    }
    if (!TOOLS.includes(request.params.name)) throw new McpError(ErrorCode.InvalidParams, 'There is no such tool.');
    return forward(request, signal);
  });
  server.setRequestHandler(ListResourcesRequestSchema, async (request, { signal }) => {
    const result = await forward(request, signal);
    return { ...result, resources: (Array.isArray(result.resources) ? result.resources : []).filter((r) => RESOURCES.includes(r?.uri)) };
  });
  server.setRequestHandler(ReadResourceRequestSchema, async (request, { signal }) => {
    if (!RESOURCES.includes(request.params.uri)) throw new McpError(ErrorCode.InvalidParams, 'There is no such resource.');
    return forward(request, signal);
  });
  return server;
}

// Runs until the agent closes stdin. Takes a saved connection and nothing else: no address, key or
// environment variable can point it at another server.
export async function runBridge(id, dir, version) {
  const profile = await openProfiles(dir).read(id);
  if (!profile || profile.state !== 'active' || !profile.key) {
    throw new PlainError('This connection was removed. Run artifacts connect with the address of your server.');
  }
  let cwd = null;
  try { cwd = process.cwd(); } catch { /* the folder is gone */ }
  const server = createBridge(profile, { version, cwd, closed: [dir] });
  const closed = new Promise((resolve) => {
    for (const event of ['end', 'close']) process.stdin.once(event, resolve);
    process.stdout.once('error', resolve);
  });
  await server.connect(new StdioServerTransport());
  await closed;
}
