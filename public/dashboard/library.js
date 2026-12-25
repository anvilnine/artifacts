// The library: previews and miniatures, projects, trash, tabs, cards and rows, selection, drag.
'use strict';

// Preview pictures are fetched with the CSRF header (the server refuses a cookie-only read of
// one), kept as data: URLs per slug and version (the page's CSP allows data: images, not blob:),
// and loaded only when a card comes near the screen. A new version replaces the old entry.
// Anything that fails shows the drawn miniature instead.
const pvVer = (a) => (a.preview && a.preview.updatedAt) || a.updatedAt || '';
const PV = new Map(); // slug -> { v, url, p }
function loadPreview(slug, v) {
  let e = PV.get(slug);
  if (e && e.v === v) return e.p;
  e = { v, url: '', p: null };
  PV.set(slug, e);
  e.p = fetch('/api/artifacts/' + encodeURIComponent(slug) + '/preview?v=' + encodeURIComponent(v), { headers: csrfHeader(), credentials: 'same-origin' })
    .then((r) => {
      if (!r.ok || !/^image\//.test(r.headers.get('content-type') || '')) throw new Error('preview ' + r.status);
      return r.blob();
    })
    .then(readDataUrl)
    .then((url) => { if (PV.get(slug) !== e) throw new Error('stale'); e.url = url; return url; });
  e.p.catch(() => { if (PV.get(slug) === e) PV.delete(slug); });
  return e.p;
}
function pvImg(a, cls, alt) {
  const e = PV.get(a.slug);
  const cached = e && e.v === pvVer(a) && e.url;
  return `<img class="${cls}" alt="${esc(alt || '')}" decoding="async" data-pv="${esc(a.slug)}" data-v="${esc(pvVer(a))}"${cached ? ` src="${cached}"` : ''}>`;
}
function showPreview(img) {
  loadPreview(img.dataset.pv, img.dataset.v).then((url) => { if (img.isConnected) img.src = url; }, () => pvFail(img));
}
const pvObserver = 'IntersectionObserver' in window
  ? new IntersectionObserver((entries) => { for (const en of entries) if (en.isIntersecting) { pvObserver.unobserve(en.target); showPreview(en.target); } }, { rootMargin: '400px 0px' })
  : null;
function wirePreviews(root) {
  for (const img of qsa('img[data-pv]:not([src])', root)) pvObserver ? pvObserver.observe(img) : showPreview(img);
}

// ---------------------------------------------------------------------------------------------
// Miniatures and stamps
// ---------------------------------------------------------------------------------------------
function hashOf(s) { let h = 7; for (const c of String(s)) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; }
function miniature(a) {
  const h = hashOf(a.slug);
  switch (a.type) {
    case 'html': {
      const bars = [0, 1, 2, 3, 4].map((i) => `<em style="--h:${30 + ((h >>> (i * 3)) % 64)}%"></em>`).join('');
      return `<i class="ln-h"></i><i class="ln s"></i><div class="bars">${bars}</div>`;
    }
    case 'md':
      return `<i class="ln-h"></i><i class="ln"></i><i class="ln m"></i><i class="ln s"></i><i class="ln-h" style="width:38%;height:8px;opacity:.6;margin-top:4px"></i><i class="ln"></i><i class="ln m"></i>`;
    case 'jsx': case 'tsx': {
      const name = (titleOf(a).replace(/[^A-Za-z0-9 ]/g, ' ').split(/\s+/).filter(Boolean).slice(0, 2).map((w) => w[0].toUpperCase() + w.slice(1)).join('') || 'App').slice(0, 14);
      return `<div class="code"><i>export default</i> function\n  ${esc(name)}()${a.type === 'tsx' ? ': JSX.Element' : ''} {\n  return &lt;View\n    {...props} /&gt;\n}</div>`;
    }
    case 'pdf':
      return `<div class="slide"><b>${esc(titleOf(a))}</b><i></i><i style="width:30%"></i><u>PDF</u></div>`;
    case 'bpmn':
      return `<svg class="flow" viewBox="0 0 124 40" aria-hidden="true"><circle cx="7" cy="20" r="5.5"/><path d="M13 20h7"/><rect x="20" y="11" width="24" height="18" rx="3" class="on"/><path d="M44 20h8"/><path d="M61 11l9 9-9 9-9-9z"/><path d="M70 20h8"/><rect x="78" y="11" width="24" height="18" rx="3"/><path d="M102 20h8"/><circle cx="116" cy="20" r="5.5" class="end"/></svg>`;
    case 'redirect': {
      let to = '';
      try { const u = new URL(a.target); to = u.host + (u.pathname === '/' ? '' : u.pathname); } catch { to = a.target || 'somewhere'; }
      return `<div class="go"><b>301</b><span>→ ${esc(to)}</span></div>`;
    }
    case 'zip':
      return `<div class="zipf"><i></i><i></i><b></b></div>`;
    default:
      if (Object.hasOwn(DESKTOP_TYPES, a.type)) return `<div class="phone monitor"><span class="app"></span><span class="get">Get ${a.type.toUpperCase()}</span></div>`;
      if (APP_TYPES.has(a.type)) return `<div class="phone"><span class="app"></span>${a.app && a.app.version ? `<span class="ver">v${esc(a.app.version)}</span>` : '<span class="nm"></span>'}<span class="get">${a.type === 'ipa' ? 'Install' : a.type === 'aab' ? 'Get AAB' : 'Get APK'}</span></div>`;
      return `<i class="ln-h"></i><i class="ln"></i><i class="ln m"></i>`;
  }
}
// The real preview when there is one. A failed load falls back to the miniature (see pvFail).
function pvInner(a) {
  if (a.preview) return `<div class="shotwrap">${pvImg(a, 'shot')}</div>`;
  return miniature(a);
}
function stampsHtml(a, withPublic) {
  let s = '';
  if (a.disabled) s += `<span class="stamp s-disabled">${ic('off')}Disabled</span>`;
  if (a.visibility === 'private' || a.visibility === 'password') s += `<span class="stamp s-${a.visibility}">${ic(a.visibility === 'private' ? 'lock' : 'key')}${VIS[a.visibility]}</span>`;
  else if (withPublic) s += `<span class="stamp s-public">${ic('globe')}Public</span>`;
  if (typeof a.expiresAt === 'string' && a.expiresAt) s += expired(a) ? `<span class="tag-exp gone">Expired ${esc(fmtDate(a.expiresAt))}</span>` : `<span class="tag-exp"><span>Expires in ${timeLeft(a.expiresAt)}<br>${esc(fmtDate(a.expiresAt))}</span></span>`;
  return s;
}
function pvFail(img) {
  if (!img.isConnected) return;
  const a = bySlug(img.dataset.pv || '');
  const slip = img.closest('.fc-slip');
  if (slip) { slip.innerHTML = SLIP_LINES; return; }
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
    if (!SEGMENT_RE.test(s)) return '“' + s + '” needs to start with a letter or digit and use only letters, digits, spaces, dots, dashes and underscores (64 at most).';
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
      if (!e.updatedAt || ts(a.updatedAt) > ts(e.updatedAt)) e.updatedAt = a.updatedAt;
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

async function loadData() {
  const [list, projs, trash] = await Promise.all([
    api('GET', '/api/artifacts'),
    S.projectsApi === false ? Promise.resolve(null) : api('GET', '/api/projects'),
    api('GET', '/api/trash'),
  ]);
  if (!list.ok) {
    if (list.status === 401) return sessionLost();
    if (!S.loaded) S.loadError = errText(list);
    else toast('Could not refresh the list: ' + errText(list), { error: true });
    return false;
  }
  S.items = (Array.isArray(list.data) ? list.data : []).filter((a) => a && a.slug && !S.pendingDeletes.has(a.slug));
  // Only the sidebar asks: without an answer, Trash stays in view rather than hiding files.
  S.trashCount = trash.ok && Array.isArray(trash.data) ? trash.data.length : 1;
  if (projs) {
    if (projs.ok && Array.isArray(projs.data)) { S.projectsApi = true; S.registry = new Set(projs.data.map((p) => p.path).filter(Boolean)); }
    else if (projs.status === 404) { S.projectsApi = false; S.registry = new Set(); }
  }
  deriveProjects();
  if (!S.loaded) resort();
  else for (const a of S.items) if (!S.rank.has(a.slug)) S.rank.set(a.slug, -(++S.rankSeq));
  for (const slug of [...S.sel]) if (!bySlug(slug)) S.sel.delete(slug);
  if (!S.loaded && projs?.ok) {
    for (const [key, tab] of S.tabs) {
      if (tab.path && !S.projects.has(tab.path) && key !== locKey(S.route)) S.tabs.delete(key);
    }
  }
  S.loaded = true;
  return true;
}
function loadErrorHtml() {
  return `<div class="empty-desk"><h2>Could not load your files</h2><p>${esc(S.loadError)}</p><button class="btn" type="button" data-reload>Try again</button></div>`;
}
async function refresh() { if (await loadData() || !S.loaded) renderAll(); }
document.addEventListener('click', (e) => { if (e.target.closest('[data-reload]')) refresh(); });

// Order is decided when the list loads or the sort changes, never by an edit: changing a tag
// does not send the card to the top under the pointer. New files land first.
const SORTS = {
  updated: (a, b) => ts(b.updatedAt) - ts(a.updatedAt),
  created: (a, b) => ts(b.createdAt) - ts(a.createdAt),
  title: (a, b) => titleOf(a).localeCompare(titleOf(b), undefined, { sensitivity: 'base', numeric: true }),
  type: (a, b) => a.type.localeCompare(b.type) || ts(b.updatedAt) - ts(a.updatedAt),
};
function resort() {
  const list = S.items.slice().sort(SORTS[S.sort] || SORTS.updated);
  S.rank = new Map(list.map((a, i) => [a.slug, i]));
}
const byRank = (a, b) => (S.rank.get(a.slug) ?? -1e9) - (S.rank.get(b.slug) ?? -1e9);

async function trashFiles(list) {
  if (!list.length || !await confirmDlg('Move ' + (list.length === 1 ? '“' + titleOf(list[0]) + '”' : plural(list.length, 'file')) + ' to Trash?', 'Links stop working now. Trash reserves each address for 30 days, then deletes the files permanently.', 'Move to Trash', true)) return;
  let failure;
  for (const a of list) {
    const r = await api('POST', '/api/artifacts/' + encodeURIComponent(a.slug) + '/trash', {});
    if (!r.ok) { failure = r; break; }
    S.sel.delete(a.slug);
  }
  if (S.route.name === 'file' && !failure && list.some(a => a.slug === S.route.slug)) { S.detailDirty = false; go('#trash'); }
  await refresh();
  if (failure) toast(errText(failure), { error: true });
  else toast('Moved to Trash.');
}
let trashRequest = 0;
async function loadTrash() {
  const request = ++trashRequest;
  const box = $('trashList');
  box.textContent = 'Loading…';
  const r = await api('GET', '/api/trash');
  if (request !== trashRequest || S.route.name !== 'trash') return;
  if (!r.ok) { box.textContent = errText(r); return; }
  S.trashCount = r.data.length;
  syncViews();
  box.replaceChildren();
  if (!r.data.length) box.textContent = 'Trash is empty.';
  for (const a of r.data) {
    const row = document.createElement('div');
    row.className = 'trash-row';
    row.innerHTML = `<div><b>${esc(titleOf(a))}</b><div class="hint">${esc(a.slug)} · Deletes ${esc(fmtDate(a.purgeAt, true))}</div></div>
        <button class="btn" type="button" data-download aria-label="Download ${esc(titleOf(a))}">${ic('download')}Download</button><button class="btn" type="button" data-restore>Restore</button><button class="btn btn-danger" type="button" data-purge>Delete permanently</button>`;
    row.onclick = async e => {
      const button = e.target.closest('button');
      if (!button) return;
      if (button.hasAttribute('data-download')) {
        const problem = await ownerDownload('trash', a.type === 'zip' ? a.slug + '.zip' : a.slug + (a.type === 'redirect' ? '.txt' : '.' + a.type), a.slug);
        return toast(problem ? 'Could not download ' + titleOf(a) + ': ' + problem : 'Download started.', { error: Boolean(problem) });
      }
      const purge = button.hasAttribute('data-purge');
      const action = purge ? 'Delete permanently' : 'Restore';
      const message = purge ? 'This deletes the file permanently. You cannot undo it.' : 'The same address will use its previous access settings. Old key links stay revoked.';
      if (!await confirmDlg(action + ' “' + titleOf(a) + '”?', message, action, purge)) return;
      const url = '/api/trash/' + encodeURIComponent(a.slug) + (purge ? '' : '/restore') + '?trashedAt=' + encodeURIComponent(a.trashedAt);
      const result = await api(purge ? 'DELETE' : 'POST', url);
      if (!result.ok) return toast(errText(result), { error: true });
      if (purge) forget(a.slug);
      await refresh();
      if (S.route.name === 'trash') await loadTrash();
      toast(purge ? 'Deleted permanently.' : 'Restored the file.');
    };
    box.append(row);
  }
}
$('bTrash').onclick = () => trashFiles(selected());

// ---------------------------------------------------------------------------------------------
// The desk
// ---------------------------------------------------------------------------------------------
const filtering = () => !!(S.q.trim() || S.chips.length);
// Every file that could show here once a filter is on: a project includes its whole subtree.
function inScope(a) {
  const r = S.route;
  if (r.name === 'project') return under(a.project, r.path);
  if (views.has(r.name)) return views.get(r.name).has(a);
  return true;
}
// With no filter a project shows only its own files; its sub-projects show as folders.
const direct = (a) => S.route.name !== 'project' || a.project === S.route.path;
function stateWords(a) {
  const w = [accessText(a).toLowerCase(), VIS[a.visibility] ? a.visibility : 'public'];
  if (a.disabled) w.push('disabled');
  if (expired(a)) w.push('expired');
  return w;
}
function matches(a) {
  const terms = S.q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length) {
    const hay = [a.slug, a.title, a.type, TYPES[a.type], typeof a.target === 'string' ? a.target : '', a.project, ...(a.tags || []), ...stateWords(a), a.description, a.app && a.app.name].filter(Boolean).join(' ').toLowerCase();
    if (!terms.every((t) => hay.includes(t))) return false;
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
const VIS_FILTERS = { public: 'Public', private: 'Private', password: 'Password', expiring: 'Expires within 30 days', expired: 'Expired', disabled: 'Disabled' };
const chipValue = (c) => c.k === 'type' ? TYPES[c.v] || c.v : c.k === 'vis' ? VIS_FILTERS[c.v] : c.k === 'proj' ? pathLabel(c.v) : c.v;

function fillFilters(scope) {
  const types = [...new Set(scope.map((a) => a.type))].sort();
  $('fType').innerHTML = '<option value="">Type</option>' + types.map((t) => `<option value="${esc(t)}">${esc(TYPES[t] || t)}</option>`).join('');
  $('fVis').innerHTML = '<option value="">Access</option>' + Object.entries(VIS_FILTERS).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('');
  const tags = [...new Set(scope.flatMap((a) => a.tags || []))].sort();
  $('fTag').innerHTML = '<option value="">Tag</option>' + tags.map((t) => `<option value="${esc(t)}">${esc(t)}</option>`).join('');
  $('fTag').parentElement.hidden = !tags.length;
  const showProj = S.route.name === 'library' && S.projects.size > 0;
  $('fProjWrap').hidden = !showProj;
  // The full path is the option's name, so two leaves called "Website" can be told apart by ear.
  if (showProj) $('fProj').innerHTML = '<option value="">Project</option>' + allPaths().map((p) => `<option value="${esc(p)}" label="${esc(pathLabel(p))}">${'\u2003'.repeat(depthOf(p) - 1)}${esc(leafOf(p))}</option>`).join('') + '<option value="" data-none="1">No project</option>';
}
function addChip(c) {
  if (!S.chips.some((x) => x.k === c.k && x.v === c.v)) S.chips.push(c);
  refilter();
}
qsa('#filters select').forEach((s) => s.addEventListener('change', () => {
  const opt = s.selectedOptions[0];
  const none = opt && opt.dataset.none;
  if (!s.value && !none) return;
  const c = { k: s.dataset.k, v: none ? '' : s.value };
  s.value = '';
  addChip(c);
  s.focus();
}));
function renderChips() {
  const query = S.q.trim();
  const searchChip = query ? `<span class="chip"><span>Search: ${esc(query)}</span><button type="button" data-rmchip="search" aria-label="Clear search">${ic('x')}</button></span>` : '';
  $('chips').innerHTML = searchChip + S.chips.map((c, i) => `<span class="chip"><span>${esc(CHIP_LABEL[c.k])}: ${esc(chipValue(c))}</span><button type="button" data-rmchip="${i}" aria-label="Remove filter ${esc(CHIP_LABEL[c.k])} ${esc(chipValue(c))}">${ic('x')}</button></span>`).join('')
    + (S.chips.length + Number(!!query) > 1 ? `<button class="btn btn-ghost sm" type="button" data-rmchip="all">Clear all</button>` : '');
}
function clearFilters() { S.chips = []; S.q = ''; $('search').value = ''; refilter(); }
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-rmchip]');
  if (b) {
    if (b.dataset.rmchip === 'all') clearFilters();
    else if (b.dataset.rmchip === 'search') { $('search').value = S.q = ''; refilter(); }
    else { S.chips.splice(+b.dataset.rmchip, 1); refilter(); }
    $('fType').focus();
    return;
  }
  // A tag on a card or a row filters by it.
  const t = e.target.closest('[data-tagf]');
  if (t) { addChip({ k: 'tag', v: t.dataset.tagf }); announce('Showing files tagged ' + t.dataset.tagf); }
});

