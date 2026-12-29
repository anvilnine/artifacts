// The library: cards, rows, filters, search, Trash, projects, selection, and keeping the list fresh.
// Changing files (and what a failed change says) is in changes.js.
'use strict';

// Preview pictures are fetched with the CSRF header (the server refuses a cookie-only read of
// one), kept as data: URLs per slug and version (the page's CSP allows data: images, not blob:),
// and loaded only when a card comes near the screen. A new version replaces the old entry.
// Anything that fails shows the drawing of its type instead.
// A picture stands for itself on a card while it is light. A heavier one gets a small copy, which the
// browser draws the way the build draws its icons: after an upload, or on the file's own page.
const CARD_PICTURE_MAX = 400 * 1024;
const CARD_PIXELS_MAX = 8_000_000; // a few kilobytes can hold pixels that take hundreds of megabytes to draw
const CHAT_PICTURE_MAX = 300 * 1024; // over this a chat preview needs the small copy, see chatPicture in lib/social.js
const SMALL_SIDE = 960;
const lightPicture = ({ image }) => image.bytes <= CARD_PICTURE_MAX && image.width * image.height <= CARD_PIXELS_MAX;
const hasPicture = (a) => !!a.preview || (a.type === 'image' && !!a.image && lightPicture(a));
const pvVer = (a) => (a.preview && a.preview.updatedAt) || (a.type === 'image' && a.contentUpdatedAt) || a.updatedAt || '';
const PV = new Map(); // slug -> { v, url, p }
function loadPreview(slug, v, signal) {
  let e = PV.get(slug);
  if (e && e.v === v) return e.p;
  e = { v, url: '', p: null };
  PV.set(slug, e);
  const a = bySlug(slug);
  const own = !!a && a.type === 'image' && !a.preview;
  e.p = fetch('/api/artifacts/' + encodeURIComponent(slug) + (own ? '/source' : '/preview') + '?v=' + encodeURIComponent(v), { headers: csrfHeader(), credentials: 'same-origin', signal })
    .then((r) => {
      if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) throw new Error('preview ' + r.status);
      return r.blob();
    })
    .then((blob) => { if (own) keepSmall(a, blob); return readDataUrl(blob); })
    .then((url) => { if (PV.get(slug) !== e) throw new Error('stale'); e.url = url; return url; });
  e.p.catch(() => { if (PV.get(slug) === e) PV.delete(slug); });
  return e.p;
}
// Draws a small copy of a picture and stores it for the cards. `file` is what was just sent or read.
// The server has refused anything a browser should not be asked to decode (over 100 megapixels), and
// refuses the copy when the content has moved on.
const drawing = new Set();
async function keepSmall(a, file) {
  const { slug, image } = a;
  const at = a.contentUpdatedAt || a.updatedAt;
  const key = slug + ' ' + at;
  if (a.type !== 'image' || a.preview || !image || (lightPicture(a) && image.bytes < CHAT_PICTURE_MAX) || drawing.has(key) || (S.limits.mode && S.limits.mode !== 'active')) return;
  drawing.add(key);
  try {
    const img = new Image();
    img.src = await readDataUrl(file);
    await img.decode();
    const scale = Math.min(1, SMALL_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const small = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', .82));
    if (!small) return;
    const r = await api('PUT', '/api/artifacts/' + encodeURIComponent(slug) + '/preview?drawn=' + encodeURIComponent(at), undefined, { raw: small, type: small.type });
    const live = bySlug(slug);
    if (r.ok && r.data.preview && live) { live.preview = r.data.preview; renderAll(); }
  } catch {
    // A browser that cannot draw this one keeps the drawing of its type.
  }
}
// The stored picture of a file in its box. A picture that was published lies on the box itself, whole.
const shotWrap = (a, img) => `<div class="shotwrap${a.type === 'image' ? ' whole' : ''}">${img}</div>`;
// A JPEG is never clear. The other kinds can be, and then white lies behind the picture and nowhere else.
const wholeClass = (a) => (a.type !== 'image' ? '' : a.image && a.image.kind === 'jpg' ? ' whole' : ' whole clear');
function pvImg(a, cls, alt, card = false) {
  // On Back, keep large data URLs out of the grid until their cards come near.
  const e = card && pvObserver ? null : PV.get(a.slug);
  const cached = e && e.v === pvVer(a) && e.url;
  // A picture is shown whole. A page is cut to the card from its top.
  return `<img class="${cls}${wholeClass(a)}" alt="${esc(alt || '')}" decoding="async" data-pv="${esc(a.slug)}" data-v="${esc(pvVer(a))}"${cached ? ` src="${cached}"` : ''}>`;
}
function showPreview(img, signal) {
  return loadPreview(img.dataset.pv, img.dataset.v, signal).then((url) => {
    if (!stillDrawn(img)) return;
    // A picture out of the page sends its error to nobody, so it listens for itself.
    if (!img.isConnected) img.addEventListener('error', () => pvFail(img), { once: true });
    img.src = url;
  }, (err) => {
    if (!stillDrawn(img)) return;
    if (err.name === 'AbortError') pvObserver?.observe(img); else pvFail(img);
  });
}
// The real page of a file without a stored picture goes in `.pv[data-live]`. Whoever can draw one
// sets CARD_PAGE.draw = (holder, file, signal) => promise; until then the drawing of its type stays.
const CARD_PAGE = { draw: null };
const PAGE_TYPES = new Set(['html', 'jsx', 'tsx', 'md', 'bpmn', 'zip', 'pdf']);
// What the cards show is read in the background, two at a time: it gives way to the file the person
// opens, to their search and to what they publish. A card that leaves the screen leaves the line.
// A preview shown elsewhere (the file's page, a sheet) is asked for, so it is read at once.
const PREVIEWS = { wanted: new Set(), reading: new Map(), heldUntil: 0, timer: 0 };
const PREVIEWS_AT_ONCE = 2;
// Long enough for the next request of the same act, or the next letter of a search.
const QUIET = 600;
const pvObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => {
    for (const en of entries) {
      if (en.isIntersecting) PREVIEWS.wanted.add(en.target);
      else PREVIEWS.wanted.delete(en.target);
    }
    readPreviews();
  }, { rootMargin: '400px 0px' })
  : null;
function readPreviews() {
  clearTimeout(PREVIEWS.timer);
  for (const el of PREVIEWS.wanted) {
    const card = !!el.closest('#items');
    if (el.isConnected && card && (PREVIEWS.reading.size >= PREVIEWS_AT_ONCE || lineBusy || Date.now() < PREVIEWS.heldUntil)) continue;
    PREVIEWS.wanted.delete(el);
    // A card the search left out is still watched: its picture is read when it comes back.
    if (!el.isConnected && stillDrawn(el)) continue;
    pvObserver.unobserve(el);
    if (!el.isConnected) continue;
    const stop = card ? new AbortController() : null;
    if (stop) PREVIEWS.reading.set(stop, el.dataset.pv || el.dataset.live);
    comeNear(el, stop?.signal).finally(() => { if (PREVIEWS.reading.delete(stop)) readPreviews(); });
  }
  // The line has no bell of its own: look again while anything waits.
  if (PREVIEWS.wanted.size) PREVIEWS.timer = setTimeout(readPreviews, 200);
}
// In the page, or in a card the search left out: out of the page but still the one drawn for its
// file, so a preview read for it is kept for when it comes back.
const stillDrawn = (el) => { if (el.isConnected) return true; const row = el.closest('[data-s]'); return !!row && fileElements.get(row.dataset.s) === row; };
// Gives the line up. The reads under way stop and are asked for again later, except the one of
// `keep`, the file being opened, whose page takes it over. A preview that is there stays.
function holdPreviews(keep) {
  PREVIEWS.heldUntil = Date.now() + QUIET;
  for (const [stop, slug] of PREVIEWS.reading) if (slug !== keep) stop.abort();
}
function comeNear(el, signal) {
  if (el.dataset.pv) return showPreview(el, signal);
  const a = bySlug(el.dataset.live);
  return Promise.resolve(a && CARD_PAGE.draw?.(el, a, signal));
}
// The sheet inside a card can skip layout offscreen. Watch the card itself so a fast scroll
// gives cached pictures a head start without fetching any new ones.
const savedPictures = new WeakMap();
function cachedPicture(img) {
  const e = img.dataset.pv && PV.get(img.dataset.pv);
  return e?.url && e.v === img.dataset.v;
}
const pictureObserver = pvObserver && new IntersectionObserver((entries, observer) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected) continue;
    observer.unobserve(target);
    const img = qs('img[data-pv]', target);
    if (!img) continue;
    const saved = savedPictures.get(img);
    if (!cachedPicture(img)) pvObserver.observe(img);
    else if (saved) img.replaceWith(saved);
    else showPreview(img);
  }
}, { rootMargin: '1200px 0px' });
function wirePreviews(root) {
  for (const el of qsa(CARD_PAGE.draw ? 'img[data-pv]:not([src]), [data-live]' : 'img[data-pv]:not([src])', root)) {
    const card = cachedPicture(el) && el.closest('.card');
    if (!pvObserver) comeNear(el);
    else if (card) pictureObserver.observe(card);
    else pvObserver.observe(el);
  }
}

// ---------------------------------------------------------------------------------------------
// The drawing of a type: what a file is, never what its page looks like.
// ---------------------------------------------------------------------------------------------
const DRAWINGS = {
  html: ['code', 'Web page'], md: ['markdown', 'Document'], jsx: ['code', 'React page'], tsx: ['code', 'React page'],
  pdf: ['page', 'PDF'], image: ['image', 'Picture'], bpmn: ['flow', 'Process map'], zip: ['zip', 'Zipped site'], redirect: ['link', 'Short link'],
  apk: ['phone', 'Android app'], aab: ['phone', 'Android bundle'], ipa: ['phone', 'iPhone app'],
  dmg: ['monitor', 'Mac app'], pkg: ['monitor', 'Mac installer'], msix: ['monitor', 'Windows app'], deb: ['monitor', 'Linux app'],
};
function miniature(a) {
  const [icon, word] = DRAWINGS[a.type] || ['page', TYPES[a.type] || a.type];
  let more = a.app && a.app.version ? 'Version ' + a.app.version : '';
  if (a.type === 'redirect' && a.target) {
    try { more = new URL(a.target).host; } catch { more = a.target; }
  }
  return `<div class="draw">${ic(icon)}<b>${esc(word)}</b>${more ? `<span>${esc(more)}</span>` : ''}</div>`;
}
// The stored picture when there is one. A failed load falls back to the drawing (see pvFail).
function pvInner(a) {
  if (hasPicture(a)) return shotWrap(a, pvImg(a, 'shot', '', true));
  return miniature(a);
}
// The file page's header.
function stampsHtml(a, withPublic) {
  let s = '';
  if (a.disabled) s += `<span class="stamp s-disabled">${ic('off')}Turned off</span>`;
  if (a.visibility === 'private' || a.visibility === 'password') s += `<span class="stamp s-${a.visibility}">${ic(a.visibility === 'private' ? 'lock' : 'key')}${VIS[a.visibility]}</span>`;
  else if (withPublic) s += `<span class="stamp s-public">${ic('globe')}Public</span>`;
  if (typeof a.expiresAt === 'string' && a.expiresAt) s += expired(a) ? `<span class="tag-exp gone">Ended ${esc(fmtDate(a.expiresAt))}</span>` : `<span class="tag-exp"><span>File ends in ${timeLeft(a.expiresAt)}<br>${esc(fmtDate(a.expiresAt))}</span></span>`;
  return s;
}
function pvFail(img) {
  if (!stillDrawn(img)) return;
  const a = bySlug(img.dataset.pv || '');
  const wrap = img.closest('.shotwrap') || img;
  if (wrap.closest('.pvwrap')) { wrap.replaceWith(Object.assign(document.createElement('div'), { className: 'pv', innerHTML: a ? miniature(a) : '' })); return; }
  const host = document.createElement('div');
  host.style.cssText = 'display:contents';
  host.innerHTML = a ? miniature(a) : '';
  wrap.replaceWith(host);
}
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.dataset.pv) pvFail(img);
}, true);

// ---------------------------------------------------------------------------------------------
// Who can open a file, and the one mark for what needs attention.
// ---------------------------------------------------------------------------------------------
const closedNow = () => S.limits.mode === 'closed';
const shut = (a) => a.disabled || expired(a) || closedNow();
// While the copy is closed the banner says that nothing opens, and each card says how its own
// file is set.
function whoText(a) {
  if (a.disabled || expired(a)) return 'No one can open it';
  const set = a.visibility === 'private' ? 'Private' : a.visibility === 'password' ? 'With password' : 'Public';
  return closedNow() ? set + ', closed' : set;
}
// On a narrow card "No one" says it, and so does the closed lock's icon beside "Private".
const whoShort = (a) => esc(whoText(a)).replace(/^(No one|Private|With password|Public)((?: |,).*)$/, '$1<span class="rest">$2</span>');
const whoIcon = (a) => (shut(a) ? 'off' : a.visibility === 'private' ? 'lock' : a.visibility === 'password' ? 'key' : 'globe');
function markOf(a) {
  if (expired(a)) return { tone: 'bad', icon: 'hourglass', text: 'Ended', title: 'Ended ' + fmtDate(a.expiresAt) };
  if (a.disabled) return { tone: 'bad', icon: 'off', text: 'Turned off', title: 'Turned off. Its link does not open.' };
  if (a.shows === false) return { tone: 'bad', icon: 'off', text: 'Cannot be shown', title: a.problem };
  if (linkEnding(a)) return { tone: 'warn', icon: 'hourglass', text: 'Link ends ' + shortDay(ts(a.linkEndsAt)), title: 'A link you sent ends ' + fmtDate(a.linkEndsAt) };
  if (expiring(a)) return { tone: 'warn', icon: 'hourglass', text: 'File ends in ' + timeLeft(a.expiresAt), title: 'File ends ' + fmtDate(a.expiresAt) };
  if (a.visibility === 'password') return { tone: '', icon: 'key', text: 'Password', title: 'It asks for a password.' };
  return null;
}
const markHtml = (m) => (m ? `<span class="flag ${m.tone}" title="${esc(m.title)}">${ic(m.icon)}${esc(m.text)}</span>` : '');

// ---------------------------------------------------------------------------------------------
// Projects: a path of segments, "Acme/Website/Q4". The registry (GET /api/projects) lets a folder
// exist while empty; counts are worked out here from the list, so an edit shows at once.
// ---------------------------------------------------------------------------------------------
// The server's rule (lib/projects.js): trim each segment, collapse runs of whitespace, NFC.
const normPath = (p) => String(p || '').normalize('NFC').split('/').map((s) => s.replace(/\s+/g, ' ').trim()).filter(Boolean).join('/');
const parentOf = (p) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const leafOf = (p) => p.slice(p.lastIndexOf('/') + 1);
const under = (proj, path) => !!proj && (proj === path || proj.startsWith(path + '/'));
const depthOf = (p) => (p ? p.split('/').length : 0);
const pathLabel = (p) => p ? p.split('/').join(' / ') : 'No project';
const projHash = (p) => '#project/' + p.split('/').map(encodeURIComponent).join('/');
function pathError(p) {
  if (!p) return 'Give it a name.';
  const segs = p.split('/');
  if (segs.length > 4) return 'Projects nest four deep at most.';
  if (p.length > 200) return 'That path is over 200 characters.';
  for (const s of segs) {
    if (!SEGMENT_RE.test(s)) return '“' + s + '” needs to start with a letter or number and use only letters, numbers, spaces and - _ . , & + ( ) \' (64 at most).';
  }
  return '';
}
S.registry = new Set();
const projectChildren = new Map();
function deriveProjects() {
  const m = new Map();
  const ensure = (p) => {
    const segs = p.split('/');
    for (let i = 1; i <= segs.length; i++) {
      const q = segs.slice(0, i).join('/');
      if (!m.has(q)) m.set(q, { path: q, count: 0, descendants: 0, updatedAt: null });
    }
  };
  for (const p of S.registry) ensure(p);
  for (const p of S.localFolders) ensure(p);
  for (const a of S.items) {
    if (!a.project) continue;
    ensure(a.project);
    m.get(a.project).count++;
    const segs = a.project.split('/');
    for (let i = 1; i <= segs.length; i++) {
      const e = m.get(segs.slice(0, i).join('/'));
      e.descendants++;
      // A project is as new as the newest content in it, the time its cards show.
      const at = a.contentUpdatedAt || a.updatedAt;
      if (!e.updatedAt || ts(at) > ts(e.updatedAt)) e.updatedAt = at;
    }
  }
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
  S.projects = new Map([...m.entries()].sort(([a], [b]) => {
    const left = a.split('/'), right = b.split('/');
    for (let i = 0; i < Math.min(left.length, right.length); i++) {
      if (left[i] !== right[i]) return collator.compare(left[i], right[i]) || (left[i] < right[i] ? -1 : 1);
    }
    return left.length - right.length;
  }));
  projectChildren.clear();
  for (const path of S.projects.keys()) {
    const parent = parentOf(path);
    if (!projectChildren.has(parent)) projectChildren.set(parent, []);
    projectChildren.get(parent).push(path);
  }
}
const childrenOf = (p) => projectChildren.get(p) || [];
const allPaths = () => [...S.projects.keys()];

