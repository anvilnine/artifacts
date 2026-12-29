// Theme, routes and views, the sidebar tree, opening the command palette and the account menu.
'use strict';

// ---------------------------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------------------------
const isDark = () => document.documentElement.dataset.theme === 'dark';
// The look chosen here, else the one that came with the sign-in ticket, else '' for the device's.
// "Match device" is stored as a choice of its own, so no ticket overrules it.
function chosenTheme() {
  const t = store.get('dk-theme', null) ?? store.get('dk-door-theme', null);
  return t === 'light' || t === 'dark' ? t : '';
}
function syncTheme() {
  qsa('[data-theme-toggle]').forEach((b) => {
    b.setAttribute('aria-label', isDark() ? 'Switch to light theme' : 'Switch to dark theme');
    qs('use', b).setAttribute('href', isDark() ? '#i-sun' : '#i-moon');
  });
  document.dispatchEvent(new Event('themechange'));
}
function setTheme(t) {
  document.documentElement.dataset.theme = t;
  store.set('dk-theme', t);
  syncTheme();
}
const toggleTheme = () => setTheme(isDark() ? 'light' : 'dark');
qsa('[data-theme-toggle]').forEach((b) => b.addEventListener('click', toggleTheme));
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
  if (chosenTheme()) return;
  document.documentElement.dataset.theme = e.matches ? 'dark' : 'light';
  syncTheme();
});
syncTheme();

// The product name: the operator's when set, Dropkiln otherwise (the server fills it in).
const PRODUCT = ((qs('[data-product]') || {}).textContent || '').trim() || 'Dropkiln';

// ---------------------------------------------------------------------------------------------
// Routes: #library  #project/<path>  #unfiled  #a/<slug>  #connect  #settings[/<section>]
// ---------------------------------------------------------------------------------------------
const views = new Map([
  ['answers', { label: 'Answers', icon: 'note', hint: 'Files with answers. New ones first.', has: a => a.feedbackCount > 0 }],
  ['recent', { label: 'Recent', icon: 'history', hint: 'Last 50 files opened or previewed in this browser.', has: a => recent.includes(a.slug) }],
  ['starred', { label: 'Starred', icon: 'star', hint: 'Files starred from the file menu in this browser.', has: a => stars.has(a.slug) }],
  ['unfiled', { label: 'No project', icon: 'inbox', hint: 'Files without a project.', has: a => !a.project }],
  ['expiring', { label: 'Ends soon', icon: 'hourglass', hint: 'Files and sent links that end soon.', has: endsSoon }],
  ['disabled', { label: 'Turned off', icon: 'off', hint: 'Turn a file on to make its link work again.', has: a => a.disabled }],
  // Where "Make room" leads at the file limit. Not a view to browse to, so it is listed nowhere.
  ['room', { label: 'Make room', icon: 'trash', hint: 'Move files to Trash to free places under the file limit.', has: () => true, quiet: true }],
]);
let recent = [], stars = new Set();
function savedSlugs(name) {
  try { return JSON.parse(store.get(name + S.user, '[]')).filter(s => typeof s === 'string' && SLUG_RE.test(s)); }
  catch { return []; }
}
function saveLists() {
  store.set('dk-stars:' + S.user, JSON.stringify([...stars]));
  store.set('dk-recent:' + S.user, JSON.stringify(recent));
}
function remember(slug) {
  recent = [slug, ...recent.filter(s => s !== slug)].slice(0, 50);
  saveLists();
}
function forget(slug, replacement) {
  recent = recent.flatMap(s => s !== slug ? [s] : replacement ? [replacement] : []);
  if (stars.delete(slug) && replacement) stars.add(replacement);
  saveLists();
}
function toggleStar(a) {
  if (!stars.delete(a.slug)) stars.add(a.slug);
  saveLists();
  syncViews();
  renderLibrary();
  (fileElements.get(a.slug)?.querySelector('[data-file-menu]') || $('search')).focus();
}

