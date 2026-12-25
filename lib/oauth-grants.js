// Sign-ins of MCP clients, from the review a person sees until the access ends.
//
// Reviews and codes live in memory only and as digests: a restart loses them and the client asks again.
// Access is one managed key with a `grant` of its own kind, however often the client renews it. So the
// list of keys shows one row, and turning it off or removing it ends everything with the next request.
// The row keeps hashes, never a token:
//
//   hash              the access token in use, good until grant.accessUntil
//   grant.earlier     the access token before it, which runs out on its own
//   grant.family      the first half of every renewal token of this access. It names the row
//   grant.renewal     the renewal token in use, whole
//   grant.previous    the renewal token before it, only until the client shows that it got the new one
//
// Like in lib/connect-requests.js, every step out of a state happens before the first await, or inside
// the write queue of lib/auth.js on the record as it is stored now.

import crypto from 'node:crypto';

import { accessHash, hashKey, mintToken, usableKey } from './auth.js';
import { ApiError } from './errors.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;

// How long everything lasts. The page and the answers to clients take their numbers from here.
export const LIFE = {
  access: 60 * MINUTE, // one access token
  unused: 30 * DAY, // the access, when its client does not renew it
  longest: 90 * DAY, // the access, counted from the moment a person allowed it
  retry: MINUTE, // a client that lost the answer to a renewal can ask again
  review: 5 * MINUTE,
  code: MINUTE,
};
const MAX_REVIEWS = 200;
const MAX_CODES = 500;

export const ACCESS_SCOPE = 'publish';

// A refusal in the words of RFC 6749: `code` goes out as `error`.
export class OAuthError extends Error {
  constructor(code, message, { status = 400, retryAfter } = {}) {
    super(message);
    Object.assign(this, { code, status, retryAfter });
  }
}

const secret = (bytes) => crypto.randomBytes(bytes).toString('base64url');
const badCode = () => new OAuthError('invalid_grant', 'This code is unknown, has ended or was already used. Start the sign-in again.');
const badRenewal = () => new OAuthError('invalid_grant', 'This access has ended. Start the sign-in again.');

