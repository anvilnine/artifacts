// Copy for the dead-end pages, and the rule that decides who sees a page at all.
//
// All of them are shells/not-found.html. One shell means one sheet: the sender's name, logo,
// accent and footer reach every dead end the same way, and there is one set of styles.
//
// The Accept split: a person following a link sends `text/html` in Accept, and a browser sends
// it only for a navigation. curl, fetch(), an <img>, a <script> and a range read all send
// `*/*` or a media type instead, so they keep the one-line body they have always had. That is
// the line between "a viewer landed here" and "a machine read this".

// Words a client uses, one heading and one sentence on what to do. STATE is for scripts and
// tests; a status number means nothing to the person reading.
export const NOT_FOUND_COPY = {
  DOC_TITLE: 'This link does not work',
  STATE: 'missing',
  HEADING: 'This link does not work',
  MESSAGE: 'Open it again from the message you got, or ask the person who sent it for a new one.',
};

export const EXPIRED_COPY = {
  DOC_TITLE: 'This link has expired',
  STATE: 'expired',
  HEADING: 'This link has expired',
  MESSAGE: 'Ask the person who sent it for a new one.',
};

// Shown only to a browser that opened a private link before and now asks without the key. It
// reads the same whether the file is there or not, so it gives nothing away.
export const NEEDS_KEY_COPY = {
  DOC_TITLE: 'This private link needs its key',
  STATE: 'needs-key',
  HEADING: 'This private link needs its key',
  MESSAGE: 'Open it again from the message you got. The address in your browser leaves the key out.',
};

// A one-time sign-in that did not work. The person came from another service, which can make a new one.
export const TICKET_COPY = {
  DOC_TITLE: 'Sign in again',
  STATE: 'sign-in',
  HEADING: 'Sign in again',
  MESSAGE: 'This sign-in expired or was already used. Go back to your account page and open the dashboard from there.',
};

// The server could not read the file just now. Nothing is wrong with the link or the reader.
export const TROUBLE_COPY = {
  DOC_TITLE: 'This page is taking a break',
  STATE: 'trouble',
  HEADING: 'This page is taking a break',
  MESSAGE: 'It could not be opened just now. Your link is fine. Try again in a minute.',
};

// The plain bodies, unchanged, for everything that is not a browser navigation.
export const NOT_FOUND_TEXT = 'not found';
export const EXPIRED_TEXT = 'artifact expired';

export function wantsHtmlPage(acceptHeader) {
  return String(acceptHeader || '').includes('text/html');
}
