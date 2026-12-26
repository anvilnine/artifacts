// Requests from a terminal that wants a key, from the moment it asks until it collects one or gives
// up. They live in memory only: a restart loses them and the terminal asks again. Codes, handles and
// sessions are kept as digests under a random value of this process, never as they were sent.
//
// A request is pending, then approved or denied by a person, then issuing while the key is written,
// then issued. Every step out of a state happens before the first await, so two callers at the same
// moment cannot both take it.

import crypto from 'node:crypto';

import { createRateLimiter } from '../ratelimit.js';
import { ApiError } from './errors.js';

const MINUTE = 60_000;
const LIFE_MS = 5 * MINUTE;
const REVIEW_MS = 90_000;
// How long an ended request is remembered, so the terminal hears how it ended.
const KEEP_MS = 5 * MINUTE;
const INTERVAL_MS = 5000;
// A poll sent on time can arrive a little early.
const SLACK_MS = 1000;
const MAX_LIVE = 100;
const MAX_REVIEWS = 200;
const DAY = 24 * 60 * MINUTE;
// No vowels, so a code never spells a word, and no digits to confuse with letters.
const ALPHABET = 'BCDFGHJKLMNPQRSTVWXZ';

export const CONNECT_SCOPES = ['publish'];
export const REQUEST_LIFE_SECONDS = LIFE_MS / 1000;
export const POLL_SECONDS = INTERVAL_MS / 1000;

