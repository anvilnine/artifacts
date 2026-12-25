// A one-time address for a download. The dashboard proves itself with the CSRF header, which a
// browser's own download cannot send, so it asks for an address first. The address is signed with
// the session cookie, which script cannot read, and is worth nothing without that cookie.

import crypto from 'node:crypto';

export const DOWNLOAD_TICKET_MS = 60 * 1000;

const sign = (session, payload) => crypto.createHmac('sha256', session).update(`download.${payload}`).digest('base64url');

export function issueDownloadTicket(session, path, now = Date.now()) {
  const id = crypto.randomBytes(12).toString('base64url');
  const payload = Buffer.from(JSON.stringify([path, now + DOWNLOAD_TICKET_MS, id])).toString('base64url');
  return `${payload}.${sign(session, payload)}`;
}

// True once for a ticket that is for this session and this path. `spent` holds the used ones until
// they would have expired anyway.
export function takeDownloadTicket(ticket, { session, path, spent, now = Date.now() }) {
  const [payload = '', signature = ''] = String(ticket).split('.');
  const expected = Buffer.from(sign(session, payload));
  const given = Buffer.from(signature);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) return false;
  const [wanted, expires] = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
  for (const [used, until] of spent) if (until <= now) spent.delete(used);
  if (wanted !== path || expires <= now || spent.has(payload)) return false;
  spent.set(payload, expires);
  return true;
}