// "Answers" stands by Library, not among these: it is there only while something is unread.
$('railViews').innerHTML = [...views, ['trash', { label: 'Trash', icon: 'trash' }]].filter(([key]) => key !== 'answers').map(([key, view]) =>
  `<a href="#${key}" data-r="${key}" title="${view.label}"${key === 'unfiled' ? ' data-drop=""' : ''} hidden>${ic(view.icon)}<span>${view.label}</span></a>`).join('');

// The sidebar shows only what holds something: a new owner sees Library, Connect, Help and
// Settings. The view on screen stays, so its link never vanishes from under the person.
function syncViews() {
  const has = { trash: S.trashCount > 0 };
  for (const [key, view] of views) has[key] = !view.quiet && S.items.some(view.has);
  // "No project" means something only once there are projects.
  has.unfiled = has.unfiled && S.projects.size > 0;
  let shown = 0;
  for (const a of qsa('[data-r]', $('railViews'))) {
    a.hidden = !has[a.dataset.r] && S.route.name !== a.dataset.r;
    if (!a.hidden) shown++;
  }
  $('viewsFold').hidden = !shown;
  $('sidebar').classList.toggle('bare', S.loaded && !S.items.length && !S.projects.size);
}
// A short window folds the views away, unless one of them is open.
$('viewsFold').addEventListener('click', () => {
  const open = !$('railViews').classList.contains('open');
  $('railViews').classList.toggle('open', open);
  $('viewsFold').setAttribute('aria-expanded', String(open));
});

function parseRoute() {
  let h = location.hash.slice(1);
  try { h = decodeURI(h); } catch {}
  if (!h || h === 'library') return { name: 'library' };
  if (views.has(h) || h === 'trash') return { name: h };
  if (h.startsWith('project/')) {
    const raw = location.hash.slice('#project/'.length).split('/').map((s) => { try { return decodeURIComponent(s); } catch { return s; } }).join('/');
    return { name: 'project', path: normPath(raw) };
  }
  if (h.startsWith('a/')) { let s = location.hash.slice(3); try { s = decodeURIComponent(s); } catch {} return { name: 'file', slug: s }; }
  if (h === 'connect') return { name: 'connect' };
  if (h === 'settings' || h.startsWith('settings/')) return { name: 'settings', section: h.split('/')[1] || '' };
  return { name: 'library' };
}
// A press on the sidebar, or a link, reuses one tab. "+" and "Open in a new tab" add one.
let addingTab = false;
function openTab(key, path) {
  const reused = !addingTab && [...S.tabs].find(([, tab]) => tab.temp && !tab.pinned)?.[0];
  const tab = { path, temp: !addingTab };
  addingTab = false;
  if (!reused) return void S.tabs.set(key, tab);
  S.tabs = new Map([...S.tabs].map((entry) => (entry[0] === reused ? [key, tab] : entry)));
}
function openInNewTab(hash) {
  const open = S.tabs.get(hash);
  if (open) open.temp = false;
  addingTab = !open;
  if (locKey(S.route) === hash && !open) openTab(hash, S.route.path);
  if (location.hash === hash) renderTabs();
  else visit(hash);
}
const isDesk = (r) => r.name === 'library' || r.name === 'project' || views.has(r.name);
const locKey = (r) => r.name === 'project' ? projHash(r.path) : '#' + r.name;
// Back can revisit a path from before a project or one of its parents moved.
const projectHistory = new Map();
history.scrollRestoration = 'manual';

