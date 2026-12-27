// Sign-in for MCP clients over HTTP: what each side is told, who may allow it, and what the access
// opens. Timing and races are in oauth-grants.test.js.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

import { startServer } from './helpers/server.js';
import { tmpDir } from './helpers/tmp.js';

const ON = { MCP_OAUTH: '1', ARTIFACTS_ADMIN_USERNAME: 'admin', ARTIFACTS_ADMIN_PASSWORD: 'admin-password' };
const OPENED = { 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'document' };
const CLAUDE = 'https://claude.ai/oauth/claude-code-client-metadata';
const RETURN = 'http://localhost:53211/callback';
const PUBLISH = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'publish_artifact', arguments: { content: '<p>hi</p>', type: 'html' } } };

// fetch() replaces Host and Sec-Fetch-Mode with its own, so what a browser sends goes out by hand.
function visit(base, route, headers) {
  const { port } = new URL(base);
  return new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port, path: route, headers }, (res) => {
      let html = '';
      res.on('data', (d) => { html += d; }).on('end', () => resolve({ status: res.statusCode, headers: res.headers, html }));
    }).on('error', reject);
  });
}
const shown = ({ html }) => html.match(/id="main" data-state="([a-z-]+)"/)[1];
const secrets = /artifacts-csrf"|oauth-review"/;