// Shared projects (docs/api.md): whoever opened one private or password file there can open the
// others. Every way to put such a file into one says this first.
const isShared = (p) => S.shared.has(p);
const takeRegistry = (rows) => {
  S.registry = new Set(rows.map((p) => p.path).filter(Boolean));
  S.shared = new Set(rows.filter((p) => p.access === 'shared').map((p) => p.path));
};
const sharedSays = (p) => pathLabel(p) + ' is a shared project: anyone who can open one of its private or password files can then open them all.';
const locks = (visibility) => visibility === 'private' || visibility === 'password';
// The sentence, when moving these files to `to` would widen who can open one of them, else ''.
const widens = (files, to) => (isShared(to) && files.some((a) => locks(a.visibility) && (a.project || '') !== to) ? sharedSays(to) : '');
const folderIcon = (p) => (isShared(p) ? 'folder-shared' : 'folder');
const projectName = (p) => pathLabel(p) + (isShared(p) ? ' (shared)' : '');

// The last full list the dashboard took in, as sent, with its tag. A 304 says that list is still the
// server's, so its text is read again into new rows, as if it had been sent once more.
let lastList = null;
let listGeneration = 0;
// `quiet` leaves a failed read to the caller, which has its own words for it.
async function loadData(quiet) {
  // Signing in again starts a new load in the same page.
  const user = S.user;
  const sent = S.loaded && lastList?.user === user ? lastList : null;
  const [list, projs, trash] = await Promise.all([
    api('GET', '/api/artifacts', undefined, { keep: true, headers: sent ? { 'If-None-Match': sent.tag } : {} }),
    S.projectsApi === false ? Promise.resolve(null) : api('GET', '/api/projects'),
    api('GET', '/api/trash'),
  ]);
  if (user !== S.user && list.status !== 401) return false;
  if (list.status === 304 && sent) Object.assign(list, { ok: true, data: JSON.parse(sent.text) });
  else if (list.status === 200) lastList = list.tag && Array.isArray(list.data) ? { user, tag: list.tag, text: list.text } : null;
  if (!list.ok) {
    if (list.status === 401) return sessionLost();
    const why = list.status === 0 ? NO_CONNECTION : 'The server answered with an error. Nothing was changed.';
    if (!S.loaded) S.loadError = why;
    else if (quiet !== true) toast('Could not refresh your files. ' + why, { error: true });
    return false;
  }
  // Only the sidebar asks: without an answer, Trash stays in view rather than hiding files.
  S.trashCount = trash.ok && Array.isArray(trash.data) ? trash.data.length : 1;
  if (projs) {
    if (projs.ok && Array.isArray(projs.data)) { S.projectsApi = true; takeRegistry(projs.data); }
    else if (projs.status === 404) { S.projectsApi = false; takeRegistry([]); }
  }
  takeFiles(list.data);
  if (!S.loaded && projs?.ok) {
    for (const [key, tab] of S.tabs) {
      if (tab.path && !S.projects.has(tab.path) && key !== locKey(S.route)) S.tabs.delete(key);
    }
  }
  S.loaded = true;
  S.loadError = '';
  FRESH.at = Date.now();
  offline('');
  FRESH.waiting.clear();
  return true;
}
// A list from the server replaces what the page holds. Order stays; new files land first.
function takeFiles(rows) {
  listGeneration++;
  S.items = (Array.isArray(rows) ? rows : []).filter((a) => a && a.slug && !S.pendingDeletes.has(a.slug));
  deriveProjects();
  if (!S.loaded) resort();
  else for (const a of S.items) if (!S.rank.has(a.slug)) S.rank.set(a.slug, -(++S.rankSeq));
  for (const slug of [...S.sel]) if (!bySlug(slug)) S.sel.delete(slug);
}
// Where the person was, before files leave: the answer puts focus on the neighbour, if it was lost.
function keepPlace(slugs) {
  const shown = S.shown || [];
  const found = slugs.map((s) => shown.indexOf(s)).filter((i) => i >= 0);
  const at = found.length ? Math.min(...found) : -1;
  return () => {
    if (at < 0 || !isDesk(S.route)) return;
    requestAnimationFrame(() => {
      const held = document.activeElement;
      // Focus on the bulk bar goes with the bar.
      if (held && held !== document.body && held.getClientRects().length && !held.closest('#bulk')) return;
      const next = reach(S.shown?.[Math.min(at, S.shown.length - 1)]);
      (next ? qs('.ttl, .t a', next) : $('vLibrary').hidden ? $('main') : $('search')).focus();
    });
  };
}
// A file that came back takes the focus, unless the person is writing or answering something by now.
function focusCameBack(list) {
  requestAnimationFrame(() => {
    if (!isDesk(S.route) || qs('dialog[open]') || document.activeElement?.matches('input:not([type=checkbox]), textarea, select')) return;
    titleLink(reach(list[0]?.slug))?.focus();
  });
}
function loadErrorHtml() {
  return `<div class="empty-desk"><h2>Could not load your files</h2><p>${esc(S.loadError)}</p><button class="btn" type="button" data-reload>Try again</button></div>`;
}
async function refresh() { if (await loadData() || !S.loaded) renderAll(); }
document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-reload]');
  if (!b) return;
  const done = busy(b, 'Trying…');
  await refresh();
  done();
});

// Order is decided when the list loads or the sort changes, never by an edit: changing a tag
// does not send the card to the top under the pointer. New files land first.
const SORTS = {
  updated: (a, b) => contentAt(b) - contentAt(a),
  created: (a, b) => ts(b.createdAt) - ts(a.createdAt),
  // Read the browser locale once per sort, in case it changed while the library was open.
  get title() {
    const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true });
    return (a, b) => collator.compare(titleOf(a), titleOf(b));
  },
  type: (a, b) => a.type.localeCompare(b.type) || contentAt(b) - contentAt(a),
};
function resort() {
  const list = S.items.slice().sort(SORTS[S.sort] || SORTS.updated);
  S.rank = new Map(list.map((a, i) => [a.slug, i]));
}
const byRank = (a, b) => (S.rank.get(a.slug) ?? -1e9) - (S.rank.get(b.slug) ?? -1e9);

// ---------------------------------------------------------------------------------------------
// Trash: restore without asking, since nothing is lost by it. Delete asks once, by name.
// ---------------------------------------------------------------------------------------------
let trashRequest = 0, trashRows = [], trashDrawn = '', trashTick = 0;
const trashBusy = new Set();
const trashKey = (a) => a.slug + ' ' + a.trashedAt;
// Whole minutes in which a restore still brings the sent links back. 0 once the time is over.
const undoMinutes = (a) => Math.max(0, Math.ceil((Date.parse(a.undoUntil) - Date.now()) / 60000)) || 0;
// Said before the press: what a restore brings back.
function trashSays(a) {
  const left = undoMinutes(a);
  if (left && (a.visibility === 'private' || a.pinsHeld)) return 'Undo brings back the links you sent too. ' + plural(left, 'minute') + ' left.';
  return a.visibility === 'private' ? 'Private links you sent before stay dead after a restore. You can copy a new one.' : '';
}
function trashRowHtml(a, groups) {
  const says = trashSays(a);
  const which = whichOf(a, groups);
  const back = undoMinutes(a) ? 'Undo' : 'Restore';
  return `<li class="trash-row" data-at="${esc(trashKey(a))}"><div class="tr-what"><b dir="auto">${esc(titleOf(a))}</b>${which ? `<p class="which" dir="auto">${esc(which)}</p>` : ''}<p class="hint"><code>${esc(fileName(a))}</code><span>Will be deleted for good on ${esc(fmtDate(a.purgeAt, true))}</span></p>${says ? `<p class="hint tr-says">${esc(says)}</p>` : ''}</div>
    <div class="tr-acts"><button class="btn" type="button" data-download aria-label="Download ${esc(nameOf(a))}">${ic('download')}<span>Download</span></button><button class="btn" type="button" data-restore aria-label="${back} ${esc(nameOf(a))}">${ic('rotate')}<span>${back}</span></button><button class="btn btn-danger" type="button" data-purge aria-label="Delete ${esc(nameOf(a))} for good">${ic('trash')}<span>Delete for good</span></button></div></li>`;
}
async function purgeTrashed(a) {
  const r = await api('DELETE', '/api/trash/' + encodeURIComponent(a.slug) + '?trashedAt=' + encodeURIComponent(a.trashedAt));
  if (r.ok) { forget(a.slug); toast('Deleted ' + nameOf(a) + ' for good.'); }
  else toast('Could not delete ' + nameOf(a) + '. ' + whyNot(r), { error: true });
}
async function loadTrash() {
  const request = ++trashRequest;
  const box = $('trashList');
  $('emptyTrash').hidden = !qs('.trash-row', box);
  if (!qs('.trash-row', box)) box.innerHTML = '<p class="sr" role="status">Reading Trash…</p><div aria-hidden="true"><span class="skel-line"></span><span class="skel-line"></span><span class="skel-line"></span></div>';
  const r = await api('GET', '/api/trash');
  if (request !== trashRequest || S.route.name !== 'trash') return;
  if (!r.ok || !Array.isArray(r.data)) {
    const why = errText(r);
    if (qs('.trash-row', box)) return toast('Could not read Trash. ' + why, { error: true });
    box.innerHTML = `<div class="empty-desk"><h2>Could not read Trash</h2><p>${esc(why)}</p><button class="btn" type="button" data-retrash>Try again</button></div>`;
    return;
  }
  S.trashCount = r.data.length;
  syncViews();
  $('emptyTrash').hidden = !r.data.length;
  // Drawn again each minute while an Undo counts down, and once more when its time is over.
  clearTimeout(trashTick);
  if (r.data.some(undoMinutes)) trashTick = setTimeout(() => { if (S.route.name === 'trash' && !trashBusy.size) loadTrash(); }, 20000);
  // The list is read aloud when it changes, so it is left alone when it did not.
  const drawn = r.data.map((a) => trashKey(a) + ' ' + undoMinutes(a)).join('\n');
  if (r.data.length && qs('.trash-row', box) && drawn === trashDrawn) return;
  trashDrawn = drawn;
  trashRows = r.data;
  const focused = document.activeElement?.closest('.trash-row')?.dataset.at;
  const which = ['data-download', 'data-restore', 'data-purge'].find((n) => document.activeElement?.hasAttribute(n));
  const groups = r.data.length && byTitle([...r.data, ...S.items]);
  box.innerHTML = r.data.length ? `<ul class="trash-list">${r.data.map((a) => trashRowHtml(a, groups)).join('')}</ul>`
    : `<div class="empty-desk"><h2>Trash is empty</h2><p>A file you move here stays for 30 days, so you can have it back.</p><a class="btn" href="#library">${ic('back')}Back to the library</a></div>`;
  if (focused && which) qs(`.trash-row[data-at="${CSS.escape(focused)}"] [${which}]`, box)?.focus();
}
// Every file in Trash, one after another, through the route that takes one.
$('emptyTrash').addEventListener('click', async (e) => {
  const button = e.currentTarget;
  if (button.getAttribute('aria-disabled')) return;
  const files = trashRows.filter((a) => !trashBusy.has(a.slug));
  if (!files.length || !await confirmDlg('Delete ' + plural(files.length, 'file') + ' for good?', 'This empties Trash. You cannot undo it.', 'Empty Trash', true)) return;
  const done = busy(button, 'Deleting…');
  let failed = 0, why = null;
  for (const a of files) {
    trashBusy.add(a.slug);
    const r = await api('DELETE', '/api/trash/' + encodeURIComponent(a.slug) + '?trashedAt=' + encodeURIComponent(a.trashedAt));
    trashBusy.delete(a.slug);
    if (r.ok) forget(a.slug);
    else { failed++; why = r; }
    // Without an answer the rest would not arrive either.
    if (r.status === 0 || r.status === 401) break;
  }
  done();
  await loadTrash();
  if (S.limits.limited) loadUsage();
  if (failed) toast(why.status === 0 ? NO_CONNECTION : 'Could not delete every file. ' + whyNot(why), { error: true });
  else toast('Deleted ' + plural(files.length, 'file') + ' for good.');
  if (S.route.name === 'trash') (qs('#trashList a, #trashList button') || qs('#vTrash h1'))?.focus();
});
$('trashList').addEventListener('click', async (e) => {
  if (e.target.closest('[data-retrash]')) return loadTrash();
  const button = e.target.closest('button');
  const row = button && button.closest('.trash-row');
  const a = row && trashRows.find((x) => trashKey(x) === row.dataset.at);
  if (!a || trashBusy.has(a.slug)) return;
  if (button.hasAttribute('data-download')) {
    const done = busy(button, 'Downloading…');
    const problem = await ownerDownload('trash', a.type === 'zip' ? a.slug + '.zip' : a.type === 'redirect' ? a.slug + '.txt' : fileName(a), a.slug);
    done();
    return toast(problem ? 'Could not download ' + nameOf(a) + ': ' + problem : 'Download started.', { error: Boolean(problem) });
  }
  const at = qsa('.trash-row', $('trashList')).indexOf(row);
  const purge = button.hasAttribute('data-purge');
  if (purge && !(await confirmDlg('Delete ' + nameOf(a) + ' for good?', 'You cannot undo this.', 'Delete for good', true))) return;
  if (trashBusy.has(a.slug)) return;
  trashBusy.add(a.slug);
  const mine = () => qs(`.trash-row[data-at="${CSS.escape(trashKey(a))}"]`, $('trashList'));
  for (const b of qsa('button', mine() || row)) b.setAttribute('aria-disabled', 'true');
  if (purge) {
    await purgeTrashed(a);
    await loadTrash();
  } else {
    await restoreFiles([a], undoMinutes(a) > 0);
  }
  trashBusy.delete(a.slug);
  for (const b of qsa('button', mine() || document.createElement('div'))) b.removeAttribute('aria-disabled');
  // Focus moves to the neighbour of what left, and stays put when nothing did.
  if (S.route.name !== 'trash') return;
  if (document.activeElement !== document.body && $('vTrash').contains(document.activeElement)) return;
  const rows = qsa('.trash-row', $('trashList'));
  (rows.length ? qs(purge ? '[data-purge]' : '[data-restore]', rows[Math.min(at, rows.length - 1)]) : qs('#trashList a, #trashList button'))?.focus();
});

// ---------------------------------------------------------------------------------------------
// What the desk shows: the place, the filters and the search
// ---------------------------------------------------------------------------------------------
const filtering = () => !!(S.q.trim() || S.chips.length);
// Every file that could show here once a filter is on: a project includes its whole subtree.
function inScope(a) {
  const r = S.route;
  if (r.name === 'project') return under(a.project, r.path);
  if (views.has(r.name)) return views.get(r.name).has(a) && (r.name !== 'expiring' || !SOON.week || endsThisWeek(a));
  return true;
}
// With no filter a project shows only its own files; its sub-projects show as folders.
const direct = (a) => S.route.name !== 'project' || a.project === S.route.path;
function stateWords(a) {
  const w = [VIS[a.visibility] ? a.visibility : 'public'];
  if (a.disabled) w.push('disabled', 'turned off');
  if (expired(a)) w.push('expired', 'ended');
  return w;
}
function matches(a, found) {
  const query = foldText(S.q);
  if (query && !found.has(a)) {
    // Past the name, tags and project: the type, the address of a short link, the state.
    const hay = foldText([a.slug, a.title, fileName(a), a.type, TYPES[a.type], typeof a.target === 'string' ? a.target : '', a.project, ...(a.tags || []), ...stateWords(a), a.description, a.app && a.app.name].filter(Boolean).join(' '));
    if (!query.split(' ').every((t) => hay.includes(t))) return false;
  }
  const g = {};
  for (const c of S.chips) (g[c.k] = g[c.k] || []).push(c.v);
  if (g.type && !g.type.includes(a.type)) return false;
  // Exact, the way the server's own filters are: ?tag= is an exact tag, ?project= an exact path
  // (and its subtree with descendants=1), so "docs" never matches "docs-site".
  if (g.tag && !(a.tags || []).some((t) => g.tag.includes(t))) return false;
  if (g.proj && !g.proj.some((p) => p === '' ? !a.project : under(a.project, p))) return false;
  if (g.vis && !g.vis.some((v) => v === 'disabled' ? a.disabled : v === 'expired' ? expired(a) : v === 'expiring' ? expiring(a) : !a.disabled && !expired(a) && (a.visibility || 'public') === v)) return false;
  return true;
}
const CHIP_LABEL = { type: 'Type', vis: 'Access', tag: 'Tag', proj: 'Project' };
const VIS_FILTERS = { public: 'Public', private: 'Private', password: 'With password', expiring: 'Ends within 30 days', expired: 'Ended', disabled: 'Turned off' };
const chipValue = (c) => c.k === 'type' ? TYPES[c.v] || c.v : c.k === 'vis' ? VIS_FILTERS[c.v] : c.k === 'proj' ? pathLabel(c.v) : c.v;