let routed = false;
function route(initial) {
  if ($('inspect').open) $('inspect').close();
  const prev = S.route;
  const r = parseRoute();
  if (initial) {
    recent = savedSlugs('dk-recent:');
    stars = new Set(savedSlugs('dk-stars:'));
    projectHistory.clear();
    S.tabs.clear();
    S.tabs.set('#library', {});
    try {
      const saved = JSON.parse(store.get(tabStorageKey(), '[]'));
      for (const { path, pinned, view, temp } of saved) {
        const kept = { pinned: pinned === true, temp: temp === true };
        if (views.has(view)) { S.tabs.set('#' + view, kept); continue; }
        if (typeof path !== 'string' || (path && pathError(path))) continue;
        S.tabs.set(path ? projHash(path) : '#unfiled', { path, ...kept });
      }
    } catch {}
  }
  if (r.name === 'project') {
    const moved = projectHistory.get(r.path);
    if (moved && moved !== r.path && !S.projects.has(r.path) && S.projects.has(moved)) {
      r.path = moved;
      history.replaceState(null, '', projHash(moved));
    }
    projectHistory.set(r.path, r.path);
  }
  const key = locKey(r);
  if (initial || locKey(prev) !== key) {
    clearTimeout(searchTimer);
    const leaving = S.tabs.get(locKey(prev));
    if (!initial && leaving) Object.assign(leaving, { q: $('search').value, chips: S.chips, y: scrollY, cap: S.cap });
    if (isDesk(r)) {
      if (prev.name !== 'file' || S.lastDesk !== key) S.sel.clear();
      S.lastDesk = key;
      if (!S.tabs.has(key)) openTab(key, r.path);
      const tab = S.tabs.get(key);
      // Letters typed before the scripts were here stay.
      $('search').value = S.q = (!routed && $('search').value) || tab.q || '';
      S.chips = tab.chips || [];
      // As many cards as were drawn here, so the saved position is still on the page.
      S.cap = tab.cap;
    }
  }
  if (r.name === 'project') {
    for (let p = r.path; p; p = parentOf(p)) S.expanded.add(p);
  }
  if (r.name !== 'expiring') SOON.week = false;
  if (r.name === 'file') endCheer();
  S.route = r;
  S.hash = location.hash;
  routed = true;
  // An opened file goes before the card previews, and takes over the one already on its way.
  if (r.name === 'file') holdPreviews(r.slug);
  if (r.name === 'trash' && document.body.dataset.state === 'app') loadTrash();
  if (r.name === 'file' && bySlug(r.slug)) remember(r.slug);
  closeMenu(true);
  renderAll(r.name === 'project' ? r.path : null);
  const navName = isDesk(r) || r.name === 'file' ? 'library' : r.name;
  // In the rail, Library is lit only for the whole library (a project lights its tree row); on
  // the bottom nav, where there is no tree, Library stays lit anywhere on the desk.
  const setCur = (a, on) => on ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current');
  qsa('.nav [data-r]').forEach((a) => setCur(a, a.dataset.r === 'library' ? r.name === 'library' : a.dataset.r === r.name));
  qsa('.bnav [data-r]').forEach((a) => setCur(a, a.dataset.r === navName));
  if (!initial && !isDesk(r)) {
    window.scrollTo(0, 0);
    const h = qs('#' + ({ file: 'vFile', trash: 'vTrash', connect: 'vConnect', settings: 'vSettings' })[r.name] + ' h1');
    if (h && !(r.name === 'settings' && r.section)) { h.tabIndex = -1; h.focus({ preventScroll: true }); }
  }
  if (!initial && isDesk(r) && locKey(prev) !== key) {
    const y = S.tabs.get(key).y || 0;
    if (y) {
      // Lazy cards can change height on the first paint and shift the saved position.
      $('items').style.overflowAnchor = 'none';
      requestAnimationFrame(() => requestAnimationFrame(() => { $('items').style.overflowAnchor = ''; }));
    }
    window.scrollTo(0, y);
    // Back from a file: the focus returns to its card, in the place the person left.
    const held = document.activeElement;
    if (prev.name === 'file' && (!held || held === document.body || !held.getClientRects().length)) {
      const card = titleLink(reach(prev.slug)) || $('main');
      card.focus({ preventScroll: true });
      const at = card.getBoundingClientRect();
      if (at.bottom < 0 || at.top > innerHeight) card.scrollIntoView({ block: 'center' });
    }
    announce(r.name === 'project' ? 'Project ' + pathLabel(r.path) : views.get(r.name)?.label || 'Library');
  }
}
// Unsaved edits on a file's page: leaving asks first (a link, Back, or the rail). The address is
// put back without a new history entry while the question is open.
const unsavedHere = () => S.route.name === 'file' && S.detailDirty;
function go(hash) { S.forceNav = true; if (location.hash === hash) { S.forceNav = false; route(false); } else location.hash = hash; }
addEventListener('hashchange', async () => {
  const next = parseRoute();
  if (!S.forceNav && unsavedHere() && !(next.name === 'file' && next.slug === S.route.slug)) {
    const target = location.hash;
    history.replaceState(null, '', S.hash || '#library');
    const a = bySlug(S.route.slug);
    const leave = await ask({ title: 'Leave without saving?', body: 'Your changes to “' + (a ? labelOf(a) : S.route.slug) + '” are not saved yet.', okText: 'Leave', cancelText: 'Keep editing', danger: true });
    if (!leave) return;
    S.detailDirty = false;
    go(target);
    return;
  }
  S.forceNav = false;
  route(false);
});
addEventListener('beforeunload', (e) => {
  if (document.body.dataset.state !== 'app') return;
  if (unsavedHere() || brandDirty()) { e.preventDefault(); e.returnValue = ''; }
});