const tabs = $('tabs');
function fitTabs() {
  const current = qs('[aria-current]', tabs)?.closest('.tab');
  if (!current) return;
  const link = current.getBoundingClientRect(), strip = tabs.getBoundingClientRect();
  if (link.left < strip.left) tabs.scrollLeft += link.left - strip.left;
  else if (link.right > strip.right) tabs.scrollLeft += link.right - strip.right;
}
if ('ResizeObserver' in window) new ResizeObserver(fitTabs).observe(tabs);

const tabStorageKey = () => 'dk-tabs:' + S.user;
function saveTabs() {
  if (!S.loaded) return;
  const saved = [...S.tabs].slice(1).map(([key, tab]) => ({ path: tab.path, view: views.has(key.slice(1)) ? key.slice(1) : undefined, pinned: !!tab.pinned }));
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
function tabActions(anchor, key) {
  const tab = S.tabs.get(key);
  if (!tab || key === '#library') return;
  const order = [...S.tabs.keys()];
  const index = order.indexOf(key);
  function togglePin() {
    tab.pinned = !tab.pinned;
    const rest = order.splice(1);
    order.push(...rest.sort((a,b) => Number(!!S.tabs.get(b).pinned) - Number(!!S.tabs.get(a).pinned)));
    applyTabOrder(order, key);
  }
  const items = [{ head: views.get(key.slice(1))?.label || pathLabel(tab.path) }, { label: tab.pinned ? 'Unpin tab' : 'Pin tab', icon: 'pin', act: togglePin }];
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
    const count = !S.loaded ? undefined : library ? S.items.length : view ? S.items.filter(view.has).length : S.projects.get(path)?.descendants;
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
    history.replaceState(null, '', S.hash);
    for (let p = S.route.path; p; p = parentOf(p)) S.expanded.add(p);
  }
}