// What each filter offers here. '' is "no project", so "any" has a value of its own.
function filterChoices(scope) {
  return {
    type: [...new Set(scope.map((a) => a.type))].sort().map((t) => [t, TYPES[t] || t]),
    vis: Object.entries(VIS_FILTERS),
    tag: [...new Set(scope.flatMap((a) => a.tags || []))].sort().map((t) => [t, t]),
    proj: S.route.name === 'library' && S.projects.size ? [...allPaths().map((p) => [p, pathLabel(p)]), ['', 'No project']] : [],
  };
}
function fillFilters(scope) {
  const choices = filterChoices(scope);
  const fill = (id, label, list) => { $(id).innerHTML = `<option value="-">${label}</option>` + list.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join(''); };
  fill('fType', 'Type', choices.type);
  fill('fVis', 'Access', choices.vis);
  fill('fTag', 'Tag', choices.tag);
  fill('fProj', 'Project', choices.proj);
  $('fTag').parentElement.hidden = !choices.tag.length;
  $('fProjWrap').hidden = !choices.proj.length;
}
function addChip(c) {
  if (!S.chips.some((x) => x.k === c.k && x.v === c.v)) S.chips.push(c);
  refilter();
}
qsa('#filters select').forEach((s) => s.addEventListener('change', () => {
  if (s.value === '-') return;
  const c = { k: s.dataset.k, v: s.value };
  s.value = '-';
  addChip(c);
  s.focus();
}));
function renderChips() {
  const query = S.q.trim();
  $('chips').innerHTML = S.chips.map((c, i) => `<span class="chip"><span>${esc(CHIP_LABEL[c.k])}: ${esc(chipValue(c))}</span><button type="button" data-rmchip="${i}" aria-label="Remove filter ${esc(CHIP_LABEL[c.k])} ${esc(chipValue(c))}">${ic('x')}</button></span>`).join('')
    + (S.chips.length + Number(!!query) > 1 ? `<button class="btn btn-ghost sm" type="button" data-rmchip="all">Clear all</button>` : '');
  const n = S.chips.length;
  $('filterCount').textContent = n || '';
  $('filterBtn').setAttribute('aria-label', 'Sort and filter' + (n ? ', ' + plural(n, 'filter') + ' on' : ''));
  $('filters').classList.toggle('quiet', !n && !query);
}
function clearFilters() { S.chips = []; S.q = ''; $('search').value = ''; refilter(); }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-rmchip]');
  if (b) {
    if (b.dataset.rmchip === 'all') clearFilters();
    else { S.chips.splice(+b.dataset.rmchip, 1); refilter(); }
    if (!b.closest('dialog')) ($('fType').getClientRects().length ? $('fType') : $('search')).focus();
    return;
  }
  // A tag on a card or a row filters by it.
  const t = e.target.closest('[data-tagf]');
  if (t) { addChip({ k: 'tag', v: t.dataset.tagf }); announce('Showing files tagged ' + t.dataset.tagf); }
});

// On a phone everything that orders and narrows the list is behind one button.
$('filterBtn').addEventListener('click', () => {
  const choices = filterChoices(S.items.filter(inScope));
  const box = document.createElement('div');
  const current = (k) => { const c = S.chips.find((x) => x.k === k); return c ? c.v : '-'; };
  const field = (label, attr, list, value) => `<label class="field"><span>${label}</span><select ${attr}>${list.map(([v, l]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select></label>`;
  const ordered = S.route.name !== 'room';
  box.innerHTML = (ordered ? field('Show as', 'data-sheet="view"', [['grid', 'Cards'], ['list', 'List']], S.view)
    + field('Sort by', 'data-sheet="sort"', qsa('#sort option').map((o) => [o.value, o.textContent]), S.sort) : '')
    + Object.entries(choices).filter(([, list]) => list.length).map(([k, list]) => field(CHIP_LABEL[k], `data-k="${k}"`, [['-', 'Any'], ...list], current(k))).join('')
    + '<button class="btn btn-ghost" type="button" data-clear>Clear filters</button>';
  const shown = () => { $('dAskOk').textContent = 'Show ' + plural(S.shown?.length || 0, 'file'); qs('[data-clear]', box).hidden = !S.chips.length; };
  box.addEventListener('change', (e) => {
    const s = e.target;
    if (s.dataset.sheet === 'view') setView(s.value, false);
    else if (s.dataset.sheet === 'sort') setSort(s.value);
    else { S.chips = S.chips.filter((c) => c.k !== s.dataset.k); if (s.value !== '-') S.chips.push({ k: s.dataset.k, v: s.value }); refilter(); }
    shown();
  });
  qs('[data-clear]', box).addEventListener('click', () => { S.chips = []; refilter(); qsa('select[data-k]', box).forEach((s) => { s.value = '-'; }); shown(); $('dAskOk').focus(); });
  ask({ title: 'Sort and filter', node: box, noCancel: true });
  shown();
});

const tabs = $('tabs');
function fitTabs() {
  const current = qs('[aria-current]', tabs)?.closest('.tab');
  if (!current) return;
  const link = current.getBoundingClientRect(), strip = tabs.getBoundingClientRect();
  // Clear of the faded edge, where the strip has room for that.
  const room = Math.max(0, Math.min(parseFloat(getComputedStyle(tabs).scrollPaddingLeft) || 0, (strip.width - link.width) / 2));
  if (link.left < strip.left + room) tabs.scrollLeft += link.left - strip.left - room;
  else if (link.right > strip.right - room) tabs.scrollLeft += link.right - strip.right + room;
}
if ('ResizeObserver' in window) new ResizeObserver(fitTabs).observe(tabs);

const tabStorageKey = () => 'dk-tabs:' + S.user;
function saveTabs() {
  if (!S.loaded) return;
  const saved = [...S.tabs].slice(1).map(([key, tab]) => ({ path: tab.path, view: views.has(key.slice(1)) ? key.slice(1) : undefined, pinned: !!tab.pinned, temp: !!tab.temp }));
  store.set(tabStorageKey(), JSON.stringify(saved));
}
function canMoveTab(key, target) {
  return key !== target && key !== '#library' && target !== '#library' &&
    S.tabs.has(key) && S.tabs.has(target) && !!S.tabs.get(key).pinned === !!S.tabs.get(target).pinned;
}
function applyTabOrder(order, key) {
  S.tabs = new Map(order.map(k => [k, S.tabs.get(k)]));
  renderTabs();
  qsa('a', tabs).find(a => a.hash === key)?.focus();
}
function moveTab(key, target) {
  if (!canMoveTab(key, target)) return;
  const order = [...S.tabs.keys()];
  const index = order.indexOf(target);
  order.splice(order.indexOf(key), 1);
  order.splice(index, 0, key);
  applyTabOrder(order, key);
}
function togglePin(key) {
  const tab = S.tabs.get(key), order = [...S.tabs.keys()];
  tab.pinned = !tab.pinned;
  tab.temp = false;
  const rest = order.splice(1);
  order.push(...rest.sort((a,b) => Number(!!S.tabs.get(b).pinned) - Number(!!S.tabs.get(a).pinned)));
  applyTabOrder(order, key);
}
function tabActions(anchor, key) {
  const tab = S.tabs.get(key);
  if (!tab || key === '#library') return;
  const order = [...S.tabs.keys()];
  const index = order.indexOf(key);
  const items = [{ head: views.get(key.slice(1))?.label || pathLabel(tab.path) }, { label: tab.pinned ? 'Unpin tab' : 'Pin tab', icon: 'pin', act: () => togglePin(key) }];
  for (const offset of [-1, 1]) {
    const next = order[index + offset];
    if (canMoveTab(key, next)) {
      items.push({ label: offset < 0 ? 'Move left' : 'Move right', icon: offset < 0 ? 'back' : 'chev', act: () => moveTab(key, next) });
    }
  }
  openMenu(anchor, items, 'Tab menu');
}
$('tabMenu').onclick = () => tabActions($('tabMenu'), locKey(S.route));
tabs.addEventListener('contextmenu', e => {
  const link = e.target.closest('.tab')?.querySelector('a');
  if (!link || link.hash === '#library') return;
  e.preventDefault();
  tabActions(link, link.hash);
});
function renderTabs() {
  const r = S.route;
  $('tabMenu').hidden = r.name === 'library';
  saveTabs();
  const parent = r.name === 'project' && parentOf(r.path);
  $('libCrumbs').innerHTML = parent ? crumbsHtml(parent) : '';
  const focus = tabs.contains(document.activeElement) && document.activeElement;
  const focusedKey = focus && focus.closest('.tab')?.querySelector('a').hash;
  let html = '';
  for (const [href, { path, pinned }] of S.tabs) {
    const library = href === '#library';
    const view = views.get(href.slice(1));
    const name = library ? 'All files' : view?.label || pathLabel(path);
    const count = !S.loaded ? undefined : library ? S.items.length : view ? S.items.filter((a) => view.has(a) && (href !== '#expiring' || !SOON.week || endsThisWeek(a))).length : S.projects.get(path)?.descendants;
    const drop = href === '#unfiled' ? '' : S.projects.has(path) ? path : undefined;
    html += `<span class="tab"${drop !== undefined ? ` data-drop="${esc(drop)}"` : ''}>
        <a href="${esc(href)}" title="${esc(name)}"${href === locKey(r) ? ' aria-current="page"' : ''}><span class="nm">${esc(name)}</span>${count === undefined ? '' : `<b>${count}</b>`}</a>
        ${library ? '' : `<button type="button" class="btn btn-ghost sm ib" aria-label="${pinned ? 'Menu for pinned' : 'Close'} ${esc(name)} tab" title="${pinned ? 'Tab menu' : 'Close tab'}">${ic(pinned ? 'pin' : 'x')}</button>`}
      </span>`;
  }
  tabs.innerHTML = html;
  if (focusedKey) {
    const link = qsa('a', tabs).find(a => a.hash === focusedKey);
    const target = link && focus.matches('button') ? link.nextElementSibling : link;
    (target || qs('[aria-current]', tabs))?.focus({ preventScroll: true });
  }
  fitTabs();
}

tabs.addEventListener('click', (e) => {
  const close = e.target.closest('button');
  if (!close) return;
  const href = close.previousElementSibling.hash;
  if (S.tabs.get(href)?.pinned) {
    tabActions(close, href);
    return;
  }
  S.tabs.delete(href);
  if (href !== locKey(S.route)) return renderTabs();
  const tab = close.closest('.tab');
  const next = tab.nextElementSibling || tab.previousElementSibling;
  history.replaceState(null, '', qs('a', next).hash);
  route(false);
});

function moveTabs(from, to) {
  const moved = p => under(p, from) ? to + p.slice(from.length) : p;
  for (const [old, path] of projectHistory) projectHistory.set(old, moved(path));
  const updated = new Map();
  for (const [href, tab] of S.tabs) {
    tab.path = moved(tab.path);
    const key = tab.path ? projHash(tab.path) : href;
    if (!updated.has(key) || href === locKey(S.route)) updated.set(key, tab);
  }
  S.tabs = updated;
  const filters = S.route.name === 'library' ? S.chips : S.tabs.get('#library').chips || [];
  for (const chip of filters) if (chip.k === 'proj') chip.v = moved(chip.v);
  if (S.route.name === 'project' && under(S.route.path, from)) {
    S.route.path = moved(S.route.path);
    projectHistory.set(S.route.path, S.route.path);
    S.lastDesk = S.hash = projHash(S.route.path);
    history.replaceState(history.state, '', S.hash);
    for (let p = S.route.path; p; p = parentOf(p)) S.expanded.add(p);
  }
}

// Tags, clickable to filter. Out of the tab order on cards (the Tag filter does the same from the
// keyboard), in it on list rows.
function tagsHtml(a, focusable, most) {
  const t = a.tags || [];
  if (!t.length) return '';
  const shown = most ? t.slice(0, most) : t;
  return `<span class="ctags">${shown.map((x) => `<button class="ctag" type="button" data-tagf="${esc(x)}"${focusable ? '' : ' tabindex="-1"'} title="Show files tagged ${esc(x)}"><span class="sr">Filter by tag </span>#${esc(x)}</button>`).join('')}${t.length > shown.length ? `<span class="more" title="${esc(t.slice(shown.length).map((x) => '#' + x).join(' '))}">+${t.length - shown.length}</span>` : ''}</span>`;
}
const timeHtml = (v) => `<time datetime="${esc(v || '')}" title="${esc(fmtFull(v))}">${esc(ago(v))}</time>`;
function appLineOf(a) {
  if (Object.hasOwn(DESKTOP_TYPES, a.type)) return TYPES[a.type] + ' ·\u00a0' + a.type.toUpperCase();
  return a.app ? [a.app.name, a.app.version ? 'v' + a.app.version + (a.app.build && a.app.build !== a.app.version ? ' (' + a.app.build + ')' : '') : '', a.app.id].filter(Boolean).join(' ·\u00a0') : '';
}
// The small line under a title: the file name, where a short link goes, which build.
function subLine(a) {
  if (a.type === 'redirect' && typeof a.target === 'string' && a.target) return '→ ' + a.target;
  if (APP_TYPES.has(a.type) && a.app && a.app.version) return 'v' + a.app.version + (a.app.build && a.app.build !== a.app.version ? ' (' + a.app.build + ')' : '') + ' ·\u00a0' + fileName(a);
  return fileName(a);
}
const noteCount = (a) => a.feedbackCount || 0;
// Unread ones are said in words, and a yes on its own says so.
function notesLink(a) {
  const all = noteCount(a), unread = unreadOf(a);
  if (!all) return '';
  if (a.yes) return yesLink(a);
  // The newest unread answer asks for work, so that is what the card says.
  const no = unread > 0 && !!a.answers.no;
  const words = !unread ? plural(all, 'answer') : no ? 'Needs changes' : plural(unread, 'new answer');
  // Who answered, as they typed it. The Answers view shows it, and a screen reader hears it anywhere.
  const by = unread === 1 && a.answers.by ? '\u2068' + a.answers.by + '\u2069' : '';
  const who = by && S.route.name === 'answers' ? `<span class="by">${esc(by)}:</span>` : '';
  return `<a tabindex="-1" class="notes${unread ? ' unread' : ''}" href="#a/${encodeURIComponent(a.slug)}" data-notes="${esc(a.slug)}" aria-label="${esc((no ? 'New answer: needs changes' : words) + (by ? ', from ' + by : '') + ' on ' + nameOf(a))}">${ic('note')}${unread ? '' : all}${who}<span class="word">${unread ? words : all === 1 ? 'answer' : 'answers'}</span></a>`;
}
// A yes that stands is said as a yes, however many answers there are. One about an earlier
// version says which.
function yesLink(a) {
  const older = ts(a.yes.savedAt) < ts(a.contentUpdatedAt || a.updatedAt);
  const at = new Date(a.yes.savedAt);
  const words = !older ? 'Said yes' : 'Yes to ' + (dayOf(at) === dayOf(new Date()) ? clockFmt.format(at) : fmtDate(a.yes.savedAt));
  const by = a.yes.by ? '\u2068' + a.yes.by + '\u2069' : '';
  const who = by && S.route.name === 'answers' ? `<span class="by">${esc(by)}:</span>` : '';
  const says = (by || 'Your client') + ' said yes to ' + (older ? versionFrom(a.yes.savedAt) + ' of ' : '') + nameOf(a);
  return `<a tabindex="-1" class="notes yes${older ? ' older' : ''}${unreadOf(a) ? ' unread' : ''}" href="#a/${encodeURIComponent(a.slug)}" data-notes="${esc(a.slug)}" aria-label="${esc(says)}">${ic('check')}${who}<span class="word">${esc(words)}${older ? '<span class="of"> version</span>' : ''}</span></a>`;
}
// The file page moves focus to its list of answers.
addEventListener('click', (e) => { const link = e.target.closest?.('[data-notes]'); if (link) S.showFeedback = link.dataset.notes; });
// New since the last visit, or arrived while this page was open, and not opened here yet.
function isNew(a) {
  if (recent.includes(a.slug)) return false;
  if (FRESH.arrived.has(a.slug)) return true;
  const info = typeof START === 'undefined' ? null : START.info;
  const since = ts(info?.previousVisitAt);
  return !!since && ts(a.createdAt) > since && ts(a.createdAt) <= ts(info.lastVisitAt);
}
const newHtml = (a) => (isNew(a) ? '<span class="new">New</span>' : '');

