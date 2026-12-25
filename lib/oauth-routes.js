// Sign-in for MCP clients, on only with MCP_OAUTH=1. A client finds out where to go, a signed-in person
// allows it at /oauth/authorize, and the client trades its code for an access token that lasts an hour
// and works on /mcp alone. The rules of a sign-in are in lib/oauth-grants.js, the clients that may ask
// in lib/oauth-clients.js, the page in lib/oauth-page.js.
//
// Follows the MCP authorization specification of 2026-07-28. Nothing here calls another server.

import crypto from 'node:crypto';
import express from 'express';

import { createRateLimiter } from '../ratelimit.js';
import { createApprovalGuards, isPrefetch, openedByPerson } from './approval-guards.js';
import { connectPageCsp } from './connect-page.js';
import { refuse } from './error-codes.js';
import { ApiError, StorageTimeoutError } from './errors.js';
import { findClient, returnsHome } from './oauth-clients.js';
import { ACCESS_SCOPE, createOAuthGrants, OAuthError, REVIEW_SECONDS } from './oauth-grants.js';
import { oauthPage } from './oauth-page.js';

const CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const HANDLE = /^[A-Za-z0-9_-]{22}$/;

// The options are those of createConnectRoutes. Throws when BASE_URL cannot carry a sign-in.
export function createOAuthRoutes({ store, baseUrl, mode, elsewhere, branding, clientIp, log, headers }) {
  const { auth, update, createKey, liveSession, sessionPrincipal, sessionCsrf } = store;
  const { base, insecure, wrongWay, person } = createApprovalGuards({ auth, liveSession, sessionPrincipal, baseUrl });
  if (!base || insecure) throw new Error(`MCP_OAUTH needs BASE_URL to be an https address, or localhost. It is ${baseUrl}.`);
  if (base.origin !== baseUrl) throw new Error(`MCP_OAUTH needs a BASE_URL in small letters with no path after the host. Use ${base.origin}, not ${baseUrl}.`);

  const issuer = base.origin;
  const resource = `${issuer}/mcp`;
  const about = `${issuer}/.well-known/oauth-protected-resource/mcp`;
  const grants = createOAuthGrants({ auth, update, createKey, mode, origin: issuer, resource });
  const failures = createRateLimiter({ windowMs: 60_000, max: 30 });
  const router = express.Router({ caseSensitive: true });

  const describe = (facts) => (req, res) => res.set('Cache-Control', 'no-store').json(facts);
  router.get(['/.well-known/oauth-protected-resource/mcp', '/.well-known/oauth-protected-resource'], describe({
    resource,
    authorization_servers: [issuer],
    scopes_supported: [ACCESS_SCOPE],
    bearer_methods_supported: ['header'],
  }));
  router.get('/.well-known/oauth-authorization-server', describe({
    issuer,
    authorization_endpoint: `${issuer}/oauth/authorize`,
    token_endpoint: `${issuer}/oauth/token`,
    revocation_endpoint: `${issuer}/oauth/revoke`,
    response_types_supported: ['code'],
    response_modes_supported: ['query'],
    grant_types_supported: ['authorization_code'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none'],
    revocation_endpoint_auth_methods_supported: ['none'],
    scopes_supported: [ACCESS_SCOPE],
    authorization_response_iss_parameter_supported: true,
    // True for the documents in lib/oauth-clients.js. A client asks only when it sees this.
    client_id_metadata_document_supported: true,
  }));

  // Back to the client, with the state it sent and the name of this server (RFC 9207).
  function wayBack({ redirect, state }, answer) {
    const url = new URL(redirect);
    for (const [name, value] of Object.entries({ ...answer, state, iss: issuer })) {
      if (typeof value === 'string') url.searchParams.set(name, value);
    }
    return url.href;
  }

  // What is wrong with a request whose client and way back are fine, or null.
  function fault(query) {
    const twice = [...new Set(query.keys())].find((name) => query.getAll(name).length > 1);
    if (twice) return ['invalid_request', 'A parameter was sent twice.'];
    if (query.get('response_type') !== 'code') return ['unsupported_response_type', 'response_type must be code.'];
    if (query.get('code_challenge_method') !== 'S256' || !CHALLENGE.test(query.get('code_challenge') ?? '')) {
      return ['invalid_request', 'A code_challenge with the method S256 is required.'];
    }
    if (!sameAddress(query.get('resource'))) return ['invalid_target', `resource must be ${resource}.`];
    if (query.get('scope') && query.get('scope') !== ACCESS_SCOPE) return ['invalid_scope', `scope can only be ${ACCESS_SCOPE}.`];
    return null;
  }
  // The host may come in capital letters. Anything else that differs is another address.
  const sameAddress = (value) => typeof value === 'string' && URL.canParse(value) && new URL(value).href === resource;

  router.get('/oauth/authorize', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (isPrefetch(req)) return res.status(503).end();
    const show = (state, facts, status = 200) => {
      const nonce = crypto.randomBytes(16).toString('base64');
      res.status(status).set({ ...headers, 'Content-Security-Policy': connectPageCsp(nonce) });
      res.type('html').send(oauthPage({ state, nonce, address: baseUrl, branding: branding(), elsewhere, ...facts }));
    };
    const wrong = wrongWay(req);
    if (wrong) return show(wrong, {}, 403);

    const { searchParams: query } = new URL(req.originalUrl, issuer);
    // Until these two are known to be right, nobody is sent anywhere.
    const client = query.getAll('client_id').length === 1 ? findClient(query.get('client_id')) : null;
    if (!client) return show('unknown', {}, 400);
    const redirect = query.get('redirect_uri');
    if (query.getAll('redirect_uri').length !== 1 || !returnsHome(client, redirect)) return show('return', { client }, 400);

    const state = query.get('state') ?? undefined;
    const problem = fault(query);
    if (problem) return res.redirect(302, wayBack({ redirect, state }, { error: problem[0], error_description: problem[1] }));

    if (mode() !== 'active') return show('paused', { client });
    if (!openedByPerson(req)) return show('browser', { client });
    const cookie = liveSession(req);
    if (!cookie) return show('signed-out', { client });
    const handle = grants.review({ client, redirect, challenge: query.get('code_challenge'), state, session: { cookie } });
    show('review', { client, handle, csrf: sessionCsrf(req), redirect, seconds: REVIEW_SECONDS });
  });

  router.post('/api/auth/oauth/decide', person('Sign in again and restart the sign-in in your app.'), (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const { handle, decision } = req.body ?? {};
      if (typeof handle !== 'string' || !HANDLE.test(handle)) throw new ApiError(400, 'handle is not valid.', 'invalid_request');
      if (!['allow', 'deny'].includes(decision)) throw new ApiError(400, 'decision must be allow or deny.', 'invalid_request');
      const asked = grants.decide({ handle, allow: decision === 'allow', session: req.approver });
      log('oauth', { ip: clientIp(req), outcome: asked.code ? 'approved' : 'denied', client: asked.client.name });
      res.json({ to: wayBack(asked, asked.code ? { code: asked.code } : { error: 'access_denied', error_description: 'The person did not allow it.' }) });
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      refuse(res, err);
    }
  });

  // The two routes a client calls by itself. Their refusals have the shape OAuth clients read.
  const form = express.urlencoded({ extended: false, limit: '16kb' });
  const machine = (work) => async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const ip = clientIp(req);
    try {
      if (wrongWay(req)) throw new OAuthError('invalid_request', `This server answers at ${baseUrl}.`);
      const { limited, retryAfter } = failures.check(ip);
      if (limited) throw new OAuthError('temporarily_unavailable', `Too many tries. Try again in ${retryAfter} seconds.`, { status: 429, retryAfter });
      if (!req.is('application/x-www-form-urlencoded')) throw new OAuthError('invalid_request', 'Send the fields as application/x-www-form-urlencoded.');
      if (Object.values(req.body).some((value) => typeof value !== 'string')) throw new OAuthError('invalid_request', 'A field was sent twice.');
      await work(req, res, ip);
    } catch (err) {
      if (err instanceof StorageTimeoutError) return next(err);
      const known = err instanceof OAuthError;
      if (!known) console.error('oauth: the access token could not be saved or removed:', err);
      const { code, message, status, retryAfter } = known ? err : { code: 'server_error', message: 'The server could not save this. Start the sign-in again.', status: 500 };
      if (known && status === 400) failures.fail(ip);
      if (retryAfter) res.set('Retry-After', String(retryAfter));
      log('oauth', { ip, outcome: code });
      res.status(status).json({ error: code, error_description: message });
    }
  };

  router.post('/oauth/token', form, machine(async (req, res, ip) => {
    const { grant_type: type, client_id: client, code, code_verifier: verifier, redirect_uri: redirect, resource: target } = req.body;
    if (type !== 'authorization_code') throw new OAuthError('unsupported_grant_type', 'grant_type can only be authorization_code.');
    if (!findClient(client)) throw new OAuthError('invalid_client', 'This server does not know this client.');
    if (!code || !VERIFIER.test(verifier ?? '')) throw new OAuthError('invalid_request', 'code and code_verifier are required.');
    const made = await grants.exchange({ client, code, verifier, redirect, target: sameAddress(target) ? resource : target });
    log('oauth', { ip, outcome: 'issued', keyId: made.record.id });
    res.json({ access_token: made.token, token_type: 'Bearer', expires_in: made.expiresIn, scope: ACCESS_SCOPE });
  }));

  // Works in every mode, so access can always be ended. An unknown token has already ended.
  router.post('/oauth/revoke', form, machine(async (req, res, ip) => {
    const { token, client_id: client } = req.body;
    if (!token) throw new OAuthError('invalid_request', 'token is required.');
    const keyId = await grants.revoke({ token, client });
    if (keyId) log('oauth', { ip, outcome: 'removed', keyId });
    res.status(200).end();
  }));

  // What a refused call to /mcp is told, so its client can start a sign-in.
  const challenge = (token) =>
    `Bearer ${token ? 'error="invalid_token", ' : ''}resource_metadata="${about}", scope="${ACCESS_SCOPE}"`;

  return { router, resource, challenge, forgetSession: grants.forgetSession };
}