// Tags, clickable to filter. Out of the tab order on cards (five stops a card is enough; the
// Tag filter does the same from the keyboard), in it on list rows.
function tagsHtml(a, focusable) {
  const t = a.tags || [];
  if (!t.length) return '';
  return `<div class="ctags">${t.map((x) => `<button class="ctag" type="button" data-tagf="${esc(x)}"${focusable ? '' : ' tabindex="-1"'} title="Show files tagged ${esc(x)}"><span class="sr">Filter by tag </span>#${esc(x)}</button>`).join('')}</div>`;
}
const timeHtml = (v) => `<time datetime="${esc(v || '')}" title="${esc(fmtFull(v))}">${esc(ago(v))}</time>`;
function appLineOf(a) {
  if (Object.hasOwn(DESKTOP_TYPES, a.type)) return TYPES[a.type] + ' · ' + a.type.toUpperCase();
  return a.app ? [a.app.name, a.app.version ? 'v' + a.app.version + (a.app.build && a.app.build !== a.app.version ? ' (' + a.app.build + ')' : '') : '', a.app.id].filter(Boolean).join(' · ') : '';
}
// The second line of a list row, and what a card says in words: where a shortlink goes, which build.
function subLine(a) {
  if (a.type === 'redirect' && typeof a.target === 'string' && a.target) return '→ ' + a.target;
  if (APP_TYPES.has(a.type) && a.app) return appLineOf(a);
  return fileName(a);
}
const inspector = $('inspect');
let sourceRequest;
async function inspectFile(slug) {
  const a = bySlug(slug), index = S.shown.indexOf(slug);
  if (!a || index < 0) return;
  remember(slug);
  sourceRequest?.abort();
  inspector.dataset.slug = slug;
  $('inspectTitle').textContent = titleOf(a);
  $('inspectIndex').textContent = (index + 1) + ' / ' + S.shown.length;
  $('inspectPrev').disabled = $('inspectNext').disabled = S.shown.length < 2;
  $('inspectDetails').href = '#a/' + encodeURIComponent(slug);
  $('inspectLinks').innerHTML = fileActions(a);
  const body = $('inspectBody');
  body.innerHTML = `<p>${esc(pathLabel(a.project))} · ${esc(subLine(a))}</p><p class="hint">${accessHtml(a)} · ${timeHtml(a.updatedAt)}</p>`;
  openDlg(inspector, $('inspectTitle'));
  if (a.disabled || expired(a)) return;
  if (a.preview) {
    body.insertAdjacentHTML('beforeend', pvImg(a, 'shot', titleOf(a)));
    wirePreviews(body);
  } else if (['html','md','jsx','tsx','bpmn'].includes(a.type)) {
    const pre = document.createElement('pre');
    pre.textContent = 'Loading…';
    body.append(pre);
    const request = sourceRequest = new AbortController();
    try {
      const res = await fetch('/api/artifacts/' + encodeURIComponent(slug) + '/source', { headers: csrfHeader(), signal: request.signal });
      if (!res.ok) throw new Error();
      const reader = res.body.getReader();
      const { value } = await reader.read();
      await reader.cancel();
      pre.textContent = new TextDecoder().decode(value?.subarray(0, 4096));
    } catch { pre.textContent = 'Preview unavailable.'; }
  } else {
    body.insertAdjacentHTML('beforeend', `<div class="pv" aria-hidden="true">${miniature(a)}</div>`);
  }
}
function stepPreview(by) {
  const n = S.shown.length;
  if (n) inspectFile(S.shown[(S.shown.indexOf(inspector.dataset.slug) + by + n) % n]);
}
$('inspectPrev').onclick = () => stepPreview(-1);
$('inspectNext').onclick = () => stepPreview(1);
inspector.addEventListener('closed', () => { sourceRequest?.abort(); $('inspectBody').replaceChildren(); $('inspectLinks').replaceChildren(); });
inspector.addEventListener('keydown', e => {
  if (e.altKey || e.ctrlKey || e.metaKey) return;
  if (e.key === ' ' && e.target === $('inspectTitle')) inspector.close();
  else if (['ArrowLeft', 'ArrowUp'].includes(e.key)) stepPreview(-1);
  else if (['ArrowRight', 'ArrowDown'].includes(e.key)) stepPreview(1);
  else return;
  e.preventDefault();
});
$('items').addEventListener('keydown', e => {
  if (e.key !== ' ' || !e.target.matches('.ttl, tr[data-s] .t a')) return;
  e.preventDefault();
  inspectFile(e.target.closest('[data-s]').dataset.s);
});
$('items').addEventListener('click', e => {
  const button = e.target.closest('[data-inspect]');
  if (button) inspectFile(button.dataset.inspect);
});