function accessHtml(a) {
  const date = a.expiresAt ? ` <span class="hint">${expired(a) ? 'ended ' + esc(fmtDate(a.expiresAt)) : 'file ends in ' + timeLeft(a.expiresAt) + ' ·\u00a0' + esc(fmtDate(a.expiresAt))}</span>` : '';
  return `<span class="acc ${accessClass(a)}">${ic(whoIcon(a))}${esc(whoText(a))}</span>${date}`;
}
function renameTitle(a) {
  const row = fileElements.get(a.slug);
  const link = row && qs('.ttl, .t a', row);
  if (!link || link.hidden) return;
  const form = document.createElement('form');
  form.className = 'inline-title';
  form.innerHTML = `<input type="text" maxlength="200" aria-label="Title" required><button class="btn ib sm" aria-label="Save title">${ic('check')}</button><button class="btn ib sm" aria-label="Cancel" type="button">${ic('x')}</button>`;
  const input = qs('input', form);
  input.value = titleOf(a);
  link.hidden = true;
  link.after(form);
  input.focus();
  input.select();
  function cancel() { form.remove(); link.hidden = false; link.focus(); }
  qs('[type=button]', form).onclick = cancel;
  form.onkeydown = e => { if (e.key === 'Escape') { e.stopPropagation(); cancel(); } };
  form.onsubmit = async e => {
    e.preventDefault();
    const title = input.value.trim();
    if (!title || title === titleOf(a)) return cancel();
    if (input.readOnly) return;
    input.readOnly = true;
    const r = await api('PATCH', changeUrl(a), { title });
    // What was typed stays in the box.
    if (!r.ok) {
      input.readOnly = false;
      input.focus();
      if (r.data.code !== 'changed_elsewhere') return toast('The title is not saved. ' + whyNot(r), { error: true });
      const list = await api('GET', '/api/artifacts');
      const fresh = list.ok && list.data.find((x) => x.slug === a.slug);
      if (fresh) Object.assign(a, fresh);
      return toast('This file was changed somewhere else. Press Enter to save your title over it.', { error: true });
    }
    a.title = title;
    a.updatedAt = r.data.updatedAt;
    if (isDesk(S.route)) {
      renderLibrary();
      reach(a.slug)?.querySelector('.ttl, .t a')?.focus();
    }
    toast('Renamed.');
  };
}
// The browser downloads it, from a one-time address. Turned off and expired files too: they are
// still the owner's.
async function downloadFile(a, button) {
  const done = busy(button, 'Downloading…');
  const name = a.type === 'zip' ? a.slug + '.zip' : a.type === 'redirect' ? a.slug + '.txt' : fileName(a);
  const problem = await ownerDownload('file', name, a.slug);
  done();
  if (problem) toast('Could not download ' + nameOf(a) + ': ' + problem, { error: true });
  else toast('Download started: ' + name);
}
function toggleSelect(slug) {
  const before = S.sel.size;
  S.sel.has(slug) ? S.sel.delete(slug) : S.sel.add(slug);
  lastPick = slug;
  markPicked(slug);
  selectionChanged(before);
}
// byKeys: opened from the keyboard, where a card's checkbox cannot be reached.
function fileMenu(anchor, a, byKeys) {
  if (!a) return;
  const [, nextWords, nextIcon] = nextVersion(a);
  openMenu(anchor, [
    { head: labelOf(a) },
    // No link is offered for a file nobody can open. Download stays.
    ...(shut(a) ? [] : [{ label: liveWords(a), sub: canAsk(a) ? liveSays(a) : '', icon: 'copy', act: () => copyLink(a) },
      ...(navigator.share ? [{ label: shareWords(a), icon: 'share', act: () => shareFile(a) }] : [])]),
    ...(shut(a) || !canAsk(a) ? [] : [{ label: REVIEW_WORDS, sub: reviewLine(a), icon: 'note', act: () => { anchor.focus(); askForAnswer(a); }, later: (say) => lookReviewEnds(a, say) }]),
    { label: nextWords, icon: nextIcon, act: () => { anchor.focus(); newVersion(a); } },
    ...(shut(a) ? [] : [{ label: 'Open in new tab', icon: 'open', act: () => openFile(a) }]),
    { label: 'Preview', icon: 'eye', act: () => { anchor.focus(); inspectFile(a.slug); } },
    { label: 'Details', icon: 'files', act: () => { location.hash = '#a/' + encodeURIComponent(a.slug); } },
    // With a mouse the checkbox does this. On touch and by keyboard it is out of reach.
    ...(TOUCH || byKeys ? [{ label: S.sel.has(a.slug) ? 'Deselect' : 'Select', icon: 'check', act: () => toggleSelect(a.slug) }] : []),
    { label: stars.has(a.slug) ? 'Unstar' : 'Star', icon: 'star', act: () => toggleStar(a) },
    { label: 'Download', icon: 'download', act: () => downloadFile(a) },
    { sep: true },
    { label: 'Rename title', icon: 'edit', act: () => renameTitle(a) },
    { label: 'Move to…', icon: 'move', act: async () => {
      // The dialog gives the focus back to what had it, and the menu item is gone by then.
      anchor.focus();
      const dest = await pickProject('Move ' + nameOf(a), a.project || '', { moving: [a] });
      if (dest !== null) moveFiles([a.slug], dest, { told: true });
    } },
    a.disabled ? { label: 'Turn on', icon: 'check', act: () => turnOn([a]) } : { label: 'Turn off', icon: 'off', act: () => { anchor.focus(); turnOff([a]); } },
    { sep: true },
    { label: 'Move to Trash', icon: 'trash', danger: true, act: () => { anchor.focus(); trashFiles([a]); } },
  ], 'File menu');
}
$('items').addEventListener('contextmenu', e => {
  if (e.target.closest('input')) return;
  const row = e.target.closest('[data-s]');
  if (!row) return;
  e.preventDefault();
  fileMenu(qs('[data-file-menu]', row), bySlug(row.dataset.s), byKeyboard());
});
const byKeyboard = () => !!document.activeElement?.matches(':focus-visible');
$('items').addEventListener('click', e => {
  const button = e.target.closest('[data-file-menu]');
  if (button) fileMenu(button, bySlug(button.dataset.fileMenu), byKeyboard());
});

// ---------------------------------------------------------------------------------------------
// One Tab stop for the whole list: the title of one file. Arrows move between files, Enter opens,
// the menu key (or Shift and F10) opens the menu, X selects. The rest is in the menu.
// ---------------------------------------------------------------------------------------------
let stopSlug = '';
const titleLink = (el) => el && qs('[data-stop]', el);
function syncStop(slug) {
  if (slug) stopSlug = slug;
  if (!(S.shown || []).includes(stopSlug)) stopSlug = S.shown?.[0] || '';
  let row = fileElements.get(stopSlug);
  // Further down than the list is drawn: the first file stands in, and Tab goes on to the stop (focusin).
  if (!row?.isConnected) row = fileElements.get(S.shown?.[0]);
  if (!row?.isConnected && listWindows()) row = qs('#items tr[data-s]:not([inert])');
  // The chosen file's title, then its menu button: Tab goes from one to the other and on past the list.
  const now = [titleLink(row), row && qs('[data-file-menu]', row)];
  for (const el of qsa('#items :is([data-stop], [data-file-menu])[tabindex="0"]')) if (!now.includes(el)) el.tabIndex = -1;
  for (const el of now) if (el) el.tabIndex = 0;
}
// A list that is one stop for Tab looks like one file, so whoever arrives by keyboard is told once how
// to go on. The list is described by the same words.
let tabbed = false, tabNow = false;
addEventListener('keydown', (e) => { if (e.key === 'Tab') { tabbed = tabNow = true; setTimeout(() => { tabNow = false; }); } }, true);
addEventListener('pointerdown', () => { tabbed = false; }, true);
// Safari brings what takes the focus into the window, and takes no notice of the padding that keeps it
// clear of the bars lying over the window (shell.css). So after a Tab the page is moved the rest of the way.
document.addEventListener('focusin', ({ target }) => {
  if (!tabbed || !$('main').contains(target)) return;
  requestAnimationFrame(() => {
    const bar = qs('.bnav');
    if (!bar.getClientRects().length || document.activeElement !== target) return;
    const at = target.getBoundingClientRect();
    const under = at.bottom - bar.getBoundingClientRect().top, over = qs('.topbar').getBoundingClientRect().bottom - at.top;
    if (under > 0) scrollBy(0, under + 8);
    else if (over > 0) scrollBy(0, -over - 8);
  });
});
function sayKeys(row) {
  if (!tabbed || store.get('dk-keys-said', '')) return;
  store.set('dk-keys-said', '1');
  const line = document.createElement('p');
  line.className = 'keys-say';
  line.setAttribute('aria-hidden', 'true');
  line.textContent = $('filesKeys').textContent;
  (qs('.sheet', row) || qs('td.t', row))?.append(line);
}
let here = null;
const markHere = (row) => {
  if (row === here) return;
  here?.classList.remove('here');
  row?.classList.add('here');
  here = row;
};
$('items').addEventListener('focusin', (e) => {
  const row = e.target.closest('[data-s]');
  // Tab reached the first file standing in for a stop the list has not drawn yet: on to the stop.
  // It may come from inside the list's box but not from a file: Select all, a sub-project.
  if (tabNow && row && row.dataset.s !== stopSlug && e.target.tabIndex === 0 && !e.relatedTarget?.closest?.('#items [data-s]') && !fileElements.get(stopSlug)?.isConnected && (S.shown || []).includes(stopSlug)) {
    const stop = reach(stopSlug);
    const to = stop && (e.target.matches('[data-stop]') ? titleLink(stop) : qs('[data-file-menu]', stop));
    if (to) return to.focus();
  }
  markHere(row);
  if (row && row.dataset.s !== stopSlug) syncStop(row.dataset.s);
  if (row && e.target.matches('[data-stop]')) sayKeys(row);
});
$('items').addEventListener('focusout', (e) => {
  if (!here?.contains(e.relatedTarget)) markHere(null);
  if (!$('items').contains(e.relatedTarget)) qs('#items .keys-say')?.remove();
});
// The file one row up or down: the nearest across, in the next line of cards.
function rowAway(shown, at, step) {
  const here = fileElements.get(shown[at]);
  let found = null;
  for (let i = at + step; i >= 0 && i < shown.length; i += step) {
    const el = fileElements.get(shown[i]);
    if (!el?.isConnected) break;
    if (el.offsetTop === here.offsetTop) continue;
    if (found && el.offsetTop !== found.offsetTop) break;
    if (!found || Math.abs(el.offsetLeft - here.offsetLeft) < Math.abs(found.offsetLeft - here.offsetLeft)) found = el;
  }
  return found?.dataset.s;
}
$('items').addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.target.matches('input:not([type=checkbox]), select, textarea')) return;
  const row = e.target.closest('[data-s]');
  if (!row) return;
  const a = bySlug(row.dataset.s);
  if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
    e.preventDefault();
    return fileMenu(titleLink(row), a, true);
  }
  if (e.key === 'x' || e.key === 'X') {
    e.preventDefault();
    return toggleSelect(a.slug);
  }
  // The line of cards below has to be in the page to find the one under this.
  if (e.key === 'ArrowDown' && !listWindows() && (S.shown || []).indexOf(row.dataset.s) + 64 >= S.cap) growWindow(S.cap + WINDOW);
  const shown = S.shown || [], at = shown.indexOf(row.dataset.s);
  const list = S.view === 'list';
  const to = e.key === 'ArrowRight' ? shown[at + 1] : e.key === 'ArrowLeft' ? shown[at - 1]
    : e.key === 'ArrowDown' ? (list ? shown[at + 1] : rowAway(shown, at, 1)) : e.key === 'ArrowUp' ? (list ? shown[at - 1] : rowAway(shown, at, -1))
      : e.key === 'Home' ? shown[0] : e.key === 'End' ? shown[shown.length - 1] : undefined;
  if (!/^(Arrow|Home$|End$)/.test(e.key)) return;
  e.preventDefault();
  if (to) titleLink(reach(to))?.focus();
});

function fileMenuButton(a) {
  return `<button type="button" tabindex="-1" class="btn btn-ghost sm ib file-more" data-file-menu="${esc(a.slug)}" aria-label="File menu for ${esc(labelOf(a))}" aria-haspopup="menu" aria-expanded="false">${ic('dots')}</button>`;
}
const pickHtml = (a) => `<label class="pick" title="Select"><input type="checkbox" tabindex="-1" data-pick="${esc(a.slug)}"${S.sel.has(a.slug) ? ' checked' : ''} aria-label="Select ${esc(labelOf(a))}"></label>`;
function actionsHtml(a, cls) {
  return `<button class="${cls}" type="button" tabindex="-1" data-copy="${esc(a.slug)}" aria-label="${liveWords(a)} to ${esc(labelOf(a))}" title="${liveWords(a)}"${shut(a) ? ' disabled' : ''}>${ic('copy')}</button><button class="${cls}" type="button" tabindex="-1" data-open="${esc(a.slug)}" aria-label="Open ${esc(labelOf(a))} in a new tab" title="Open in new tab"${shut(a) ? ' disabled' : ''}>${ic('open')}</button>`;
}
// The project's own name, on any list that mixes projects: eight clients can each have a "Monthly report".
const projectOf = (a) => (a.project && !(S.route.name === 'project' && a.project === S.route.path) ? leafOf(a.project) : '');
const star = (a) => (stars.has(a.slug) ? '<span class="star" aria-label="Starred">★</span> ' : '');
// Two files with one title look alike, and one tap can send a client the file of another client. There
// this says which is which: the shortest end of the project path that no other of them has, and the
// file name where the path is the same too. The whole library counts, not only what a search shows.
let twins = null;
const titleKey = (a) => titleOf(a).replace(/\s+/g, ' ').trim().toLocaleLowerCase();
function byTitle(list) {
  const groups = new Map();
  for (const f of list) { const key = titleKey(f); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(f); }
  return groups;
}
function whichOf(a, groups) {
  // Worked out once for each drawing.
  if (!groups && !twins) { twins = byTitle(S.items); queueMicrotask(() => { twins = null; }); }
  const group = (groups || twins).get(titleKey(a)) || [];
  const others = group.filter((f) => f.slug !== a.slug);
  if (!others.length) return '';
  const parts = (f) => (f.project ? f.project.split('/') : []);
  const mine = parts(a);
  const elsewhere = others.filter((f) => (f.project || '') !== (a.project || ''));
  let n = 1;
  while (n < mine.length && elsewhere.some((f) => parts(f).slice(-n).join('/') === mine.slice(-n).join('/'))) n++;
  const path = mine.length ? mine.slice(-n).join(' / ') : 'No project';
  if (elsewhere.length === others.length) return path;
  return (elsewhere.length ? path + ' ·\u00a0' : '') + fileName(a);
}
// The title as a button or a message names it.
const labelOf = (a) => { const which = whichOf(a); return titleOf(a) + (which ? ', ' + which : ''); };
// Its line under the title. A screen reader hears it with the title's link instead.
const whichHtml = (which) => (which ? `<p class="which" dir="auto" aria-hidden="true">${esc(which)}</p>` : '');
// Draw changed files and any that gained or lost a namesake using the same title index.
function syncRows(changed) {
  twins = null;
  let replaced = false;
  for (const a of S.items) {
    const el = fileElements.get(a.slug);
    if (el && (changed?.has(a) || el.dataset.which !== whichOf(a))) {
      if (replaceRow(a, el)) replaced = true;
    }
  }
  // A filter can move the Tab stop even when no row changed.
  if (!changed || replaced) syncStop();
}
// Picture, title, file name, then who can open it and when it changed. One mark at most.
function cardHtml(a) {
  const off = a.disabled || expired(a);
  const mark = markOf(a);
  const which = whichOf(a);
  const project = which ? '' : projectOf(a);
  const named = which.endsWith(fileName(a));
  const sr = (which ? ', ' + which : '') + ', ' + (TYPES[a.type] || a.type) + ', ' + (project ? 'in ' + project + ', ' : '') + whoText(a) + (mark ? ', ' + mark.text : '') + (a.type === 'redirect' && a.target ? ', goes to ' + a.target : '') + (isNew(a) ? ', new' : '');
  const live = !a.preview && !off && PAGE_TYPES.has(a.type) ? ` data-live="${esc(a.slug)}"` : '';
  return `<li class="card${S.sel.has(a.slug) ? ' sel' : ''}${off ? ' off' : ''}${S.landed.has(a.slug) ? ' landed' : ''}" data-s="${esc(a.slug)}" data-which="${esc(which)}" draggable="true"><div class="sheet">
      <div class="thumb"><div class="pv"${live} aria-hidden="true">${pvInner(a)}</div>
        <button class="peek" type="button" data-inspect="${esc(a.slug)}" tabindex="-1" aria-label="Preview ${esc(labelOf(a))}" aria-haspopup="dialog">${ic('eye')}</button>
        ${markHtml(mark)}${pickHtml(a)}<span class="quick">${actionsHtml(a, 'btn')}</span></div>
      <div class="name">${star(a)}<a class="ttl" data-stop tabindex="-1" dir="auto" href="#a/${encodeURIComponent(a.slug)}">${esc(titleOf(a))}<span class="sr">${esc(sr)}</span></a>${fileMenuButton(a)}</div>
      ${whichHtml(which)}<p class="fname">${project ? `<span class="cproj" dir="auto" title="${esc(pathLabel(a.project))}">${esc(project)}</span>` : ''}${named ? '' : `<span class="part${project ? ' sep' : ''}"><span class="fn" title="${esc(subLine(a))}">${esc(subLine(a))}</span></span>`}${project ? '' : tagsHtml(a, false, 1)}</p>
      <p class="can">${newHtml(a)}<span class="part">${ic(whoIcon(a))}<span class="w">${whoShort(a)}</span></span><span class="part sep">${timeHtml(shownAt(a))}</span>${notesLink(a)}</p>
    </div></li>`;
}
// A row says the same things in one line each. The phone line under the name stands in for the columns.
// "Make room" is ordered by when the content changed, so that is the time it shows.
// When the content last changed: a new password or a move does not make a file newer.
const shownAt = (a) => a.contentUpdatedAt || a.updatedAt;
function rowHtml(a) {
  const mark = markOf(a);
  const which = whichOf(a);
  const project = which ? '' : projectOf(a);
  const who = `${ic(whoIcon(a))}<span>${whoShort(a)}</span>`;
  const part = (html, after) => `<span class="part${after ? ' sep' : ''}">${html}</span>`;
  const extra = mark && mark.text !== 'Password' ? `<span class="soft ${mark.tone}" title="${esc(mark.title)}">${esc(mark.text)}</span>` : '';
  return `<tr class="${S.sel.has(a.slug) ? 'sel' : ''}${a.disabled || expired(a) ? ' off' : ''}" data-s="${esc(a.slug)}" data-which="${esc(which)}" draggable="true">
      <td class="c-pick">${pickHtml(a)}</td>
      <td class="t"><div class="l1">${star(a)}<a data-stop tabindex="-1" dir="auto" href="#a/${encodeURIComponent(a.slug)}" title="${esc(titleOf(a))}">${esc(titleOf(a))}${which ? `<span class="sr">, ${esc(which)}</span>` : ''}</a>${newHtml(a)}${notesLink(a)}</div>
        ${whichHtml(which)}<div class="rsub">${which.endsWith(fileName(a)) ? '' : `<span class="fn" title="${esc(subLine(a))}">${esc(subLine(a))}</span>`}${tagsHtml(a, false, 2)}</div>
        <div class="line">${project ? `<span class="cproj" dir="auto">${esc(project)}</span>` : ''}${part(who, project)}${extra}${part(timeHtml(shownAt(a)), true)}</div></td>
      <td class="c-who"><div class="who-cell">${who}</div>${extra}</td>
      <td class="c-proj" title="${esc(a.project ? pathLabel(a.project) : '')}">${esc(a.project ? pathLabel(a.project) : '')}</td>
      <td class="c-upd">${timeHtml(shownAt(a))}</td>
      <td class="act"><div>${S.route.name === 'room' ? binButton(a) : actionsHtml(a, 'btn')}${fileMenuButton(a)}</div></td>
    </tr>`;
}
const binButton = (a) => `<button class="btn sm bin" type="button" data-bin="${esc(a.slug)}" aria-label="Move ${esc(labelOf(a))} to Trash" title="Move to Trash">${ic('trash')}<span>Move to Trash</span></button>`;
const folderMeta = (p) => {
  const info = S.projects.get(p) || { descendants: 0 };
  const kids = childrenOf(p).length;
  return info.descendants ? [plural(info.descendants, 'file'), ago(info.updatedAt)].filter(Boolean).join(' ·\u00a0') : kids ? plural(kids, 'project') + ', no files' : 'Empty';
};
const projectButton = (p) => `<button class="btn btn-ghost sm ib" type="button" data-pmenu="${esc(p)}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for project ${esc(leafOf(p))}">${ic('dots')}</button>`;
function folderCardHtml(p) {
  return `<li class="fcard" data-drop="${esc(p)}" data-dragproj="${esc(p)}" draggable="true">${ic(folderIcon(p))}<div><a class="fc-name" href="${esc(projHash(p))}">${esc(leafOf(p))}<span class="sr">, project</span></a><p class="fc-meta">${isShared(p) ? 'Shared ·\u00a0' : ''}${esc(folderMeta(p))}</p></div>${projectButton(p)}</li>`;
}
function folderRowHtml(p) {
  return `<tr data-fold="${esc(p)}" data-drop="${esc(p)}"><td class="c-pick">${ic(folderIcon(p))}</td><td class="t"><div class="l1"><a class="fold" href="${esc(projHash(p))}">${esc(leafOf(p))}</a></div><div class="rsub">${isShared(p) ? 'Shared ·\u00a0' : ''}${esc(folderMeta(p))}</div></td><td class="c-who"></td><td class="c-proj"></td><td class="c-upd"></td><td class="act"><div>${projectButton(p)}</div></td></tr>`;
}