// Two halves of 24 random bytes each. The first stays the same for one access.
const RENEWAL = /^ahr_([A-Za-z0-9_-]{32})[A-Za-z0-9_-]{32}$/;
const familyOf = (token) => (RENEWAL.test(token) ? hashKey(RENEWAL.exec(token)[1]) : null);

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
  const renewing = new Map(); // digest of a renewal -> its answer, while it is being saved
  const arrived = new Set(); // renewal hashes whose client has shown that it got them
  const doomed = new Set(); // rows that have to go, also when storage fails at that moment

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
    add(reviews, digest(handle), { client, redirect, challenge, state, session: digest(session.cookie), until: now() + LIFE.review }, MAX_REVIEWS);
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
      deadline: now() + LIFE.code,
      // A used code is remembered for a while, to end the access it gave when it comes again.
      forget: now() + LIFE.code + LIFE.access,
      proof: proofOf(id, auth.adminSecret),
      used: false,
      ended: false,
      keyId: null,
    }, MAX_CODES);
    return { ...asked, code };
  }

  async function removeKey(id) {
    doomed.add(id);
    await update((a) => { a.keys = a.keys.filter((key) => !doomed.has(key?.id)); });
    doomed.delete(id);
  }

  const isAccess = (key) => key?.grant?.kind === 'oauth';
  const over = (key) => !(Date.parse(key.expiresAt) > now());
  // An edited or restored record does not widen what a person allowed, and neither does a new BASE_URL.
  const holds = (key) => isAccess(key) && usableKey(key) && !doomed.has(key.id) && !key.disabled && !over(key) &&
    key.grant.origin === origin && key.grant.resource === resource && key.scopes.length === 1 && key.scopes[0] === ACCESS_SCOPE;
  // Nobody should have to clear these from the list.
  const tidy = (record) => { record.keys = record.keys.filter((key) => !(isAccess(key) && (over(key) || doomed.has(key.id)))); };

  // When the access ends if its client stays away from now on.
  const endOf = (approvedAt) => new Date(Math.min(now() + LIFE.unused, Date.parse(approvedAt) + LIFE.longest)).toISOString();

  // A new renewal token and what the grant keeps of it. `first` is its first half.
  function mintRenewal(first = secret(24)) {
    const renewal = `ahr_${first}${secret(24)}`;
    return { renewal, kept: { accessUntil: now() + LIFE.access, family: familyOf(renewal), renewal: hashKey(renewal) } };
  }

  const answerWith = (access, renewal, { id, expiresAt }) =>
    ({ access, renewal, keyId: id, expiresIn: Math.floor(Math.min(LIFE.access, Date.parse(expiresAt) - now()) / 1000) });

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

    const approvedAt = new Date(grant.at).toISOString();
    const { renewal, kept } = mintRenewal();
    const made = await createKey({ name: `${grant.client.name} (${crypto.randomBytes(3).toString('hex')})`, scopes: [ACCESS_SCOPE], expiresAt: endOf(approvedAt) }, {
      grant: {
        kind: 'oauth',
        id: grant.id,
        subject: grant.subject,
        client: grant.client.id,
        label: grant.client.name,
        origin,
        resource,
        approvedAt,
        ...kept,
      },
      check(record) {
        const allowed = !grant.ended && mode() === 'active' && now() < grant.deadline && now() < grant.sessionExp &&
          same(grant.proof, proofOf(grant.id, record.adminSecret));
        if (!allowed) throw badCode();
        tidy(record);
      },
    });
    grant.keyId = made.record.id;
    // The code came a second time while the access was being saved.
    if (grant.ended) {
      await removeKey(grant.keyId);
      throw badCode();
    }
    return answerWith(made.token, renewal, made.record);
  }

  // A new pair for a renewal token, which ends with it. Copies of one request that are on their way at
  // the same moment get the same answer, so a client that asks twice does not lose its access.
  function renew(asked) {
    const key = digest(JSON.stringify([asked.token, asked.client]));
    if (!renewing.has(key)) renewing.set(key, renewOnce(asked).finally(() => renewing.delete(key)));
    return renewing.get(key);
  }

  async function renewOnce({ token, client }) {
    const family = familyOf(token);
    const mine = (key) => isAccess(key) && key.grant.family === family;
    // An invented token writes nothing.
    if (!family || !auth.keys.some(mine)) throw badRenewal();
    const hash = hashKey(token);
    const answer = await update((record) => {
      const key = record.keys.find(mine);
      if (key?.grant.client !== client) throw badRenewal();
      const { previous, renewal, approvedAt } = key.grant;
      // The client asks again with the token it just gave up, and nobody has used what it was sent.
      // A clock that was set back must not stretch the minute.
      const lost = previous?.hash === hash && now() >= previous.at && now() - previous.at < LIFE.retry && !arrived.has(renewal);
      if (hash !== renewal && !lost) {
        // Two holders of one access: one of them took it, and nobody can say which. Both lose it.
        doomed.add(key.id);
        record.keys = record.keys.filter((other) => other !== key);
        return { reused: key.id };
      }
      if (!holds(key)) throw badRenewal();
      const next = mintRenewal(RENEWAL.exec(token)[1]);
      const access = mintToken();
      // What was sent the first time never arrived, so it ends here and the one before it stays.
      const earlier = lost ? key.grant.earlier : { hash: key.hash, until: key.grant.accessUntil };
      Object.assign(key.grant, next.kept, {
        // The first try counts for the time, so asking again and again gains none.
        previous: lost ? previous : { hash, at: now() },
        earlier,
      });
      Object.assign(key, access.stored, { hash: accessHash(access.token), expiresAt: endOf(approvedAt) });
      tidy(record);
      return answerWith(access.token, next.renewal, key);
    });
    if (answer.reused) doomed.delete(answer.reused);
    if (answer.reused) throw Object.assign(badRenewal(), { reused: answer.reused });
    return answer;
  }

  // The caller behind an access token, or null. Only /mcp asks this.
  function resolve(token) {
    if (!token) return null;
    const hash = accessHash(token);
    const key = auth.keys.find((k) => holds(k) && [{ hash: k.hash, until: k.grant.accessUntil }, k.grant.earlier].some((access) =>
      access?.hash === hash && now() < access.until && access.until <= now() + LIFE.access));
    if (!key) return null;
    if (key.hash === hash && key.grant.previous) settle(key);
    return { admin: false, scopes: key.scopes, keyId: key.id, key };
  }

  // The client uses its new access, so it got the answer, and the token before counts as stolen from
  // here on. That holds at once in this process, and after a restart once it is saved.
  function settle({ id, grant: { renewal } }) {
    if (arrived.has(renewal)) return;
    arrived.add(renewal);
    update((record) => {
      const key = record.keys.find((k) => k?.id === id);
      if (key?.grant?.renewal === renewal) delete key.grant.previous;
    }).then(() => arrived.delete(renewal)).catch((err) => console.error('oauth: the end of a renewal token could not be saved:', err));
  }

  // Ends the access of whoever holds one of its tokens. An API key sent here stays as it is.
  async function revoke({ token, client }) {
    const [hash, family] = [accessHash(token), familyOf(token)];
    const key = auth.keys.find((k) => isAccess(k) && (family ? k.grant.family === family : k.hash === hash || k.grant.earlier?.hash === hash));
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

  return { review, decide, exchange, renew, resolve, revoke, forgetSession };
}