const symbols = (n) => Array.from({ length: n }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('');
const secret = (bytes) => crypto.randomBytes(bytes).toString('base64url');

function same(a, b) {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

const tooMany = (seconds, code = 'rate_limited') =>
  new ApiError(429, `Too many tries. Try again in ${seconds} seconds.`, code, seconds);
const paused = () => new ApiError(403, 'Publishing is unavailable on this server.', 'unavailable');

const REFUSALS = {
  authorization_pending: 'Nobody has approved this request yet.',
  slow_down: 'Polling too fast. Wait 5 seconds longer between tries.',
  access_denied: 'The request was denied. No key was issued.',
  expired_token: 'The request has expired. Run connect again.',
  invalid_grant: 'This request is unknown or was already used. Run connect again.',
};
const refuse = (code) => new ApiError(400, REFUSALS[code], code);

// `adminSecret()` signs the sessions right now, `mode()` is the server's mode, and `createKey` is the
// one in lib/auth.js. `now` is a clock a test can move.
export function createConnectRequests({ adminSecret, mode, createKey, origin, now = Date.now }) {
  const pepper = crypto.randomBytes(32);
  const digest = (value) => crypto.createHmac('sha256', pepper).update(value).digest('base64url');

  const byDevice = new Map();
  const byCode = new Map();
  const reviews = new Map(); // handle digest -> { request, session, until }

  const starts = createRateLimiter({ windowMs: LIFE_MS, max: 5 });
  const allStarts = createRateLimiter({ windowMs: LIFE_MS, max: 60 });
  const sessionMisses = createRateLimiter({ windowMs: LIFE_MS, max: 5 });
  const addressMisses = createRateLimiter({ windowMs: LIFE_MS, max: 10 });
  const polls = createRateLimiter({ windowMs: MINUTE, max: 60 });

  function gate(pairs, code) {
    const waits = pairs.map(([limiter, key]) => limiter.check(key, now())).filter((g) => g.limited);
    if (waits.length) throw tooMany(Math.max(...waits.map((g) => g.retryAfter)), code);
  }

  const live = (request) => ['pending', 'approved', 'issuing'].includes(request.state) && now() < request.deadline;

  function sweep() {
    for (const [key, request] of byDevice) {
      if (!live(request) && byCode.get(request.code) === request) byCode.delete(request.code);
      if (request.state !== 'issuing' && now() >= request.deadline + KEEP_MS) byDevice.delete(key);
    }
    for (const [key, review] of reviews) if (now() >= review.until) reviews.delete(key);
  }

  function dropReviews(matches) {
    for (const [key, review] of reviews) if (matches(review)) reviews.delete(key);
  }

  // Proves which signing secret was in use at the approval. A sign-out everywhere and a password
  // change both replace that secret, so an approval from before either one no longer matches.
  const proofOf = (request, key) => crypto.createHmac('sha256', key || '').update(`connect.${request.id}`).digest('base64url');

  function start({ challenge, label, os, days, ip }) {
    if (mode() !== 'active') throw paused();
    sweep();
    gate([[starts, ip], [allStarts, 'all']]);
    const open = [...byDevice.values()].filter(live);
    if (open.length >= MAX_LIVE) {
      throw tooMany(Math.ceil((Math.min(...open.map((r) => r.deadline)) - now()) / 1000));
    }
    starts.count(ip, now());
    allStarts.count('all', now());

    const deviceCode = secret(32);
    let userCode;
    do userCode = symbols(8); while (byCode.has(digest(userCode)));
    const request = {
      id: secret(16),
      // The last part tells two requests with the same label apart in the list of keys.
      name: `${label} (${symbols(6).toLowerCase()})`,
      code: digest(userCode),
      challenge,
      label,
      os,
      ip,
      createdAt: now(),
      deadline: now() + LIFE_MS,
      // Fixed here, so the page shows the very date the key gets.
      expiresAt: days === undefined ? null : new Date(now() + days * DAY).toISOString(),
      state: 'pending',
      interval: INTERVAL_MS,
      lastPoll: null,
      approval: null,
    };
    byDevice.set(digest(deviceCode), request);
    byCode.set(request.code, request);
    return { deviceCode, userCode: `${userCode.slice(0, 4)}-${userCode.slice(4)}` };
  }

  // `session` is { cookie, exp, sub }, already checked by the caller.
  function lookup({ code, session, ip }) {
    if (mode() !== 'active') throw paused();
    sweep();
    const who = digest(session.cookie);
    gate([[sessionMisses, who], [addressMisses, ip]]);
    const typed = String(code).toUpperCase().replace(/[\s-]/g, '');
    const request = byCode.get(digest(typed));
    if (request?.state !== 'pending' || !live(request)) {
      sessionMisses.fail(who, now());
      addressMisses.fail(ip, now());
      throw new ApiError(404, 'Check the code or run connect again.', 'code_not_found');
    }
    const handle = secret(16);
    const until = Math.min(now() + REVIEW_MS, request.deadline);
    reviews.set(digest(handle), { request, session: who, until });
    if (reviews.size > MAX_REVIEWS) reviews.delete(reviews.keys().next().value);
    return { handle, request, expiresIn: Math.floor((until - now()) / 1000), code: `${typed.slice(0, 4)}-${typed.slice(4)}` };
  }

  function decide({ handle, allow, session }) {
    if (mode() !== 'active') throw paused();
    sweep();
    const who = digest(session.cookie);
    const review = reviews.get(digest(handle));
    const request = review?.request;
    if (review?.session !== who || request.state !== 'pending' || !live(request)) {
      throw new ApiError(409, 'This review has ended. Check the code or run connect again.', 'review_expired');
    }
    dropReviews((other) => other.request === request);
    byCode.delete(request.code);
    request.state = allow ? 'approved' : 'denied';
    if (allow) {
      request.approval = {
        session: who,
        sessionExp: session.exp,
        subject: session.sub,
        at: now(),
        proof: proofOf(request, adminSecret()),
      };
    }
    return request;
  }

  // What stops an approved request from getting its key. `record` is auth.json as it is stored now.
  function obstacle(request, record) {
    if (now() >= request.deadline) return 'expired_token';
    const { approval } = request;
    const holds = request.state === 'issuing' && mode() === 'active' && now() < approval.sessionExp &&
      same(approval.proof, proofOf(request, record.adminSecret));
    return holds ? null : 'access_denied';
  }

  async function collect({ deviceCode, verifier, ip }) {
    sweep();
    gate([[polls, ip]], 'slow_down');
    polls.count(ip, now());
    if (mode() !== 'active') throw refuse('access_denied');
    const request = byDevice.get(digest(deviceCode));
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    // The device code alone answers nothing, and a wrong verifier does not use the request up.
    if (!request || !same(challenge, request.challenge)) throw refuse('invalid_grant');
    if (request.state === 'issuing' || request.state === 'issued') throw refuse('invalid_grant');
    if (request.state === 'denied') throw refuse('access_denied');
    if (now() >= request.deadline) throw refuse('expired_token');

    const early = request.lastPoll !== null && now() - request.lastPoll < request.interval - SLACK_MS;
    request.lastPoll = now();
    if (early) {
      request.interval += INTERVAL_MS;
      throw refuse('slow_down');
    }
    if (request.state === 'pending') throw refuse('authorization_pending');

    request.state = 'issuing';
    try {
      const made = await createKey({ name: request.name, scopes: [...CONNECT_SCOPES], expiresAt: request.expiresAt }, {
        grant: {
          kind: 'connect',
          id: request.id,
          subject: request.approval.subject,
          client: 'artifacts-cli',
          origin,
          label: request.label,
          os: request.os,
          approvedAt: new Date(request.approval.at).toISOString(),
        },
        check(record) {
          const code = obstacle(request, record);
          if (code) throw refuse(code);
        },
      });
      request.state = 'issued';
      return made;
    } catch (err) {
      const refused = err instanceof ApiError && Object.hasOwn(REFUSALS, err.code);
      // Back to approved when time ran out, so the next poll hears that and not a denial.
      request.state = !refused ? 'issued' : err.code === 'expired_token' ? 'approved' : 'denied';
      if (refused) throw err;
      // The write may have landed before it failed. The secret is gone either way.
      throw Object.assign(new ApiError(500, `The key could not be saved. If "${request.name}" is listed under Connect in the dashboard, remove it. Then run connect again.`, 'invalid_grant'), { cause: err });
    }
  }

  // Signing out in one browser leaves the signing secret alone, so its approvals are named here.
  function forgetSession(cookie) {
    if (!cookie) return;
    const who = digest(cookie);
    dropReviews((review) => review.session === who);
    for (const request of byDevice.values()) {
      if (request.approval?.session === who && ['approved', 'issuing'].includes(request.state)) request.state = 'denied';
    }
  }

  return { start, lookup, decide, collect, forgetSession };
}