function renderAll(projectDestination) {
  if (document.body.dataset.state !== 'app') return;
  renderTree(projectDestination);
  syncViews();
  $('nLib').textContent = S.loaded && S.items.length ? S.items.length : '';
  const r = S.route;
  const empty = S.loaded && !S.items.length && !S.projects.size;
  $('vLibrary').hidden = !(isDesk(r) && !(empty && r.name === 'library'));
  $('vEmpty').hidden = !(empty && r.name === 'library');
  $('vTrash').hidden = r.name !== 'trash';
  $('vFile').hidden = r.name !== 'file';
  $('vConnect').hidden = r.name !== 'connect';
  $('vSettings').hidden = r.name !== 'settings';
  let title = 'Library';
  if (isDesk(r)) { renderLibrary(); title = r.name === 'project' ? leafOf(r.path) : views.get(r.name)?.label || 'Library'; }
  else if (r.name === 'file') { renderDetail(r.slug); const a = bySlug(r.slug); title = a ? labelOf(a) : 'Not found'; }
  else if (r.name === 'trash') title = 'Trash';
  else if (r.name === 'connect') { renderConnect(); title = 'Connect'; }
  else if (r.name === 'settings') { showSettings(r.section); title = 'Settings'; }
  document.title = title + ' ·\u00a0' + PRODUCT;
  syncAnswers();
  syncBulk();
  afterRender();
  renderStart();
}

// ---------------------------------------------------------------------------------------------
// The rail: a collapsible tree of projects
// ---------------------------------------------------------------------------------------------
const desktop = matchMedia('(width > 1100px)');
const railToggle = $('railToggle');
let collapsed = store.get('dk-rail-collapsed') === 'true';
function syncRail() {
  document.documentElement.classList.toggle('compact', !desktop.matches || collapsed);
  railToggle.setAttribute('aria-expanded', String(!collapsed));
  const label = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  railToggle.title = withKeys(label, 'B');
  railToggle.setAttribute('aria-label', label);
}
railToggle.addEventListener('click', () => {
  collapsed = !collapsed;
  store.set('dk-rail-collapsed', String(collapsed));
  syncRail();
  if (collapsed && document.activeElement.closest('.rail-views, .rail-projects')) railToggle.focus();
});
desktop.addEventListener('change', syncRail);
syncRail();