function accessHtml(a) {
  const date = a.expiresAt ? ` <span class="hint">${expired(a) ? 'on ' + esc(fmtDate(a.expiresAt)) : 'expires in ' + timeLeft(a.expiresAt) + ' · ' + esc(fmtDate(a.expiresAt))}</span>` : '';
  return `<span class="acc ${accessClass(a)}">${ic(accessIcon(a))}${esc(accessText(a))}</span>${date}`;
}
function previewButton(a, cls) {
  return `<button class="${cls}" type="button" data-inspect="${esc(a.slug)}" title="Preview (Space)" aria-label="Preview ${esc(titleOf(a))}" aria-haspopup="dialog">${ic('eye')}</button>`;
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
    if (input.disabled) return;
    input.disabled = true;
    const r = await api('PATCH', '/api/artifacts/' + encodeURIComponent(a.slug), { title });
    if (!r.ok) { input.disabled = false; input.focus(); return toast(errText(r), { error: true }); }
    a.title = title;
    a.updatedAt = new Date().toISOString();
    if (isDesk(S.route)) {
      renderLibrary();
      fileElements.get(a.slug)?.querySelector('.ttl, .t a')?.focus();
    }
    toast('Renamed title');
  };
}
// The browser downloads it, from a one-time address. Turned off and expired files too: they are
// still the owner's.
async function downloadFile(a, button) {
  const done = busy(button, 'Downloading…');
  const name = a.type === 'zip' ? a.slug + '.zip' : a.type === 'redirect' ? a.slug + '.txt' : fileName(a);
  const problem = await ownerDownload('file', name, a.slug);
  done();
  if (problem) toast('Could not download ' + titleOf(a) + ': ' + problem, { error: true });
  else toast('Download started: ' + name);
}
function fileMenu(anchor, a) {
  openMenu(anchor, [
    { head: titleOf(a) },
    { label: 'Preview', icon: 'eye', act: () => { anchor.focus(); inspectFile(a.slug); } },
    { label: 'Details', icon: 'files', act: () => { location.hash = '#a/' + encodeURIComponent(a.slug); } },
    { label: 'Copy link (C)', icon: 'copy', act: () => copyLink(a) },
    ...(navigator.share ? [{ label: 'Share', icon: 'share', act: () => shareFile(a) }] : []),
    { label: 'Open in new tab', icon: 'open', act: () => openFile(a) },
    { label: 'Download', icon: 'download', act: () => downloadFile(a) },
    { label: stars.has(a.slug) ? 'Unstar' : 'Star', icon: 'star', act: () => toggleStar(a) },
    { label: 'Move to Trash', icon: 'trash', act: () => trashFiles([a]) },
    { label: 'Rename title (F2)', icon: 'edit', act: () => renameTitle(a) },
    { label: 'Move to…', icon: 'move', act: async () => {
      const dest = await pickProject('Move ' + titleOf(a), a.project || '');
      if (dest !== null) moveItems([a.slug], dest);
    } },
  ], 'File menu');
}
$('items').addEventListener('contextmenu', e => {
  if (e.target.closest('input')) return;
  const row = e.target.closest('[data-s]');
  if (!row) return;
  e.preventDefault();
  fileMenu(qs('[data-file-menu]', row), bySlug(row.dataset.s));
});
$('items').addEventListener('click', e => {
  const button = e.target.closest('[data-file-menu]');
  if (button) fileMenu(button, bySlug(button.dataset.fileMenu));
});

function fileMenuButton(a) {
  return `<button type="button" class="btn btn-ghost sm ib file-more" data-file-menu="${esc(a.slug)}" aria-label="File menu for ${esc(titleOf(a))}" aria-haspopup="menu" aria-expanded="false">${ic('dots')}</button>`;
}
function fileActions(a) {
  return `<button class="btn" type="button" data-copy="${esc(a.slug)}" aria-label="Copy link to ${esc(titleOf(a))}" title="Copy link">${ic('copy')}</button><button class="btn" type="button" data-open="${esc(a.slug)}" aria-label="Open ${esc(titleOf(a))} in a new tab" title="Open in new tab"${a.disabled || expired(a) ? ' disabled' : ''}>${ic('open')}</button>`;
}
function cardHtml(a) {
  const sel = S.sel.has(a.slug);
  const off = a.disabled || expired(a);
  const proj = a.project ? leafOf(a.project) : 'No project';
  const extra = a.type === 'redirect' && a.target ? ', goes to ' + a.target : APP_TYPES.has(a.type) && a.app ? ', ' + appLineOf(a) : '';
  const sr = ', ' + (TYPES[a.type] || a.type) + ', ' + accessText(a) + (typeof a.expiresAt === 'string' && a.expiresAt && !expired(a) ? ', expires in ' + timeLeft(a.expiresAt) + ', ' + fmtDate(a.expiresAt) : '') + extra;
  const tip = a.type === 'redirect' && a.target ? ` title="${esc('Goes to ' + a.target)}"` : '';
  return `<li class="card${sel ? ' sel' : ''}${off ? ' off' : ''}${S.landed.has(a.slug) ? ' landed' : ''}" data-s="${esc(a.slug)}" draggable="true"><div class="sheet">
      ${fileMenuButton(a)}<span class="fname">${stars.has(a.slug) ? "★ " : ""}${esc(fileName(a))}</span>
      <div class="pv">${pvInner(a)}${a.disabled ? '<span class="hatch"></span>' : ''}<div class="stamps" aria-hidden="true">${stampsHtml(a, true)}</div>${previewButton(a, 'peek')}</div>
      <a class="ttl" href="#a/${encodeURIComponent(a.slug)}"${tip}>${esc(titleOf(a))}<span class="sr">${esc(sr)}</span></a>
      ${tagsHtml(a, false)}
      <div class="foot"><span class="meta"><span class="mp">${esc(proj)} · </span>${timeHtml(a.updatedAt)}</span>
        ${fileActions(a)}
        <label class="pick" title="Select"><input type="checkbox" data-pick="${esc(a.slug)}"${sel ? ' checked' : ''} aria-label="Select ${esc(titleOf(a))}"></label>
      </div></div></li>`;
}
const SLIP_LINES = `<i class="ln-h" style="height:8px"></i><i class="ln"></i><i class="ln m"></i><i class="ln s"></i>`;
function slipHtml(a) {
  return `<div class="fc-slip">${a.preview ? pvImg(a, 'shot') : SLIP_LINES}</div>`;
}
function folderCardHtml(p) {
  const info = S.projects.get(p) || { descendants: 0 };
  const kids = childrenOf(p).length;
  const files = S.items.filter((a) => under(a.project, p)).sort((x, y) => ts(y.updatedAt) - ts(x.updatedAt)).slice(0, 3);
  const meta = info.descendants ? [plural(info.descendants, 'file'), kids ? plural(kids, 'folder') : '', ago(info.updatedAt)].filter(Boolean).join(' · ') : (kids ? plural(kids, 'folder') + ' · no files' : 'Empty');
  return `<li class="fcard" data-drop="${esc(p)}" data-dragproj="${esc(p)}" draggable="true"><div class="fc-in">
      <span class="fc-back" aria-hidden="true"></span>
      <div class="fc-slips" aria-hidden="true">${files.slice().reverse().map(slipHtml).join('')}</div>
      <div class="fc-front"><a class="fc-name" href="${esc(projHash(p))}">${esc(leafOf(p))}<span class="sr">, project, ${esc(meta)}</span></a>
        <div class="fc-meta"><span>${esc(meta)}</span><button class="btn" type="button" data-pmenu="${esc(p)}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for project ${esc(leafOf(p))}">${ic('dots')}</button></div>
      </div></div></li>`;
}
function rowHtml(a) {
  const sel = S.sel.has(a.slug);
  return `<tr class="${sel ? 'sel' : ''}" data-s="${esc(a.slug)}">
      <td><label class="pick" title="Select"><input type="checkbox" data-pick="${esc(a.slug)}"${sel ? ' checked' : ''} aria-label="Select ${esc(titleOf(a))}"></label></td>
      <td class="t">${fileMenuButton(a)}${stars.has(a.slug) ? "★ " : ""}<a href="#a/${encodeURIComponent(a.slug)}">${esc(titleOf(a))}</a><div class="sub" title="${esc(subLine(a))}">${esc(subLine(a))}</div>${tagsHtml(a, true)}</td>
      <td class="c-type"><span class="ty">${esc(a.type)}</span></td>
      <td class="c-proj">${esc(a.project ? pathLabel(a.project) : '')}</td>
      <td class="access">${accessHtml(a)}</td>
      <td class="c-upd">${timeHtml(a.updatedAt)}</td>
      <td class="act">${previewButton(a, 'btn')}${fileActions(a)}</td>
    </tr>`;
}
function folderRowHtml(p) {
  const info = S.projects.get(p) || { descendants: 0 };
  return `<tr data-fold="${esc(p)}" data-drop="${esc(p)}"><td></td><td class="t"><a class="fold" href="${esc(projHash(p))}">${ic('folder')}${esc(leafOf(p))}</a><div class="sub">${esc(plural(info.descendants, 'file'))}</div></td><td class="c-type"><span class="ty">folder</span></td><td class="c-proj"></td><td></td><td class="c-upd">${timeHtml(info.updatedAt)}</td><td class="act"><button class="btn" type="button" data-pmenu="${esc(p)}" aria-haspopup="menu" aria-expanded="false" aria-label="Actions for project ${esc(leafOf(p))}">${ic('dots')}</button></td></tr>`;
}

