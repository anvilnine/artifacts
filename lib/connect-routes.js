// `artifacts connect`: a terminal asks for a key, a signed-in person approves on /connect, and the
// terminal collects the key once. The requests themselves are in lib/connect-requests.js, the page
// in lib/connect-page.js. The key is an ordinary managed key with the publish scope.

import crypto from 'node:crypto';
import express from 'express';

import { verifySession } from './auth.js';
import { createConnectRequests, CONNECT_SCOPES, POLL_SECONDS, REQUEST_LIFE_SECONDS } from './connect-requests.js';
import { connectPage, connectPageCsp } from './connect-page.js';
import { isComputerName } from './computer-names.js';
import { refuse } from './error-codes.js';
import { ApiError, StorageTimeoutError } from './errors.js';

const API = '/api/auth/connect';
const CLIENT = 'artifacts-cli';
const SYSTEMS = ['macos', 'linux', 'windows'];
const DIGEST = /^[A-Za-z0-9_-]{43}$/; // 32 bytes as base64url: the challenge, the verifier, the device code
const HANDLE = /^[A-Za-z0-9_-]{22}$/;
const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;

const invalid = (message) => new ApiError(400, message, 'invalid_request');

// The body as an object that holds the required fields, maybe the optional ones, and nothing else.
function fields(body, required, optional = []) {
  const names = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
  const odd = names.find((name) => !required.includes(name) && !optional.includes(name));
  if (odd !== undefined) throw invalid('The request has a field this server does not know.');
  const missing = required.find((name) => !names.includes(name));
  if (missing) throw invalid(`${missing} is required.`);
  return body;
}

// Is this a person opening the page in a tab? Unlike the dashboard, a browser that does not say so
// gets no token: a page that hands out approvals does not guess.
const openedByPerson = (req) => req.get('sec-fetch-mode') === 'navigate' && req.get('sec-fetch-dest') === 'document';