function saveExpanded() { store.set('dk-tree', JSON.stringify([...S.expanded])); }
function treeBranch(parent) {
  const cur = S.route.name === 'project' ? S.route.path : null;
  return childrenOf(parent).map((p) => {
    const info = S.projects.get(p);
    const kids = childrenOf(p);
    const open = S.expanded.has(p);
    return `<li><div class="trow">
        <button class="ttog${kids.length ? '' : ' leaf'}" type="button" data-tog="${esc(p)}" aria-expanded="${open}" aria-label="${open ? 'Collapse' : 'Expand'} ${esc(leafOf(p))}"${kids.length ? '' : ' tabindex="-1" aria-hidden="true"'}>${ic('chev')}</button>
        <a href="${esc(projHash(p))}" data-drop="${esc(p)}" data-dragproj="${esc(p)}" draggable="true"${cur === p ? ' aria-current="page"' : ''}>${ic(folderIcon(p), 'i fi')}<span class="nm">${esc(leafOf(p))}${isShared(p) ? '<span class="sr">, shared</span>' : ''}</span><b class="n" aria-label="${plural(info.descendants, 'file')}">${info.descendants}</b></a>
      </div>${kids.length && open ? `<ul>${treeBranch(p)}</ul>` : ''}</li>`;
  }).join('');
}
// A new project list, sharing registry or set of renamed paths invalidates the old rows.
let treeProjects, treeShared, treeExpanded;
function renderTree(projectDestination) {
  const tree = $('tree');
  if (projectDestination && S.loaded && treeProjects === S.projects && treeShared === S.shared && treeExpanded === S.expanded) {
    const link = qs(`a[data-drop="${CSS.escape(projectDestination)}"]`, tree);
    const toggle = link?.previousElementSibling;
    // A hidden destination or a closed branch needs the newly expanded rows.
    if (toggle?.matches('.leaf, [aria-expanded="true"]') && !qs('.dragging, .drop-on', tree)) {
      qs('[aria-current]', tree)?.removeAttribute('aria-current');
      link.setAttribute('aria-current', 'page');
      toggle.setAttribute('aria-expanded', 'true');
      toggle.setAttribute('aria-label', 'Collapse ' + leafOf(projectDestination));
      return;
    }
  }
  let html = treeBranch('');
  if (!S.loaded) html = S.loadError ? '' : '<li aria-hidden="true"><span class="skel-line"></span><span class="skel-line"></span><span class="skel-line"></span></li>';
  else if (!S.projects.size) html = `<li class="tree-empty">No projects yet.</li>`;
  const focused = tree.contains(document.activeElement) && document.activeElement.hash;
  tree.innerHTML = html;
  treeProjects = S.loaded ? S.projects : null;
  treeShared = S.shared;
  treeExpanded = S.expanded;
  if (focused) qsa('a', tree).find(a => a.hash === focused)?.focus({ preventScroll: true });
}
$('tree').addEventListener('click', (e) => {
  const t = e.target.closest('[data-tog]');
  if (!t || t.classList.contains('leaf')) return;
  const p = t.dataset.tog;
  // During a rename the visible row can still have its old path.
  const open = t.getAttribute('aria-expanded') !== 'true';
  const row = t.closest('.trow');
  if (open) {
    S.expanded.add(p);
    row.insertAdjacentHTML('afterend', `<ul>${treeBranch(p)}</ul>`);
  } else {
    S.expanded.delete(p);
    row.nextElementSibling?.remove();
  }
  saveExpanded();
  t.setAttribute('aria-expanded', String(open));
  t.setAttribute('aria-label', (open ? 'Collapse ' : 'Expand ') + leafOf(p));
  t.focus();
});

