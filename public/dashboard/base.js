// Helpers, the API, shared state, toasts, links, dialogs, menus and the tag box. Every other file uses these.
'use strict';

// ---------------------------------------------------------------------------------------------
// Basics. `$` is only ever handed ids that exist in the static markup (dashboard-check.mjs holds
// the page to that); anything a template draws is found with qs() inside its own container.
// ---------------------------------------------------------------------------------------------
const $ = (id) => document.getElementById(id);
const qs = (sel, root) => (root || document).querySelector(sel);
const qsa = (sel, root) => [...(root || document).querySelectorAll(sel)];
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const ic = (name, cls) => `<svg class="${cls || 'i'}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : (many || one + 's'));
const store = {
  get(k, d) { try { const v = localStorage.getItem(k); return v === null ? d : v; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};

// Every API call carries the session's CSRF token. The server writes it into this page for a
// signed-in browser that opened it, and hands a fresh one back on sign-in and password change.
// It lives in this variable only: anything on this origin can read localStorage.
let CSRF = document.querySelector('meta[name="artifacts-csrf"]')?.content || '';
const csrfHeader = () => ({ 'X-Artifacts-Csrf': CSRF });

// Missing before Firefox 100 and Chrome 103, where every read below would report no connection.
AbortSignal.timeout ||= (ms) => { const stop = new AbortController(); setTimeout(() => stop.abort(), ms); return stop.signal; };

const READ_WAIT = 45000;
// Requests of the person's that are out. The card previews wait for none (library.js).
let lineBusy = 0;
// The first lines of the page asked for what it needs first (index.html). Each answer is taken
// once; one that was lost on the way is asked for again.
function answerOf(url, ask) {
  const early = globalThis.EARLY?.take(url);
  return early ? early.catch(ask) : ask();
}
// The one sentence for a request that got no answer. An upload has its own: it may have arrived.
const NO_CONNECTION = 'No connection. Nothing was changed. Try again.';
const UNCONFIRMED = 'We could not confirm the upload.';
// One shape for every answer: {ok, status, data}. A network failure is status 0, never a throw,
// so callers branch on one thing.
async function api(method, url, body, opts) {
  opts = opts || {};
  const init = { method, headers: { ...csrfHeader() }, cache: 'no-store' };
  if (opts.raw !== undefined) {
    init.body = opts.raw;
    init.headers['Content-Type'] = opts.type || 'application/octet-stream';
  } else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers['Content-Type'] = 'application/json';
  }
  if (opts.keepalive) init.keepalive = true;
  Object.assign(init.headers, opts.headers);
  // A read that never answers says so in the end. A change is left alone: giving up on it would
  // not stop it.
  if (method === 'GET') init.signal = AbortSignal.timeout(READ_WAIT);
  lineBusy++;
  try {
    const res = await (method === 'GET' ? answerOf(url, () => fetch(url, init)) : fetch(url, init));
    let data = {}, text;
    // A good answer cut off halfway is no answer. Taken as one, it reads as "there is nothing".
    // `keep` also returns the text as sent and its tag, for a later 304 (loadData).
    try { data = opts.keep && res.status === 200 ? JSON.parse(text = await res.text()) : await res.json(); } catch { if (res.ok) throw new Error('cut'); }
    if (res.status === 413 && !data.error) data.error = 'Too large for the server or a proxy in front of it.';
    // Any 401 from the API means the session is gone, reads included (a key list or the
    // settings that fail to load); the wrong current password is the one 401 that is not.
    if (res.status === 401 && url !== '/api/auth/password') sessionLost();
    if (text !== undefined) return { ok: res.ok, status: res.status, data, text, tag: res.headers.get('ETag') };
    return { ok: res.ok, status: res.status, data };
  } catch {
    return { ok: false, status: 0, data: { error: NO_CONNECTION } };
  } finally {
    lineBusy--;
  }
}
// A server fault has no words for a person ("internal error"), so ours are said: that it failed,
// and what the caller names.
const errText = (r, fallback) => storageText(r) || (r.status >= 500 ? 'The server had a problem. ' + (fallback ? fallback.replace(/\.?$/, '.') : 'Try again.')
  : (r.data && r.data.error) || fallback || ('Request failed (HTTP ' + r.status + ')'));
// Except this one: the storage took no more. Whoever runs the server can act on the server's words. In a
// hosted copy the storage only stops when far more was saved in a day than anyone needs.
const storageText = (r) => (r.data?.code !== 'storage_refused' ? ''
  : hosted() ? 'Too much was saved in one day, so your Dropkiln stopped saving. Check your last change, then try again tomorrow or write to us.' : r.data.error);

// fetch() reports no upload progress, and a build can run to hundreds of megabytes, so builds go
// through XHR and their ticket shows a percentage while they upload.
function upload(method, url, file, type, onProgress, headers) {
  holdPreviews(); // what is being published goes first
  lineBusy++;
  return new Promise((resolve) => {
    // No answer, or one that was cut off: not a refusal, and it may well be done.
    const lost = () => resolve({ ok: false, status: 0, data: { code: 'answer_lost', error: UNCONFIRMED } });
    const xhr = new XMLHttpRequest();
    xhr.open(method, url);
    xhr.setRequestHeader('Content-Type', type || 'application/octet-stream');
    xhr.setRequestHeader('X-Artifacts-Csrf', CSRF);
    for (const [name, value] of Object.entries(headers || {})) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let data = {};
      try { data = JSON.parse(xhr.responseText); } catch {
        if (xhr.status >= 200 && xhr.status < 300) return lost();
      }
      // A server on the way that gave up says nothing about what arrived.
      if (xhr.status >= 502 && !data.error) return lost();
      // A proxy in front (Cloudflare caps bodies at 100 MB on its free plan) answers 413 in HTML.
      if (xhr.status === 413 && !data.error) data.error = 'Too large for the server or a proxy in front of it.';
      if (xhr.status === 401) sessionLost();
      resolve({ ok: xhr.status >= 200 && xhr.status < 300, status: xhr.status, data });
    };
    xhr.onerror = lost;
    xhr.onloadend = () => { lineBusy--; };
    xhr.send(file);
  });
}

function readDataUrl(file) {
  // FileReader rather than btoa(): btoa wants the whole file as one string of char codes, which
  // blows the call stack around a megabyte. The server strips the data: prefix.
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

// ---------------------------------------------------------------------------------------------
// Shared parts: shortcut names, working buttons, "Copied" in place, tooltips
// ---------------------------------------------------------------------------------------------
// A Mac shows ⌘, others Ctrl, touch shows neither (CSS hides every <kbd> there). Markup asks for
// one with <kbd data-key="K">.
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);
const TOUCH = matchMedia('(pointer: coarse)').matches;
const keyName = (k) => (MAC ? '⌘ ' : 'Ctrl+') + k;
const withKeys = (label, k) => (TOUCH ? label : label + ' (' + keyName(k) + ')');
qsa('[data-key]').forEach((el) => { el.textContent = keyName(el.dataset.key); });

// The button's own words say what it will do, so they name the wait too.
const BUSY_WORDS = [[/^sign in/i, 'Signing in…'], [/^(create|duplicate) copy/i, 'Copying…'], [/^create/i, 'Creating…'], [/^(save|rename|repoint)/i, 'Saving…'], [/^change/i, 'Changing…'], [/^publish/i, 'Publishing…'], [/^replace/i, 'Replacing…'], [/^upload/i, 'Uploading…'], [/^add/i, 'Adding…'], [/^send/i, 'Sending…'], [/^delete/i, 'Deleting…'], [/^restore/i, 'Restoring…']];
// Puts something else in a button and keeps its width. Returns what puts it back. The button's own
// content stays inside, hidden, so a script can still find and rewrite a part of it.
function swapContent(btn, nodes, cls) {
  const width = btn.getBoundingClientRect().width;
  const was = document.createElement('dk-was');
  was.hidden = true;
  was.append(...btn.childNodes);
  if (width) btn.style.width = width + 'px';
  btn.classList.add(cls);
  btn.append(was, ...nodes);
  // No room for both: the words matter more than the mark.
  if (nodes.length > 1 && width && nodes.reduce((sum, n) => sum + n.getBoundingClientRect().width, 0) + 16 > width) nodes[0].remove();
  return () => {
    btn.classList.remove(cls);
    btn.style.width = '';
    // Whoever redrew the button meanwhile wins.
    if (was.parentNode === btn) btn.replaceChildren(...was.childNodes);
  };
}
const fromHtml = (html) => { const t = document.createElement('template'); t.innerHTML = html; return [...t.content.children]; };
// A working button: busy(button) while it waits, then call what it returns. The words come from
// data-busy, else from the button's own verb. An icon button shows the spinner alone.
function busy(btn, words) {
  if (!btn || btn.classList.contains('busy')) return () => {};
  const own = btn.textContent.trim();
  const text = own && (words || btn.dataset.busy || (BUSY_WORDS.find(([re]) => re.test(own)) || [])[1] || 'Working…');
  const nodes = fromHtml('<span class="spin" aria-hidden="true"></span>' + (text ? `<span>${esc(text)}</span>` : ''));
  btn.setAttribute('aria-disabled', 'true');
  btn.setAttribute('aria-busy', 'true');
  const back = swapContent(btn, nodes, 'busy');
  return () => { btn.removeAttribute('aria-disabled'); btn.removeAttribute('aria-busy'); back(); };
}

// The button pressed last, for "Copied" and for keeping a toast off it.
let pressed = null;
addEventListener('click', (e) => {
  const b = e.target.closest?.('button, a.btn') || null;
  // A copy that is under way takes no second press.
  if (b?.hasAttribute('data-copying')) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  pressed = b;
}, true);
addEventListener('keydown', (e) => { if (e.key !== 'Enter' && e.key !== ' ') pressed = null; }, true);
function markCopied(btn, words = 'Copied') {
  if (!btn || !btn.isConnected || !btn.classList.contains('btn') || btn.classList.contains('busy')) return;
  clearTimeout(btn._copied?.timer);
  btn._copied?.back();
  const iconOnly = !btn.textContent.trim();
  const failed = words !== 'Copied';
  const back = swapContent(btn, fromHtml(ic(failed ? 'x' : 'check') + (iconOnly ? '' : `<span>${esc(words)}</span>`)), failed ? 'not-copied' : 'copied');
  if (iconOnly) { btn.classList.add('copied-tip'); btn.dataset.said = words; }
  btn._copied = { back: () => { btn.classList.remove('copied-tip'); back(); btn._copied = null; } };
  btn._copied.timer = setTimeout(() => btn._copied?.back(), failed ? 4000 : 1600);
}
// "Copying…" in the button that was pressed. Where there is none to say it in (a menu, a key), the
// message line says it. Returns what takes it away again.
function copying(btn) {
  if (btn?.classList.contains('busy')) return () => {}; // it already says what it is doing
  if (btn?.classList.contains('btn') && btn.getClientRects().length) {
    btn._copied?.back();
    const done = busy(btn, 'Copying…');
    btn.dataset.copying = '';
    return () => { delete btn.dataset.copying; done(); };
  }
  toast('Copying…');
  return () => { if ($('toastMsg').textContent === 'Copying…') hideToast(); };
}

// Tooltips: a title drawn in our own type, on hover and on keyboard focus. Touch has none. The
// title is set aside only while ours is up, so the markup stays as it was written.
const tip = document.createElement('div');
tip.className = 'tip';
tip.popover = 'manual';
tip.setAttribute('role', 'tooltip');
document.body.appendChild(tip);
let tipOn = null, tipTimer = 0;
function hideTip() {
  clearTimeout(tipTimer);
  if (!tipOn) return;
  if (!tipOn.hasAttribute('title')) tipOn.setAttribute('title', tipOn.dataset.tip);
  delete tipOn.dataset.tip;
  tipOn = null;
  if (tip.matches(':popover-open')) tip.hidePopover();
}
function showTip(el, wait) {
  if (el === tipOn || !tip.showPopover) return;
  hideTip();
  const text = el.getAttribute('title');
  if (!text) return;
  if (!el.getAttribute('aria-label') && !el.textContent.trim()) el.setAttribute('aria-label', text);
  tipOn = el;
  el.dataset.tip = text;
  el.removeAttribute('title');
  tipTimer = setTimeout(() => {
    // Nothing to add when the words are already on screen in full.
    if (!el.isConnected || (el.innerText.trim() === text && el.scrollWidth <= el.clientWidth)) return;
    tip.textContent = text;
    tip.showPopover();
    const r = el.getBoundingClientRect(), t = tip.getBoundingClientRect();
    const beside = el.closest('.compact .rail');
    let left = beside ? r.right + 8 : r.left + (r.width - t.width) / 2;
    let top = beside ? r.top + (r.height - t.height) / 2 : r.top - t.height - 8;
    if (top < 8) top = r.bottom + 8;
    tip.style.left = Math.max(8, Math.min(left, innerWidth - t.width - 8)) + 'px';
    tip.style.top = top + 'px';
  }, wait);
}
addEventListener('pointerover', (e) => {
  if (e.pointerType === 'touch') return;
  if (tipOn && !tipOn.contains(e.target)) hideTip();
  const el = e.target.closest?.('[title]');
  if (el) showTip(el, 400);
});
addEventListener('focusin', (e) => { if (e.target.matches?.('[title]:focus-visible')) showTip(e.target, 0); });
addEventListener('focusout', hideTip);
addEventListener('pointerdown', hideTip, true);
addEventListener('scroll', hideTip, true);
addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); }, true);

// ---------------------------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------------------------
const DESKTOP_TYPES = { dmg: 'macOS disk image', pkg: 'macOS installer', msix: 'Windows package', deb: 'Linux package' };
const TYPES = {
  html: 'HTML', md: 'Markdown', jsx: 'React', tsx: 'React (TS)', bpmn: 'BPMN', pdf: 'PDF', image: 'Picture',
  redirect: 'Redirect', zip: 'Zipped site', apk: 'Android app', aab: 'Android bundle', ipa: 'iPhone app', ...DESKTOP_TYPES,
};
const VIS = { private: 'Private', password: 'Password', public: 'Public' };
const APP_TYPES = new Set(['apk', 'aab', 'ipa', ...Object.keys(DESKTOP_TYPES)]);
const TEXT_TYPES = new Set(['html', 'jsx', 'tsx', 'md', 'bpmn']);
// A picture's extensions, and what a file chooser asks a phone for.
const PICTURE_EXTS = ['png', 'jpg', 'jpeg', 'webp', 'gif'];
// A computer greys out what is not listed, so a HEIC photo is listed there: it is made a JPEG or told what
// to do. An iPhone makes the JPEG itself, but only while HEIC is not listed.
const PICTURE_ACCEPT = [...PICTURE_EXTS.map((e) => '.' + e), 'image/png', 'image/jpeg', 'image/webp', 'image/gif', ...(TOUCH ? [] : ['.heic', '.heif'])];
const TYPE_BY_EXT = { ...Object.fromEntries(PICTURE_EXTS.map((e) => [e, 'image'])), html: 'html', htm: 'html', jsx: 'jsx', tsx: 'tsx', md: 'md', markdown: 'md', bpmn: 'bpmn', pdf: 'pdf', zip: 'zip', ...Object.fromEntries([...APP_TYPES].map((t) => [t, t])) };
const AUTO_PREVIEW_TYPES = new Set(['html', 'jsx', 'tsx', 'md', 'bpmn', 'zip']);
// The server's PDF cap (PDF_MAX_BYTES in lib/pdf.js), known here so that a larger file is refused before it goes up.
const PDF_MAX_BYTES = 7 * 1024 * 1024;
// Pictures have the same cap (IMAGE_MAX_BYTES in lib/image.js).
const IMAGE_MAX_BYTES = PDF_MAX_BYTES;
// The types whose file is no text: sent as it is and compared byte by byte.
const isBinary = (type) => type === 'pdf' || type === 'image';
const typeMax = (type) => (isBinary(type) ? PDF_MAX_BYTES : Infinity);
const PREVIEW_MAX_BYTES = 2 * 1024 * 1024;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,63}$/;
const SEGMENT_RE = /^[\p{L}\p{N}][\p{L}\p{N}\p{M} ._,&+()'\u2019-]{0,63}$/u;
const DAY = 864e5;

const ts = (v) => Date.parse(v || '') || 0;
// Same rule as artifactExpired in lib/expiry.js: a value the server cannot read is lapsed, so a
// card never shows a live file the server answers 410 for.
const expired = (a) => a.expiresAt != null && a.expiresAt !== ''
  && (typeof a.expiresAt !== 'string' || !(Date.parse(a.expiresAt) > Date.now()));
const expiring = (a) => !expired(a) && typeof a.expiresAt === 'string' && Date.parse(a.expiresAt) - Date.now() < 30 * DAY;
const gated = (a) => a.visibility === 'private' || a.visibility === 'password';
const titleOf = (a) => (a.title && a.title.trim()) || a.slug;
const monthDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short' });
const yearMonthDay = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
const dateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const fmtDate = (v, year) => {
  const d = new Date(typeof v === 'number' ? v : Date.parse(v));
  if (isNaN(d)) return '';
  return (year || d.getFullYear() !== new Date().getFullYear() ? yearMonthDay : monthDay).format(d);
};
function ago(v) {
  const t = ts(v);
  if (!t) return '';
  const m = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return m + 'm ago';
  if (m < 1440) return Math.round(m / 60) + 'h ago';
  if (m < 10080) return Math.round(m / 1440) + 'd ago';
  return fmtDate(t);
}
// "3 days", for a deadline still ahead. From a day out it counts calendar days, to agree with
// the date printed beside it.
function timeLeft(v) {
  const end = Date.parse(v), left = end - Date.now();
  if (left < 36e5) return plural(Math.max(1, Math.ceil(left / 6e4)), 'minute');
  if (left < DAY) return plural(Math.floor(left / 36e5), 'hour');
  return plural(Math.round((new Date(end).setHours(0, 0, 0, 0) - new Date().setHours(0, 0, 0, 0)) / DAY), 'day');
}
// Calendar days are the reader's own, never UTC: at 17:00 in Los Angeles "today" is still today.
const pad2 = (n) => String(n).padStart(2, '0');
const dayOf = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const isoDay = (offsetDays) => { const d = new Date(); d.setDate(d.getDate() + offsetDays); return dayOf(d); };
// A date input gives a calendar day. Expire at the end of it, in the reader's own time zone, so
// "expires 14 Dec" means the whole of the 14th, unless a time of day is given as well.
const endOfDay = (day, time) => day ? new Date(day + 'T' + (time ? time + ':00' : '23:59:59')).toISOString() : null;
// The day and time an expiry shows in its inputs; a whole-day expiry leaves the time empty.
function expiryParts(v) {
  if (typeof v !== 'string' || !v) return { day: '', time: '' };
  const d = new Date(v);
  if (isNaN(d)) return { day: '?', time: '' };
  const time = pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  return { day: dayOf(d), time: time === '23:59' ? '' : time };
}
const fmtFull = (v) => { const t = typeof v === 'number' ? v : ts(v); return t ? dateTime.format(t) : ''; };
// Two versions from one minute must not read the same, so those are named to the second.
const dateTimeSeconds = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const versionTime = (at, all) => {
  const minute = (v) => Math.floor(ts(v) / 60000);
  return all.filter((v) => minute(v.updatedAt) === minute(at)).length > 1 ? dateTimeSeconds.format(ts(at)) : fmtFull(at);
};
function slugify(name) {
  let s = String(name).replace(/\.[^.]+$/, '').toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').replace(/-{2,}/g, '-');
  if (s.length < 3) s = (s ? s + '-' : 'file-') + Math.random().toString(36).slice(2, 6);
  return s.slice(0, 64).replace(/-+$/, '');
}
const prettyName = (name) => String(name).replace(/\.[^.]+$/, '').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^./, (c) => c.toUpperCase());

// What the card prints in mono at the top: the slug with the extension the type implies.
function fileName(a) {
  if (APP_TYPES.has(a.type)) return a.slug + '.' + a.type;
  if (a.type === 'image' && a.image) return a.slug + '.' + a.image.kind;
  const ext = { html: '.html', jsx: '.jsx', tsx: '.tsx', md: '.md', bpmn: '.bpmn', pdf: '.pdf', zip: '/' }[a.type];
  return a.slug + (ext || '');
}
function accessText(a) {
  if (a.disabled) return 'Turned off';
  if (expired(a)) return 'Ended';
  return VIS[a.visibility] || 'Public';
}
const accessIcon = (a) => a.disabled ? 'off' : expired(a) ? 'hourglass' : a.visibility === 'private' ? 'lock' : a.visibility === 'password' ? 'key' : 'globe';
const accessClass = (a) => a.disabled ? 'disabled' : expired(a) ? 'expired' : (a.visibility || 'public');

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------
const S = {
  items: [],
  loaded: false, loadError: '',
  projects: new Map(),     // path -> {path, count, descendants, updatedAt}
  projectsApi: null,       // true once /api/projects answers; false on an older server
  localFolders: new Set(), // empty folders made on an older server, kept for this tab only
  shared: new Set(),       // projects where opening one locked file opens the others
  baseUrl: location.origin,
  frame: { enabled: true, default: true },
  previewsAuto: false,
  limits: {},              // what the server refuses: { mode, types, uploadBytes }
  cfg: null,
  user: store.get('dk-user', 'admin'),
  q: '', chips: [], sort: store.get('dk-sort', 'updated'), view: store.get('dk-view', 'grid'),
  sel: new Set(), rank: new Map(), rankSeq: 0, landed: new Set(),
  route: { name: 'library' },
  expanded: (() => { try { const v = JSON.parse(store.get('dk-tree', '[]')); return new Set(Array.isArray(v) ? v.filter((x) => typeof x === 'string') : []); } catch { return new Set(); } })(),
  pendingDeletes: new Map(), trashCount: 0,
  shown: [], tabs: new Map(), lastDesk: '', hash: '', forceNav: false, detailDirty: false,
};
if (!['updated', 'created', 'title', 'type'].includes(S.sort)) S.sort = 'updated';
if (!['grid', 'list'].includes(S.view)) S.view = 'grid';
const bySlug = (slug) => S.items.find((a) => a.slug === slug);

// Links are built from the address the server says artifacts answer on, not this page's origin: a
// reverse proxy or an IP address in the bar does not change the address a visitor gets.
const canonicalLink = (a) => (S.artifactUrl || S.baseUrl) + '/a/' + a.slug + (a.type === 'zip' ? '/' : '');
const hostOf = () => { try { return new URL(S.baseUrl).host; } catch { return location.host; } };

// Can somebody else open this address? This is the one answer every Copy, Share, QR code, embed and
// "Copy review link" goes by. Asked of the text being shared, wherever the owner is working.
function localAddress(hostname) {
  const host = hostname.replace(/\.$/, '');
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || host === '[::]'
    || host === '0.0.0.0' || /^127(?:\.\d+){3}$/.test(host) || /^\[::ffff:7f[0-9a-f]{2}:/.test(host);
}
// The host of the first address in `text` that only its own computer can open, or ''.
function onlyHere(text) {
  for (const [link] of String(text).matchAll(/(?:https?:)?\/\/[^\s"'<>]+|(?<![\w.-])(?:localhost|127(?:\.\d+){3}):\d+(?=\/)/gi)) {
    try {
      const url = new URL(/^https?:/i.test(link) ? link : 'http://' + link.replace(/^\/\//, ''));
      if (localAddress(url.hostname)) return url.host;
    } catch {}
  }
  return '';
}
function reachText(host) {
  const says = 'It points to ' + host + ', so other devices cannot open it.';
  if (S.cfg && S.cfg.hosted) return says;
  const content = S.artifactUrl && S.artifactUrl !== S.baseUrl && S.artifactUrl.endsWith('//' + host);
  return says + ' Set ' + (content ? 'CONTENT_URL' : 'BASE_URL') + ' to a reachable address and restart the server.';
}
// The same answer for the addresses this server hands out, before any one link is made.
const localServer = () => onlyHere((S.artifactUrl || S.baseUrl) + '/');
const reachHelp = () => (S.cfg && S.cfg.hosted ? '' : ' <a href="https://github.com/anvilnine/artifacts/blob/main/docs/deploy.md#links-point-to-localhost" target="_blank" rel="noopener noreferrer">How to set it</a>');
const reachNote = (here) => `<p class="local">${esc(reachText(here))}${reachHelp()}</p>`;

// ---------------------------------------------------------------------------------------------
// How long a private link lasts. A file with an end date gets links that last until that date, up
// to the server's own maximum. A file without one gets links of the server's usual length.
// ---------------------------------------------------------------------------------------------
function linkDaysFor(a) {
  const end = a.visibility === 'private' ? Date.parse(a.expiresAt) : NaN;
  return end > Date.now() ? Math.ceil((end - Date.now()) / DAY) : 0;
}
// When the key of a private link copied now stops. NaN when it has no end.
function keyEndsAt(a) {
  const days = linkDaysFor(a) || (S.cfg && S.cfg.linkDays);
  const max = (S.cfg && S.cfg.linkMaxDays) || Infinity;
  return days ? Date.now() + Math.min(days, max) * DAY : NaN;
}
const endsOn = (at) => fmtDate(at, true);
const longDate = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
const dayMonth = new Intl.DateTimeFormat(undefined, { day: 'numeric', month: 'long' });
// When a link ends: the year only when the day is far off, and the date never breaks over two lines.
const linkDay = (at) => (at - Date.now() < 300 * DAY ? dayMonth : longDate).format(at).replace(/ /g, '\u00a0');

// A capability link's key is a signed JSON payload; its exp is the honest "works until".
function keyExpiry(url) {
  try {
    const k = new URL(url).searchParams.get('k');
    if (!k) return null;
    const body = k.split('.')[0].replace(/-/g, '+').replace(/_/g, '/');
    const p = JSON.parse(atob(body));
    return typeof p.exp === 'number' ? p.exp : null;
  } catch { return null; }
}
// Never print a 200 character token: the chip shows host/a/slug and a muted ?k=… tail.
function linkChipText(url) {
  try {
    const u = new URL(url);
    const tail = u.searchParams.get('k') ? '<span class="k">?k=…</span>' : '';
    return esc(u.host + u.pathname) + tail;
  } catch { return esc(url); }
}

// ---------------------------------------------------------------------------------------------
// Toast, live region, clipboard
// ---------------------------------------------------------------------------------------------
// Two kinds: a message (one slot; the next message replaces it) and Undo rows, which stack above
// it so a later message never takes an Undo away. Every timer stops while the pointer or focus
// is on a toast, and an Undo row shows how long it has left. A toast raised while a modal is open moves into that modal's top layer, so it
// is never stuck under the inert backdrop.
const UNDO_MAX = 3;
function toastHost() { const open = qsa('dialog[open]'); return open.length ? open[open.length - 1] : document.body; }
function placeToasts() { const c = $('toasts'), h = toastHost(); if (c.parentElement !== h) h.appendChild(c); }
// Bottom left, unless that is where the thing being talked about is: then top left.
function clearOfToasts(about) {
  const c = $('toasts');
  c.classList.remove('top');
  const el = about || (pressed && pressed.isConnected ? pressed : document.activeElement?.closest('[data-s], button, a, input'));
  if (!el || c.contains(el)) return;
  const a = el.getBoundingClientRect(), t = c.getBoundingClientRect();
  if (a.width && a.right > t.left && a.left < t.right && a.bottom > t.top - 8 && a.top < t.bottom) c.classList.add('top');
}
function stopLife(el) {
  clearInterval(el._tick);
  el._life?.cancel();
  el._life = null;
}
function showLife(el) {
  const bar = qs('.life', el);
  if (!bar) return;
  stopLife(el);
  const left = el._left, started = Date.now();
  bar.style.transform = '';
  el._life = bar.animate([{ transform: `scaleX(${left / el._ms})` }, { transform: 'scaleX(0)' }], { duration: left, fill: 'forwards' });
  const count = () => { qs('.secs', el).textContent = Math.max(1, Math.ceil((left - (Date.now() - started)) / 1000)) + ' s'; };
  count();
  el._tick = setInterval(count, 500);
}
const toastsHeld = () => { const c = $('toasts'); return c.matches(':hover') || c.contains(document.activeElement); };
function armToast(el) {
  clearTimeout(el._timer);
  el._timer = null;
  if (toastsHeld()) return;
  el._start = Date.now();
  showLife(el);
  el._timer = setTimeout(() => (el._expire ? el._expire() : null), el._left);
}
function holdToasts() {
  for (const el of qsa('.toast.on', $('toasts'))) {
    if (!el._timer) continue;
    clearTimeout(el._timer);
    el._timer = null;
    el._left = Math.max(1500, el._left - (Date.now() - el._start));
    stopLife(el);
    const bar = qs('.life', el);
    if (bar) bar.style.transform = `scaleX(${el._left / el._ms})`;
  }
}
function releaseToasts() { if (!toastsHeld()) for (const el of qsa('.toast.on', $('toasts'))) armToast(el); }
$('toasts').addEventListener('mouseenter', holdToasts);
$('toasts').addEventListener('focusin', holdToasts);
$('toasts').addEventListener('mouseleave', () => setTimeout(releaseToasts, 0));
$('toasts').addEventListener('focusout', () => setTimeout(releaseToasts, 0));
$('toasts').addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  const row = e.target.closest('.toast.on');
  if (!row) return;
  e.preventDefault();
  e.stopPropagation();
  if (row === $('toast')) hideToast(); else row._done('dismiss');
});
// Focus that was on a toast goes somewhere sensible when the toast goes.
function focusAfterToast() {
  const d = $('toasts').closest('dialog');
  if (d) { const h = qs('h2', d); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } return; }
  const m = $('main');
  if (m && document.body.dataset.state === 'app') m.focus({ preventScroll: true });
}

function toast(msg, opts) {
  opts = opts || {};
  // Signed out, a late answer to an earlier press would name a file to whoever sits here now.
  if (document.body.dataset.state === 'lock') return;
  if (opts.action) return undoToast(msg, opts.action, opts);
  placeToasts();
  const t = $('toast');
  $('toastMsg').textContent = msg;
  t.classList.toggle('err', !!opts.error);
  t.setAttribute('role', opts.error ? 'alert' : 'status');
  t.setAttribute('aria-live', 'polite');
  // A message that was not on screen is not always read, so `said` hands it to the standing region.
  if (opts.said) {
    t.removeAttribute('role');
    t.setAttribute('aria-live', 'off');
    announce(msg);
  }
  t.classList.remove('on');
  void t.offsetWidth;
  t.classList.add('on');
  clearOfToasts(opts.about);
  // Errors stay long enough to read, and the X or Escape closes one sooner.
  t._left = opts.error ? 12000 : 3600;
  t._expire = hideToast;
  armToast(t);
}
function hideToast() {
  const t = $('toast');
  const had = t.contains(document.activeElement);
  clearTimeout(t._timer);
  t._timer = null;
  t.classList.remove('on');
  if (had) focusAfterToast();
}
$('toastX').addEventListener('click', hideToast);

// An Undo row. how: 'undo' runs the action; 'expire' and 'dismiss' let the change stand (a
// pending delete is sent then). Returns the row, so a caller can move focus to its Undo.
function undoToast(msg, action, opts) {
  opts = opts || {};
  placeToasts();
  const row = document.createElement('div');
  row.className = 'toast on';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Undo');
  row.innerHTML = `<span class="dot"></span><span class="msg"></span><span class="secs" aria-hidden="true"></span><button class="btn sm" type="button" data-u title="${withKeys('Undo', 'Z')}">Undo</button><button class="btn btn-ghost sm ib" type="button" data-x aria-label="Dismiss">${ic('x')}</button><i class="life" aria-hidden="true"></i>`;
  qs('.msg', row).textContent = msg;
  row._done = (how) => {
    if (row._finished) return;
    row._finished = true;
    clearTimeout(row._timer);
    stopLife(row);
    const had = row.contains(document.activeElement);
    row.remove();
    if (how === 'undo') action();
    else if (opts.onLapse) opts.onLapse();
    if (had) focusAfterToast();
  };
  row._expire = () => row._done('expire');
  qs('[data-u]', row).addEventListener('click', () => row._done('undo'));
  qs('[data-x]', row).addEventListener('click', () => row._done('dismiss'));
  $('undoStack').appendChild(row);
  const rows = qsa('.toast', $('undoStack'));
  if (rows.length > UNDO_MAX) rows[0]._done('expire');
  row._left = row._ms = opts.ms || 8000;
  armToast(row);
  clearOfToasts(opts.about);
  if (!opts.quiet) announce(msg + (TOUCH ? ' Undo is available.' : ' Press ' + (MAC ? 'Command' : 'Control') + ' Z to undo.'));
  return row;
}
// Ctrl+Z (Cmd+Z) takes the newest Undo, anywhere outside a text field or a dialog.
addEventListener('keydown', (e) => {
  if (e.key.toLowerCase() !== 'z' || !(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey) return;
  if (e.target.closest('input,textarea,select,[contenteditable]') || document.querySelector('dialog[open]')) return;
  const rows = qsa('.toast', $('undoStack'));
  if (!rows.length) return;
  e.preventDefault();
  rows[rows.length - 1]._done('undo');
});
let announcing;
function announce(msg) {
  $('live').textContent = '';
  clearTimeout(announcing);
  announcing = setTimeout(() => { if (document.body.dataset.state !== 'lock') $('live').textContent = msg; }, 30);
}

function fallbackCopy(text) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.setAttribute('readonly', '');
  ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0';
  // Inside the open dialog, when there is one: outside it the browser keeps the focus away, and
  // nothing is copied.
  toastHost().appendChild(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  ta.remove();
  return ok;
}
// Called synchronously from the click. A string is written at once. A promise (a private link
// still being minted) goes into a ClipboardItem, so the write starts inside the gesture and
// Safari keeps the permission; browsers without one get the await-then-write path.
// Success is marked on the button that was pressed, and so are the wait and a link that did not
// come. `quiet` is for a caller whose wait is not the link's (publishing says its own).
function copyText(textOrPromise, quiet) {
  const from = pressed;
  let ready = typeof textOrPromise === 'string', failed = false, over = false, stop = null;
  if (!ready) textOrPromise.then(() => { ready = true; }, () => { ready = failed = true; });
  const wrote = writeClipboard(textOrPromise);
  // In a task of its own: a link that is already there never shows a wait.
  if (!ready && !quiet) setTimeout(() => { if (!ready && !over) stop = copying(from); });
  return wrote.then((ok) => {
    over = true;
    stop?.();
    if (ok) markCopied(from);
    else if (failed) markCopied(from, 'Not copied');
    return ok;
  });
}
async function writeClipboard(textOrPromise) {
  if (typeof textOrPromise === 'string') {
    try { await navigator.clipboard.writeText(textOrPromise); return true; } catch { return fallbackCopy(textOrPromise); }
  }
  if (window.ClipboardItem && navigator.clipboard && navigator.clipboard.write) {
    const blob = textOrPromise.then((t) => new Blob([t], { type: 'text/plain' }));
    // A browser that refuses before reading it would leave a failed link with nobody listening.
    blob.catch(() => {});
    try {
      await navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })]);
      return true;
    } catch {}
  }
  let t;
  try { t = await textOrPromise; } catch { return false; }
  // Plain HTTP under another host name has no clipboard: the older way still works there.
  try { await navigator.clipboard.writeText(t); return true; } catch { return fallbackCopy(t); }
}
// When the clipboard refuses, the link is still the user's: show it, selected, to copy by hand.
function copyByHand(url, what) {
  const box = document.createElement('div');
  const many = url.includes('\n');
  box.innerHTML = `<label class="field"><span>${esc(what || 'Link')}</span>${many ? '<textarea rows="6" readonly></textarea>' : '<input type="text" readonly>'}</label>`;
  const input = qs('input, textarea', box);
  input.value = url;
  ask({ title: 'Copy it by hand', body: 'This browser would not let the page write to the clipboard. The text is selected: ' + (TOUCH ? 'copy it from here.' : 'press ' + keyName('C') + '.'), node: box, okText: 'Done', noCancel: true, focus: input });
  setTimeout(() => input.select(), 60);
}

// What every Copy says, by kind of link. The message is the truth about what was copied.
function copyMessage(a, url) {
  const here = onlyHere(url);
  if (here) return 'Copied for testing. ' + reachText(here);
  // A closed copy answers every link as if it were not there, so nothing is promised.
  if (S.limits.mode === 'closed') return 'Link copied, but it does not open while ' + closedWhat() + ' is closed.';
  if (a.visibility === 'private') {
    const copied = (canAsk(a) ? 'Live' : 'Private') + ' link copied.';
    // Two ends that are easy to mix up: the file's own, and this copy of its link.
    const exp = keyExpiry(url);
    const fileEnd = typeof a.expiresAt === 'string' ? Date.parse(a.expiresAt) : NaN;
    if (fileEnd && (!exp || fileEnd <= exp)) return copied + ' It ends with the file, on ' + endsOn(fileEnd) + '.';
    if (fileEnd) return copied + ' This link ends on ' + endsOn(exp) + '. The file ends later, on ' + endsOn(fileEnd) + '.';
    return copied + (exp ? ' This link ends on ' + endsOn(exp) + '. The file has no end date.' : '');
  }
  if (a.visibility === 'password') return 'Link copied. It asks for the password, so send that separately.';
  return 'Public link copied.';
}
async function mintLink(a, open) {
  const days = open ? 0 : linkDaysFor(a);
  const query = open ? '?open=1' : days ? '?ttl=' + days : '';
  const r = await api('GET', '/api/artifacts/' + encodeURIComponent(a.slug) + '/link' + query);
  if (!r.ok || !r.data.url) throw new Error(errText(r, 'Could not make a link'));
  // The server noted when this one ends; the library says it without waiting for the next list.
  if (!open) linkHandedOut(a, keyExpiry(r.data.url));
  // Opening a password file on another address needs the key, which the server names apart.
  return (open && r.data.url_without_password) || r.data.url;
}
// What the link out to HELP_URL leads to. A hosted copy is given the service's questions.
const helpPageWords = () => (S.cfg && S.cfg.hosted ? 'Common questions' : 'Help page');
const closedWhat = () => (S.cfg && S.cfg.hosted ? 'your Dropkiln' : 'this server');
// The share link for a card. Password files share the bare address: a ?k= link would walk
// straight past the password. Private files need a minted key link.
// A closed server answers every link as if it were not there, so none is handed out, from anywhere.
const closedWords = () => 'Links do not open while ' + closedWhat() + ' is closed. You can still download your files.';
const mintingFor = new Set(); // slugs whose link to copy is on its way
function copyLink(a) {
  if (S.limits.mode === 'closed') return toast(closedWords(), { error: true });
  if (a.disabled) return toast(nameOf(a) + ' is turned off. Turn it on before sharing it.', { error: true });
  if (expired(a)) return toast(nameOf(a) + ' has ended. Set a later end date, or remove it, before sharing it.', { error: true });
  if (a.visibility !== 'private') {
    const url = canonicalLink(a);
    copyText(url).then((ok) => { if (!ok) return copyByHand(url); toast(copyMessage(a, url)); offerFirst(a, url); });
    return;
  }
  if (mintingFor.has(a.slug)) return;
  mintingFor.add(a.slug);
  let minted = null;
  const p = mintLink(a).then((u) => (minted = u));
  p.catch(() => {}).then(() => mintingFor.delete(a.slug));
  copyText(p).then((ok) => {
    if (ok && minted) { toast(copyMessage(a, minted)); return offerFirst(a, minted); }
    if (minted) return copyByHand(minted, canAsk(a) ? 'Live link' : 'Private link');
    p.catch((err) => {
      const why = err.message.replace(/\.?$/, '.');
      toast(/try again\.$/i.test(why) ? why : why + ' Try again.', { error: true });
    });
  });
}
// The phone's own share sheet. Closing it is not a failure.
function shareFile(a) {
  if (S.limits.mode === 'closed') return toast('Shared links do not open while ' + closedWhat() + ' is closed.', { error: true });
  if (a.disabled || expired(a)) return toast(nameOf(a) + ' is ' + (a.disabled ? 'turned off' : 'ended') + ' and cannot be shared.', { error: true });
  const send = (url) => navigator.share({ title: titleOf(a), url });
  const failed = (err) => { if (err.name !== 'AbortError') toast('Could not share this file. Copy its link instead.', { error: true }); };
  const share = () => (a.visibility === 'private' ? mintLink(a).then(send) : send(canonicalLink(a))).then(offerSender).catch(failed);
  const here = onlyHere(canonicalLink(a));
  if (!here) return void share();
  confirmDlg('Share this link?', reachText(here), 'Share anyway').then((ok) => { if (ok) share(); });
}
// On this page's own address the sign-in opens a gated file, and a key would leave access behind
// after signing out. On another address, or one this page has not heard yet, the owner needs a key.
const needsKey = (a) => {
  try { return gated(a) && new URL(S.artifactUrl).origin !== location.origin; } catch { return true; }
};
// Open in a new tab. A file that needs a key gets a fresh one, so the owner lands on the page
// rather than the door. The tab is reserved during the click, before anything is awaited.
async function openFile(a, raw) {
  if (S.limits?.mode === 'closed') return toast('Links do not open while ' + closedWhat() + ' is closed. Download the file instead.', { error: true });
  if (a.disabled || expired(a)) return toast('A file that is turned off or has ended cannot be opened.', { error: true });
  const tab = window.open('about:blank', '_blank');
  if (!tab) return toast('Your browser blocked the popup. Allow popups and retry.', { error: true });
  tab.opener = null;
  try {
    const url = new URL(needsKey(a) ? await mintLink(a, true) : canonicalLink(a));
    if (raw) url.searchParams.set('raw', '1');
    if (!tab.closed) { tab.location.replace(url.href); remember(a.slug); }
  } catch {
    tab.close();
    toast('Could not open this file. Reload and try again.', { error: true });
  }
}

// A plain link to such a file leads the owner to the door. A click or a middle click on it asks
// for a key first.
function openWithKey(link, a, raw) {
  if (!needsKey(a)) return;
  const go = (e) => {
    if (e.type === 'auxclick' && e.button !== 1) return;
    e.preventDefault();
    openFile(a, raw);
  };
  link.addEventListener('click', go);
  link.addEventListener('auxclick', go);
}

// ---------------------------------------------------------------------------------------------
// Dialogs: native <dialog> modals trap focus and close on Esc; focus goes back to the trigger.
// ---------------------------------------------------------------------------------------------
const opener = new WeakMap();
function openDlg(d, focusEl) {
  if (d.open) return;
  // A dialog reopened straight from its own answer (Access, then the password prompt) keeps the
  // element the first one came from, so focus still goes home at the end.
  const ae = document.activeElement;
  if (ae && ae !== document.body && !d.contains(ae)) opener.set(d, ae);
  closeMenu();
  // A message never covers a dialog: one without a button goes, one with Undo moves to the top.
  hideToast();
  // Moving the empty stack after showModal makes the browser restyle every line of a long draft.
  // Leave visible actions in place until the browser has moved focus into the dialog.
  const messages = $('toasts');
  if (d === $('dNew') && messages.parentElement === document.body && !qs('.toast.on', messages)) d.appendChild(messages);
  try {
    d.showModal();
    holdBack();
  } finally {
    placeToasts();
  }
  if (focusEl) setTimeout(() => focusEl.focus(), 30);
}
qsa('dialog').forEach((d) => {
  d.addEventListener('close', () => {
    // close() queues this event. When the dialog was opened again before it arrived (a second
    // ask() from the first one's answer), it belongs to the old session: drop it, or it would
    // cancel the new one.
    if (d.open) return;
    placeToasts();
    releaseBack();
    const back = opener.get(d);
    opener.delete(d);
    if (back && back.isConnected && typeof back.focus === 'function') back.focus();
    d.dispatchEvent(new Event('closed'));
  });
  // A click on the backdrop lands on the dialog itself, outside its sheet.
  d.addEventListener('mousedown', (e) => { if (e.target === d) d.dataset.downOutside = '1'; else delete d.dataset.downOutside; });
  d.addEventListener('click', (e) => { if (e.target === d && d.dataset.downOutside) d.close(); });
});
// A sheet's buttons stay over its end. So what takes the focus is brought clear of them, together
// with its message when it has a mistake.
function showInSheet(el) {
  const sheet = el.closest?.('.dlg'), foot = sheet && qs('.dlg-f', sheet);
  if (!foot || foot.contains(el) || el.closest('.dlg-h')) return;
  requestAnimationFrame(() => {
    sheet.style.scrollPaddingTop = (qs('.dlg-h', sheet)?.offsetHeight || 0) + 'px';
    sheet.style.scrollPaddingBottom = foot.offsetHeight + 'px';
    (el.getAttribute('aria-invalid') ? el.closest('.field') || el : el).scrollIntoView({ block: 'nearest' });
  });
}
document.addEventListener('focusin', (e) => showInSheet(e.target));
// Phones: where the on-screen keyboard overlays the page instead of resizing it (iOS Safari),
// lift the bottom sheet by its height and fit the sheet into what is left, so Publish and the
// lower fields are never under the keyboard. interactive-widget in the viewport meta covers
// Chrome on Android.
if (window.visualViewport) {
  const vv = window.visualViewport;
  const root = document.documentElement.style;
  const syncVV = () => {
    const kb = Math.round(innerHeight - vv.height - vv.offsetTop);
    if (kb > 60 && vv.scale <= 1.01) { root.setProperty('--kb', kb + 'px'); root.setProperty('--vvh', Math.round(vv.height) + 'px'); }
    else { root.removeProperty('--kb'); root.removeProperty('--vvh'); }
  };
  vv.addEventListener('resize', syncVV);
  vv.addEventListener('scroll', syncVV);
}
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-close]');
  if (c) { const d = c.closest('dialog'); if (d) d.close(); }
});

// ---------------------------------------------------------------------------------------------
// Back closes what is open over the screen first, and stays on the screen. One history entry is
// held while a dialog, or a phone's menu sheet, is open.
// ---------------------------------------------------------------------------------------------
const phone = matchMedia('(max-width: 760px)');
let backLeaving = false, heldAt = '';
const layerOpen = () => !!(qs('dialog[open]') || !$('menu').hidden);
// A reload with something open leaves the held entry behind. It goes, or the next Back would miss.
if (history.state?.dkOver) { heldAt = location.href; releaseBack(); }
function holdBack() {
  if (history.state?.dkOver) return;
  history.pushState({ dkOver: true }, '');
  heldAt = location.href;
}
// Closed by a button or a key: the entry goes too, unless something else opened in its place.
function releaseBack() {
  setTimeout(() => {
    if (layerOpen() || backLeaving || !history.state?.dkOver || location.href !== heldAt) return;
    backLeaving = true;
    history.back();
  }, 0);
}
addEventListener('popstate', (e) => {
  if (backLeaving) { backLeaving = false; if (layerOpen()) holdBack(); return; }
  if (!layerOpen()) {
    // An entry left behind by a move made from inside a dialog: step past it.
    if (e.state?.dkOver) { backLeaving = true; history.back(); }
    return;
  }
  // Another address is a link, not Back: the router answers that one.
  if (e.state?.dkOver || location.href !== heldAt) return;
  const open = qsa('dialog[open]'), top = open[open.length - 1];
  if (top) {
    // The same question Escape and Android's Back ask, so a view inside can go back one step.
    const cancel = new Event('cancel', { cancelable: true });
    top.dispatchEvent(cancel);
    if (!cancel.defaultPrevented) top.close();
  } else closeMenu();
  if (layerOpen()) holdBack();
});
// A link followed from a dialog takes the held entry's place, so Back leads where it came from.
function visit(hash) {
  if (!history.state?.dkOver) return void (location.hash = hash);
  // By hand: after location.replace to a fragment, Safari still reports the held entry.
  history.replaceState(null, '', hash);
  dispatchEvent(new HashChangeEvent('hashchange'));
}
document.addEventListener('click', (e) => {
  const link = e.target.closest('dialog a[data-close][href^="#"]');
  if (!link || e.button || e.metaKey || e.ctrlKey || e.shiftKey) return;
  e.preventDefault();
  visit(link.getAttribute('href'));
});

// How tall the messages are, so a dialog under them can give them room.
if ('ResizeObserver' in window) new ResizeObserver(() => document.documentElement.style.setProperty('--msg-h', $('toasts').offsetHeight + 'px')).observe($('toasts'));

// Large text, from the browser's setting or a zoomed root: CSS alone cannot ask for it.
function measureText() { document.documentElement.classList.toggle('large-text', parseFloat(getComputedStyle(document.documentElement).fontSize) >= 20); }
measureText();
addEventListener('resize', measureText);
addEventListener('focus', measureText);

// "My Report!!" becomes my-report while it is typed, so an address is not refused for its spelling.
const addressFrom = (text) => text.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+/, '').slice(0, 64);
function tidyAddress(e) {
  const input = e.target;
  if (input.dataset?.address === undefined || e.isComposing) return;
  const next = addressFrom(input.value);
  if (next === input.value) return;
  const at = addressFrom(input.value.slice(0, input.selectionStart)).length;
  input.value = next;
  input.setSelectionRange(at, at);
}
document.addEventListener('input', tidyAddress, true);
document.addEventListener('compositionend', tidyAddress, true);
document.addEventListener('change', (e) => { if (e.target.dataset?.address !== undefined) e.target.value = e.target.value.replace(/-+$/, ''); }, true);

// idea 4: what to send a person who needs the password too.
const linkAndPassword = (url, password) => url + '\nPassword: ' + password;

// ask(): one dialog for confirms, prompts, choices and ready-made content.
//   input:{label,value,type,placeholder,maxlength,hint,list} -> resolves the string
//   node: an element to show; validate(value) may return an error string to keep it open
//   choices:[{value,label,desc}] -> radio cards, resolves the chosen value
// Resolves null on cancel.
let askState = null, askSeq = 0;
function ask(o) {
  return new Promise((resolve) => {
    if (askState) askState.resolve(null);
    const id = ++askSeq;
    const d = $('dAsk');
    hideToast();
    $('dAskT').textContent = o.title;
    $('dAskB').textContent = o.body || '';
    $('dAskB').hidden = !o.body;
    $('dAskErr').textContent = '';
    const body = $('dAskBody');
    body.innerHTML = '';
    let read = () => true;
    let focus = o.focus || null;
    if (o.input) {
      const f = document.createElement('label');
      f.className = 'field';
      f.innerHTML = `<span>${esc(o.input.label || '')}</span><input>${o.input.hint ? `<span class="hint">${esc(o.input.hint)}</span>` : ''}`;
      const input = qs('input', f);
      input.type = o.input.type || 'text';
      input.value = o.input.value || '';
      if (o.input.placeholder) input.placeholder = o.input.placeholder;
      if (o.input.maxlength) input.maxLength = o.input.maxlength;
      if (o.input.list) input.setAttribute('list', o.input.list);
      if (o.input.mono) input.classList.add('mono');
      if (o.input.url || o.input.mono) { input.spellcheck = false; input.setAttribute('autocapitalize', 'none'); input.setAttribute('autocorrect', 'off'); }
      if (o.input.autocomplete) input.autocomplete = o.input.autocomplete;
      if (o.input.address) input.dataset.address = '';
      body.appendChild(f);
      read = () => input.value;
      focus = focus || input;
    }
    if (o.choices) {
      const fs = document.createElement('div');
      fs.setAttribute('role', 'radiogroup');
      fs.setAttribute('aria-label', o.title);
      const name = 'askc' + Math.random().toString(36).slice(2, 7);
      fs.innerHTML = o.choices.map((c) => `<label class="radio-card"><input type="radio" name="${name}" value="${esc(c.value)}" ${c.value === o.current ? 'checked' : ''}><div><b>${esc(c.label)}</b>${c.desc ? `<span>${esc(c.desc)}</span>` : ''}</div></label>`).join('');
      body.appendChild(fs);
      read = () => (qs('input:checked', fs) || {}).value || null;
      focus = focus || qs('input:checked', fs) || qs('input', fs);
    }
    if (o.node) { body.appendChild(o.node); if (o.read) read = o.read; }
    $('dAskOk').textContent = o.okText || 'Save';
    $('dAskOk').className = 'btn ' + (o.danger ? 'btn-danger solid' : 'btn-blue');
    $('dAskOk').hidden = !!o.noOk;
    $('dAskOk').style.width = '';
    $('dAskOk').removeAttribute('aria-disabled');
    $('dAskOk').removeAttribute('aria-busy');
    $('dAskCancel').hidden = !!o.noCancel;
    $('dAskCancel').textContent = o.cancelText || 'Cancel';
    let done = false;
    const onClosed = () => { if (askState && askState.id === id) finish(null); };
    const finish = (v) => {
      if (done) return;
      done = true;
      if (askState && askState.id === id) askState = null;
      d.removeEventListener('closed', onClosed);
      resolve(v);
    };
    askState = { id, resolve: finish, validate: o.validate, read, close: () => d.close() };
    d.addEventListener('closed', onClosed);
    // A destructive confirm starts on Cancel, so a double Enter never deletes.
    openDlg(d, focus || (o.danger && !o.noCancel ? $('dAskCancel') : $('dAskOk')));
  });
}
$('askForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  // A second Enter while the first is still being checked (Duplicate, Repoint) is ignored.
  if (!askState || askState.busy) return;
  const st = askState;
  const v = st.read();
  if (st.validate) {
    st.busy = true;
    const done = busy($('dAskOk'));
    let problem = '';
    try { problem = await st.validate(v); } finally {
      st.busy = false;
      if (askState === st) done();
    }
    if (askState !== st) return;
    if (problem) { $('dAskErr').textContent = problem; return; }
  }
  st.resolve(v);
  st.close();
});

// The same guard for every other form: one submit at a time, however Enter is pressed.
function guardSubmit(form, handler) {
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (form.dataset.busy) return;
    form.dataset.busy = '1';
    const done = qsa('button[type=submit]', form).map((b) => busy(b));
    try { await handler(e); } finally {
      delete form.dataset.busy;
      done.forEach((stop) => stop());
    }
  });
}
const confirmDlg = (title, body, okText, danger) => ask({ title, body, okText, danger });

// ---------------------------------------------------------------------------------------------
// Menus (account, project actions): a list of buttons, arrow keys move, Esc returns focus.
// ---------------------------------------------------------------------------------------------
let menuOpener = null;
let menuOpenerExpanded = null;
function openMenu(anchor, items, label) {
  const m = $('menu');
  if (!m.hidden && menuOpener === anchor) { closeMenu(); return; }
  closeMenu();
  menuOpener = anchor;
  menuOpenerExpanded = anchor.getAttribute('aria-expanded');
  m.setAttribute('aria-label', label || 'Actions');
  m.innerHTML = '';
  for (const it of items) {
    if (it.sep) { m.appendChild(document.createElement('hr')); continue; }
    if (it.head) { const h = document.createElement('div'); h.className = 'mh'; h.dir = 'auto'; h.textContent = it.head; m.appendChild(h); continue; }
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'mi' + (it.danger ? ' mi-danger' : '');
    b.setAttribute('role', 'menuitem');
    b.innerHTML = ic(it.icon || 'chev') + '<span></span>';
    b.lastChild.textContent = it.label;
    // A second line says what the item gives; `later` rewrites it once that is known.
    if (it.sub) {
      b.lastChild.className = 'mi-tx';
      const line = document.createElement('span');
      line.className = 'mi-sub';
      line.textContent = it.sub;
      b.lastChild.append(line);
      it.later?.((words) => { line.textContent = words; });
    }
    b.addEventListener('click', () => { closeMenu(true); it.act(); });
    m.appendChild(b);
  }
  m.hidden = false;
  // On a phone a menu is a sheet: Back closes it, and messages leave it alone like any dialog.
  if (phone.matches) { hideToast(); holdBack(); }
  anchor.setAttribute('aria-expanded', 'true');
  const r = anchor.getBoundingClientRect();
  const mw = m.offsetWidth, mh = m.offsetHeight;
  let left = Math.min(r.left, innerWidth - mw - 8);
  let top = r.bottom + 6;
  if (top + mh > innerHeight - 8) top = Math.max(8, r.top - mh - 6);
  m.style.left = Math.max(8, left) + 'px';
  m.style.top = top + 'px';
  const first = qs('.mi', m);
  if (first) first.focus();
}
function closeMenu(keepFocus) {
  const m = $('menu');
  if (m.hidden) return;
  m.hidden = true;
  releaseBack();
  if (menuOpener) {
    // A link that opened a context menu has no expansion state of its own.
    if (menuOpenerExpanded === null) menuOpener.removeAttribute('aria-expanded');
    else menuOpener.setAttribute('aria-expanded', menuOpenerExpanded);
    if (!keepFocus) menuOpener.focus();
  }
  menuOpener = null;
}
$('menu').addEventListener('keydown', (e) => {
  const items = qsa('.mi', $('menu'));
  const i = items.indexOf(document.activeElement);
  if (e.key === 'ArrowDown') { e.preventDefault(); items[(i + 1) % items.length].focus(); }
  else if (e.key === 'ArrowUp') { e.preventDefault(); items[(i - 1 + items.length) % items.length].focus(); }
  // Escape closes the menu and no more: what was selected behind it stays.
  else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeMenu(); }
  else if (e.key === 'Tab') closeMenu(true);
});
document.addEventListener('mousedown', (e) => {
  if ($('menu').hidden) return;
  if (!$('menu').contains(e.target) && !(menuOpener && menuOpener.contains(e.target))) closeMenu(true);
});

// ---------------------------------------------------------------------------------------------
// Tag editor: type and press Enter or comma; Backspace on an empty field drops the last one.
// Tags follow the server rule ([a-z0-9-], 32 max), so a chip shows exactly what is stored.
// ---------------------------------------------------------------------------------------------
function makeTagInput(box, initial, labelledBy) {
  let tags = [];
  box.innerHTML = '';
  const input = document.createElement('input');
  input.type = 'text';
  input.autocomplete = 'off';
  input.setAttribute('autocapitalize', 'none');
  input.spellcheck = false;
  if (labelledBy) input.setAttribute('aria-labelledby', labelledBy);
  const render = () => {
    qsa('.tagchip', box).forEach((c) => c.remove());
    for (const t of tags) {
      const chip = document.createElement('span');
      chip.className = 'tagchip';
      chip.appendChild(document.createTextNode(t));
      const x = document.createElement('button');
      x.type = 'button';
      x.innerHTML = ic('x');
      x.setAttribute('aria-label', 'Remove tag ' + t);
      x.addEventListener('click', (e) => { e.preventDefault(); tags = tags.filter((v) => v !== t); render(); input.focus(); box.dispatchEvent(new Event('input', { bubbles: true })); });
      chip.appendChild(x);
      box.insertBefore(chip, input);
    }
    input.placeholder = tags.length ? 'Add…' : 'Type a tag, press Enter';
  };
  const add = (raw) => { const t = cleanTag(raw); if (t && !tags.includes(t)) tags.push(t); };
  input.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ',') && input.value.trim()) { e.preventDefault(); add(input.value); input.value = ''; render(); }
    else if (e.key === 'Enter') e.preventDefault();
    else if (e.key === 'Backspace' && !input.value && tags.length) { tags.pop(); render(); }
  });
  input.addEventListener('blur', () => { if (input.value.trim()) { add(input.value); input.value = ''; render(); box.dispatchEvent(new Event('input', { bubbles: true })); } });
  box.addEventListener('mousedown', (e) => { if (e.target === box) { e.preventDefault(); input.focus(); } });
  box.appendChild(input);
  tags = (initial || []).map(cleanTag).filter((v, i, a) => v && a.indexOf(v) === i);
  render();
  return { get: () => { if (input.value.trim()) { add(input.value); input.value = ''; render(); } return tags.slice(); }, set: (arr) => { tags = (arr || []).map(cleanTag).filter(Boolean); render(); } };
}

// What the server refuses in a redirect target, checked here so a typo is fixed in the box.
// Same rules as lib/redirect.js; the server still decides.
function badTarget(url) {
  let u;
  try { u = new URL(url); } catch { return 'Needs a whole address, starting with http:// or https://.'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'Only http:// and https:// addresses work here.';
  if (u.username || u.password) return 'Remove the username and password before the host: anyone who follows the link gets them.';
  if (u.href.length > 2048) return 'Too long once encoded (' + u.href.length + ' characters, limit 2048).';
  return '';
}
// The link-preview image, which a chat app fetches itself. Rules from lib/social.js.
function badCardImage(url) {
  if (!url) return '';
  let u;
  try { u = new URL(url); } catch { return 'The link preview image needs a whole URL, starting with http:// or https://.'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'The link preview image has to be http:// or https://: a chat app fetches it itself.';
  if (u.username || u.password) return 'Remove the username and password from the link preview image URL.';
  if (u.href.length > 2048) return 'The link preview image URL is too long (limit 2048).';
  return '';
}
// Mirrors previewReach() in lib/social.js: where link-preview tags appear for this file.
function previewNote(a, frame) {
  if (a.type === 'redirect') return 'A redirect answers with a 301 and has no page, so a link preview never shows.';
  if (a.type === 'md' || a.type === 'pdf' || a.type === 'bpmn' || a.type === 'image' || APP_TYPES.has(a.type)) return 'Shows wherever the link is pasted.';
  const own = frame === undefined ? a.frame : frame;
  const framed = S.frame.enabled && (typeof own === 'boolean' ? own : S.frame.default);
  if (framed) return 'Shows in chat apps while the toolbar is on for this file.';
  if (!S.frame.enabled) return 'The toolbar is turned off for every file, so this will not show until you turn it on in Settings.';
  return 'The toolbar is off for this file, so this will not show. Turn it on to show it.';
}
