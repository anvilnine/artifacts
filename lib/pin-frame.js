// A pinned copy of an uploaded page runs apart from the page around it. That page holds the
// answer form, so the copy must not reach it: without `allow-same-origin` the copy gets an origin
// of its own, cannot read or press anything outside its frame, and cannot send with the reader's
// cookie.

const APART = new Set(['html', 'jsx', 'tsx', 'md']);

// A PDF and a diagram are drawn by pages of ours, which read the file as data.
export const runsApart = (type) => APART.has(type);

// The same list goes on the <iframe> and on the response, so the rule also holds if the copy is
// loaded some other way. A link may open a normal tab; it may not move the page around the frame.
export const PIN_SANDBOX = 'allow-scripts allow-popups allow-popups-to-escape-sandbox allow-forms allow-modals allow-downloads';

// An origin of its own has no storage: reading localStorage throws, and an app that never expected
// that shows nothing. It gets one that lasts as long as the page instead.
const STORAGE_SHIM = `<script>(function () {
  function memory() {
    var kept = new Map();
    return {
      getItem: function (k) { return kept.has(String(k)) ? kept.get(String(k)) : null; },
      setItem: function (k, v) { kept.set(String(k), String(v)); },
      removeItem: function (k) { kept.delete(String(k)); },
      clear: function () { kept.clear(); },
      key: function (i) { return Array.from(kept.keys())[i] || null; },
      get length() { return kept.size; }
    };
  }
  ['localStorage', 'sessionStorage'].forEach(function (name) {
    try { window[name].length; } catch (e) { Object.defineProperty(window, name, { configurable: true, value: memory() }); }
  });
  try { document.cookie; } catch (e) { Object.defineProperty(document, 'cookie', { configurable: true, get: function () { return ''; }, set: function () {} }); }
})();</script>`;

// Placed right after the doctype, which keeps the page out of quirks mode and runs the stand-in
// before any script of the page.
export function withStorageShim(html) {
  const doctype = /^\uFEFF?\s*(?:<!--[\s\S]*?-->\s*)*<!doctype[^>]*>/i.exec(html);
  const at = doctype ? doctype[0].length : 0;
  return html.slice(0, at) + STORAGE_SHIM + html.slice(at);
}