// Keep the whole scope in sort order, but draw each file only when it first becomes visible.
const deskKey = () => locKey(S.route) + '|' + S.view;
const fileElements = new Map();
let deskFiles = [];
function setDensity(dense) {
  $('density').setAttribute('aria-pressed', String(dense));
  $('items').classList.toggle('dense', dense);
}
setDensity(store.get('dk-dense') === 'true');
$('density').onclick = () => {
  const dense = !$('items').classList.contains('dense');
  setDensity(dense);
  store.set('dk-dense', String(dense));
};
function renderLibrary() {
  const r = S.route;
  const scope = S.items.filter(inScope);
  const box = qs('#items');
  box.dataset.built = '';
  fileElements.clear();
  deskFiles = [];
  // Head
  if (r.name === 'project') {
    const info = S.projects.get(r.path);
    $('libTitle').textContent = leafOf(r.path);
    if (!info) {
      $('libSub').textContent = 'This project does not exist, or it was renamed.';
    } else {
      const here = info.count, deeper = info.descendants - info.count;
      $('libSub').textContent = [plural(here, 'file') + ' here', deeper ? plural(deeper, 'more file') + ' in sub-projects' : '', info.updatedAt ? 'updated ' + ago(info.updatedAt) : ''].filter(Boolean).join(' · ');
    }
  } else if (views.has(r.name)) {
    $('libTitle').textContent = views.get(r.name).label;
    $('libSub').textContent = views.get(r.name).hint.replace(/\.$/, '');
  } else {
    $('libTitle').textContent = 'Library';
    const soon = S.items.filter(expiring).length;
    $('libSub').textContent = [plural(S.items.length, 'file'), S.projects.size ? plural(S.projects.size, 'project') : '', soon ? plural(soon, 'link') + ' expiring within 30 days' : ''].filter(Boolean).join(' · ');
  }
  $('density').hidden = S.view !== 'grid';
  const searchScope = r.name === 'project' ? pathLabel(r.path) + ' and sub-projects' : views.get(r.name)?.label || 'All files';
  $('search').placeholder = r.name === 'project' ? 'Search ' + leafOf(r.path) + ' and below' : 'Search ' + searchScope;
  $('search').title = 'Search ' + searchScope;
  $('search').setAttribute('aria-label', $('search').title);
  $('libSub').textContent += currentProject() ? ' · Upload to ' + pathLabel(currentProject()) : ' · Uploads start with no project';
  // No counts before the list has arrived, or when it never did.
  if (!S.loaded) $('libSub').textContent = '';
  $('projMenuBtn').hidden = r.name !== 'project' || !S.projects.has(r.path);
  renderTabs();
  fillFilters(scope);
  $('sort').hidden = r.name === 'recent';
  $('sort').value = S.sort;
  qsa('input[name=view]').forEach((x) => { x.checked = x.value === S.view; });
  if (!S.loaded) { renderChips(); $('count').textContent = ''; box.innerHTML = S.loadError ? loadErrorHtml() : `<ul class="desk" aria-busy="true">${'<li class="skel"></li>'.repeat(6)}</ul>`; return; }
  if (r.name === 'project' && !S.projects.has(r.path)) {
    renderChips();
    $('count').textContent = '';
    box.innerHTML = `<div class="empty-desk"><h2>Nothing at this address</h2><p>The project may have been renamed or deleted.</p><a class="btn" href="#library">${ic('back')}Back to the library</a></div>`;
    S.shown = [];
    syncBulk();
    return;
  }
  deskFiles = scope.sort(r.name === 'recent' ? (a,b) => recent.indexOf(a.slug) - recent.indexOf(b.slug) : byRank);
  const folders = r.name === 'project' ? childrenOf(r.path) : [];
  let html = '';
  if (S.view === 'grid') {
    if (folders.length) html += `<div data-sec="folders"><p class="sec-label">Sub-projects</p><ul class="desk" aria-label="Sub-projects">${folders.map(folderCardHtml).join('')}${depthOf(r.path) < 4 ? `<li><button class="addfolder" type="button" data-newproj="${esc(r.path)}">${ic('folder-plus')}New sub-project</button></li>` : ''}</ul></div><p class="sec-label" data-sec="fileslabel">Files</p>`;
    html += `<ul class="desk" aria-label="Files" data-sec="files"></ul>`;
    if (folders.length) html += `<p class="hint" data-sec="nofiles" style="text-align:center;padding:8px 0 4px">No files at this level. Open a sub-project, or drop files here to publish them into ${esc(leafOf(r.path))}.</p>`;
  } else {
    html = `<div class="tbl-wrap" data-sec="files"><table class="tbl"><caption class="sr">Files</caption><thead><tr><th><label class="pick" title="Select all"><input type="checkbox" data-pickall aria-label="Select all files shown"></label></th><th>Title</th><th class="c-type">Type</th><th class="c-proj">Project</th><th>Access</th><th class="c-upd">Updated</th><th><span class="sr">Actions</span></th></tr></thead><tbody>${folders.map(folderRowHtml).join('')}</tbody></table></div>`;
  }
  html += `<div data-sec="empty" hidden></div>`;
  box.innerHTML = html;
  box.dataset.built = deskKey();
  wirePreviews(box);
  applyFilter();
  S.landed.clear();
}
// Show what the search and chips let through, in place, and keep the selection to it: a bulk
// action or a drag never reaches a file the person cannot see.
function applyFilter() {
  const r = S.route;
  const box = qs('#items');
  const filt = filtering();
  const files = qs(S.view === 'grid' ? 'ul[data-sec="files"]' : 'tbody', box);
  const vis = new Set();
  let total = 0;
  let html = '';
  // Insert each run of new matches before the next existing file, after any folder rows.
  function insertFiles(before) {
    if (!html) return;
    const template = document.createElement('template');
    template.innerHTML = html;
    const batch = template.content;
    for (const el of batch.children) fileElements.set(el.dataset.s, el);
    wirePreviews(batch);
    files.insertBefore(batch, before);
    html = '';
  }
  for (const a of deskFiles) {
    // A bulk move can change a file's project before the next redraw.
    const here = inScope(a) && (filt || direct(a));
    if (here) total++;
    const on = here && (!filt || matches(a));
    if (on) vis.add(a.slug);
    const el = fileElements.get(a.slug);
    if (el) {
      insertFiles(el);
      el.hidden = !on;
    } else if (on) {
      html += S.view === 'grid' ? cardHtml(a) : rowHtml(a);
    }
  }
  insertFiles(null);
  const shown = [...vis];
  S.shown = shown;
  const folders = r.name === 'project' && !filt ? childrenOf(r.path) : [];
  const sec = (n) => qs(`[data-sec="${n}"]`, box);
  const showSec = (n, on) => { const el = sec(n); if (el) el.hidden = !on; };
  qsa('tr[data-fold]', box).forEach((tr) => { tr.hidden = !folders.length; });
  showSec('folders', !!folders.length);
  showSec('fileslabel', !!folders.length && !!shown.length);
  showSec('nofiles', !!folders.length && !shown.length);
  showSec('files', !!shown.length || (S.view === 'list' && !!folders.length));
  const empty = sec('empty');
  const none = !shown.length && !folders.length;
  if (empty) {
    empty.hidden = !none;
    if (none) {
      if (filt) empty.innerHTML = `<div class="empty-desk"><h2>No files match</h2><p>Nothing here matches ${S.q.trim() ? '“' + esc(S.q.trim()) + '”' : 'these filters'}${r.name === 'project' ? ' in this project or below it' : ''}.</p><button class="btn" type="button" data-rmchip="all">Clear search and filters</button></div>`;
      else if (r.name === 'project') empty.innerHTML = `<div class="empty-desk"><h2>An empty folder</h2><p>${matchMedia('(max-width: 760px)').matches ? 'Publish a file here with New file, or move files in from the library.' : 'Drop files anywhere on this page to publish them here, or drag files onto this project in the rail.'}</p><div class="acts-row" style="justify-content:center"><button class="btn btn-blue" type="button" data-new>${ic('plus')}New file</button>${depthOf(r.path) < 4 ? `<button class="btn" type="button" data-newproj="${esc(r.path)}">${ic('folder-plus')}New sub-project</button>` : ''}</div></div>`;
      else if (views.has(r.name)) empty.innerHTML = `<div class="empty-desk"><h2>Nothing here yet</h2><a href="#library">All files</a></div>`;
      else empty.innerHTML = `<div class="empty-desk"><h2>Nothing here yet</h2><p>Drop files anywhere on this page to publish them.</p><button class="btn btn-blue" type="button" data-new>${ic('plus')}New file</button></div>`;
    } else empty.innerHTML = '';
  }
  let dropped = 0;
  for (const slug of S.sel) {
    if (vis.has(slug)) continue;
    S.sel.delete(slug);
    dropped++;
    markPicked(slug);
  }
  if (dropped && S.sel.size) announce(plural(S.sel.size, 'file') + ' still selected; the filter hides the rest.');
  $('count').textContent = filt ? 'Showing ' + shown.length + ' of ' + total : plural(total, 'file') + (folders.length ? ' · ' + plural(folders.length, 'folder') : '');
  renderChips();
  syncBulk();
}
// A filter change: in place when the desk on screen is the one for this place and view.
function refilter() {
  if (S.loaded && qs('#items').dataset.built === deskKey()) applyFilter();
  else renderLibrary();
}
let searchTimer = null;
$('search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => { S.q = $('search').value; refilter(); }, 160);
});
$('search').addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('search').value) { e.preventDefault(); e.stopPropagation(); clearTimeout(searchTimer); $('search').value = ''; S.q = ''; refilter(); }
});
$('sort').addEventListener('change', () => { S.sort = $('sort').value; store.set('dk-sort', S.sort); resort(); renderLibrary(); announce('Sorted by ' + $('sort').selectedOptions[0].textContent); });
qsa('input[name=view]').forEach((x) => x.addEventListener('change', () => { S.view = x.value; store.set('dk-view', S.view); renderLibrary(); }));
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
  const pm = e.target.closest('[data-pmenu]');
  if (pm) { projectMenu(pm, pm.dataset.pmenu); return; }
  const np = e.target.closest('[data-newproj]');
  if (np) newProject(np.dataset.newproj || '');
});
$('projMenuBtn').addEventListener('click', () => projectMenu($('projMenuBtn'), S.route.path));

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
    const back = fileElements.get(lastPick)?.querySelector('[data-pick]');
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
function syncBulk() {
  const n = S.sel.size;
  const on = !!n && isDesk(S.route) && !$('vLibrary').hidden;
  $('bulk').hidden = !on;
  document.body.classList.toggle('has-bulk', on);
  $('selCount').textContent = plural(n, 'file') + ' selected';
  const pa = qs('[data-pickall]');
  if (pa) {
    const shown = S.shown || [];
    pa.checked = !!shown.length && shown.every((s) => S.sel.has(s));
    pa.indeterminate = !pa.checked && shown.some((s) => S.sel.has(s));
  }
}
// What a bulk action acts on: the files that are both selected and on screen.
const selected = () => { const vis = new Set(S.shown || []); return S.items.filter((a) => S.sel.has(a.slug) && vis.has(a.slug)); };
$('bClear').addEventListener('click', () => { clearSelection(); announce('Selection cleared.'); $('search').focus(); });
$('bCopy').addEventListener('click', () => {
  const picked = selected(), list = picked.filter((a) => !a.disabled && !expired(a));
  if (!list.length) return toast('Disabled and expired files have no working link to copy.', { error: true });
  const lines = (urls) => urls.length === 1 ? urls[0] : list.map((a, i) => titleOf(a) + (a.app && a.app.version ? ' ' + a.app.version + (a.app.build && a.app.build !== a.app.version ? ' (' + a.app.build + ')' : '') : '') + '\n' + urls[i]).join('\n\n');
  let text = '';
  const p = Promise.all(list.map((a) => a.visibility === 'private' ? mintLink(a) : canonicalLink(a))).then((urls) => (text = lines(urls)));
  copyText(p).then((ok) => {
    if (ok) {
      const left = picked.length - list.length;
      if (S.limits.mode === 'closed') return toast(plural(list.length, 'link') + ' copied, but links do not open while ' + closedWhat() + ' is closed.');
      return toast([plural(list.length, 'link') + ' copied.',
        list.some((a) => a.visibility === 'private') && 'Anyone with a private link can open that file.',
        list.some((a) => a.visibility === 'password') && 'Send passwords separately.',
        left && plural(left, 'disabled or expired file') + ' left out.'].filter(Boolean).join(' '));
    }
    if (text) return copyByHand(text, 'Links');
    p.catch((err) => toast(err.message + '. No links were copied. Try again.', { error: true }));
  });
});
$('bMove').addEventListener('click', async () => {
  const list = selected();
  const to = await pickProject('Move ' + plural(list.length, 'file'), sharedProject(list));
  if (to !== null) moveItems(list.map((a) => a.slug), to);
});
$('bTag').addEventListener('click', async () => {
  const list = selected();
  const box = document.createElement('div');
  const tags = [...new Set(S.items.flatMap((a) => a.tags || []))].sort();
  box.innerHTML = `<label class="field"><span>Tag</span><input type="text" list="bulkTags" autocapitalize="none" spellcheck="false" placeholder="e.g. launch"><span class="hint">Lowercase letters, digits and dashes. Added to every selected file; their other tags stay.</span></label><datalist id="bulkTags">${tags.map((t) => `<option value="${esc(t)}">`).join('')}</datalist>`;
  const input = qs('input', box);
  const tag = await ask({ title: 'Tag ' + plural(list.length, 'file'), node: box, read: () => cleanTag(input.value), okText: 'Add tag', focus: input, validate: (v) => v ? '' : 'Type a tag first.' });
  if (!tag) return;
  const results = await patchMany(list.filter((a) => !(a.tags || []).includes(tag)), (a) => ({ tags: [...(a.tags || []), tag] }));
  reportMany(results, 'Tagged ' + plural(list.length, 'file') + ' “' + tag + '”.');
});
$('bVis').addEventListener('click', async () => {
  const list = selected();
  const v = await ask({ title: 'Who can open ' + plural(list.length, 'file') + '?', choices: [
    { value: 'private', label: 'Private', desc: 'Only people you send a key link to. Each link works for 30 days unless the server says otherwise.' },
    { value: 'password', label: 'Password', desc: 'Anyone with the address and one shared password.' },
    { value: 'public', label: 'Public', desc: 'Anyone with the address. Never listed or indexed.' },
  ], okText: 'Change access' });
  if (!v) return;
  let body = { visibility: v };
  if (v === 'password') {
    const pw = await ask({ title: 'Set one password for ' + plural(list.length, 'file'), input: { label: 'Password', type: 'password', autocomplete: 'new-password' }, okText: 'Protect', validate: (x) => x ? '' : 'A password is needed.' });
    if (!pw) return;
    body.password = pw;
  }
  if (v === 'public' && list.some(gated) && !(await confirmDlg('Make ' + plural(list.length, 'file') + ' public?', 'Anyone with a bare address can open them. Links you already sent keep working.', 'Make public'))) return;
  const results = await patchMany(list, () => body, () => ({ visibility: v }));
  reportMany(results, plural(list.length, 'file') + ' set to ' + VIS[v] + '.');
});
$('bDisable').addEventListener('click', async () => {
  const list = selected().filter((a) => !a.disabled);
  if (!list.length) return toast('Every selected file is already disabled.');
  const results = await patchMany(list, () => ({ disabled: true }), () => ({ disabled: true }));
  const done = list.filter((a, i) => results[i].ok);
  reportMany(results, plural(done.length, 'file') + ' disabled. Their links answer “nothing here” until you enable them.', done.length ? async () => {
    const back = await patchMany(done, () => ({ disabled: false }), () => ({ disabled: undefined }));
    reportMany(back, plural(done.length, 'file') + ' enabled again.');
  } : null);
});
$('bDelete').addEventListener('click', async () => {
  const list = selected();
  if (!(await confirmDlg('Delete ' + plural(list.length, 'file') + '?', 'Their links stop working for everyone and the files are removed from this server. You can undo for a few seconds.', 'Delete ' + plural(list.length, 'file'), true))) return;
  S.sel.clear();
  // The bar goes away under the keyboard: focus moves to Undo, which holds the timer while it
  // has focus, so a keyboard user can take it back.
  const row = deleteLater(list);
  const u = row && qs('[data-u]', row);
  if (u) setTimeout(() => u.focus(), 40);
});
const sharedProject = (list) => { const ps = [...new Set(list.map((a) => a.project || ''))]; return ps.length === 1 ? ps[0] : null; };
const cleanTag = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/^-+/, '').slice(0, 32);