// The icon rail, phone and tab strip share one project picker.
// adding: opened from the "+" beside the tabs.
function openProjectsSheet(adding) {
  const box = document.createElement('div');
  const rows = [['#library', 'All files', S.items.length]];
  if (unreadTotal()) rows.unshift(['#answers', 'Answers', unreadTotal(), 'note']);
  for (const [p, info] of S.projects) rows.push([projHash(p), pathLabel(p), info.descendants, folderIcon(p)]);
  // The views the sidebar shows: the ones that hold something, and the one on screen.
  for (const [key, view] of views) {
    const n = S.items.filter(view.has).length;
    if (!view.quiet && key !== 'answers' && (S.route.name === key || (n && (key !== 'unfiled' || S.projects.size)))) rows.push(['#' + key, view.label, n, view.icon]);
  }
  if (S.trashCount > 0 || S.route.name === 'trash') rows.push(['#trash', 'Trash', '', 'trash']);
  box.innerHTML = `<label class="field"><input type="search" aria-label="Search projects" placeholder="Search projects" autocomplete="off"></label>
      <ul class="plist flat"></ul>
      <button class="btn" type="button" data-newproj="" data-close>${ic('folder-plus')}New project</button>`;
  const input = qs('input', box), list = qs('ul', box);
  let shown = [], shownFor;
  function filter() {
    const query = input.value.trim().toLowerCase().replace(/\s*\/\s*/g, '/');
    const current = locKey(S.route);
    const matches = rows.filter(([, name]) => name.toLowerCase().replaceAll(' / ', '/').includes(query));
    // Rows stay fixed while the picker is open. Only the current link can change independently.
    if (current !== shownFor || matches.length !== shown.length || matches.some((row, i) => row !== shown[i])) {
      shown = matches;
      shownFor = current;
      list.innerHTML = matches
        .map(([href, name, n, icon = 'files']) => `<li><a class="mi" title="${esc(name)}" href="${esc(href)}"${href === current ? ' aria-current="page"' : ''} data-close>${ic(icon)}<span class="nm">${esc(name)}</span>${icon === 'folder-shared' ? '<span class="badge">Shared</span>' : ''}<span class="n">${n}</span></a></li>`).join('')
        || '<li role="status">No matches</li>';
    }
    list.scrollTop = 0;
  }
  filter();
  if (adding) box.addEventListener('click', (e) => {
    const link = e.target.closest('a');
    if (link) addingTab = !S.tabs.has(link.getAttribute('href'));
    else if (e.target.closest('[data-newproj]')) addingTab = true;
  }, true);
  input.addEventListener('input', filter);
  input.addEventListener('keydown', (e) => {
    if (e.isComposing) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      $('dAsk').close();
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    qs('a', list)?.click();
  });
  ask({ title: 'Projects', node: box, focus: input, noOk: true, cancelText: 'Close' });
}
document.addEventListener('click', (e) => { const b = e.target.closest('[data-projects]'); if (b) openProjectsSheet(b.id === 'tabProjects'); });
// Right-click on a project in the sidebar opens the same menu as its card.
$('tree').addEventListener('contextmenu', (e) => {
  const link = e.target.closest('a[data-dragproj]');
  if (!link) return;
  e.preventDefault();
  projectMenu(link, link.dataset.dragproj);
});

// ---------------------------------------------------------------------------------------------
// Connect and the command palette are fetched when somebody first goes there. Each names its script
// and stylesheet on the element it fills. The palette's search field is in the page already, so it
// takes what is typed meanwhile.
// ---------------------------------------------------------------------------------------------
// They stand on every script of the page, so neither is asked for before all of those have run.
const parsed = new Promise((done) => addEventListener('DOMContentLoaded', done, { once: true }));
// One stylesheet or script, once. A load that failed is tried again at the next call.
function part(tag, holder, before) {
  let loading = null;
  return () => (loading ||= parsed.then(() => new Promise((resolve, reject) => {
    const file = $(holder).dataset;
    // Not async: scripts run in the order they are added.
    const el = Object.assign(document.createElement(tag), tag === 'link' ? { rel: 'stylesheet', href: file.style } : { src: file.script, async: false });
    el.dataset.lazy = ''; // its failure is said here, not by the page's "did not arrive"
    el.onload = resolve;
    el.onerror = () => { el.remove(); loading = null; reject(new Error('not loaded')); };
    document.head.insertBefore(el, (before && qs(before)) || null);
  })));
}
// Connect's stylesheet keeps its place among the others, before Settings'.
const connectStyle = part('link', 'vConnect', 'link[href^="/dashboard/settings."]');
const connectScript = part('script', 'vConnect');
const loadConnect = () => Promise.all([connectStyle(), connectScript()]).then(() => {
  $('vConnect').dataset.ready = '';
  $('conLoad')?.remove();
});
// connect.js takes this name over when it arrives. Until then the screen says that it is coming.
function renderConnect() {
  if (!renderConnect.waiting) awaitConnect();
}
function awaitConnect() {
  renderConnect.waiting = true;
  const note = $('conLoad');
  if (!note) return;
  note.replaceChildren();
  const slow = setTimeout(() => { note.textContent = 'Loading…'; }, 150);
  loadConnect().then(() => {
    clearTimeout(slow);
    if (S.route.name === 'connect') renderAll();
  }, () => {
    clearTimeout(slow);
    note.replaceChildren(failPanel('Connect did not load. Check your connection.', awaitConnect));
  });
}
// A pointer or focus on the way there is reason enough to fetch it.
for (const link of qsa('a[href="#connect"]')) {
  for (const ev of ['pointerenter', 'focus']) link.addEventListener(ev, () => loadConnect().catch(() => {}), { once: true });
}
// Opened at Connect: fetched beside the scripts, not after them.
if (location.hash === '#connect') {
  const { script, style } = $('vConnect').dataset;
  for (const [href, as] of [[script, 'script'], [style, 'style']]) document.head.append(Object.assign(document.createElement('link'), { rel: 'preload', as, href }));
}

