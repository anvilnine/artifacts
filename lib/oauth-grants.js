// Sign-ins of MCP clients, from the review a person sees until the client has its access token. Reviews
// and codes live in memory only and as digests: a restart loses them and the client asks again. The
// access token is a managed key with a `grant` of its own kind, so the list of keys shows it, and
// turning it off or removing it there ends it with the next request.
//
// Like in lib/connect-requests.js, every step out of a state happens before the first await.

import crypto from 'node:crypto';

import { hashKey, keyExpired } from './auth.js';
import { ApiError } from './errors.js';

const MINUTE = 60_000;
const REVIEW_MS = 5 * MINUTE;
const CODE_MS = MINUTE;
const ACCESS_MS = 60 * MINUTE;
const MAX_REVIEWS = 200;
const MAX_CODES = 500;

export const ACCESS_SCOPE = 'publish';
export const REVIEW_SECONDS = REVIEW_MS / 1000;

// A refusal in the words of RFC 6749: `code` goes out as `error`.
export class OAuthError extends Error {
  constructor(code, message, { status = 400, retryAfter } = {}) {
    super(message);
    Object.assign(this, { code, status, retryAfter });
  }
}

const secret = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const badCode = () => new OAuthError('invalid_grant', 'This code is unknown, has ended or was already used. Start the sign-in again.');

function same(a, b) {
  const [x, y] = [Buffer.from(a), Buffer.from(b)];
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

// `resource` is the one address the access is for. The other names are those of createConnectRequests.
export function createOAuthGrants({ auth, update, createKey, mode, origin, resource, now = Date.now }) {
  const pepper = crypto.randomBytes(32);
  const digest = (value) => crypto.createHmac('sha256', pepper).update(value).digest('base64url');
  const reviews = new Map(); // handle digest -> { client, redirect, challenge, session, until }
  const codes = new Map(); // code digest -> the same, approved

  // Which signing secret was in use at the approval. Signing out everywhere and a new password both
  // replace it, so an approval from before either one no longer matches.
  const proofOf = (id, key) => crypto.createHmac('sha256', key || '').update(`oauth.${id}`).digest('base64url');

  function sweep() {
    for (const [key, review] of reviews) if (now() >= review.until) reviews.delete(key);
    for (const [key, grant] of codes) if (now() >= grant.forget) codes.delete(key);
  }

  function add(map, key, value, max) {
    map.set(key, value);
    if (map.size > max) map.delete(map.keys().next().value);
  }

  // `session` is { cookie, exp, sub }, already checked by the caller.
  function review({ client, redirect, challenge, state, session }) {
    sweep();
    const handle = secret(16);
    add(reviews, digest(handle), { client, redirect, challenge, state, session: digest(session.cookie), until: now() + REVIEW_MS }, MAX_REVIEWS);
    return handle;
  }

  // The first answer counts. Returns the review, with a code when the person allowed it.
  function decide({ handle, allow, session }) {
    if (mode() !== 'active') throw new ApiError(403, 'Publishing is unavailable on this server.', 'unavailable');
    sweep();
    const key = digest(handle);
    const asked = reviews.get(key);
    if (asked?.session !== digest(session.cookie)) {
      throw new ApiError(409, 'This review has ended. Start the sign-in again in your app.', 'review_expired');
    }
    reviews.delete(key);
    if (!allow) return { ...asked, code: null };
    const id = secret(16);
    const code = secret(32);
    add(codes, digest(code), {
      ...asked,
      id,
      subject: session.sub,
      sessionExp: session.exp,
      at: now(),
      deadline: now() + CODE_MS,
      // A used code is remembered for as long as its access can live, to end that when it comes again.
      forget: now() + CODE_MS + ACCESS_MS,
      proof: proofOf(id, auth.adminSecret),
      used: false,
      ended: false,
      keyId: null,
    }, MAX_CODES);
    return { ...asked, code };
  }

  const removeKey = (id) => update((a) => { a.keys = a.keys.filter((key) => key?.id !== id); });

  // One try for each code, right or wrong.
  async function exchange({ client, code, verifier, redirect, target }) {
    sweep();
    const grant = codes.get(digest(code));
    if (!grant) throw badCode();
    if (grant.used) {
      // Two holders of one code: one of them took it from the other, and nobody can say which.
      grant.ended = true;
      if (grant.keyId) await removeKey(grant.keyId);
      throw badCode();
    }
    grant.used = true;
    const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
    if (grant.client.id !== client || !same(challenge, grant.challenge)) throw badCode();
    if (redirect !== undefined && redirect !== grant.redirect) throw badCode();
    if (target !== resource) throw new OAuthError('invalid_target', `resource must be ${resource}.`);

    const expiresAt = new Date(now() + ACCESS_MS).toISOString();
    const made = await createKey({ name: `${grant.client.name} (${crypto.randomBytes(3).toString('hex')})`, scopes: [ACCESS_SCOPE], expiresAt }, {
      grant: {
        kind: 'oauth',
        id: grant.id,
        subject: grant.subject,
        client: grant.client.id,
        label: grant.client.name,
        origin,
        resource,
        approvedAt: new Date(grant.at).toISOString(),
      },
      check(record) {
        const holds = !grant.ended && mode() === 'active' && now() < grant.deadline && now() < grant.sessionExp &&
          same(grant.proof, proofOf(grant.id, record.adminSecret));
        if (!holds) throw badCode();
        // Each sign-in leaves a row that ends within the hour, and nobody should have to clear them.
        record.keys = record.keys.filter((key) => !(key?.grant?.kind === 'oauth' && keyExpired(key)));
      },
    });
    grant.keyId = made.record.id;
    // The code came a second time while the token was being saved.
    if (grant.ended) {
      await removeKey(grant.keyId);
      throw badCode();
    }
    return { token: made.token, record: made.record, expiresIn: ACCESS_MS / 1000 };
  }

  // Ends the access of whoever holds the token. An API key sent here stays as it is.
  async function revoke({ token, client }) {
    const hash = hashKey(token);
    const key = auth.keys.find((k) => k?.grant?.kind === 'oauth' && k.hash === hash);
    if (!key) return null;
    if (client !== undefined && client !== key.grant.client) throw new OAuthError('invalid_grant', 'This token belongs to another client.');
    await removeKey(key.id);
    return key.id;
  }

  // Signing out in one browser leaves the signing secret alone, so its approvals are ended by name.
  function forgetSession(cookie) {
    if (!cookie) return;
    const who = digest(cookie);
    for (const [key, asked] of reviews) if (asked.session === who) reviews.delete(key);
    for (const grant of codes.values()) if (grant.session === who && !grant.keyId) grant.ended = true;
  }

  return { review, decide, exchange, revoke, forgetSession };
}