async function setup(t, env = {}) {
  const srv = await startServer({ ...ON, ...env });
  t.after(() => srv.stop());
  const post = (route, body, headers = {}) => fetch(`${srv.base}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  const login = async () => {
    const res = await post('/api/auth/login', { username: 'admin', password: 'admin-password' });
    const { csrf } = await res.json();
    return { Cookie: res.headers.get('set-cookie').split(';')[0], 'X-Artifacts-Csrf': csrf, Origin: srv.base };
  };
  // One sign-in of a client. A field set to undefined is left out.
  const ask = (extra = {}) => {
    const verifier = crypto.randomBytes(32).toString('base64url');
    const fields = {
      response_type: 'code', client_id: CLAUDE, redirect_uri: RETURN, state: 'st&te', scope: 'publish', resource: `${srv.base}/mcp`,
      code_challenge_method: 'S256', code_challenge: crypto.createHash('sha256').update(verifier).digest('base64url'), ...extra,
    };
    const query = new URLSearchParams(Object.entries(fields).filter(([, value]) => value !== undefined));
    return { verifier, route: `/oauth/authorize?${query}` };
  };
  const open = (route, who, headers = OPENED) => visit(srv.base, route, { ...(who && { Cookie: who.Cookie }), ...headers });
  const handleOf = ({ html }) => html.match(/name="oauth-review" content="([^"]+)"/)[1];
  const decide = (handle, decision, who) => post('/api/auth/oauth/decide', { handle, decision }, who);
  const form = (route, fields) => fetch(`${srv.base}${route}`, { method: 'POST', body: new URLSearchParams(fields) });
  const approve = async (who) => {
    const { verifier, route } = ask();
    const res = await decide(handleOf(await open(route, who)), 'allow', who);
    const { to } = await res.json();
    return { verifier, code: new URL(to).searchParams.get('code'), to };
  };
  const exchange = ({ code, verifier }, extra = {}) => form('/oauth/token', {
    grant_type: 'authorization_code', client_id: CLAUDE, code, code_verifier: verifier, redirect_uri: RETURN, resource: `${srv.base}/mcp`, ...extra,
  });
  const access = async (who) => (await (await exchange(await approve(who))).json()).access_token;
  const mcp = (token, body = PUBLISH) => post('/mcp', body, { Accept: 'application/json, text/event-stream', ...(token && { Authorization: `Bearer ${token}` }) });
  const keys = async () => (await srv.api('GET', '/api/keys')).json();
  return { srv, post, login, ask, open, handleOf, decide, form, approve, exchange, access, mcp, keys };
}
const said = async (res, status, error) => {
  assert.equal(res.status, status);
  const body = await res.json();
  assert.equal(body.code ?? body.error, error);
};

// Each case has its own server, so four run at once.
describe('OAuth sign-in for agents', { concurrency: 4 }, () => {
  test('off, nothing answers and an MCP client is not told to sign in', async (t) => {
    const { srv, ask, open, mcp, form, decide, login } = await setup(t, { MCP_OAUTH: '' });
    const who = await login();
    for (const route of ['/.well-known/oauth-authorization-server', '/.well-known/oauth-protected-resource/mcp', ask().route]) assert.equal((await open(route, who)).status, 404);
    for (const route of ['/oauth/token', '/oauth/revoke']) assert.equal((await form(route, {})).status, 404);
    assert.equal((await decide('x', 'allow', who)).status, 404);
    const refused = await mcp();
    assert.deepEqual([refused.status, refused.headers.get('www-authenticate')], [401, null]);
    assert.equal((await srv.api('GET', '/api/keys')).status, 200);
    const config = await fetch(`${srv.base}/api/config`, { headers: who });
    assert.equal(config.status, 200);
    assert.equal((await config.json()).agentSignIn, false);
  });

  test('config offers sign-in for MCP clients to the owner session only', async (t) => {
    const { srv, login } = await setup(t);
    const config = await fetch(`${srv.base}/api/config`, { headers: await login() });
    assert.equal(config.status, 200);
    assert.equal((await config.json()).agentSignIn, true);
    const asKey = await srv.api('GET', '/api/config');
    assert.equal(asKey.status, 200);
    assert.equal(Object.hasOwn(await asKey.json(), 'agentSignIn'), false);
  });

  // The client of the MCP SDK does every step a real client does, from the address alone.
  test('the client of the MCP SDK signs in from the address alone, publishes, and stops when removed', async (t) => {
    const tried = path.join(await tmpDir(), 'tried');
    // Preloaded, it refuses and writes down every connection that would leave this computer.
    const { srv, login, open, handleOf, decide, keys } = await setup(t, { NODE_OPTIONS: `--import=${new URL('./helpers/no-network.js', import.meta.url).href}`, NO_NETWORK_LOG: tried });
    const who = await login();
    const kept = {};
    let sentTo;
    const provider = {
      redirectUrl: RETURN,
      clientMetadata: { client_name: 'test', redirect_uris: [RETURN] },
      clientMetadataUrl: CLAUDE,
      state: () => 'from-the-sdk',
      clientInformation: () => kept.client,
      saveClientInformation: (value) => { kept.client = value; },
      tokens: () => kept.tokens,
      saveTokens: (value) => { kept.tokens = value; },
      codeVerifier: () => kept.verifier,
      saveCodeVerifier: (value) => { kept.verifier = value; },
      redirectToAuthorization: (url) => { sentTo = url; },
    };
    const connect = async () => {
      const transport = new StreamableHTTPClientTransport(new URL(`${srv.base}/mcp`), { authProvider: provider });
      const client = new Client({ name: 'test', version: '1' });
      try {
        await client.connect(transport);
      } catch (err) {
        return { transport, err };
      }
      t.after(() => client.close());
      return { client };
    };
    const { transport, err } = await connect();
    assert.ok(err instanceof UnauthorizedError);
    const { to } = await (await decide(handleOf(await open(sentTo.pathname + sentTo.search, who)), 'allow', who)).json();
    const back = new URL(to);
    assert.deepEqual([back.origin + back.pathname, back.searchParams.get('state'), back.searchParams.get('iss')], [RETURN, 'from-the-sdk', srv.base]);
    await transport.finishAuth(back.searchParams.get('code'));

    const { client } = await connect();
    // Bigger than a caller without publish rights may send, so the size gate has to know the token too.
    const { structuredContent } = await client.callTool({ name: 'publish_artifact', arguments: { type: 'html', content: `<p>${'x'.repeat(300_000)}</p>` } });
    const listed = await (await srv.api('GET', '/api/artifacts')).json();
    assert.deepEqual(listed.map((file) => [file.slug, file.visibility]), [[structuredContent.slug, 'private']]);
    assert.equal((await client.callTool({ name: 'delete_artifact', arguments: { slug: structuredContent.slug } })).isError, true);

    // Refused, the client renews by itself and repeats the call.
    const before = kept.tokens;
    kept.tokens = { ...before, access_token: 'ended' };
    assert.equal((await client.callTool({ name: 'list_artifacts', arguments: {} })).isError, undefined);
    assert.notEqual(kept.tokens.refresh_token, before.refresh_token);

    const [row, ...more] = await keys();
    assert.deepEqual(more, []);
    assert.deepEqual([row.signedInApp, row.scopes, row.connectedFrom], ['Claude Code', ['publish'], undefined]);
    assert.equal((await srv.api('DELETE', `/api/keys/${row.id}`)).status, 200);
    await assert.rejects(client.callTool({ name: 'list_artifacts', arguments: {} }));
    assert.doesNotMatch(await readFile(tried, 'utf8'), /^(?!watching )./m);

    const stored = srv.output() + await readFile(path.join(srv.dataDir, 'artifacts', 'auth.json'), 'utf8');
    for (const secret of [before.access_token, before.refresh_token, kept.verifier, back.searchParams.get('code')]) assert.ok(!stored.includes(secret));
  });

  test('access opens /mcp and nothing else, and keys work as before', async (t) => {
    const { srv, post, login, access, mcp, form, keys } = await setup(t);
    const who = await login();
    const token = await access(who);
    assert.equal((await mcp(token)).status, 200);
    const bearer = { Authorization: `Bearer ${token}` };
    for (const [method, route] of [['GET', '/api/artifacts'], ['POST', '/api/artifacts'], ['GET', '/api/keys'], ['GET', '/api/auth/connect/self'], ['DELETE', '/api/auth/connect/self'], ['GET', '/api/start']]) {
      assert.equal((await srv.api(method, route, method === 'POST' ? { content: 'x' } : undefined, bearer)).status, 401, route);
    }
    assert.equal((await post('/mcp?x=1', PUBLISH, { Accept: 'application/json, text/event-stream', ...bearer })).status, 200);

    const plain = await (await srv.api('POST', '/api/keys', { name: 'by hand' })).json();
    assert.equal((await mcp(plain.key)).status, 200);
    // Revoking ends access of MCP clients only, whoever asks.
    assert.equal((await form('/oauth/revoke', { token: plain.key })).status, 200);
    assert.equal((await mcp(plain.key)).status, 200);
    await said(await form('/oauth/revoke', { token, client_id: 't3-code' }), 400, 'invalid_grant');
    assert.equal((await mcp(token)).status, 200);
    assert.equal((await form('/oauth/revoke', { token, client_id: CLAUDE })).status, 200);
    const refused = await mcp(token);
    assert.equal(refused.status, 401);
    assert.match(refused.headers.get('www-authenticate'), /^Bearer error="invalid_token", resource_metadata="[^"]+\/\.well-known\/oauth-protected-resource\/mcp", scope="publish"$/);
    assert.deepEqual((await keys()).map((k) => k.id), [plain.id]);

    // Turned off in the list, it stops with the next request as well.
    const other = await access(who);
    const row = (await keys()).find((k) => k.signedInApp);
    await srv.api('PATCH', `/api/keys/${row.id}`, { disabled: true });
    assert.equal((await mcp(other)).status, 401);
  });

  test('a client or a way back this server does not know is never answered', async (t) => {
    const { ask, open, login } = await setup(t);
    const who = await login();
    const never = [
      [{ client_id: 'https://evil.example/client.json' }, 'unknown'],
      [{ client_id: undefined }, 'unknown'],
      [{ redirect_uri: 'https://evil.example/callback' }, 'return'],
      [{ redirect_uri: undefined }, 'return'],
    ];
    for (const [extra, state] of never) {
      const res = await open(ask(extra).route, who);
      assert.deepEqual([res.status, shown(res), res.headers.location], [400, state, undefined]);
      assert.doesNotMatch(res.html, /evil\.example/);
    }
    for (const name of ['client_id', 'redirect_uri']) assert.equal((await open(`${ask().route}&${name}=x`, who)).status, 400);

    const told = {
      invalid_target: [{ resource: undefined }, { resource: 'https://evil.example/mcp' }],
      invalid_scope: [{ scope: 'full' }, { scope: 'publish full' }],
      invalid_request: [{ code_challenge: undefined }, { code_challenge_method: 'plain' }],
      unsupported_response_type: [{ response_type: 'token' }],
    };
    for (const [error, extras] of Object.entries(told)) {
      for (const extra of extras) {
        const { headers } = await open(ask(extra).route, who);
        const back = new URL(headers.location);
        assert.deepEqual([back.host, back.searchParams.get('error'), back.searchParams.get('state')], ['localhost:53211', error, 'st&te']);
      }
    }
  });

  test('a wrong verifier, way back, address or client gets nothing, and a code works once', async (t) => {
    const { login, approve, exchange, mcp, keys } = await setup(t);
    const who = await login();
    const wrong = [
      [{ code_verifier: crypto.randomBytes(32).toString('base64url') }, 'invalid_grant'],
      [{ redirect_uri: 'http://localhost:53212/callback' }, 'invalid_grant'],
      [{ client_id: 't3-code' }, 'invalid_grant'],
      [{ client_id: 'nobody' }, 'invalid_client'],
      [{ resource: 'https://evil.example/mcp' }, 'invalid_target'],
      [{ grant_type: 'client_credentials' }, 'unsupported_grant_type'],
    ];
    for (const [extra, error] of wrong) await said(await exchange(await approve(who), extra), 400, error);
    assert.deepEqual(await keys(), []);

    const good = await approve(who);
    const first = await exchange(good);
    assert.equal(first.headers.get('cache-control'), 'no-store');
    const { access_token: token, refresh_token: renewal, ...rest } = await first.json();
    assert.match(renewal, /^ahr_/);
    assert.deepEqual(rest, { token_type: 'Bearer', expires_in: 3600, scope: 'publish' });
    assert.equal((await mcp(token)).status, 200);
    await said(await exchange(good), 400, 'invalid_grant');
    assert.equal((await mcp(token)).status, 401);
  });

  test('renewal and access end together, and not with a sign-out', async (t) => {
    const { srv, post, login, approve, exchange, form, mcp, keys } = await setup(t);
    let who = await login();
    const signIn = async () => (await exchange(await approve(who))).json();
    const renew = (token, extra) => form('/oauth/token', { grant_type: 'refresh_token', client_id: CLAUDE, refresh_token: token, ...extra });
    const pair = await signIn();
    for (const [extra, error] of [[{ client_id: 't3-code' }, 'invalid_grant'], [{ resource: 'https://evil.example/mcp' }, 'invalid_target'], [{ scope: 'full' }, 'invalid_scope']]) {
      await said(await renew(pair.refresh_token, extra), 400, error);
    }
    await said(await renew('ahr_' + 'x'.repeat(64)), 400, 'invalid_grant');
    // As with the keys of artifacts connect.
    await post('/api/auth/logout', {}, who);
    who = await login();
    const next = await (await renew(pair.refresh_token, { resource: `${srv.base}/mcp` })).json();
    assert.deepEqual([next.token_type, next.expires_in, next.scope], ['Bearer', 3600, 'publish']);
    assert.equal((await mcp(next.access_token)).status, 200);
    // It renews access to /mcp and is no access itself.
    assert.equal((await mcp(next.refresh_token)).status, 401);
    assert.equal((await srv.api('GET', '/api/artifacts', undefined, { Authorization: `Bearer ${next.refresh_token}` })).status, 401);

    const endings = {
      remove: (id) => srv.api('DELETE', `/api/keys/${id}`),
      'turn off': (id) => srv.api('PATCH', `/api/keys/${id}`, { disabled: true }),
      'the client': (id, { refresh_token: token }) => form('/oauth/revoke', { token, client_id: CLAUDE }),
    };
    let live = next;
    for (const [what, end] of Object.entries(endings)) {
      const row = (await keys()).find((k) => !k.disabled);
      assert.ok((await end(row.id, live)).ok, what);
      assert.equal((await mcp(live.access_token)).status, 401, what);
      await said(await renew(live.refresh_token), 400, 'invalid_grant');
      live = await signIn();
    }
  });

  test('allowing needs the session that saw the review, its token and this exact origin', async (t) => {
    const { srv, login, ask, open, handleOf, decide, keys } = await setup(t);
    const [who, other] = [await login(), await login()];
    const handle = handleOf(await open(ask().route, who));
    const without = (name) => Object.fromEntries(Object.entries(who).filter(([key]) => key !== name));
    await said(await decide(handle, 'allow', without('Cookie')), 401, 'sign_in_required');
    await said(await decide(handle, 'allow', without('X-Artifacts-Csrf')), 401, 'sign_in_required');
    await said(await decide(handle, 'allow', { ...without('Cookie'), Authorization: 'Bearer test-bootstrap-key-0123456789' }), 401, 'sign_in_required');
    await said(await decide(handle, 'allow', without('Origin')), 403, 'wrong_origin');
    await said(await decide(handle, 'allow', { ...who, Origin: srv.base.replace('127.0.0.1', 'localhost') }), 403, 'wrong_origin');
    await said(await decide(handle, 'allow', other), 409, 'review_expired');
    const denied = new URL((await (await decide(handle, 'deny', who)).json()).to);
    assert.deepEqual([denied.searchParams.get('error'), denied.searchParams.get('code'), denied.searchParams.get('iss')], ['access_denied', null, srv.base]);
    await said(await decide(handle, 'allow', who), 409, 'review_expired');
    assert.deepEqual(await keys(), []);
  });

  // A published page on the same address sends the session along, so for it only these headers matter.
  test('only a person opening the page can answer it', async (t) => {
    const { login, ask, open } = await setup(t);
    const who = await login();
    const { route } = ask();
    const opened = await open(route, who);
    assert.equal(shown(opened), 'review');
    assert.match(opened.html, secrets);
    assert.equal(opened.headers['x-frame-options'], 'DENY');
    assert.equal(opened.headers['cross-origin-opener-policy'], 'same-origin');
    assert.equal(opened.headers['cache-control'], 'no-store');
    assert.match(opened.headers['content-security-policy'], /script-src 'nonce-[^']+';.*frame-ancestors 'none'/);
    for (const headers of [{ 'Sec-Fetch-Mode': 'navigate', 'Sec-Fetch-Dest': 'iframe' }, { 'Sec-Fetch-Mode': 'cors', 'Sec-Fetch-Dest': 'empty' }, {}, { ...OPENED, 'Sec-Purpose': 'prefetch;prerender' }]) {
      assert.doesNotMatch((await open(route, who, headers)).html, secrets);
    }
    assert.equal(shown(await open(route)), 'signed-out');
    assert.equal(shown(await open(route, who, { ...OPENED, Host: 'evil.example' })), 'address');
  });

  test('signing out here, everywhere, or a new password ends an approval nobody collected', async (t) => {
    const { post, login, approve, exchange, keys } = await setup(t);
    const endings = {
      here: (who) => post('/api/auth/logout', { here: true }, who),
      everywhere: (who) => post('/api/auth/logout', {}, who),
      password: (who) => post('/api/auth/password', { currentPassword: 'admin-password', newPassword: 'admin-password-2' }, who),
    };
    for (const [what, end] of Object.entries(endings)) {
      const who = await login();
      const approved = await approve(who);
      assert.equal((await end(who)).status, 200, what);
      await said(await exchange(approved), 400, 'invalid_grant');
    }
    assert.deepEqual(await keys(), []);
  });

  test('a paused server hands out nothing', async (t) => {
    const { login, ask, open } = await setup(t, { SERVICE_MODE: 'no_uploads' });
    const page = await open(ask().route, await login());
    assert.equal(shown(page), 'paused');
    assert.doesNotMatch(page.html, secrets);
  });

  test('the server does not start with sign-in on and an address that cannot carry it', async () => {
    for (const BASE_URL of ['http://desk.example.org', 'https://desk.example.org/files']) {
      await assert.rejects(startServer({ ...ON, BASE_URL }), /MCP_OAUTH needs/);
    }
  });

  // Behind a proxy everybody can have one address, and junk from a stranger must not end good access.
  test('a flood of bad calls stops no client that has a good code or token', async (t) => {
    const s = await setup(t);
    const who = await s.login();
    const first = await (await s.exchange(await s.approve(who))).json();
    const approved = await s.approve(who);
    const junk = () => s.form('/oauth/token', { grant_type: 'refresh_token', client_id: 'nobody', refresh_token: 'x' });
    const answers = await Promise.all(Array.from({ length: 40 }, junk));
    assert.ok(answers.some((res) => res.status === 429));
    assert.equal((await s.exchange(approved)).status, 200);
    assert.equal((await s.form('/oauth/token', { grant_type: 'refresh_token', client_id: CLAUDE, refresh_token: first.refresh_token })).status, 200);
    assert.equal((await junk()).status, 429);
  });

  test('nobody is sent on before they are signed in, and the page knows that a link opened it', async (t) => {
    const s = await setup(t);
    const { route } = s.ask({ response_type: 'token' });
    const stranger = await s.open(route);
    assert.deepEqual([stranger.status, stranger.headers.location], [200, undefined]);
    const who = await s.login();
    assert.match((await s.open(route, who)).headers.location, /error=unsupported_response_type/);
    const from = async (site) => /name="oauth-from" content="web"/.test((await s.open(s.ask().route, who, { ...OPENED, 'Sec-Fetch-Site': site })).html);
    assert.deepEqual([await from('cross-site'), await from('none'), await from('same-origin')], [true, false, false]);
  });
});