const PALETTE = { open: null, loading: null, keys: [] };
const paletteStyle = part('link', 'dCommands');
const paletteScript = part('script', 'dCommands');
// The palette runs Connect's steps too. Its script draws rows its stylesheet shapes, so it runs
// only when both are here.
function loadPalette() {
  return (PALETTE.loading ||= Promise.all([loadConnect(), paletteStyle()]).then(paletteScript)
    .catch((err) => { PALETTE.loading = null; throw err; }));
}
function backToCommands() {
  $('commandKey').hidden = true;
  $('commandSearch').hidden = false;
  $('dCommands').setAttribute('aria-label', 'Search or run');
  $('commandQuery').focus();
}
async function commands() {
  if (PALETTE.open) return PALETTE.open();
  const dialog = $('dCommands'), wait = qs('.pal-wait', dialog), input = $('commandQuery');
  globalThis.holdPreviews?.(); // library.js may still be on its way
  backToCommands();
  openDlg(dialog);
  input.focus();
  wait.hidden = true;
  const slow = setTimeout(() => { wait.textContent = 'Loading…'; wait.hidden = false; }, 150);
  try {
    await loadPalette();
  } catch {
    wait.innerHTML = '<span>Search could not load. Check your connection.</span> <button class="btn sm" type="button">Try again</button>';
    wait.hidden = false;
    qs('button', wait).onclick = () => { input.focus(); commands(); };
    return;
  } finally {
    clearTimeout(slow);
  }
  if (!dialog.open || !PALETTE.open) return;
  PALETTE.open();
  // Enter and the arrows pressed before it arrived count now.
  for (const key of PALETTE.keys.splice(0)) input.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
}
$('commandQuery').addEventListener('keydown', (e) => {
  if (PALETTE.open || !['Enter', 'ArrowDown', 'ArrowUp', 'Tab'].includes(e.key) || e.shiftKey) return;
  e.preventDefault();
  PALETTE.keys.push(e.key);
});
$('dCommands').addEventListener('closed', () => { PALETTE.keys.length = 0; });
qsa('[data-commands]').forEach((b) => {
  b.onclick = commands;
  // A pointer or focus on the button is reason enough to fetch it.
  for (const ev of ['pointerenter', 'focus']) b.addEventListener(ev, () => loadPalette().catch(() => {}), { once: true });
});
// Projects opened here, for the palette's Recent projects.
const visitedProjects = () => { try { return JSON.parse(store.get('dk-places:' + S.user, '[]')).filter((p) => typeof p === 'string'); } catch { return []; } };
addEventListener('hashchange', () => {
  const r = parseRoute();
  if (r.name === 'project' && S.projects.has(r.path)) store.set('dk-places:' + S.user, JSON.stringify([r.path, ...visitedProjects().filter((p) => p !== r.path)].slice(0, 12)));
});
addEventListener('keydown', e => {
  if (document.body.dataset.state !== 'app' || e.isComposing || e.repeat || e.altKey || qs('dialog[open]')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
    e.preventDefault();
    commands();
    return;
  }
  if (e.target.closest('input,textarea,select,[contenteditable]')) return;
  if (e.metaKey || e.ctrlKey) {
    if (desktop.matches && !e.shiftKey && e.key.toLowerCase() === 'b' && $('menu').hidden) {
      e.preventDefault();
      railToggle.click();
    }
    return;
  }
  const row = e.target.closest('#items [data-s]');
  if (!row || !['c','F2'].includes(e.key)) return;
  e.preventDefault();
  const a = bySlug(row.dataset.s);
  if (e.key === 'c') copyLink(a);
  else renameTitle(a);
});