// ---------------------------------------------------------------------------------------------
// The desk
// ---------------------------------------------------------------------------------------------
// "Make room" is always a list, whatever the library is shown as.
const listShown = () => S.route.name === 'room' || S.view === 'list';
const deskKey = () => locKey(S.route) + '|' + (listShown() ? 'list' : 'grid');
// What nobody can open goes first, then what has not changed for longest.
const contentAt = (a) => ts(a.contentUpdatedAt || a.updatedAt);
const roomOrder = (a, b) => Number(!(a.disabled || expired(a))) - Number(!(b.disabled || expired(b))) || contentAt(a) - contentAt(b);
const fileElements = new Map();
let deskFiles = [];
// Only the first matches are cards in the page, and more come as the person scrolls near the end:
// every card costs the browser work on each change, and a big library is tens of thousands of them.
// S.cap counts the first stretch. A List tab also remembers stretches drawn after a jump.
const WINDOW = 240;
const moreObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) growWindow(S.cap + WINDOW * 2); }, { rootMargin: '1200px 0px' })
  : null;
let moreAt = null;
// The mark under the last card is there while matches are left to draw. Watching it again asks for
// a fresh answer, so a list still too short to reach the mark keeps growing.
function syncMore() {
  const more = qs('#items [data-more]');
  if (moreAt && moreAt !== more) moreObserver?.unobserve(moreAt);
  moreAt = more;
  if (!more) return;
  more.hidden = !!listWindows() || (S.shown || []).length <= S.cap;
  if (!moreObserver) { if (!more.hidden) growWindow(Infinity); return; }
  moreObserver.unobserve(more);
  if (!more.hidden) moreObserver.observe(more);
}
// Files that left while the pointer was on the list stay as "No longer here" until the next redraw
// (mergeRows). Those further down than the list was drawn show so when the list comes to them.
const heldGone = new Map();
const markGone = (el) => { el.classList.add('gone'); el.setAttribute('inert', ''); el.title = 'No longer here'; };
// A search or filter leaves the gone cards after the matches, as when every file was drawn: so they
// are in the page only once the list is drawn to its end.
function placeGone(files) {
  const shown = S.shown || [];
  const end = !!listWindows() || shown.length <= S.cap;
  for (const [slug, a] of heldGone) {
    if (shown.includes(slug)) continue;
    let el = fileElements.get(slug);
    if (!end) { if (el) { el.remove(); fileElements.delete(slug); } continue; }
    if (!el) {
      const template = document.createElement('template');
      template.innerHTML = listShown() ? rowHtml(a) : cardHtml(a);
      el = template.content.firstElementChild;
      markGone(el);
      wirePreviews(template.content);
      fileElements.set(slug, el);
    }
    el.hidden = false;
    files.append(el);
  }
}
function makeFiles(slugs) {
  const made = [];
  let html = '';
  for (const slug of slugs) {
    const a = !fileElements.has(slug) && (bySlug(slug) || heldGone.get(slug));
    if (a) { html += listShown() ? rowHtml(a) : cardHtml(a); made.push(slug); }
  }
  const template = document.createElement('template');
  template.innerHTML = html;
  [...template.content.children].forEach((el, i) => { fileElements.set(made[i], el); if (heldGone.has(made[i])) markGone(el); });
  wirePreviews(template.content);
  const add = document.createDocumentFragment();
  for (const slug of slugs) {
    const el = fileElements.get(slug);
    if (el) { el.hidden = false; add.append(el); }
  }
  return add;
}
// Draws the matches after the cards in the page, up to `to`. The cards in the page are the first
// matches in order; when some left since (mergeRows), the next ones fill their places.
function growWindow(to) {
  const box = qs('#items');
  if (!S.loaded || !isDesk(S.route) || box.dataset.built !== deskKey()) return;
  const shown = S.shown || [];
  if (listWindows()) {
    // A refresh can remove files on either side of a gap.
    syncGaps(qs('tbody', box));
    syncSetSize();
    syncStop();
    return;
  }
  S.cap = Math.max(S.cap, to);
  let from = 0;
  while (from < shown.length && fileElements.get(shown[from])?.isConnected) from++;
  const slugs = shown.slice(from, S.cap);
  // A card further on is in the page already: the order on screen is not this one, so draw it again.
  if (slugs.some((slug) => fileElements.get(slug)?.isConnected)) return applyFilter();
  if (slugs.length) {
    const add = makeFiles(slugs);
    qs(listShown() ? 'tbody' : 'ul[data-sec="files"]', box).append(add);
    if (listTab()) pruneMissingRows(slugs);
  }
  placeGone(qs(listShown() ? 'tbody' : 'ul[data-sec="files"]', box));
  syncMore();
  syncSetSize();
  // A card that comes back may still hold the Tab stop it had when it left the page.
  syncStop();
}
// After a long jump, leave the rows already on screen in place. Each gap draws only the
// stretch near the viewport, even when the scrollbar lands halfway through it.
const listTab = () => S.view === 'list' && S.route.name !== 'room' && S.tabs.get(locKey(S.route));
const listWindows = () => listTab()?.windows;
const gapObserver = moreObserver && new IntersectionObserver((entries) => {
  for (const { target, isIntersecting } of entries) {
    if (!isIntersecting || !target.isConnected || !listWindows() || $('vLibrary').hidden) continue;
    const rect = target.getBoundingClientRect();
    if (rect.bottom < -1200 || rect.top > innerHeight + 1200) continue;
    const from = +target.dataset.from, to = +target.dataset.to;
    const height = rect.height / (to - from);
    const at = Math.max(from, Math.min(to - 1, from + Math.floor(-rect.top / height)));
    // Rows with a second line can be taller. Keep the row below the gap still as it fills
    // from below, or hold the estimated place inside it on a scrollbar jump.
    const below = rect.bottom < innerHeight && target.nextElementSibling;
    const top = below ? below.getBoundingClientRect().top : rect.top + (at - from) * height;
    const slug = S.shown[at];
    fillGap(target, at);
    const anchor = below || fileElements.get(slug);
    if (anchor?.isConnected) scrollBy(0, anchor.getBoundingClientRect().top - top);
    break;
  }
}, { rootMargin: '1200px 0px' });
// Leave room to scroll in either direction. At an edge, spend the whole batch on one side.
function listRange(from, to, at) {
  const size = 96; // About three screens on either side, including the observer margin.
  const start = Math.max(from, Math.min(at - size / 2, to - size));
  return [start, Math.min(start + size, to)];
}
function fillGap(gap, at) {
  const from = +gap.dataset.from, to = +gap.dataset.to;
  const slugs = S.shown.slice(...listRange(from, to, at));
  gap.before(makeFiles(slugs));
  pruneMissingRows(slugs);
  syncGaps(gap.parentElement);
  syncSetSize();
  syncStop();
}
// Canceling an edit after a conflict can refresh the files without redrawing the list.
// Remove missing rows from the gaps so the observer won't keep asking for them.
function pruneMissingRows(slugs) {
  const missing = slugs.filter((slug) => !fileElements.has(slug)).length;
  if (!missing) return;
  if (!listWindows()) S.cap -= missing;
  const live = new Set(S.items.map((a) => a.slug));
  const keep = (slug) => live.has(slug) || heldGone.has(slug) || fileElements.get(slug)?.isConnected;
  // Select all may have run against the old list. Its checkbox can only clear the rows left in it.
  for (const slug of S.sel) if (!keep(slug)) S.sel.delete(slug);
  S.shown = S.shown.filter(keep);
  deskFiles = deskFiles.filter((a) => keep(a.slug));
  syncBulk();
}
// Rebuild just the spacers. Moving a real row can drop focus or interrupt a drag.
function syncGaps(files) {
  gapObserver.disconnect();
  for (const gap of qsa('[data-from]', files)) gap.remove();
  const windows = listWindows();
  windows.ranges = [];
  const shown = S.shown;
  for (let i = 0; i < shown.length;) {
    const start = i;
    while (i < shown.length && fileElements.get(shown[i])?.isConnected) i++;
    if (i > start) windows.ranges.push([start, i]);
    if (i === shown.length) break;
    const from = i;
    while (i < shown.length && !fileElements.get(shown[i])?.isConnected) i++;
    const gap = document.createElement('tr');
    gap.setAttribute('aria-hidden', 'true');
    gap.dataset.from = from;
    gap.dataset.to = i;
    gap.style.height = (i - from) * windows.height + 'px';
    files.insertBefore(gap, fileElements.get(shown[i]) || null);
    gapObserver.observe(gap);
  }
  if (!files.querySelector('[data-from]')) {
    S.cap = Math.max(S.cap, shown.length);
    delete listTab().windows;
  }
  // A new trailing gap, like the files it will show, belongs before the removed rows.
  placeGone(files);
}
// The card of a file the list shows, drawn first when the list has not come that far yet.
function reach(slug) {
  const at = slug ? (S.shown || []).indexOf(slug) : -1;
  if (at >= 0 && !fileElements.get(slug)?.isConnected) {
    const tab = listTab();
    const files = tab && qs('#items tbody');
    if (!listWindows() && gapObserver && files && at >= S.cap + WINDOW) {
      const rows = qsa('tr[data-s]', files);
      const height = rows.length && (rows.at(-1).getBoundingClientRect().bottom - rows[0].getBoundingClientRect().top) / rows.length;
      if (height > 0) {
        tab.windows = { height };
        syncMore();
        syncGaps(files);
      }
    }
    const gap = listWindows() && qsa('[data-from]', files).find((el) => +el.dataset.from <= at && at < +el.dataset.to);
    if (gap) fillGap(gap, at);
    else growWindow(at >= S.cap ? at + WINDOW : S.cap);
  }
  return fileElements.get(slug);
}
// The page holds only the cards drawn: a screen reader is told how many files the list has in all.
function syncSetSize() {
  const files = qs(listShown() ? '#items tbody' : '#items ul[data-sec="files"]');
  if (!files) return;
  const table = files.closest('table');
  const shown = S.shown || [];
  const windows = listWindows();
  const partial = !!windows || shown.length > S.cap;
  if (!partial && !table?.hasAttribute('aria-rowcount') && !files.querySelector('[aria-posinset], [aria-rowindex]')) return;
  const set = (el, name, value) => (partial ? el.setAttribute(name, value) : el.removeAttribute(name));
  const rows = [...files.children].filter((el) => el.dataset.s);
  // Each card by its place among the matches, including rows beyond a gap. A gone card
  // is inert, out of what a screen reader hears, so it has no place and is not counted.
  let total = shown.length;
  const place = partial ? new Map() : null;
  if (partial) {
    for (const slug of heldGone.keys()) if (shown.includes(slug)) total--;
    for (const slug of windows ? shown : shown.slice(0, S.cap)) if (!heldGone.has(slug)) place.set(slug, place.size + 1);
  }
  const put = (el, name, value) => (value ? el.setAttribute(name, value) : el.removeAttribute(name));
  if (!table) return rows.forEach((li) => { const n = place?.get(li.dataset.s); put(li, 'aria-setsize', n && total); put(li, 'aria-posinset', n); });
  const head = qsa('tr', table).filter((tr) => !tr.dataset.s && !tr.dataset.from && !tr.hidden);
  set(table, 'aria-rowcount', head.length + total);
  head.forEach((tr, i) => set(tr, 'aria-rowindex', i + 1));
  rows.forEach((tr) => { const n = place?.get(tr.dataset.s); put(tr, 'aria-rowindex', n && head.length + n); });
}
// A filter change keeps the cards on screen drawn, and enough after them to fill it, so the browser
// holds the page's place on them as it does with every file in the page (refilter).
let keepDrawn = [];
function onScreen() {
  const out = [];
  if (!scrollY || $('vLibrary').hidden) return out;
  const windows = listWindows();
  // While the grid starts on screen, the first window already covers the viewport. Only the
  // visible Tab stop needs to stay drawn if a search moves it far down the results.
  const gridTopVisible = !listShown() && $('items').getBoundingClientRect().top >= 0;
  for (const slug of gridTopVisible ? [stopSlug] : S.shown || []) {
    const el = fileElements.get(slug);
    if (!el?.isConnected) {
      if (windows) continue;
      break;
    }
    const at = el.getBoundingClientRect();
    if (at.top >= innerHeight) break;
    if (at.bottom > 0) out.push([slug, at]);
  }
  return out;
}
S.dense = store.get('dk-dense') === 'true';
function setView(value, redraw = true) {
  S.view = value === 'list' ? 'list' : 'grid';
  if (value !== 'list') S.dense = value === 'compact';
  store.set('dk-view', S.view);
  store.set('dk-dense', String(S.dense));
  if (redraw !== 'none') renderLibrary();
}
function setSort(value) {
  S.sort = value;
  store.set('dk-sort', S.sort);
  resort();
  renderLibrary();
  announce('Sorted: ' + qsa('#sort option').find((o) => o.value === value)?.textContent);
}
const emptyDesk = (title, text, action) => `<div class="empty-desk"><h2>${title}</h2><p>${text}</p>${action}</div>`;
const toAll = () => `<a class="btn" href="#library">${ic('back')}All files</a>`;
const VIEW_EMPTY = {
  recent: ['Nothing opened here yet', 'Files you open in this browser show up here.'],
  starred: ['No starred files', 'Choose Star in a file’s menu to keep it here.'],
  unfiled: ['Every file is in a project', 'A file with no project shows here.'],
  answers: ['No answers yet', 'Copy a review link on a file and send it. What your client says shows here.'],
  expiring: ['Nothing ends soon', 'Files that end within 30 days, and sent links that end this week, show here.'],
  disabled: ['Nothing is turned off', 'A file you turn off shows here, so you can turn it on again.'],
  room: ['No files here', 'Trash keeps a file for 30 days, and it takes no place under the file limit.'],
};
function headText(r) {
  if (!S.loaded) return '';
  if (r.name === 'room') {
    const room = usageData && usageData.limits;
    const order = 'Turned off and ended files come first, then the ones changed longest ago.';
    if (!room || !room.limitFiles) return 'A file in Trash takes no place. ' + order;
    const free = room.limitFiles - room.files;
    return room.files + ' of ' + room.limitFiles + ' files. ' + (free > 0 ? 'There is room for ' + free + ' more.' : 'Move one to Trash to free a place.') + ' ' + order;
  }
  if (r.name === 'project') {
    const info = S.projects.get(r.path);
    if (!info) return '';
    const deeper = info.descendants - info.count;
    return plural(info.count, 'file') + (deeper ? ', ' + deeper + ' more inside' : '');
  }
  return plural(views.has(r.name) ? S.items.filter(inScope).length : S.items.length, 'file');
}
// Links that point at this computer only, seen from another address: said once, above the files.
// A hosted copy has nothing its owner could set.
function libraryNotice() {
  if (!S.cfg || S.cfg.hosted || localAddress(location.hostname)) return '';
  const base = S.artifactUrl || S.baseUrl;
  const name = S.artifactUrl && S.artifactUrl !== S.baseUrl ? 'CONTENT_URL' : 'BASE_URL';
  let url = null;
  try { url = new URL(base); } catch {}
  if (url && /^https?:$/.test(url.protocol) && !localAddress(url.hostname)) return '';
  const what = url && /^https?:$/.test(url.protocol)
    ? `Shared links point to <code>${esc(url.host)}</code>, so they do not open on other devices. Set <code>${name}</code> to an address others can reach, then restart the server.`
    : `Shared links start with <code>${esc(base)}</code>, which is not a complete address. Set <code>${name}=${esc(location.origin)}</code> or the like, then restart the server.`;
  return `${ic('off')}<span>${what} <a href="https://github.com/anvilnine/artifacts/blob/main/docs/deploy.md#links-point-to-localhost" target="_blank" rel="noopener noreferrer">How to set it</a></span>`;
}
function renderHead() {
  const r = S.route;
  $('libTitle').textContent = r.name === 'project' ? leafOf(r.path) : views.get(r.name)?.label || 'Library';
  // No count before the list has arrived, or when it never did.
  $('libSub').textContent = headText(r);
  $('vLibrary').classList.toggle('in-room', r.name === 'room');
  const notice = libraryNotice();
  if ($('libNotice').innerHTML !== notice) $('libNotice').innerHTML = notice;
  $('libNotice').hidden = !notice;
}
function renderLibrary() {
  const r = S.route;
  const scope = S.items.filter(inScope);
  const box = qs('#items');
  box.dataset.built = '';
  box.classList.toggle('dense', !listShown() && S.dense);
  gapObserver?.disconnect();
  fileElements.clear();
  heldGone.clear();
  deskFiles = [];
  renderHead();
  syncArrivals();
  renderSoonPick();
  const searchScope = r.name === 'project' ? leafOf(r.path) + ' and below' : (r.name !== 'room' && views.get(r.name)?.label) || 'all files';
  $('search').placeholder = 'Search ' + searchScope;
  $('search').setAttribute('aria-label', 'Search ' + searchScope);
  $('projMenuBtn').hidden = r.name !== 'project' || !S.projects.has(r.path);
  renderTabs();
  fillFilters(scope);
  $('sort').hidden = r.name === 'recent' || r.name === 'room';
  $('sort').value = S.sort;
  qs('#vLibrary .viewseg').hidden = r.name === 'room';
  const view = listShown() ? 'list' : S.dense ? 'compact' : 'grid';
  qsa('input[name=view]').forEach((x) => { x.checked = x.value === view; });
  if (!S.loaded) {
    renderChips();
    $('count').textContent = '';
    box.innerHTML = S.loadError ? loadErrorHtml() : `<p class="sr" role="status">Loading your files…</p><ul class="desk" aria-hidden="true">${'<li class="skel"></li>'.repeat(8)}</ul>`;
    syncMore();
    return;
  }
  if (r.name === 'project' && !S.projects.has(r.path)) {
    renderChips();
    $('count').textContent = '';
    box.innerHTML = emptyDesk('No project at this address', 'It may have been renamed or deleted.', toAll());
    syncMore();
    S.shown = [];
    syncBulk();
    return;
  }
  deskFiles = scope.sort(r.name === 'recent' ? (a, b) => recent.indexOf(a.slug) - recent.indexOf(b.slug) : r.name === 'room' ? roomOrder : deskOrder(r));
  const folders = r.name === 'project' ? childrenOf(r.path) : [];
  let html = '';
  if (!listShown()) {
    if (r.name === 'project' && S.projects.has(r.path)) {
      const add = depthOf(r.path) < 4 ? `<button class="btn btn-ghost sm" type="button" data-newproj="${esc(r.path)}">${ic('folder-plus')}New sub-project</button>` : '';
      if (folders.length) html += `<div data-sec="folders"><div class="sec-label"><h2>Projects inside</h2>${add}</div><ul class="desk folders" aria-label="Projects inside">${folders.map(folderCardHtml).join('')}</ul></div><div class="sec-label" data-sec="fileslabel"><h2>Files</h2></div>`;
    }
    html += `<ul class="desk files" aria-label="Files" aria-describedby="filesKeys" data-sec="files"></ul>`;
  } else {
    html = `<div class="tbl-wrap" data-sec="files"><table class="tbl${r.name === 'room' ? ' tbl-room' : ''}" aria-describedby="filesKeys"><caption class="sr">Files</caption><thead><tr><th class="c-pick"><label class="pick" title="Select all"><input type="checkbox" data-pickall aria-label="Select all files shown"></label></th><th>Name</th><th class="c-who">Who can open it</th><th class="c-proj">Project</th><th class="c-upd">Changed</th><th class="act"><span class="sr">Actions</span></th></tr></thead><tbody>${folders.map(folderRowHtml).join('')}</tbody></table></div>`;
  }
  html += `<div data-more hidden aria-hidden="true"></div><div data-sec="empty" hidden></div>`;
  const pictures = pictureObserver && PV.size ? qsa('img[data-pv]', box) : [];
  box.innerHTML = html;
  box.dataset.built = deskKey();
  applyFilter();
  // Reuse decoded pictures on Back. Detach each one so it cannot keep the old grid alive.
  for (const img of pictures) {
    const old = savedPictures.get(img) || img;
    if (!old.naturalWidth) continue;
    const card = fileElements.get(old.dataset.pv);
    const next = card && qs('img[data-pv]', card);
    if (next && next.dataset.v === old.dataset.v && next.className === old.className) {
      old.remove();
      savedPictures.set(next, old);
    }
  }
  S.landed.clear();
}
// Keep the first window for clearing a search and the previous one for Backspace.
// A title can still be in progress on any number of cards outside those windows.
function trimSearchCards(filtered) {
  const keep = new Set();
  if (filtered) {
    for (const a of deskFiles) {
      if (direct(a)) keep.add(a.slug);
      if (keep.size === WINDOW) break;
    }
    for (const slug of S.shown?.slice(0, WINDOW) || []) keep.add(slug);
  }
  for (const [slug, row] of fileElements) {
    if (row.isConnected || keep.has(slug) || qs('.inline-title', row)) continue;
    fileElements.delete(slug);
    for (const el of qsa('img[data-pv], [data-live]', row)) {
      PREVIEWS.wanted.delete(el);
      pvObserver?.unobserve(el);
      liveSizer?.unobserve(el);
    }
  }
}
// Show what the search and filters let through, in place, and keep the selection to it: a bulk
// action or a drag never reaches a file the person cannot see. A search puts exact names first.
function applyFilter() {
  const r = S.route;
  const box = qs('#items');
  const filt = filtering();
  const files = qs(listShown() ? 'tbody' : 'ul[data-sec="files"]', box);
  const query = S.q.trim();
  const ranked = query ? searchArtifacts(deskFiles, query) : [];
  const found = new Set(ranked);
  const order = query ? ranked.concat(deskFiles.filter((a) => !found.has(a))) : deskFiles;
  const shown = [];
  const made = [];
  let total = 0, html = '';
  for (const a of order) {
    // A bulk move can change a file's project before the next redraw.
    const here = inScope(a) && (filt || direct(a));
    if (here) total++;
    if (here && (!filt || matches(a, found))) shown.push(a.slug);
  }
  // The first matches are drawn, more as the person scrolls (growWindow), and the ones that were on
  // screen. Every match counts, for the numbers, the selection and the keys.
  let cap = Math.max(S.cap || 0, WINDOW);
  if (keepDrawn.length) {
    const keep = new Map(keepDrawn);
    const tab = listTab();
    shown.forEach((slug, i) => {
      if (!keep.has(slug)) return;
      if (tab && gapObserver && i >= WINDOW * 2) {
        tab.windows ??= { height: keep.get(slug).height, ranges: [] };
        tab.windows.ranges.push(listRange(0, shown.length, i));
      } else cap = Math.max(cap, i + 1 + WINDOW / 2);
    });
  }
  S.cap = cap;
  const drawn = new Set(shown.slice(0, S.cap));
  for (const [from, to] of listWindows()?.ranges || []) {
    for (const slug of shown.slice(from, to)) drawn.add(slug);
  }
  gapObserver?.disconnect();
  for (const gap of qsa('[data-from]', files)) gap.remove();
  for (const a of order) {
    const on = drawn.has(a.slug);
    const el = fileElements.get(a.slug);
    // A card left out leaves the list. Hidden among thousands of hidden cards, every move below
    // made the browser walk them all again: seconds for one letter in a big library.
    if (el) { el.hidden = !on; if (!on) el.remove(); }
    else if (on) { html += listShown() ? rowHtml(a) : cardHtml(a); made.push(a.slug); }
  }
  const template = document.createElement('template');
  template.innerHTML = html;
  [...template.content.children].forEach((el, i) => fileElements.set(made[i], el));
  wirePreviews(template.content);
  // Put them in order, moving only what is out of place.
  let at = [...files.children].find((el) => el.dataset.s) || null;
  for (const a of order) {
    const el = fileElements.get(a.slug);
    if (!el || el.hidden) continue;
    if (el === at) at = el.nextElementSibling;
    else files.insertBefore(el, at);
  }
  if (fileElements.size > drawn.size) trimSearchCards(filt);
  S.shown = shown;
  if (listWindows()) syncGaps(files);
  else placeGone(files);
  syncMore();
  syncRows();
  const folders = r.name === 'project' && !filt ? childrenOf(r.path) : [];
  const showSec = (n, on) => { const el = qs(`[data-sec="${n}"]`, box); if (el) el.hidden = !on; };
  qsa('tr[data-fold]', box).forEach((tr) => { tr.hidden = !folders.length; });
  showSec('folders', !!folders.length);
  showSec('fileslabel', !!folders.length && !!shown.length);
  showSec('files', !!shown.length || (listShown() && !!folders.length));
  syncSetSize();
  const empty = qs('[data-sec="empty"]', box);
  const none = !shown.length && !folders.length;
  if (empty) {
    empty.hidden = !none;
    let content = '';
    if (none) {
      if (filt) content = emptyDesk(query ? 'No file matches “' + esc(query) + '”' : 'No file matches these filters', r.name === 'project' ? 'Looked in ' + esc(leafOf(r.path)) + ' and the projects inside it.' : views.has(r.name) ? 'Looked in ' + esc(views.get(r.name).label) + '.' : 'Looked at every file.', `<button class="btn" type="button" data-rmchip="all">${query && !S.chips.length ? 'Clear the search' : 'Show every file'}</button>`);
      else if (r.name === 'project') content = emptyDesk('No files in ' + esc(leafOf(r.path)) + ' yet', 'A file you publish here is filed in it.', `<button class="btn btn-blue" type="button" data-new>${ic('plus')}New file</button>`);
      else if (views.has(r.name)) content = emptyDesk(...VIEW_EMPTY[r.name].map(esc), toAll());
      else content = emptyDesk('No files yet', 'A file you publish shows up here.', `<button class="btn btn-blue" type="button" data-new>${ic('plus')}New file</button>`);
    }
    if (empty.innerHTML !== content) empty.innerHTML = content;
  }
  let dropped = 0;
  const visible = new Set(shown);
  for (const slug of S.sel) {
    if (visible.has(slug)) continue;
    S.sel.delete(slug);
    dropped++;
    markPicked(slug);
  }
  if (dropped && S.sel.size) announce(plural(S.sel.size, 'file') + ' still selected; the filter hides the rest.');
  $('count').textContent = filt ? 'Showing ' + shown.length + ' of ' + total : '';
  renderChips();
  syncBulk();
}
// A filter change: in place when the desk on screen is the one for this place and view.
function refilter() {
  keepDrawn = onScreen();
  const windows = listWindows();
  if (windows) delete listTab().windows;
  S.cap = WINDOW;
  if (S.loaded && qs('#items').dataset.built === deskKey()) applyFilter();
  else renderLibrary();
  if (windows || listWindows()) {
    for (const [slug, rect] of keepDrawn) {
      const row = fileElements.get(slug);
      if (!row?.isConnected) continue;
      scrollBy(0, row.getBoundingClientRect().top - rect.top);
      break;
    }
  }
  keepDrawn = [];
}
let searchTimer = null;
$('search').addEventListener('input', () => {
  holdPreviews();
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { S.q = $('search').value; refilter(); }, 100);
});
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('search').value) { e.preventDefault(); e.stopPropagation(); clearTimeout(searchTimer); $('search').value = ''; S.q = ''; refilter(); }
  // Enter opens the first match, which is the exact name when there is one.
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    clearTimeout(searchTimer);
    S.q = $('search').value;
    refilter();
    if (S.q.trim() && S.shown?.length) location.hash = '#a/' + encodeURIComponent(S.shown[0]);
  }
});
$('sort').addEventListener('change', () => setSort($('sort').value));
qsa('input[name=view]').forEach((x) => x.addEventListener('change', () => setView(x.value)));
addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.target.closest('input,textarea,select,[contenteditable]') || document.querySelector('dialog[open]')) return;
  e.preventDefault();
  if (!isDesk(S.route)) location.hash = '#library';
  setTimeout(() => $('search').focus(), 0);
});

