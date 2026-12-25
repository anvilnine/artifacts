// Theme, routes and views, the sidebar tree, the command palette and the account menu.
'use strict';

// ---------------------------------------------------------------------------------------------
// Theme
// ---------------------------------------------------------------------------------------------
const isDark = () => document.documentElement.dataset.theme === 'dark';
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
  if (store.get('dk-theme', null)) return;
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
  for (const [key, view] of views) has[key] = S.items.some(view.has);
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
const isDesk = (r) => r.name === 'library' || r.name === 'project' || views.has(r.name);
const locKey = (r) => r.name === 'project' ? projHash(r.path) : '#' + r.name;
// Back can revisit a path from before a project or one of its parents moved.
const projectHistory = new Map();
history.scrollRestoration = 'manual';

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
      for (const { path, pinned, view } of saved) {
        if (views.has(view)) { S.tabs.set('#' + view, { pinned: pinned === true }); continue; }
        if (typeof path !== 'string' || (path && pathError(path))) continue;
        S.tabs.set(path ? projHash(path) : '#unfiled', { path, pinned: pinned === true });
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
    if (!initial && leaving) Object.assign(leaving, { q: $('search').value, chips: S.chips, y: scrollY });
    if (isDesk(r)) {
      if (prev.name !== 'file' || S.lastDesk !== key) S.sel.clear();
      S.lastDesk = key;
      if (!S.tabs.has(key)) S.tabs.set(key, { path: r.path });
      const tab = S.tabs.get(key);
      $('search').value = S.q = tab.q || '';
      S.chips = tab.chips || [];
    }
  }
  if (r.name === 'project') {
    for (let p = r.path; p; p = parentOf(p)) S.expanded.add(p);
  }
  if (r.name !== 'expiring') SOON.week = false;
  if (r.name === 'file') endCheer();
  S.route = r;
  S.hash = location.hash;
  if (r.name === 'trash' && document.body.dataset.state === 'app') loadTrash();
  if (r.name === 'file' && bySlug(r.slug)) remember(r.slug);
  closeMenu(true);
  renderAll();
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
    const leave = await ask({ title: 'Leave without saving?', body: 'Your changes to “' + (a ? titleOf(a) : S.route.slug) + '” are not saved yet.', okText: 'Leave', cancelText: 'Keep editing', danger: true });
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