// `elsewhere` is null, or { url } when another service signs people in.
// `store` holds the parts of the auth store named below. `headers` are the dashboard's own page headers.
export function createConnectRoutes({ store, baseUrl, mode, room, elsewhere, branding, clientIp, log, headers }) {
  const { auth, update, createKey, liveSession, sessionPrincipal, sessionCsrf, requireConnectedKey } = store;
  const base = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
  const requests = createConnectRequests({ adminSecret: () => auth.adminSecret, mode, createKey, origin: base?.origin });

  // The name of what is wrong with how this request got here, or null. The address is always the one
  // in BASE_URL, never one a header suggests.
  function wrongWay(req) {
    const host = `${base?.protocol}//${req.headers.host}`;
    if (!base || !URL.canParse(host) || new URL(host).host !== base.host) return 'address';
    if (base.protocol === 'https:') return null;
    // Only this address counts, not who calls: in Docker the host's own calls come from a bridge.
    // The command sends a key over plain http to localhost only.
    return LOCAL_HOST.test(base.hostname) ? null : 'insecure';
  }

  const router = express.Router({ caseSensitive: true });

  router.use(API, (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const wrong = wrongWay(req);
    if (wrong === 'address') {
      return refuse(res, { status: 403, message: `This server answers at ${baseUrl}. If you used that address, its proxy must pass on the Host header.`, code: 'wrong_address' });
    }
    if (wrong) {
      return refuse(res, { status: 403, message: 'Connecting needs an https address. Plain http works only when BASE_URL is localhost.', code: 'https_required' });
    }
    next();
  });

  // What was sent is never repeated or logged.
  const answer = (work) => async (req, res, next) => {
    try {
      res.json(await work(req));
    } catch (err) {
      if (!(err instanceof ApiError) || err instanceof StorageTimeoutError) return next(err);
      if (err.cause) console.error('connect: the key could not be saved:', err.cause);
      refuse(res, err);
    }
  };

  // For the terminal only. A browser always names its origin on a POST, so a page cannot call these.
  function terminal(req, res, next) {
    if (req.headers.origin === undefined) return next();
    refuse(res, { status: 403, message: 'This address is for the artifacts command, not for a browser.', code: 'browser_refused' });
  }

  // For the page only: this exact origin, a session that is live now, and its CSRF token.
  function person(req, res, next) {
    if (req.headers.origin !== base.origin) {
      return refuse(res, { status: 403, message: 'Requests from this address are not accepted here.', code: 'wrong_origin' });
    }
    const cookie = liveSession(req);
    if (!cookie || !sessionPrincipal(req, { csrf: true })) {
      return refuse(res, { status: 401, message: 'Sign in again and restart connect.', code: 'sign_in_required' });
    }
    const { exp, sub } = verifySession(cookie, auth.adminSecret);
    req.connectSession = { cookie, exp, sub };
    next();
  }

  router.post(`${API}/start`, terminal, answer((req) => {
    const body = fields(req.body, ['client_id', 'code_challenge', 'os', 'label'], ['scope', 'expires_in_days']);
    if (body.client_id !== CLIENT) throw invalid(`client_id must be ${CLIENT}.`);
    if (typeof body.code_challenge !== 'string' || !DIGEST.test(body.code_challenge)) throw invalid('code_challenge must be a SHA-256 digest as base64url.');
    if (!SYSTEMS.includes(body.os)) throw invalid(`os must be one of: ${SYSTEMS.join(', ')}.`);
    if (!isComputerName(body.label)) throw invalid('label must be a name the artifacts command makes.');
    if (body.scope !== undefined && !CONNECT_SCOPES.includes(body.scope)) throw invalid('scope can only be publish.');
    const days = body.expires_in_days;
    if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 365)) throw invalid('expires_in_days must be a whole number from 1 to 365.');
    const { deviceCode, userCode } = requests.start({ challenge: body.code_challenge, label: body.label, os: body.os, days, ip: clientIp(req) });
    return {
      device_code: deviceCode,
      user_code: userCode,
      verification_uri: new URL(`${baseUrl}/connect`).href,
      expires_in: REQUEST_LIFE_SECONDS,
      interval: POLL_SECONDS,
    };
  }));

  router.post(`${API}/lookup`, person, answer((req) => {
    const { user_code: code } = fields(req.body, ['user_code']);
    if (typeof code !== 'string' || code.length > 64) throw invalid('user_code must be the code from the terminal.');
    const ip = clientIp(req);
    let found;
    try {
      found = requests.lookup({ code, session: req.connectSession, ip });
    } catch (err) {
      log('connect', { ip, outcome: err.code });
      throw err;
    }
    const { request } = found;
    return {
      handle: found.handle,
      expires_in: found.expiresIn,
      user_code: found.code,
      label: request.label,
      os: request.os,
      network: request.ip,
      requestedAt: new Date(request.createdAt).toISOString(),
      name: request.name,
      scope: CONNECT_SCOPES[0],
      expiresAt: request.expiresAt,
      origin: base.origin,
      // With one-time sign-in the session names an id of the other service, which tells a person nothing.
      account: elsewhere ? null : req.connectSession.sub,
    };
  }));

  router.post(`${API}/decide`, person, answer((req) => {
    const { handle, decision } = fields(req.body, ['handle', 'decision']);
    if (typeof handle !== 'string' || !HANDLE.test(handle)) throw invalid('handle is not valid.');
    if (!['allow', 'deny'].includes(decision)) throw invalid('decision must be allow or deny.');
    const request = requests.decide({ handle, allow: decision === 'allow', session: req.connectSession });
    log('connect', { ip: clientIp(req), outcome: request.state, name: request.name });
    return { status: request.state, name: request.name };
  }));

  router.post(`${API}/exchange`, terminal, answer(async (req) => {
    const body = fields(req.body, ['client_id', 'device_code', 'code_verifier']);
    const wellFormed = body.client_id === CLIENT &&
      [body.device_code, body.code_verifier].every((value) => typeof value === 'string' && DIGEST.test(value));
    const ip = clientIp(req);
    // A malformed pair still spends the address's budget and gets the answer an unknown one gets.
    const { token, record } = await requests.collect({
      deviceCode: wellFormed ? body.device_code : '',
      verifier: wellFormed ? body.code_verifier : '',
      ip,
    });
    log('connect', { ip, outcome: 'issued', keyId: record.id });
    return {
      key: token,
      id: record.id,
      name: record.name,
      scope: record.scopes[0],
      expiresAt: record.expiresAt,
      origin: record.grant.origin,
    };
  }));

  // These two keep working on a paused or closed server, so access can always be looked at and ended.
  router.get(`${API}/self`, terminal, requireConnectedKey, async (req, res, next) => {
    const { key } = req.principal;
    try {
      // `full` lets a publish key learn what its next upload would be told, without the numbers.
      res.json({ id: key.id, name: key.name, origin: key.grant.origin, scope: key.scopes[0], expiresAt: key.expiresAt ?? null, mode: mode(), full: await room() });
    } catch (err) {
      next(err);
    }
  });

  router.delete(`${API}/self`, terminal, requireConnectedKey, async (req, res, next) => {
    const { id, hash } = req.principal.key;
    try {
      await update((a) => {
        a.keys = a.keys.filter((k) => !(k?.id === id && k.hash === hash));
      });
      log('connect', { ip: clientIp(req), outcome: 'removed', keyId: id });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  router.get('/connect', (req, res) => {
    // A browser that loads the page ahead of time asks again when a person really opens it.
    if (/prefetch/i.test(`${req.get('sec-purpose')} ${req.get('purpose')}`)) return res.set('Cache-Control', 'no-store').status(503).end();
    const wrong = wrongWay(req);
    const csrf = !wrong && mode() === 'active' && openedByPerson(req) ? sessionCsrf(req) : null;
    let state = 'signed-out';
    if (wrong) state = wrong;
    else if (mode() !== 'active') state = 'paused';
    else if (!openedByPerson(req)) state = 'browser';
    else if (csrf) state = 'enter';
    const nonce = crypto.randomBytes(16).toString('base64');
    res.set({ ...headers, 'Content-Security-Policy': connectPageCsp(nonce) });
    res.type('html').send(connectPage({ state, csrf, nonce, address: baseUrl, branding: branding(), elsewhere }));
  });

  return { router, forgetSession: requests.forgetSession };
}