// Card and row actions, delegated
document.addEventListener('click', (e) => {
  const c = e.target.closest('[data-copy]');
  if (c) { const a = bySlug(c.dataset.copy); if (a) copyLink(a); return; }
  const o = e.target.closest('[data-open]');
  if (o) { const a = bySlug(o.dataset.open); if (a) openFile(a); return; }
  const bin = e.target.closest('[data-bin]');
  if (bin) { const a = bySlug(bin.dataset.bin); if (a) trashFiles([a]); return; }
  const pm = e.target.closest('[data-pmenu]');
  if (pm) { projectMenu(pm, pm.dataset.pmenu); return; }
  const np = e.target.closest('[data-newproj]');
  if (np) newProject(np.dataset.newproj || '');
});
$('projMenuBtn').addEventListener('click', () => projectMenu($('projMenuBtn'), S.route.path));

// ---------------------------------------------------------------------------------------------
// Fresh: the list is read again on coming back to the tab and every 30 seconds while it is looked
// at. What changed is redrawn where it is. A new file waits behind a button, and nothing moves
// under the pointer.
// ---------------------------------------------------------------------------------------------
const FRESH = { at: 0, busy: false, waiting: new Map(), arrived: new Set() };
const EVERY = 30000;
const held = () => $('items').matches(':hover') || ($('items').contains(document.activeElement) && document.activeElement.matches(':focus-visible'));
function offline(text) {
  const el = $('offline');
  el.hidden = !text;
  if (text) qs('span', el).textContent = text;
}
// An open page asks only while somebody uses it, and once when they come back. A hosted Dropkiln
// sleeps when nobody needs it, and every look keeps it awake, so there a hidden tab asks nothing.
const AWAY = 5 * 60000;
let lastUse = Date.now();
const unattended = () => Date.now() - lastUse > AWAY || (document.hidden && !!(S.cfg && S.cfg.hosted));
for (const event of ['pointermove', 'pointerdown', 'keydown', 'scroll']) {
  addEventListener(event, () => {
    const back = unattended() && !document.hidden;
    lastUse = Date.now();
    if (back) lookAgain();
  }, { passive: true, capture: true });
}
async function lookAgain(asked) {
  if (FRESH.busy || document.body.dataset.state !== 'app' || !S.loaded) return;
  if (!asked && unattended()) return;
  // A hidden tab looks too, less often: its title is where an answer shows.
  if (document.hidden && Date.now() - FRESH.at < 55000) return;
  // Settings that did not arrive are asked for again: links are built from them.
  if (!S.cfg) loadConfig().then(() => { if (S.cfg) renderAll(); });
  if (!asked && (Date.now() - FRESH.at < 5000 || changeQueue || qs('dialog[open]') || !$('menu').hidden || qs('.inline-title'))) return;
  FRESH.busy = true;
  const generation = listGeneration, user = S.user;
  const sent = lastList?.user === user ? lastList : null;
  let res = null, rows = null, registry = null, text;
  try {
    // X-Refresh lets open dashboards share a recent list. A manual retry asks for a fresh one.
    const headers = asked ? csrfHeader() : { ...csrfHeader(), 'X-Refresh': '1' };
    const listHeaders = sent ? { ...headers, 'If-None-Match': sent.tag } : headers;
    res = await fetch('/api/artifacts', { headers: listHeaders, credentials: 'same-origin', cache: 'no-store' });
    if (res.status === 304 && sent) rows = JSON.parse(sent.text);
    else if (res.ok) {
      text = await res.text();
      rows = JSON.parse(text);
    }
    if (rows && S.projectsApi) {
      const p = await fetch('/api/projects', { headers, credentials: 'same-origin', cache: 'no-cache' });
      if (p.ok) registry = await p.json();
    }
  } catch {}
  FRESH.busy = false;
  if (res && res.status === 401) return sessionLost();
  // Returning to a file tab also loads the list directly. Keep that newer list and its project access.
  if (user !== S.user || generation !== listGeneration || !S.loaded || document.body.dataset.state !== 'app') return;
  if (!Array.isArray(rows)) {
    return offline((res ? 'The server did not answer.' : 'No connection.') + ' These are the files as of ' + new Date(FRESH.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) + '.');
  }
  FRESH.at = Date.now();
  offline('');
  // Something the person did meanwhile is newer than this answer.
  if (changeQueue) return;
  if (res.status === 200) {
    const tag = res.headers.get('ETag');
    lastList = tag ? { user, tag, text } : null;
  }
  if (Array.isArray(registry)) takeRegistry(registry);
  mergeRows(rows);
}
function mergeRows(rows) {
  const incoming = new Map(rows.filter((a) => a && a.slug && !S.pendingDeletes.has(a.slug)).map((a) => [a.slug, a]));
  const desk = isDesk(S.route) && $('items').dataset.built === deskKey();
  const changed = new Set();
  let gone = 0, answered = false, onPage = false;
  for (const a of S.items) {
    const next = incoming.get(a.slug);
    if (!next) { gone++; continue; }
    incoming.delete(a.slug);
    if (JSON.stringify(a) === JSON.stringify(next)) continue;
    if (unreadOf(a) !== unreadOf(next)) answered = true;
    if (S.route.name === 'file' && S.route.slug === a.slug) onPage = true;
    for (const key of Object.keys(a)) if (!(key in next)) delete a[key];
    Object.assign(a, next);
    if (desk && fileElements.has(a.slug)) changed.add(a);
  }
  if (desk) twins = null;
  if (gone) {
    // A newly disabled button can lose focus. Update the surviving rows before deciding
    // whether to hold the removed ones under the pointer or keyboard.
    if (changed.size) {
      for (const a of changed) replaceRow(a, fileElements.get(a.slug));
      changed.clear();
      syncStop();
    }
    const here = new Set(rows.map((a) => a.slug));
    const under_ = held();
    const keepShown = new Set(S.shown || []);
    for (const a of S.items.filter((x) => !here.has(x.slug))) {
      const el = fileElements.get(a.slug);
      S.sel.delete(a.slug);
      if (under_) {
        if (el) markGone(el);
        // Keep a place even below the drawn cards, but only for files that matched the filter.
        if (keepShown.has(a.slug)) heldGone.set(a.slug, a);
      } else {
        if (el) { el.remove(); fileElements.delete(a.slug); }
        keepShown.delete(a.slug);
      }
    }
    // Filter once, keeping the order and any placeholders from an earlier refresh.
    if (S.shown && keepShown.size < S.shown.length) S.shown = S.shown.filter((s) => keepShown.has(s));
    S.items = S.items.filter((a) => here.has(a.slug));
    twins = null;
    deskFiles = deskFiles.filter((a) => here.has(a.slug));
    // The next matches take the places of the cards that left.
    growWindow(S.cap);
  }
  // An empty library has nothing to keep still: its first files show at once.
  if (!S.items.length && incoming.size) return firstArrivals([...incoming.values()]);
  FRESH.waiting = incoming;
  deriveProjects();
  renderTree();
  syncViews();
  renderTabs();
  renderHead();
  $('nLib').textContent = S.items.length || '';
  syncArrivals();
  syncBulk();
  // Nothing on screen to keep still: the whole page can say what is true now.
  if (!S.items.length || (gone && !S.shown?.length) || onPage) return renderAll();
  // Skip replacing rows that the new order will redraw. A button can lose focus when its row
  // changes, so check again after the replacements before deciding to keep the old order.
  if (desk && (!answered || held())) syncRows(changed);
  if (answered && desk && !held()) renderLibrary();
  syncAnswers();
  renderStart();
}
function redraw(a) {
  twins = null;
  const el = fileElements.get(a.slug);
  if (el && replaceRow(a, el)) syncStop();
}
function replaceRow(a, el) {
  if (qs('.inline-title', el)) return false;
  const t = document.createElement('template');
  t.innerHTML = listShown() ? rowHtml(a) : cardHtml(a);
  const next = t.content.firstElementChild;
  next.hidden = el.hidden;
  for (const name of ['aria-setsize', 'aria-posinset', 'aria-rowindex']) if (el.hasAttribute(name)) next.setAttribute(name, el.getAttribute(name));
  const focus = el.contains(document.activeElement) && document.activeElement;
  const mark = focus && ['data-pick', 'data-copy', 'data-open', 'data-file-menu', 'data-tagf', 'data-notes', 'data-bin'].find((n) => focus.hasAttribute(n));
  wirePreviews(t.content);
  el.replaceWith(next);
  fileElements.set(a.slug, next);
  if (focus) (mark ? qs(`[${mark}="${CSS.escape(focus.getAttribute(mark))}"]`, next) : qs('.ttl, .t a', next))?.focus({ preventScroll: true });
  return true;
}
// A new file shows as a button until it is asked for, so nothing jumps.
function syncArrivals() {
  const n = [...FRESH.waiting.values()].filter(inScope).length;
  const button = $('arrivals');
  button.hidden = !n || !isDesk(S.route);
  if (n) qs('span', button).textContent = plural(n, 'new file');
}
function takeArrivals(fresh) {
  FRESH.waiting.clear();
  for (const a of fresh) {
    S.items.push(a);
    FRESH.arrived.add(a.slug);
    S.landed.add(a.slug);
    S.rank.set(a.slug, -(++S.rankSeq));
  }
  deriveProjects();
  renderAll();
  syncArrivals();
  setTimeout(() => qsa('.card.landed').forEach((c) => c.classList.remove('landed')), 1700);
}
// The focus stays where it is, unless it was on the empty screen that just went.
function firstArrivals(fresh) {
  const held = $('vEmpty').contains(document.activeElement);
  takeArrivals(fresh);
  if (held) $('main').focus({ preventScroll: true });
  // On a small screen the first steps fill it, and the file would be under them.
  const card = fileElements.get(S.shown[0]);
  if (card && card.getBoundingClientRect().bottom > innerHeight * 0.8) card.scrollIntoView({ block: 'center' });
  // Connect says for itself that the first file arrived.
  if (isDesk(S.route)) toast(fresh.length === 1 ? labelOf(fresh[0]) + ' is in your library.' : plural(fresh.length, 'file') + ' are in your library.', { said: true });
}
$('arrivals').addEventListener('click', () => {
  const fresh = [...FRESH.waiting.values()];
  takeArrivals(fresh);
  const first = reach(S.shown.find((s) => fresh.some((a) => a.slug === s)));
  if (first) {
    first.scrollIntoView({ block: 'nearest' });
    qs('.ttl, .t a', first)?.focus({ preventScroll: true });
  }
});
$('offlineRetry').addEventListener('click', async (e) => {
  const done = busy(e.currentTarget, 'Trying…');
  await lookAgain(true);
  done();
});
setInterval(() => lookAgain(), EVERY);
addEventListener('focus', () => { lastUse = Date.now(); lookAgain(); });
addEventListener('online', () => lookAgain());
document.addEventListener('visibilitychange', () => { if (!document.hidden) lastUse = Date.now(); lookAgain(); });