function renderAll() {
  if (document.body.dataset.state !== 'app') return;
  renderTree();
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
  else if (r.name === 'file') { renderDetail(r.slug); const a = bySlug(r.slug); title = a ? titleOf(a) : 'Not found'; }
  else if (r.name === 'trash') title = 'Trash';
  else if (r.name === 'connect') { renderConnect(); title = 'Connect'; }
  else if (r.name === 'settings') { showSettings(r.section); title = 'Settings'; }
  document.title = title + ' · ' + PRODUCT;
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
        <a href="${esc(projHash(p))}" data-drop="${esc(p)}" data-dragproj="${esc(p)}" draggable="true"${cur === p ? ' aria-current="page"' : ''}>${ic('folder', 'i fi')}<span class="nm">${esc(leafOf(p))}</span><b class="n" aria-label="${plural(info.descendants, 'file')}">${info.descendants}</b></a>
      </div>${kids.length && open ? `<ul>${treeBranch(p)}</ul>` : ''}</li>`;
  }).join('');
}
function renderTree() {
  let html = treeBranch('');
  if (!S.loaded) html = S.loadError ? '' : '<li aria-hidden="true"><span class="skel-line"></span><span class="skel-line"></span><span class="skel-line"></span></li>';
  else if (!S.projects.size) html = `<li class="tree-empty">No projects yet.</li>`;
  const focused = $('tree').contains(document.activeElement) && document.activeElement.hash;
  $('tree').innerHTML = html;
  if (focused) qsa('a', $('tree')).find(a => a.hash === focused)?.focus({ preventScroll: true });
}
$('tree').addEventListener('click', (e) => {
  const t = e.target.closest('[data-tog]');
  if (!t || t.classList.contains('leaf')) return;
  const p = t.dataset.tog;
  const open = !S.expanded.has(p);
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
function openProjectsSheet() {
  const box = document.createElement('div');
  const rows = [['#library', 'All files', S.items.length]];
  if (unreadTotal()) rows.unshift(['#answers', 'Answers', unreadTotal()]);
  for (const [p, info] of S.projects) rows.push([projHash(p), pathLabel(p), info.descendants]);
  for (const [key, view] of views) if (key !== 'answers') rows.push(['#' + key, view.label, S.items.filter(view.has).length]);
  rows.push(['#trash', 'Trash', '']);
  box.innerHTML = `<label class="field"><input type="search" aria-label="Search project paths" placeholder="Search project paths" autocomplete="off"></label>
      <ul class="plist"></ul>
      <button class="btn" type="button" data-newproj="" data-close>${ic('folder-plus')}New project</button>`;
  const input = qs('input', box), list = qs('ul', box);
  function filter() {
    const query = input.value.trim().toLowerCase().replace(/\s*\/\s*/g, '/');
    list.innerHTML = rows.filter(([, name]) => name.toLowerCase().replaceAll(' / ', '/').includes(query))
      .map(([href, name, n]) => `<li><a class="mi" title="${esc(name)}" href="${esc(href)}"${href === locKey(S.route) ? ' aria-current="page"' : ''} data-close>${ic(href === '#library' ? 'files' : href === '#trash' ? 'trash' : views.get(href.slice(1))?.icon || 'folder')}<span class="nm">${esc(name)}</span><span class="n">${n}</span></a></li>`).join('')
      || '<li role="status">No matches</li>';
    list.scrollTop = 0;
  }
  filter();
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
document.addEventListener('click', (e) => { if (e.target.closest('[data-projects]')) openProjectsSheet(); });

function commands() {
  const dialog = $('dCommands'), input = $('commandQuery'), list = $('commandList');
  const actions = [
    ['New file', 'plus', () => openNew()],
    ['New project', 'folder-plus', () => newProject(currentProject())],
    ['New API key', 'key', openCommandKey, 'create tokens keys'],
    ['Help and feedback', 'help', () => openHelp(), 'support bug idea question guides shortcuts getting started'],
  ];
  const active = isDesk(S.route) && S.tabs.get(locKey(S.route));
  if (active && S.route.name !== 'library') actions.push(['Tab menu', 'pin', () => tabActions($('tabMenu'), locKey(S.route))]);
  const pages = [
    ['All files', 'files', () => { location.hash = '#library'; }],
    ['Connect', 'plug', () => { location.hash = '#connect'; }],
    ['Settings', 'sliders', () => { location.hash = '#settings'; }],
  ];
  for (const [key, view] of views) pages.push([view.label, view.icon, () => { location.hash = '#' + key; }]);
  pages.push(['Trash', 'trash', () => { location.hash = '#trash'; }]);
  const projects = allPaths().map(path => [pathLabel(path), 'folder', () => { location.hash = projHash(path); }]);
  // Two files with one title are told apart by their project.
  const titles = new Map();
  for (const a of S.items) titles.set(foldText(titleOf(a)), (titles.get(foldText(titleOf(a))) || 0) + 1);
  const rowsFor = (a, open, copy) => {
    let name = titleOf(a) === a.slug ? a.slug : titleOf(a) + ' · ' + a.slug;
    if (titles.get(foldText(titleOf(a))) > 1) name += ' · ' + (a.project ? pathLabel(a.project) : 'No project');
    return [
      ...(open ? [[name, 'files', () => { location.hash = '#a/' + encodeURIComponent(a.slug); }]] : []),
      ...(copy ? [['Copy link · ' + name, 'copy', () => copyLink(a)]] : []),
    ];
  };
  // The files for what was typed, exact names first. "copy link x" asks for the link of x.
  function fileRows(query) {
    const rest = /^copy link (.+)/.exec(query)?.[1];
    if (rest) return searchArtifacts(S.items, rest).slice(0, 40).flatMap((a) => rowsFor(a, false, true));
    return (query ? searchArtifacts(S.items, query) : S.items).slice(0, 61).flatMap((a) => rowsFor(a, true, true));
  }
  let selected;
  function select(row) {
    selected?.setAttribute('aria-selected', 'false');
    selected = row;
    if (!row) return input.removeAttribute('aria-activedescendant');
    row.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', row.id);
  }
  function filter() {
    const query = foldText(input.value);
    const words = query.split(' ');
    list.replaceChildren();
    let count = 0, more = false;
    const files = fileRows(query);
    const fits = ([label, , , aliases = '']) => { const text = foldText(label + ' ' + aliases); return words.every((w) => text.includes(w)); };
    // A file asked for by its name is what Enter is for, so then files come first. 60 rows at most,
    // and actions and projects never push out more than 20 files.
    const exact = !!query && S.items.some((a) => foldText(a.slug) === query || foldText(a.title) === query);
    const groups = [['Actions', actions.filter(fits)], ['Go to', pages.filter(fits)], ['Projects', projects.filter(fits)]];
    const others = groups.reduce((n, [, items]) => n + items.length, 0);
    const forFiles = Math.min(files.length, 60 - Math.min(others, 20));
    const left = { Files: forFiles, other: 60 - forFiles };
    exact ? groups.unshift(['Files', files]) : groups.push(['Files', files]);
    for (const [title, items] of groups) {
      const group = document.createElement('div');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', title);
      group.innerHTML = `<p class="kick" aria-hidden="true">${title}</p>`;
      const share = title === 'Files' ? 'Files' : 'other';
      for (const [label, icon, run] of items) {
        if (!left[share]) { more = true; break; }
        left[share]--;
        const row = document.createElement('div');
        row.id = 'command-' + count++;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', 'false');
        row.innerHTML = `${ic(icon)}<span>${esc(label)}</span>`;
        row.onpointermove = e => { if (e.pointerType === 'mouse' && row !== selected) select(row); };
        row.onmousedown = e => e.preventDefault();
        row.onclick = () => {
          if (run !== openCommandKey) dialog.close();
          run();
        };
        group.append(row);
      }
      if (group.childElementCount > 1) list.append(group);
    }
    $('commandEmpty').hidden = !!count;
    $('commandMore').hidden = !more;
    select(qs('[role=option]', list));
    list.scrollTop = 0;
  }
  $('commandReveal').replaceChildren();
  $('commandBack').hidden = quickKeyForm.hidden = false;
  backToCommands();
  input.value = '';
  filter();
  input.oninput = filter;
  input.onkeydown = e => {
    if (e.isComposing || !selected) return;
    if (e.key === 'Enter') { e.preventDefault(); selected.click(); return; }
    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return;
    e.preventDefault();
    const rows = qsa('[role=option]', list);
    select(rows[(rows.indexOf(selected) + (e.key === 'ArrowUp' ? -1 : 1) + rows.length) % rows.length]);
    selected.scrollIntoView({ block: 'nearest' });
  };
  openDlg(dialog);
}
qsa('[data-commands]').forEach(b => b.onclick = commands);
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

async function signOut() {
  const ok = await confirmDlg('Sign out everywhere?', 'This signs out every browser you are signed in on, this one too. Your links keep working.', 'Sign out');
  if (!ok) return;
  // No answer means nothing was revoked; a failed answer still cleared this browser's cookie.
  const r = await api('POST', '/api/auth/logout');
  if (r.status === 0) return toast('Sign out failed. Check your connection and try again.', { error: true });
  SETUP = false;
  showLock(r.ok ? '' : 'Signed out here, but the other devices could not be signed out. Sign in and try again.');
}
$('logout').addEventListener('click', signOut);
async function signOutHere(button) {
  const done = busy(button, 'Signing out…');
  const r = await api('POST', '/api/auth/logout', { here: true });
  done();
  if (!r.ok) return toast('Sign out failed. Check your connection and try again.', { error: true });
  SETUP = false;
  CSRF = '';
  $('pwForm').reset();
  $('pwFoot').hidden = true;
  showLock('');
}
function accountMenu(anchor) {
  const cfg = S.cfg || {};
  openMenu(anchor, [
    { head: S.user + ' · ' + hostOf() },
    { label: isDark() ? 'Light theme' : 'Dark theme', icon: isDark() ? 'sun' : 'moon', act: toggleTheme },
    { label: 'Help and feedback', icon: 'help', act: () => { anchor.focus(); helpAction()(); } },
    { label: 'Settings', icon: 'sliders', act: () => { location.hash = '#settings'; } },
    ...(cfg.hosted && cfg.accountUrl ? [{ label: 'Plan and billing', icon: 'open', act: () => window.open(cfg.accountUrl, '_blank', 'noopener') }] : []),
    { sep: true },
    { label: 'Sign out here', icon: 'logout', act: () => signOutHere() },
  ], 'Account');
}
$('whoBtn').addEventListener('click', () => accountMenu($('whoBtn')));
$('whoBtn2').addEventListener('click', () => accountMenu($('whoBtn2')));
