// What the pages where a person hands out access have in common, /connect and /oauth/authorize: the
// address they answer at, how the page was opened, and who may answer it.

import { verifySession } from './auth.js';
import { refuse } from './error-codes.js';

const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])$/;

// Is this a person opening the page in a tab? Unlike the dashboard, a browser that does not say so
// gets no token: a page that hands out approvals does not guess.
export const openedByPerson = (req) => req.get('sec-fetch-mode') === 'navigate' && req.get('sec-fetch-dest') === 'document';

// A browser that loads the page ahead of time asks again when a person really opens it.
export const isPrefetch = (req) => /prefetch/i.test(`${req.get('sec-purpose')} ${req.get('purpose')}`);

export function createApprovalGuards({ auth, liveSession, sessionPrincipal, baseUrl }) {
  const base = URL.canParse(baseUrl) ? new URL(baseUrl) : null;
  // Only this address counts, not who calls: in Docker the host's own calls come from a bridge.
  // Access is sent over plain http to localhost only.
  const insecure = base?.protocol !== 'https:' && !LOCAL_HOST.test(base?.hostname);

  // The name of what is wrong with how this request got here, or null. The address is always the one
  // in BASE_URL, never one a header suggests.
  function wrongWay(req) {
    const host = `${base?.protocol}//${req.headers.host}`;
    if (!base || !URL.canParse(host) || new URL(host).host !== base.host) return 'address';
    return insecure ? 'insecure' : null;
  }

  // For the page only: this exact origin, a session that is live now, and its CSRF token.
  const person = (signInAgain) => (req, res, next) => {
    if (req.headers.origin !== base.origin) {
      return refuse(res, { status: 403, message: 'Requests from this address are not accepted here.', code: 'wrong_origin' });
    }
    const cookie = liveSession(req);
    if (!cookie || !sessionPrincipal(req, { csrf: true })) {
      return refuse(res, { status: 401, message: signInAgain, code: 'sign_in_required' });
    }
    const { exp, sub } = verifySession(cookie, auth.adminSecret);
    req.approver = { cookie, exp, sub };
    next();
  };

  return { base, insecure, wrongWay, person };
}