// ---------------------------------------------------------------------------------------------
// Selection and the bulk bar
// ---------------------------------------------------------------------------------------------
let lastPick = null;
function markPicked(slug) {
  const el = fileElements.get(slug);
  if (!el) return;
  const on = S.sel.has(slug);
  el.classList.toggle('sel', on);
  const cb = qs('[data-pick]', el);
  if (cb) cb.checked = on;
}
function selectionChanged(before) {
  syncBulk();
  const n = S.sel.size;
  if (!n) announce('Selection cleared.');
  else announce(plural(n, 'file') + ' selected.' + (before ? '' : ' Press B for bulk actions, Escape to clear.'));
}
document.addEventListener('click', (e) => {
  const cb = e.target.closest('input[data-pick]');
  if (!cb) return;
  const slug = cb.dataset.pick;
  const before = S.sel.size;
  const changed = [slug];
  // Shift-click picks the run between this one and the last one picked, in the order shown.
  if (e.shiftKey && lastPick && lastPick !== slug) {
    const order = S.shown || [];
    const i = order.indexOf(lastPick), j = order.indexOf(slug);
    if (i >= 0 && j >= 0) for (const s of order.slice(Math.min(i, j), Math.max(i, j) + 1)) { cb.checked ? S.sel.add(s) : S.sel.delete(s); changed.push(s); }
  }
  cb.checked ? S.sel.add(slug) : S.sel.delete(slug);
  lastPick = slug;
  changed.forEach(markPicked);
  selectionChanged(before);
});
document.addEventListener('change', (e) => {
  if (!e.target.matches('[data-pickall]')) return;
  const before = S.sel.size;
  const shown = S.shown || [];
  shown.forEach((s) => e.target.checked ? S.sel.add(s) : S.sel.delete(s));
  shown.forEach(markPicked);
  selectionChanged(before);
});
function clearSelection() {
  const was = [...S.sel];
  S.sel.clear();
  was.forEach(markPicked);
  syncBulk();
}
// B jumps to the bulk bar; Escape clears the selection and goes back to the last checkbox.
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey || !isDesk(S.route) || !S.sel.size) return;
  if (document.querySelector('dialog[open]') || !$('menu').hidden) return;
  const typing = e.target.closest('input:not([type=checkbox]):not([type=radio]),textarea,select,[contenteditable]');
  if (e.key === 'Escape' && !typing) {
    e.preventDefault();
    clearSelection();
    announce('Selection cleared.');
    const back = reach(lastPick)?.querySelector('[data-pick]');
    if (back && !back.closest('[hidden]')) back.focus(); else $('main').focus({ preventScroll: true });
  } else if ((e.key === 'b' || e.key === 'B') && !typing && !e.target.closest('#bulk')) {
    e.preventDefault();
    $('selCount').focus();
  }
});
// The bar is fixed to the bottom of the screen: the page is padded by its height (and toasts
// sit above it), so it never covers the last row of cards.
const bulkRO = 'ResizeObserver' in window ? new ResizeObserver(() => {
  const h = $('bulk').offsetHeight;
  if (h) document.body.style.setProperty('--bulk-h', h + 'px');
}) : null;
if (bulkRO) bulkRO.observe($('bulk'));
let bulkFocus = null;
function syncBulk() {
  const n = S.sel.size;
  const working = !!CHANGING.doing;
  const on = !!n && isDesk(S.route) && !$('vLibrary').hidden;
  $('bulk').hidden = !on;
  document.body.classList.toggle('has-bulk', on);
  $('selCount').textContent = working ? CHANGING.doing + '…' + (CHANGING.total > 1 ? ' ' + CHANGING.done + ' of ' + CHANGING.total : '') : n + ' selected';
  // A disabled button drops focus. Hold it on the status, then give it back.
  if (working && $('bulk').contains(document.activeElement) && document.activeElement !== $('selCount')) { bulkFocus = document.activeElement; $('selCount').focus({ preventScroll: true }); }
  for (const b of qsa('button', $('bulk'))) b.disabled = working;
  if (closedNow()) $('bCopy').disabled = true;
  if (!working && bulkFocus) { if (document.activeElement === $('selCount') && on) bulkFocus.focus({ preventScroll: true }); bulkFocus = null; }
  const list = selected();
  qs('span', $('bDisable')).textContent = list.length && list.every((a) => a.disabled) ? 'Turn on' : 'Turn off';
  qs('span', $('bCopy')).textContent = localServer() ? 'Copy for testing' : 'Copy links';
  const pa = qs('[data-pickall]');
  if (pa) {
    const shown = S.shown || [];
    pa.checked = !!shown.length && shown.every((s) => S.sel.has(s));
    pa.indeterminate = !pa.checked && shown.some((s) => S.sel.has(s));
  }
}
document.addEventListener('changes', syncBulk);
// What a bulk action acts on: the files that are both selected and on screen.
const selected = () => { const vis = new Set(S.shown || []); return S.items.filter((a) => S.sel.has(a.slug) && vis.has(a.slug)); };
const commonProject = (list) => { const ps = [...new Set(list.map((a) => a.project || ''))]; return ps.length === 1 ? ps[0] : null; };
const cleanTag = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+/, '').slice(0, 32);
$('bClear').addEventListener('click', () => { clearSelection(); announce('Selection cleared.'); $('search').focus(); });
function copyLinks(picked) {
  if (closedNow()) return toast(closedWords(), { error: true });
  const list = picked.filter((a) => !a.disabled && !expired(a));
  if (!list.length) return toast('Turned off and ended files have no working link to copy.', { error: true });
  const lines = (urls) => urls.length === 1 ? urls[0] : list.map((a, i) => titleOf(a) + (a.app && a.app.version ? ' ' + a.app.version + (a.app.build && a.app.build !== a.app.version ? ' (' + a.app.build + ')' : '') : '') + '\n' + urls[i]).join('\n\n');
  let text = '';
  const p = Promise.all(list.map((a) => a.visibility === 'private' ? mintLink(a) : canonicalLink(a))).then((urls) => (text = lines(urls)));
  copyText(p).then((ok) => {
    if (ok) {
      const left = picked.length - list.length;
      const here = onlyHere(text);
      if (here) return toast('Copied for testing. ' + reachText(here));
      offerSender();
      return toast([plural(list.length, 'link') + ' copied.',
        list.some((a) => a.visibility === 'private') && 'Anyone with a private link can open that file.',
        list.some((a) => a.visibility === 'password') && 'Send passwords separately.',
        left && plural(left, 'turned off or ended file') + ' left out.'].filter(Boolean).join(' '));
    }
    if (text) return copyByHand(text, 'Links');
    p.catch((err) => toast(err.message + '. No links were copied. Try again.', { error: true }));
  });
}
$('bCopy').addEventListener('click', () => copyLinks(selected()));
async function bulkMove() {
  const list = selected();
  const to = await pickProject('Move ' + fileNames(list), commonProject(list), { moving: list });
  if (to !== null) moveFiles(list.map((a) => a.slug), to, { told: true });
}
async function bulkTag() {
  const list = selected();
  const box = document.createElement('div');
  const tags = [...new Set(S.items.flatMap((a) => a.tags || []))].sort();
  box.innerHTML = `<label class="field"><span>Tag</span><input type="text" list="bulkTags" autocapitalize="none" spellcheck="false" placeholder="e.g. launch"><span class="hint">Lowercase letters, numbers and dashes. Added to every selected file; their other tags stay.</span></label><datalist id="bulkTags">${tags.map((t) => `<option value="${esc(t)}">`).join('')}</datalist>`;
  const input = qs('input', box);
  const tag = await ask({ title: 'Tag ' + fileNames(list), node: box, read: () => cleanTag(input.value), okText: 'Add tag', focus: input, validate: (v) => v ? '' : 'Type a tag first.' });
  if (tag) tagFiles(list, tag);
}
const bulkToggle = () => { const list = selected(); return list.every((a) => a.disabled) ? turnOn(list) : turnOff(list); };
async function bulkDelete() {
  const list = selected();
  if (!(await confirmDlg('Delete ' + fileNames(list) + ' for good?', 'Their links stop opening for everyone. ' + MAY_STILL('one') + ' They do not go to Trash. You have a few seconds to undo.', 'Delete for good', true))) return;
  clearSelection();
  // The bar goes away under the keyboard: focus moves to Undo, which holds the timer while it
  // has focus, so a keyboard user can take it back.
  const row = deleteLater(list);
  const u = row && qs('[data-u]', row);
  if (u) setTimeout(() => u.focus(), 40);
}
$('bMove').addEventListener('click', bulkMove);
$('bTag').addEventListener('click', bulkTag);
$('bVis').addEventListener('click', () => askAccess(selected()));
$('bDisable').addEventListener('click', bulkToggle);
$('bTrash').addEventListener('click', () => trashFiles(selected()));
// The rest of the actions. On a phone the bar keeps Copy and Move, and these move in here.
$('bMore').addEventListener('click', () => {
  const phone = matchMedia('(max-width: 760px)').matches;
  const off = selected().every((a) => a.disabled);
  const rest = (S.shown || []).filter((s) => !S.sel.has(s));
  openMenu($('bMore'), [
    { head: plural(selected().length, 'file') },
    ...(rest.length ? [{ label: 'Select all ' + S.shown.length + ' shown', icon: 'check', act: () => {
      const before = S.sel.size;
      rest.forEach((s) => { S.sel.add(s); markPicked(s); });
      selectionChanged(before);
    } }] : []),
    ...(phone ? [
      { label: 'Tag', icon: 'tag', act: bulkTag },
      { label: 'Who can open', icon: 'lock', act: () => askAccess(selected()) },
      { label: off ? 'Turn on' : 'Turn off', icon: off ? 'check' : 'off', act: bulkToggle },
      { sep: true },
      { label: 'Move to Trash', icon: 'trash', act: () => trashFiles(selected()) },
    ] : []),
    { label: 'Delete for good', icon: 'trash', danger: true, act: bulkDelete },
  ], 'More actions');
});