// PATCH a batch, a few at a time, applying each change locally as it lands. Order stays put.
async function patchMany(list, bodyFor, localFor) {
  const results = new Array(list.length);
  let i = 0;
  const worker = async () => {
    while (i < list.length) {
      const k = i++;
      const a = list[k];
      const r = await api('PATCH', '/api/artifacts/' + encodeURIComponent(a.slug), bodyFor(a));
      results[k] = r;
      if (r.ok) Object.assign(a, localFor ? localFor(a) : bodyFor(a), { updatedAt: new Date().toISOString() });
    }
  };
  await Promise.all([worker(), worker(), worker(), worker()]);
  deriveProjects();
  renderAll();
  return results;
}
function reportMany(results, okMsg, undo) {
  const bad = results.filter((r) => !r.ok);
  if (!bad.length) return toast(okMsg, undo ? { action: undo } : undefined);
  toast((results.length - bad.length) + ' of ' + results.length + ' changed. ' + errText(bad[0]), { error: true });
}

// Delete with a grace period: the cards go now, the DELETE goes when Undo has had its chance.
// A second delete inside the window joins the first, so one Undo brings both back. Leaving the
// page sends whatever is still waiting, so nothing is half-deleted.
let delBatch = null; // { list, row }
async function sendDeletes(list) {
  const failed = [];
  for (const a of list) {
    if (!S.pendingDeletes.has(a.slug)) continue;
    const r = await api('DELETE', '/api/artifacts/' + encodeURIComponent(a.slug));
    S.pendingDeletes.delete(a.slug);
    if (r.ok) forget(a.slug);
    if (!r.ok && r.status !== 404) failed.push([a, r]);
  }
  if (failed.length) {
    for (const [a] of failed) S.items.push(a);
    deriveProjects();
    renderAll();
    toast('Could not delete ' + plural(failed.length, 'file') + ': ' + errText(failed[0][1]), { error: true });
  }
}
function deleteLater(list) {
  const slugs = new Set(list.map((a) => a.slug));
  S.items = S.items.filter((a) => !slugs.has(a.slug));
  for (const a of list) S.pendingDeletes.set(a.slug, a);
  deriveProjects();
  renderAll();
  if (delBatch && !delBatch.row._finished) {
    // Retire the old row without sending: its files ride in the new batch.
    delBatch.row._finished = true;
    clearTimeout(delBatch.row._timer);
    delBatch.row.remove();
    list = delBatch.list.concat(list);
  }
  const batch = { list };
  const msg = (list.length === 1 ? '“' + titleOf(list[0]) + '”' : plural(list.length, 'file')) + ' deleted.';
  batch.row = undoToast(msg, () => {
    if (delBatch === batch) delBatch = null;
    for (const a of batch.list) { S.pendingDeletes.delete(a.slug); if (!bySlug(a.slug)) S.items.push(a); }
    deriveProjects();
    renderAll();
    toast('Restored ' + (batch.list.length === 1 ? '“' + titleOf(batch.list[0]) + '”' : plural(batch.list.length, 'file')) + '.');
  }, { onLapse: () => { if (delBatch === batch) delBatch = null; sendDeletes(batch.list); } });
  delBatch = batch;
  return batch.row;
}
// Send the waiting deletes that match now (a project about to be deleted needs them gone).
async function flushDeletes(pick) {
  const now = [...S.pendingDeletes.values()].filter(pick);
  if (!now.length) return;
  if (delBatch) {
    delBatch.list = delBatch.list.filter((a) => !now.includes(a));
    if (!delBatch.list.length) { delBatch.row._finished = true; clearTimeout(delBatch.row._timer); delBatch.row.remove(); delBatch = null; }
  }
  await sendDeletes(now);
}
addEventListener('pagehide', () => {
  for (const slug of S.pendingDeletes.keys()) api('DELETE', '/api/artifacts/' + encodeURIComponent(slug), undefined, { keepalive: true });
  S.pendingDeletes.clear();
});

