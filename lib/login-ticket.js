// One-time sign-in. Another service that knows who owns this dashboard signs a ticket, and the
// owner's browser posts it here. The ticket is base64url(JSON) + "." + base64url(signature). The
// Ed25519 signature covers the encoded JSON exactly as sent, and iat and exp are whole seconds.

import { createPublicKey, verify } from 'node:crypto';

import { ApiError } from './errors.js';

const LIFE_SECONDS = 60;
const AHEAD_MS = 1000; // two clocks never agree exactly
const SHAPE = /^([A-Za-z0-9_-]{1,2048})\.([A-Za-z0-9_-]{86})$/;

// The public key from LOGIN_TICKET_PUBLIC_KEY, or null when it is not set. An env file holds one
// line per value, so a written \n counts as a line break.
export function readTicketKey(value) {
  const pem = (value || '').replaceAll('\\n', '\n').trim();
  if (!pem) return null;
  let key;
  try {
    // Node would also accept a private key here and derive the public one from it.
    if (pem.startsWith('-----BEGIN PUBLIC KEY-----')) key = createPublicKey(pem);
  } catch {
    // Named below.
  }
  if (key?.asymmetricKeyType !== 'ed25519') throw new Error('LOGIN_TICKET_PUBLIC_KEY must be an Ed25519 public key in PEM form');
  return key;
}

// Returns { sub } or throws a 401. `seen` holds the numbers of used tickets until they expire. It
// is in memory, so a ticket that could have been used before this server started is refused.
// `subject`, if set, is the only person a ticket may be for.
export function verifyLoginTicket(ticket, { publicKey, audience, subject, now, startedAt, seen }) {
  const refuse = () => { throw new ApiError(401, 'this sign-in link has expired or was already used', 'link_ended'); };
  const [, payload, signature] = (typeof ticket === 'string' && SHAPE.exec(ticket)) || refuse();
  if (!verify(null, Buffer.from(payload), publicKey, Buffer.from(signature, 'base64url'))) refuse();

  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  } catch {
    refuse();
  }
  const { aud, sub, iat, exp, jti } = claims ?? {};
  if (aud !== audience) refuse();
  if (typeof sub !== 'string' || !sub || typeof jti !== 'string' || jti.length < 8) refuse();
  if (subject && sub !== subject) refuse();
  if (!Number.isSafeInteger(iat) || !Number.isSafeInteger(exp) || exp - iat > LIFE_SECONDS) refuse();
  if (exp * 1000 <= now || iat * 1000 > now + AHEAD_MS || iat * 1000 < startedAt + AHEAD_MS) refuse();

  for (const [id, until] of seen) if (until <= now) seen.delete(id);
  if (seen.has(jti)) refuse();
  seen.set(jti, exp * 1000);
  return { sub };
}