// ---------------------------------------------------------------------------------------------
// Moving and project actions
// ---------------------------------------------------------------------------------------------

// A list of every project, radio buttons, plus "new project inside the one picked".
function pickProject(title, current, opts) {
  opts = opts || {};
  const box = document.createElement('div');
  const name = 'pp' + Math.random().toString(36).slice(2, 7);
  const rows = [['', 'No project', 0], ...allPaths().map((p) => [p, leafOf(p), depthOf(p) - 1])];
  box.innerHTML = `<ul class="plist" role="radiogroup" aria-label="Projects">${rows.filter(([p]) => !(opts.excludeRoot && p === '')).map(([p, n, d]) => {
      const dis = opts.disable && opts.disable(p);
      return `<li><label style="padding-left:${10 + d * 18}px"><input type="radio" name="${name}" value="${esc(p)}"${p === current ? ' checked' : ''}${dis ? ' disabled' : ''}>${ic(p ? folderIcon(p) : 'files')}<span class="nm">${esc(opts.rootLabel && p === '' ? opts.rootLabel : n)}</span>${isShared(p) ? '<span class="badge">Shared</span>' : ''}</label></li>`;
    }).join('')}</ul>
    <p class="shared-note" role="status" hidden></p>
    <label class="field"><span>Or a new project inside the one picked</span><input type="text" placeholder="Name" autocomplete="off"></label>`;
  const input = qs('input[type=text]', box);
  const note = qs('.shared-note', box);
  const read = () => {
    const base = (qs('input:checked', box) || {}).value || '';
    const extra = normPath(input.value);
    return extra ? normPath((base ? base + '/' : '') + extra) : (qs('input:checked', box) ? base : null);
  };
  // Said while the choice is made, before Move is pressed.
  const tell = () => { if (opts.moving) sharedNote(note, widens(opts.moving, read() || '')); };
  box.addEventListener('input', tell);
  box.addEventListener('change', tell);
  return ask({ title, node: box, read, okText: opts.okText || 'Move', focus: qs('input:checked', box) || qs('input[type=radio]:not(:disabled)', box),
    validate: async (v) => {
      if (v === null) return 'Pick a project.';
      if (v === '') return '';
      const p = pathError(v);
      if (p) return p;
      if (input.value.trim() && !S.projects.has(v)) { const c = await createProject(v, { quiet: true }); if (c.error) return c.error; }
      return '';
    } });
}

// Answers {path} with the path the server stored, or {error} for the caller to show where the
// person is looking (inside a dialog, not in a toast under its backdrop).
async function createProject(path, opts) {
  opts = opts || {};
  if (S.projectsApi) {
    const r = await api('POST', '/api/projects', { path });
    if (!r.ok && r.status !== 409) return { error: errText(r, 'Could not create ' + pathLabel(path) + '.') };
    path = (r.data && r.data.path) || path;
    S.registry.add(path);
  } else {
    S.localFolders.add(path);
  }
  deriveProjects();
  renderAll();
  if (!opts.quiet) toast(S.projectsApi ? 'Created ' + pathLabel(path) + '.' : 'Created ' + pathLabel(path) + '. This server keeps a project only while it holds a file, so move one in before you reload.');
  return { path };
}
// opts.stay: create it and answer the path, without opening it (the file page's button).
async function newProject(parent, opts) {
  opts = opts || {};
  const box = document.createElement('div');
  box.innerHTML = `<label class="field"><span>Inside</span><select>${['', ...allPaths().filter((p) => depthOf(p) < 4)].map((p) => `<option value="${esc(p)}"${p === parent ? ' selected' : ''}>${p ? esc(pathLabel(p)) : 'Top level'}</option>`).join('')}</select></label>
      <label class="field"><span>Name</span><input type="text" autocomplete="off" maxlength="64" placeholder="e.g. Website"><span class="hint">Letters, numbers, spaces and - _ . , &amp; + ( ) ’</span></label>`;
  const sel = qs('select', box), input = qs('input', box);
  const read = () => normPath((sel.value ? sel.value + '/' : '') + input.value.replace(/\//g, ' ').trim());
  let made = '';
  const path = await ask({ title: 'New project', node: box, read, okText: 'Create project', focus: input,
    validate: async (v) => {
      if (!input.value.trim()) return 'Give it a name.';
      const bad = pathError(v) || (S.projects.has(v) ? pathLabel(v) + ' already exists.' : '');
      if (bad) return bad;
      const c = await createProject(v, { quiet: true });
      if (c.error) return c.error;
      made = c.path;
      return '';
    } });
  if (!path || !made) return '';
  toast('Created ' + pathLabel(made) + '.' + (S.projectsApi ? '' : ' This server keeps a project only while it holds a file, so move one in before you reload.'));
  if (!opts.stay) location.hash = projHash(made);
  return made;
}
async function renameProject(from, to, opts) {
  if (from === to) return true;
  if (S.projectsApi) {
    // The target exists (or, as the server may say, a rename stopped part way): offer to move
    // everything into it, which the server does with merge.
    // Sub-projects join their namesakes, and any of those may be shared.
    const widened = () => S.items.filter((a) => under(a.project, from)).map((a) => widens([a], to + a.project.slice(from.length))).find(Boolean);
    const offer = () => confirmDlg('Move everything into ' + pathLabel(to) + '?', pathLabel(to) + ' already exists. Its files stay, and everything in ' + pathLabel(from) + ' joins them. Links to the files do not change.' + (widened() ? ' ' + widened() : ''), 'Merge into it');
    let merge = false;
    if (S.projects.has(to)) { if (!(await offer())) return false; merge = true; }
    let r = await api('POST', '/api/projects/rename', merge ? { from, to, merge } : { from, to });
    // By code, never by the words.
    if (!merge && r.data.code === 'name_taken') {
      if (!(await offer())) return false;
      r = await api('POST', '/api/projects/rename', { from, to, merge: true });
    }
    if (!r.ok) {
      // A rename that stopped part way leaves files in both. Each one still in the old project is named.
      await loadData();
      renderAll();
      const left = S.items.filter((x) => under(x.project, from));
      if (left.length && S.items.some((x) => under(x.project, to))) reportStopped(left, from, r);
      else toast(leafOf(from) + ' is not renamed. ' + whyNot(r), { error: true });
      return false;
    }
  } else {
    const list = S.items.filter((a) => under(a.project, from));
    if (!(await changeMany(list, { patch: (a) => ({ project: to + a.project.slice(from.length) }), doing: 'Renaming the project' }))) return false;
    for (const p of [...S.localFolders]) if (under(p, from)) { S.localFolders.delete(p); S.localFolders.add(to + p.slice(from.length)); }
  }
  // A new set tells the sidebar to rebuild on navigation while the refresh is pending.
  S.expanded = new Set([...S.expanded].map((p) => under(p, from) ? to + p.slice(from.length) : p));
  await loadData();
  moveTabs(from, to);
  saveExpanded();
  renderAll();
  return true;
}
async function moveProject(from, newParent) {
  if (newParent === from || under(newParent, from)) return toast('A project cannot go inside itself.', { error: true });
  const to = (newParent ? newParent + '/' : '') + leafOf(from);
  if (to === from) return;
  if (!S.projectsApi && S.projects.has(to)) return toast(pathLabel(to) + ' already exists.', { error: true });
  const err = pathError(to);
  if (err) return toast(err, { error: true });
  if (await renameProject(from, to)) toast('Moved ' + leafOf(from) + ' into ' + (newParent ? pathLabel(newParent) : 'the top level') + '.');
}
// Only an empty project goes. It asks first, and sends the deletes still waiting on their Undo.
async function deleteProject(p) {
  const info = S.projects.get(p);
  if (!info) return;
  if (info.descendants) return ask({ title: pathLabel(p) + ' is not empty', body: 'It holds ' + plural(info.descendants, 'file') + '. Move or delete them first; a project is only deleted once nothing is inside.', noOk: true, cancelText: 'OK' });
  // Files deleted a moment ago are still on the server until their Undo runs out. Say so,
  // and send those deletes first, or the server would count them and refuse.
  const pend = [...S.pendingDeletes.values()].filter((a) => under(a.project, p)).length;
  const body = (childrenOf(p).length ? 'Its empty sub-projects go with it.' : 'It is empty, so no file is touched.') + (pend ? ' The ' + plural(pend, 'file') + ' you just deleted from it go for good now, with no Undo.' : '');
  if (!(await confirmDlg('Delete ' + pathLabel(p) + '?', body, 'Delete project', true))) return;
  await flushDeletes((a) => under(a.project, p));
  if (S.projectsApi) {
    const r = await api('DELETE', '/api/projects?path=' + encodeURIComponent(p));
    // 404: it went with its last file (a folder that only a file kept alive).
    if (!r.ok && r.status !== 404) return toast(errText(r, 'The project was not deleted. Try again'), { error: true });
  }
  for (const q of [...S.localFolders]) if (under(q, p)) S.localFolders.delete(q);
  await loadData();
  for (const [key, tab] of S.tabs) if (under(tab.path, p)) S.tabs.delete(key);
  toast('Deleted ' + leafOf(p) + '.');
  if (S.route.name === 'project' && under(S.route.path, p)) location.hash = parentOf(p) ? projHash(parentOf(p)) : '#library';
  else renderAll();
}
function projectMenu(anchor, p) {
  const info = S.projects.get(p);
  if (!info) return;
  openMenu(anchor, [
    { head: pathLabel(p) },
    { label: 'Open', icon: 'folder', act: () => { location.hash = projHash(p); } },
    { label: 'Open in a new tab', icon: 'plus', act: () => openInNewTab(projHash(p)) },
    ...(depthOf(p) < 4 ? [{ label: 'New sub-project', icon: 'folder-plus', act: () => newProject(p) }] : []),
    { label: 'Rename', icon: 'edit', act: async () => {
      const name = await ask({ title: 'Rename ' + pathLabel(p), body: 'Everything inside keeps its place. Links to the files do not change.', input: { label: 'Name', value: leafOf(p), maxlength: 64 }, okText: 'Rename',
        validate: (v) => { const to = normPath((parentOf(p) ? parentOf(p) + '/' : '') + v.replace(/\//g, ' ')); return pathError(to) || (!S.projectsApi && to !== p && S.projects.has(to) ? pathLabel(to) + ' already exists.' : ''); } });
      if (name === null) return;
      const to = normPath((parentOf(p) ? parentOf(p) + '/' : '') + name.replace(/\//g, ' '));
      if (await renameProject(p, to)) toast('Renamed to ' + leafOf(to) + '.');
    } },
    { label: 'Move to…', icon: 'move', act: async () => {
      const dest = await pickProject('Move ' + pathLabel(p), parentOf(p), { rootLabel: 'Top level', okText: 'Move', disable: (q) => under(q, p) || depthOf(q) + 1 + maxDepthBelow(p) > 4 });
      if (dest !== null) moveProject(p, dest);
    } },
    { sep: true },
    { label: 'Delete', icon: 'trash', danger: true, act: () => deleteProject(p) },
  ], 'Project actions');
}
function maxDepthBelow(p) {
  let m = 0;
  for (const q of S.projects.keys()) if (under(q, p)) m = Math.max(m, depthOf(q) - depthOf(p));
  return m;
}

// ---------------------------------------------------------------------------------------------
// Drag files and folders onto folders (the keyboard way is Move, in the bulk bar and menus)
// ---------------------------------------------------------------------------------------------
const DND = 'application/x-dropkiln';
let dragPayload = null;
document.addEventListener('dragstart', (e) => {
  const tab = e.target.closest?.('#tabs a');
  const card = e.target.closest && e.target.closest('.card[data-s], .tbl tr[data-s]');
  const fold = e.target.closest && e.target.closest('[data-dragproj]');
  if (tab) {
    if (tab.hash === '#library') { e.preventDefault(); return; }
    dragPayload = { tab: tab.hash };
    tab.closest('.tab').classList.add('dragging');
    e.dataTransfer.clearData();
  } else if (card) {
    const slug = card.dataset.s;
    const slugs = S.sel.has(slug) ? [...S.sel] : [slug];
    dragPayload = { slugs };
    card.classList.add('dragging');
  } else if (fold) {
    dragPayload = { project: fold.dataset.dragproj };
    fold.classList.add('dragging');
  } else return;
  e.dataTransfer.effectAllowed = 'move';
  e.dataTransfer.setData(DND, JSON.stringify(dragPayload));
  if (!tab) e.dataTransfer.setData('text/plain', dragPayload.slugs ? dragPayload.slugs.join(' ') : dragPayload.project);
});
document.addEventListener('dragend', () => {
  dragPayload = null;
  qsa('.dragging, .drop-on').forEach((el) => el.classList.remove('dragging', 'drop-on'));
});
const internalDrag = (e) => e.dataTransfer && [...e.dataTransfer.types].includes(DND);
function dropTarget(e) {
  if (!dragPayload?.tab) return e.target.closest?.('[data-drop]');
  const tab = e.target.closest?.('#tabs .tab');
  return tab && canMoveTab(dragPayload.tab, qs('a', tab).hash) ? tab : null;
}
document.addEventListener('dragover', (e) => {
  if (!internalDrag(e)) return;
  const t = dropTarget(e);
  qsa('.drop-on').forEach((el) => { if (el !== t) el.classList.remove('drop-on'); });
  if (!t) return;
  if (dragPayload && dragPayload.project && (under(t.dataset.drop, dragPayload.project))) return;
  e.preventDefault();
  e.dataTransfer.dropEffect = 'move';
  t.classList.add('drop-on');
});
document.addEventListener('drop', (e) => {
  if (!internalDrag(e)) return;
  e.preventDefault();
  const t = dropTarget(e);
  qsa('.drop-on').forEach((el) => el.classList.remove('drop-on'));
  if (dragPayload?.tab) {
    const key = dragPayload.tab;
    dragPayload = null;
    if (t) moveTab(key, qs('a', t).hash);
    return;
  }
  let p = dragPayload;
  try { p = JSON.parse(e.dataTransfer.getData(DND)); } catch {}
  if (!t || !p) return;
  const to = t.dataset.drop;
  if (p.slugs) moveFiles(p.slugs, to);
  else if (p.project) moveProject(p.project, to);
});