// ---------------------------------------------------------------------------------------------
// Moving and project actions
// ---------------------------------------------------------------------------------------------
async function moveItems(slugs, to) {
  const list = slugs.map(bySlug).filter((a) => a && (a.project || '') !== to);
  if (!list.length) return toast('Already in ' + pathLabel(to) + '.');
  const before = new Map(list.map((a) => [a.slug, a.project || '']));
  const results = await patchMany(list, () => ({ project: to }), () => ({ project: to || undefined }));
  const moved = list.filter((a, i) => results[i].ok);
  reportMany(results, 'Moved ' + (moved.length === 1 ? '“' + titleOf(moved[0]) + '”' : plural(moved.length, 'file')) + ' to ' + pathLabel(to) + '.', moved.length ? async () => {
    const back = await patchMany(moved, (a) => ({ project: before.get(a.slug) }), (a) => ({ project: before.get(a.slug) || undefined }));
    reportMany(back, 'Moved back.');
  } : null);
}

// A list of every project, radio buttons, plus "new project inside the one picked".
function pickProject(title, current, opts) {
  opts = opts || {};
  const box = document.createElement('div');
  const name = 'pp' + Math.random().toString(36).slice(2, 7);
  const rows = [['', 'No project', 0], ...allPaths().map((p) => [p, leafOf(p), depthOf(p) - 1])];
  box.innerHTML = `<ul class="plist" role="radiogroup" aria-label="Projects">${rows.filter(([p]) => !(opts.excludeRoot && p === '')).map(([p, n, d]) => {
      const dis = opts.disable && opts.disable(p);
      return `<li><label style="padding-left:${10 + d * 18}px"><input type="radio" name="${name}" value="${esc(p)}"${p === current ? ' checked' : ''}${dis ? ' disabled' : ''}>${ic(p ? 'folder' : 'files')}<span class="nm">${esc(opts.rootLabel && p === '' ? opts.rootLabel : n)}</span></label></li>`;
    }).join('')}</ul>
    <label class="field"><span>Or a new project inside the one picked</span><input type="text" placeholder="Name" autocomplete="off"></label>`;
  const input = qs('input[type=text]', box);
  const read = () => {
    const base = (qs('input:checked', box) || {}).value || '';
    const extra = normPath(input.value);
    return extra ? normPath((base ? base + '/' : '') + extra) : (qs('input:checked', box) ? base : null);
  };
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
      <label class="field"><span>Name</span><input type="text" autocomplete="off" maxlength="64" placeholder="e.g. Website"><span class="hint">Letters, digits, spaces, dots, dashes and underscores.</span></label>`;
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
    const offer = () => confirmDlg('Move everything into ' + pathLabel(to) + '?', pathLabel(to) + ' already exists. Its files stay, and everything in ' + pathLabel(from) + ' joins them. Links to the files do not change.', 'Merge into it');
    let merge = false;
    if (S.projects.has(to)) { if (!(await offer())) return false; merge = true; }
    let r = await api('POST', '/api/projects/rename', merge ? { from, to, merge } : { from, to });
    if (r.status === 409 && !merge && /merge/i.test(errText(r))) {
      if (!(await offer())) return false;
      r = await api('POST', '/api/projects/rename', { from, to, merge: true });
    }
    if (!r.ok) { toast(errText(r), { error: true }); return false; }
  } else {
    const list = S.items.filter((a) => under(a.project, from));
    const results = await patchMany(list, (a) => ({ project: to + a.project.slice(from.length) }));
    if (results.some((r) => !r.ok)) { reportMany(results, ''); return false; }
    for (const p of [...S.localFolders]) if (under(p, from)) { S.localFolders.delete(p); S.localFolders.add(to + p.slice(from.length)); }
  }
  for (const p of [...S.expanded]) if (under(p, from)) { S.expanded.delete(p); S.expanded.add(to + p.slice(from.length)); }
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
function projectMenu(anchor, p) {
  const info = S.projects.get(p);
  if (!info) return;
  openMenu(anchor, [
    { head: pathLabel(p) },
    { label: 'Open', icon: 'folder', act: () => { location.hash = projHash(p); } },
    ...(depthOf(p) < 4 ? [{ label: 'New sub-project', icon: 'folder-plus', act: () => newProject(p) }] : []),
    { label: 'Rename', icon: 'edit', act: async () => {
      const name = await ask({ title: 'Rename ' + leafOf(p), body: 'Everything inside keeps its place. Links to the files do not change.', input: { label: 'Name', value: leafOf(p), maxlength: 64 }, okText: 'Rename',
        validate: (v) => { const to = normPath((parentOf(p) ? parentOf(p) + '/' : '') + v.replace(/\//g, ' ')); return pathError(to) || (!S.projectsApi && to !== p && S.projects.has(to) ? pathLabel(to) + ' already exists.' : ''); } });
      if (name === null) return;
      const to = normPath((parentOf(p) ? parentOf(p) + '/' : '') + name.replace(/\//g, ' '));
      if (await renameProject(p, to)) toast('Renamed to ' + leafOf(to) + '.');
    } },
    { label: 'Move to…', icon: 'move', act: async () => {
      const dest = await pickProject('Move ' + leafOf(p), parentOf(p), { rootLabel: 'Top level', okText: 'Move', disable: (q) => under(q, p) || depthOf(q) + 1 + maxDepthBelow(p) > 4 });
      if (dest !== null) moveProject(p, dest);
    } },
    { sep: true },
    { label: 'Delete', icon: 'trash', danger: true, act: async () => {
      if (info.descendants) return ask({ title: leafOf(p) + ' is not empty', body: 'It holds ' + plural(info.descendants, 'file') + '. Move or delete them first; a project is only deleted once nothing is inside.', noOk: true, cancelText: 'OK' });
      // Files deleted a moment ago are still on the server until their Undo runs out. Say so,
      // and send those deletes first, or the server would count them and refuse.
      const pend = [...S.pendingDeletes.values()].filter((a) => under(a.project, p)).length;
      const body = (childrenOf(p).length ? 'Its empty sub-projects go with it.' : 'It is empty, so no file is touched.') + (pend ? ' The ' + plural(pend, 'file') + ' you just deleted from it go for good now, with no Undo.' : '');
      if (!(await confirmDlg('Delete ' + leafOf(p) + '?', body, 'Delete project', true))) return;
      await flushDeletes((a) => under(a.project, p));
      if (S.projectsApi) {
        const r = await api('DELETE', '/api/projects?path=' + encodeURIComponent(p));
        // 404: it went with its last file (a folder that only a file kept alive).
        if (!r.ok && r.status !== 404) return toast(errText(r), { error: true });
      }
      for (const q of [...S.localFolders]) if (under(q, p)) S.localFolders.delete(q);
      await loadData();
      for (const [key, tab] of S.tabs) if (under(tab.path, p)) S.tabs.delete(key);
      toast('Deleted ' + leafOf(p) + '.');
      if (S.route.name === 'project' && under(S.route.path, p)) location.hash = parentOf(p) ? projHash(parentOf(p)) : '#library';
      else renderAll();
    } },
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
  if (p.slugs) moveItems(p.slugs, to);
  else if (p.project) moveProject(p.project, to);
});