// Computers connected with `artifacts connect` hold keys of their own, so signing out leaves them.
async function stillConnected() {
  const r = await api('GET', '/api/keys');
  const names = r.ok && Array.isArray(r.data) ? r.data.filter((k) => k.connectedFrom && !k.disabled && !(k.expiresAt && Date.parse(k.expiresAt) <= Date.now())).map((k) => k.connectedFrom) : [];
  if (!names.length) return '';
  const said = names.length > 3 ? names.length + ' computers' : names.length === 1 ? names[0] : names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1];
  return ' ' + said.replace(/^./, (c) => c.toUpperCase()) + (names.length === 1 ? ' stays' : ' stay') + ' connected. Remove a computer on Connect.';
}
// Signing out starts the page again from nothing, at the bare address: the lists, the file that was
// open and whatever was typed go with it.
function leave(note) {
  if (note) { try { sessionStorage.setItem('dk-lock-note', note); } catch {} }
  SETUP = false;
  CSRF = '';
  // First, so that nothing is written while the page comes down.
  signedOutHere();
  forgetUploads();
  showLock(note);
  location.replace(location.pathname);
}
async function signOut() {
  const ok = await confirmDlg('Sign out everywhere?', 'This signs out every browser you are signed in on, this one too. Your links keep working.' + await stillConnected(), 'Sign out');
  if (!ok) return;
  // A delete still waiting on its Undo goes now: afterwards there is nobody to send it.
  await flushDeletes(() => true);
  // No answer means nothing was revoked; a failed answer still cleared this browser's cookie.
  const r = await api('POST', '/api/auth/logout');
  if (r.status === 0) return toast(NO_CONNECTION, { error: true });
  leave(r.ok ? '' : 'Signed out here, but the other devices could not be signed out. Sign in and try again.');
}
$('logout').addEventListener('click', signOut);
async function signOutHere(button) {
  const done = busy(button, 'Signing out…');
  await flushDeletes(() => true);
  const r = await api('POST', '/api/auth/logout', { here: true });
  done();
  if (!r.ok) return toast(r.status === 0 ? NO_CONNECTION : 'Sign out failed. Try again.', { error: true });
  leave('');
}
function accountMenu(anchor) {
  const cfg = S.cfg || {};
  openMenu(anchor, [
    { head: S.user + ' ·\u00a0' + hostOf() },
    { label: isDark() ? 'Light theme' : 'Dark theme', icon: isDark() ? 'sun' : 'moon', act: toggleTheme },
    { label: 'Help and feedback', icon: 'help', act: () => { anchor.focus(); helpAction()(); } },
    { label: 'Settings', icon: 'sliders', act: () => { location.hash = '#settings'; } },
    ...(cfg.hosted && cfg.accountUrl ? [{ label: 'Your account', icon: 'open', act: () => window.open(cfg.accountUrl, '_blank', 'noopener') }] : []),
    { sep: true },
    { label: 'Sign out here', icon: 'logout', act: () => signOutHere() },
  ], 'Account');
}
$('whoBtn').addEventListener('click', () => accountMenu($('whoBtn')));
$('whoBtn2').addEventListener('click', () => accountMenu($('whoBtn2')));
