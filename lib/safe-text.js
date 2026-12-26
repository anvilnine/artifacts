// What a terminal may show of a text that came from a server. An escape code can clear the screen,
// rename the window or hide a line, and a proxy that repeats a request repeats the key in it.

// Control characters, and the marks that turn the reading direction around.
const UNSAFE = /(?![\n\t])[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;

// A shorter key could be an ordinary word, and then it would vanish from links and titles.
const SHORTEST_KEY = 12;

export function safeText(text, key) {
  const shown = key?.length >= SHORTEST_KEY ? String(text).replaceAll(key, '[key]') : String(text);
  return shown.replace(UNSAFE, '');
}

export const safeLine = (text, key) => safeText(String(text).replace(/[\r\n]+/g, ' '), key);
