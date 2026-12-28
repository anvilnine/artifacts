// The command palette: Cmd+K, Ctrl+K or the search button. The page fetches it the first time it is
// asked for, with lib/palette-query.js in front of it, inside one function (lib/dashboard-assets.js).
// Files change through changes.js, projects through the library, pages go up through start.js, and
// keys and setup come from connect.js. How it looks is palette.css.
const MAX_ROWS = 60;
const dialog = $('dCommands');
const main = $('commandSearch');
const input = $('commandQuery');
const list = $('commandList');
const node = (html) => fromHtml(html.trim())[0];
const slugUrl = (a) => '/api/artifacts/' + encodeURIComponent(a.slug);

const trail = node(`<div class="pal-trail" hidden><button class="btn btn-ghost ib" type="button" aria-label="Back">${ic('back')}</button><h2 tabindex="-1"></h2><button class="btn btn-ghost ib pal-shut" type="button" data-close aria-label="Close">${ic('x')}</button></div>`);
const help = node('<p class="sr" id="palHelp"></p>');
const readBox = node('<div class="pal-read" hidden></div>');
const noteBox = node('<div class="pal-note" hidden></div>');
const cols = node(`<div class="pal-cols"><div class="pal-pane"><p class="pal-empty" hidden></p><p class="pal-more" hidden>More match. Keep typing to narrow the list.</p><div class="pal-body" hidden></div></div><aside class="pal-side" aria-label="Preview" hidden></aside></div>`);
const picks = node('<div class="pal-picks" hidden><b></b><button class="btn sm" type="button" data-picks="act">Actions</button><button class="btn btn-ghost sm" type="button" data-picks="clear">Clear</button></div>');
const foot = node('<div class="command-foot" aria-hidden="true"></div>');
const live = node('<p class="sr" role="status" aria-live="polite"></p>');
const dropHint = node(`<div class="pal-drop" aria-hidden="true">${ic('upload')}<b>Drop to publish</b></div>`);
const bar = qs('.command-bar', main);
main.prepend(trail);
bar.after(help, readBox, noteBox, cols, picks, foot, live, dropHint);
const heading = qs('h2', trail), pane = qs('.pal-pane', cols), bodyBox = qs('.pal-body', cols), side = qs('.pal-side', cols);
const emptyText = qs('.pal-empty', cols), moreText = qs('.pal-more', cols);
pane.prepend(list);
input.setAttribute('aria-describedby', 'palHelp');

let stack = [], rows = [], selected = null, nav = false, peek = false, session = 0, prefs = {};
let picked = new Set(), asked = new Map(), sideStop = null, sideKey = '', sayTimer = 0, waitTimer = 0, loadTurn = 0;
const top = () => stack[stack.length - 1];
// True while the view that started some work is still on screen: a late answer must not close or
// replace what the person moved on to.
const sameOpening = () => { const s = session; return () => s === session && dialog.open; };
const guard = () => { const v = top(), here = sameOpening(); return () => here() && top() === v; };
function say(text) { clearTimeout(sayTimer); sayTimer = setTimeout(() => { live.textContent = ''; live.textContent = text; }, 250); }
const count = (n, one, many) => plural(n, one, many);

// ---- what this browser remembers: use counts, saved searches, projects opened ----
const savePrefs = () => store.set('dk-palette:' + S.user, JSON.stringify(prefs));
function readPrefs() {
  let p = {};
  try { p = JSON.parse(store.get('dk-palette:' + S.user, '{}')) || {}; } catch {}
  prefs = {
    uses: p.uses && typeof p.uses === 'object' ? p.uses : {},
    saved: Array.isArray(p.saved) ? p.saved.filter((s) => s && typeof s.name === 'string' && typeof s.query === 'string') : [],
  };
}
// A command used often last month gives way to one used often this week.
const weight = (n, at) => n * 0.5 ** ((Date.now() - at) / 12096e5) || 0;
const uses = (key) => (Array.isArray(prefs.uses[key]) ? weight(...prefs.uses[key]) : 0);
function used(key) {
  prefs.uses[key] = [uses(key) + 1, Date.now()];
  savePrefs();
}

// ---- moving between views ----
function holdPlace() { const v = top(); if (v) { v.query = input.value; v.at = selected?.key; } }
function push(view) { holdPlace(); stack.push(view); view.query ??= ''; show(true); }
function replace(view) { stack.pop()?.onleave?.(); stack.push(view); view.query ??= ''; show(true); }
function pop(n = 1) {
  if (stack.length <= 1) return dialog.close();
  while (n-- > 0 && stack.length > 1) stack.pop().onleave?.();
  show(false);
}
const home = () => pop(stack.length - 1);
// Back to the search after a rename: what was renamed stays on screen, under its new name.
function homeTo(key, name) {
  home();
  if (rows.some((r) => r.key === key)) return;
  input.value = name;
  draw(key);
}
function show(forward, first) {
  const v = top();
  peek = false;
  nav = false;
  dialog.dataset.view = v.name;
  dialog.dataset.way = forward ? 'in' : 'out';
  dialog.setAttribute('aria-label', v.title);
  trail.hidden = stack.length === 1;
  heading.textContent = v.title;
  bar.hidden = !!v.body;
  list.hidden = foot.hidden = !!v.body;
  bodyBox.hidden = !v.body;
  bodyBox.replaceChildren();
  input.value = v.query;
  input.placeholder = v.placeholder || 'Search ' + v.title.toLowerCase();
  input.setAttribute('aria-label', v.label || v.title);
  list.setAttribute('aria-label', v.name === 'root' ? 'Results' : v.title);
  main.classList.remove('pal-turn');
  void main.offsetWidth;
  if (!first) main.classList.add('pal-turn');
  if (v.body) {
    rows = [];
    selected = null;
    readBox.hidden = emptyText.hidden = moreText.hidden = picks.hidden = true;
    note(v.note);
    drawSide();
    const focus = v.body(bodyBox);
    (focus || heading).focus();
    return;
  }
  // One list serves every view, and so does how far it was scrolled.
  list.scrollTop = 0;
  draw(v.at);
  selected?.el.scrollIntoView({ block: 'nearest' });
  if (v.load) load(v);
  // On a phone the keyboard would cover the choices, so only the search itself brings it up.
  if (!TOUCH || stack.length === 1) input.focus();
  else heading.focus();
}
function note(text) { noteBox.hidden = !text; noteBox.textContent = text || ''; }
// A view that reads from the server: loading, the rows, or what went wrong and Try again.
async function load(v) {
  const mine = ++loadTurn, still = guard();
  v.state = v.data ? '' : 'loading';
  if (!v.data) draw();
  const r = await v.load();
  if (!still() || mine !== loadTurn) return;
  v.state = r.error ? 'error' : '';
  v.error = r.error;
  if (!r.error) v.data = r;
  draw(v.at || selected?.key);
}
const fromApi = async (request, take) => { const r = await request; return r.ok ? take(r.data) : { error: errText(r) }; };

// ---- the list ----
function draw(keep) {
  const v = top();
  if (!v || v.body) return;
  const text = input.value, words = foldText(text).split(' ').filter(Boolean);
  let sections = [];
  if (v.state === 'error') sections = [{ items: [{ key: 'retry', label: 'Try again', icon: 'refresh', stay: true, run: () => load(v) }] }];
  else if (v.state !== 'loading') sections = v.rows(text, words);
  // A filter that means nothing is explained once: where the results would be, or above them.
  const shownFilters = (sections.read || []).filter((r) => !r.problem || sections.some((x) => x.items.length));
  const problem = (sections.read || []).find((r) => r.problem)?.label;
  readBox.hidden = !shownFilters.length;
  readBox.innerHTML = shownFilters.map((r) => `<span class="${r.problem ? 'bad' : ''}">${esc(r.label)}</span>`).join('');
  note(v.state === 'error' ? v.error : sections.note || v.note);
  list.replaceChildren();
  rows = [];
  let more = false;
  for (const { title, items } of sections) {
    if (!items.length) continue;
    const group = document.createElement('div');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', title || v.title);
    if (title) group.append(node(`<p class="kick" aria-hidden="true">${esc(title)}</p>`));
    for (const item of items) {
      if (rows.length === MAX_ROWS) { more = true; break; }
      rows.push(item);
      group.append(drawRow(item, rows.length - 1));
    }
    if (group.querySelector('[role=option]')) list.append(group);
  }
  // Never "No matches" for something that is still on its way.
  const waits = v.state === 'loading' || !!sections.waiting;
  emptyText.hidden = !!rows.length;
  emptyText.textContent = waits ? 'Loading…' : problem || (text ? 'No matches' : v.empty || 'Nothing here yet');
  moreText.hidden = !more;
  drawPicks();
  // Among a file's actions, Enter is for the one whose name is being typed, wherever it sits.
  const asTyped = stack.length > 1 && text && rows.find((r) => !r.off && foldText(r.label).startsWith(foldText(text)));
  select(rows.find((r) => r.key === keep) || asTyped || rows.find((r) => !r.off) || null, true);
  if (!keep) list.scrollTop = 0;
  if (!rows.length) say(emptyText.textContent);
  // Saving the search and finishing a filter are offers, not results.
  else if (text) say(count(rows.filter((r) => !r.offer).length, 'result') + (more ? ' or more' : '') + (shownFilters.length ? '. Filters: ' + shownFilters.map((r) => r.label).join(', ') : ''));
  else if (stack.length > 1) say((v.note ? v.note + ' ' : '') + v.title + '. ' + count(rows.length, 'choice'));
  // The library itself may still be coming.
  clearTimeout(waitTimer);
  if (sections.waiting) waitTimer = setTimeout(() => { if (top() === v && dialog.open) draw(selected?.key); }, 100);
}
function drawRow(r, i) {
  const row = node(`<div role="option" id="command-${i}" aria-selected="false"><span class="pal-ic">${ic(r.icon)}</span><span class="pal-tx"><span class="pal-name" dir="auto">${esc(r.label)}</span>${r.sub ? `<span class="pal-sub${r.which ? ' which' : r.wraps ? ' wraps' : ''}">${esc(r.sub)}</span>` : ''}</span></div>`);
  if (r.meta) row.append(node(`<span class="pal-meta">${[r.meta].flat().map((m) => `<span>${esc(m)}</span>`).join('')}</span>`));
  row.classList.toggle('risky', !!r.danger);
  row.classList.toggle('current', !!r.current);
  if (r.kind) row.dataset.kind = r.kind;
  if (r.deeper) row.classList.add('deeper');
  if (r.off) row.setAttribute('aria-disabled', 'true');
  if (r.current) row.append(node('<span class="sr">Current</span>'));
  r.el = row;
  row.onpointermove = (e) => { if (e.pointerType === 'mouse' && r !== selected) select(r); };
  row.onmousedown = (e) => e.preventDefault();
  row.onclick = (e) => {
    if (r.off) return;
    select(r);
    if (r.file && (picked.size || e.metaKey || e.ctrlKey)) return pick(r);
    if (TOUCH && r.file && r.actions) return push(r.actions());
    run(r);
  };
  row.oncontextmenu = (e) => { if (!r.actions) return; e.preventDefault(); select(r); push(r.actions()); };
  paint(r);
  return row;
}
// With files picked, aria-selected says which. Until then it follows the highlight.
function paint(r) {
  const chosen = r.file && picked.has(r.file.slug);
  r.el.classList.toggle('on', r === selected);
  r.el.classList.toggle('picked', !!chosen);
  r.el.setAttribute('aria-selected', String(picked.size ? !!chosen : r === selected));
  if (r.file) r.el.querySelector('.pal-ic').innerHTML = ic(chosen ? 'check' : r.icon);
}
function select(r, quiet) {
  const old = selected;
  selected = r;
  if (old?.el?.isConnected) paint(old);
  if (r) { paint(r); input.setAttribute('aria-activedescendant', r.el.id); if (!quiet) r.el.scrollIntoView({ block: 'nearest' }); }
  else input.removeAttribute('aria-activedescendant');
  drawFoot();
  drawSide();
}
function step(by) {
  const open = rows.filter((r) => !r.off);
  if (!open.length) return;
  const at = open.indexOf(selected);
  select(open[(at + by + open.length) % open.length]);
  nav = true;
}
function run(r) {
  if (!r || r.off) return;
  if (r.counts) used(r.key);
  if (r.stay) return r.run();
  dialog.close();
  const from = location.hash;
  r.run();
  if (location.hash !== from) landOnTitle();
}
// Another page is coming: the focus goes to its title, not back to the button that opened this.
function landOnTitle() {
  opener.delete(dialog);
  // After the page is drawn. A file's page takes the focus itself, a list does not.
  addEventListener('hashchange', () => {
    const title = qs('#main .view:not([hidden]) h1');
    if (!title || qs('dialog[open]') || $('main').contains(document.activeElement)) return;
    title.tabIndex = -1;
    title.focus({ preventScroll: true });
  }, { once: true });
}

// ---- picking several files ----
function pick(r) {
  if (!r?.file) return;
  if (!picked.delete(r.file.slug)) picked.add(r.file.slug);
  rows.forEach(paint);
  drawPicks();
  drawFoot();
  say((picked.has(r.file.slug) ? 'Selected ' : 'Removed ') + r.label + '. ' + count(picked.size, 'file') + ' selected');
}
function clearPicks() { picked.clear(); rows.forEach(paint); drawPicks(); drawFoot(); say('Selection cleared'); }
function drawPicks() {
  for (const slug of [...picked]) if (!bySlug(slug)) picked.delete(slug);
  if (picked.size) list.setAttribute('aria-multiselectable', 'true'); else list.removeAttribute('aria-multiselectable');
  picks.hidden = !picked.size || stack.length !== 1;
  qs('b', picks).textContent = count(picked.size, 'file') + ' selected';
}
const pickedFiles = () => [...picked].map(bySlug).filter(Boolean);
picks.onclick = (e) => {
  const b = e.target.closest('[data-picks]');
  if (b?.dataset.picks === 'act') push(manyView(pickedFiles()));
  else if (b) { clearPicks(); input.focus(); }
};

// ---- preview beside or over the list ----
// What the file page shows: the stored picture, the page itself for HTML and Markdown, else the
// drawing of its type. Other text files show how they start.
function preview(a, into, signal) {
  // A heavy picture with no small copy yet is not fetched for a search result.
  into.innerHTML = a.type === 'image' && !hasPicture(a) ? liveBox(a, miniature(a)) : pagePicture(a);
  // A picture lies on the panel itself, with no sheet around it.
  into.parentElement.classList.toggle('whole', a.type === 'image' && hasPicture(a));
  wirePreviews(into);
  // A thumbnail is too small for words.
  if (a.preview || LIVE_TYPES.has(a.type) || !TEXT_TYPES.has(a.type) || a.disabled || expired(a) || into.clientHeight < 100) return;
  fetch(slugUrl(a) + '/source', { headers: csrfHeader(), signal }).then(async (res) => {
    if (!res.ok) throw new Error();
    const reader = res.body.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    const pre = document.createElement('pre');
    pre.textContent = new TextDecoder().decode(value?.subarray(0, 4096));
    into.replaceChildren(pre);
  }).catch(() => { if (!signal.aborted) into.append(node('<p class="hint">The preview could not be read.</p>')); });
}
function drawSide() {
  const always = getComputedStyle(dialog).getPropertyValue('--pal-side').trim() === '1';
  const r = selected, v = top();
  // One step into a file's own actions, the pane keeps showing that file.
  const about = r?.file || (v?.about && bySlug(v.about));
  const on = !!about && (peek || always) && !(v?.body && !v.about);
  side.hidden = !on;
  dialog.classList.toggle('peeking', on && peek);
  const key = on ? about.slug + about.updatedAt + peek : '';
  if (key === sideKey) return;
  sideKey = key;
  sideStop?.abort();
  side.replaceChildren();
  if (!on) return;
  const facts = [['Project', pathLabel(about.project)], ['Access', whoText(about)], ['Type', typeWord(about)], ['Changed', ago(about.updatedAt)], ['File ends', about.expiresAt ? fmtDate(about.expiresAt, true) : ''], ['Tags', (about.tags || []).join(', ')]].filter(([, x]) => x);
  side.innerHTML = `<div class="pal-sheet"><div class="pal-shot pv"></div></div><h3>${esc(titleOf(about))}</h3><p class="pal-file mono">${esc([whichOf(about), whichOf(about).endsWith(fileName(about)) ? '' : fileName(about)].filter(Boolean).join(' ·\u00a0'))}</p>
    <dl>${facts.map(([k, x]) => `<div><dt>${k}</dt><dd>${esc(x)}</dd></div>`).join('')}</dl>
    <div class="pal-side-acts"><button class="btn sm" type="button" data-side="open">Open</button><button class="btn sm" type="button" data-side="act">Actions</button><button class="btn btn-ghost sm" type="button" data-side="close">Close preview</button></div>`;
  const stop = sideStop = new AbortController();
  // Holding an arrow key passes many files. Only the one it stops on is loaded.
  setTimeout(() => { if (!stop.signal.aborted) preview(about, qs('.pal-shot', side), stop.signal); }, 90);
}
side.onclick = (e) => {
  const b = e.target.closest('[data-side]');
  if (!b) return;
  if (b.dataset.side === 'close') { peek = false; drawSide(); drawFoot(); return input.focus(); }
  if (!selected?.file) return;
  if (b.dataset.side === 'open') run(selected);
  else push(selected.actions());
};
function togglePeek() {
  if (!peek && !selected?.file) return;
  peek = !peek;
  drawSide();
  drawFoot();
  say(peek ? 'Preview of ' + labelOf(selected.file) + '. ' + typeWord(selected.file) + ', ' + whoText(selected.file) + '. Space closes it.' : 'Preview closed');
}

const undoButton = () => qsa('[data-u]', $('undoStack')).pop();
function drawFoot() {
  const hints = [];
  if (picked.size && stack.length === 1) hints.push(['Tab', 'Actions for ' + count(picked.size, 'file')], ['⇧ ↵', 'Select'], ['Esc', 'Clear']);
  else {
    if (selected && !selected.off) hints.push(['↵', selected.verb || (selected.file ? 'Open' : selected.deeper ? 'Choose' : 'Select')]);
    if (selected?.actions) hints.push(['Tab', 'Actions']);
    if (selected?.file) hints.push([nav || !input.value ? 'Space' : '⇧ Space', peek ? 'Close preview' : 'Preview'], ['⇧ ↵', 'Select']);
    if (stack.length > 1) hints.push(['Esc', 'Back']);
  }
  if (!input.value && undoButton()) hints.push([keyName('Z'), 'Undo']);
  foot.innerHTML = hints.map(([k, t]) => `<span><kbd>${k}</kbd>${esc(t)}</span>`).join('');
  help.textContent = stack.length > 1 ? 'Escape goes back.' : selected?.file || picked.size ? 'Tab opens actions. Shift and Space previews. Shift and Enter selects several files.' : '';
}

// ---- keys ----
input.addEventListener('input', () => { holdPreviews(); nav = false; peek = false; draw(); });
main.addEventListener('keydown', (e) => {
  if (e.isComposing || !stack.length || top().body || ![input, heading, list].includes(e.target)) return;
  const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
  const stop = () => e.preventDefault();
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    stop();
    const by = e.key === 'ArrowUp' ? -1 : 1;
    if (e.shiftKey && selected?.file) {
      if (!picked.has(selected.file.slug)) pick(selected);
      step(by);
      if (selected?.file && !picked.has(selected.file.slug)) pick(selected);
    } else step(by);
  } else if (e.key === 'Enter') {
    stop();
    if (e.shiftKey && selected?.file) { pick(selected); nav = true; }
    else if (!e.shiftKey && !e.repeat) run(selected);
  } else if (e.key === 'Tab' && !e.shiftKey && plain) {
    if (picked.size && stack.length === 1) { stop(); push(manyView(pickedFiles())); }
    else if (selected?.actions) { stop(); push(selected.actions()); }
  } else if (e.key === ' ' && plain && (peek || (selected?.file && (e.shiftKey || nav || !input.value)))) {
    stop();
    togglePeek();
  } else if (e.key.toLowerCase() === 'z' && (e.metaKey || e.ctrlKey) && !e.shiftKey && !input.value) {
    const undo = undoButton();
    if (undo) { stop(); undo.click(); }
  } else if (e.key === 'Backspace' && !input.value && stack.length > 1 && !e.repeat) { stop(); pop(); }
});
qs('button', trail).onclick = () => { if (!top().busy) pop(); };
// One step back. Answers false when there is nothing left to go back to.
function back() {
  if (top().busy) return true;
  if (peek) togglePeek();
  else if (stack.length > 1) pop();
  else if (picked.size) clearPicks();
  else return false;
  return true;
}
// Chrome lets a page hold back one close request and then closes on the next Escape, so the key is
// taken here. The cancel event still brings the back gesture on Android.
dialog.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !e.isComposing && stack.length && !main.hidden && back()) { e.preventDefault(); e.stopPropagation(); } });
dialog.addEventListener('cancel', (e) => {
  // The new key form (connect.js) has just answered this one itself: find the focus again.
  if (e.defaultPrevented) return void (top() && !main.hidden && refocus());
  if (e.target === dialog && stack.length && !main.hidden && back()) e.preventDefault();
});
const refocus = () => (top().body ? show(false) : input.focus());
$('commandBack').addEventListener('click', () => { if (top()) refocus(); });

// ---- pasting and dropping ----
input.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData.files || [])];
  if (files.length) { e.preventDefault(); return publish({ files }); }
  const text = e.clipboardData.getData('text');
  if (stack.length > 1 || input.value || !text.trim()) return;
  if (readAddress(text, homes())) return;
  // One line is a search. Anything longer is something to publish.
  if (/\S\s*\n\s*\S/.test(text) || text.length > 400 || /^\s*<[a-z!?]/i.test(text)) { e.preventDefault(); publish({ text }); }
});
const carriesFiles = (e) => !!stack.length && !main.hidden && !top().busy && hasFiles(e);
dialog.addEventListener('dragover', (e) => { if (!carriesFiles(e)) return; e.preventDefault(); e.stopPropagation(); dialog.classList.add('dropping'); });
dialog.addEventListener('dragleave', (e) => { if (!dialog.contains(e.relatedTarget)) dialog.classList.remove('dropping'); });
dialog.addEventListener('drop', (e) => {
  dialog.classList.remove('dropping');
  if (!carriesFiles(e) || !e.dataTransfer.files.length) return;
  e.preventDefault();
  e.stopPropagation();
  publish({ files: [...e.dataTransfer.files] });
});

// ---- questions and forms ----
// A question before something that cannot be taken back, or opens or cuts off access. It starts on Cancel.
function askFirst({ title, body, ok, danger = true, files = [] }) {
  return new Promise((resolve) => {
    push({
      name: 'confirm', title, about: top().about, onleave: () => resolve(false),
      body(into) {
        into.innerHTML = `<div class="pal-ask" role="alertdialog" aria-label="${esc(title)}" aria-describedby="palAskB"><div id="palAskB"><p>${esc(body)}</p>${files.length > 1 ? `<ul tabindex="0" aria-label="Files">${files.map((a) => `<li>${esc(nameOf(a))}</li>`).join('')}</ul>` : ''}</div><div class="dlg-f"><button class="btn" type="button" data-no>Cancel</button><button class="btn ${danger ? 'btn-danger solid' : 'btn-blue'}" type="button" data-yes>${esc(ok)}</button></div></div>`;
        qs('[data-no]', into).onclick = () => pop();
        qs('[data-yes]', into).onclick = () => { resolve(true); pop(); };
        // Safari's Tab passes over buttons, so Tab and the arrows move between these two here.
        qs('.dlg-f', into).onkeydown = (e) => {
          if (!['Tab', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(e.key)) return;
          e.preventDefault();
          qs(e.target.matches('[data-no]') ? '[data-yes]' : '[data-no]', into).focus();
        };
        return qs('[data-no]', into);
      },
    });
  });
}
// submit() answers what is wrong, or nothing once it has moved on. What was typed stays.
function form({ name = 'form', title, intro, fields, ok, submit, about, focus, extra }) {
  const view = {
    name, title, about,
    body(into) {
      if (view.node) { into.append(view.node); return qs('[type=submit]', view.node); }
      const f = view.node = node(`<form class="pal-form" novalidate>${intro ? `<p class="dlg-b">${esc(intro)}</p>` : ''}<div class="pal-fields"></div><p class="err" role="alert"></p><div class="dlg-f">${extra ? `<button class="btn btn-ghost pal-extra" type="button">${esc(extra.label)}</button>` : ''}<button class="btn" type="button" data-no>Cancel</button><button class="btn btn-blue" type="submit">${esc(ok)}</button></div></form>`);
      const holder = qs('.pal-fields', f), err = qs('.err', f), send = qs('[type=submit]', f);
      for (const x of fields) holder.append(field(x));
      const named = fields.filter((x) => x.name);
      const values = () => Object.fromEntries(named.map((x) => [x.name, x.type === 'seg' ? qs(`[name="pal-${x.name}"]:checked`, holder)?.value : qs(`[name="pal-${x.name}"]`, holder)?.value ?? '']));
      const sync = () => {
        const now = values();
        for (const x of fields) if (x.when) qs(`[data-field="${x.name}"]`, holder).hidden = !x.when(now);
        for (const x of fields) if (x.live) qs(`[data-field="${x.name}"] .hint`, holder).textContent = x.live(now);
      };
      const touched = new Set();
      sync();
      f.oninput = (e) => { if (e.target.name) touched.add(e.target.name.slice(4)); err.textContent = ''; sync(); };
      f.onkeydown = (e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); f.requestSubmit(); } };
      qs('[data-no]', f).onclick = () => { if (!view.busy) pop(); };
      if (extra) qs('.pal-extra', f).onclick = () => extra.run(values());
      f.onsubmit = async (e) => {
        e.preventDefault();
        if (view.busy) return;
        view.busy = true;
        err.textContent = '';
        const done = busy(send);
        let problem;
        try { problem = await submit(values(), touched); }
        finally { view.busy = false; done(); }
        if (!problem) return;
        if (!(f.isConnected && dialog.open)) return toast(problem, { error: true });
        err.textContent = problem;
        if (focus && focus !== 'submit') qs(`[name="pal-${focus}"]`, holder)?.focus();
      };
      into.append(f);
      if (focus === 'submit') return send;
      const first = qs(focus ? `[name="pal-${focus}"]` : 'input:not([type=radio]), select, textarea', holder) || send;
      if (first.select && first.value) setTimeout(() => first.select(), 0);
      return first;
    },
  };
  return view;
}
function field(x) {
  if (x.node) return x.node;
  const name = 'pal-' + x.name, hint = x.hint || x.live ? `<span class="hint">${esc(x.hint || '')}</span>` : '';
  if (x.type === 'seg') {
    return node(`<fieldset data-field="${x.name}"><legend>${esc(x.label)}</legend><div class="seg" role="radiogroup" aria-label="${esc(x.label)}">${x.options.map(([v, l, i]) => `<label><input type="radio" name="${name}" value="${esc(v)}"${v === x.value ? ' checked' : ''}><span>${i ? ic(i) : ''}${esc(l)}</span></label>`).join('')}</div>${hint}</fieldset>`);
  }
  const wrap = node(`<label class="field" data-field="${x.name}"><span>${esc(x.label)}</span></label>`);
  let control;
  if (x.type === 'select') control = node(`<select>${x.options.map(([v, l]) => `<option value="${esc(v)}">${esc(l)}</option>`).join('')}</select>`);
  else if (x.type === 'textarea') control = node('<textarea rows="4" spellcheck="false"></textarea>');
  else {
    control = document.createElement('input');
    control.type = x.type || 'text';
    control.autocomplete = x.type === 'password' ? 'new-password' : 'off';
    if (x.max) control.maxLength = x.max;
    if (x.min) control.min = x.min;
  }
  if (x.address) control.dataset.address = '';
  if (x.mono) { control.classList.add('mono'); control.spellcheck = false; control.setAttribute('autocapitalize', 'none'); control.setAttribute('autocorrect', 'off'); }
  control.name = name;
  control.value = x.value ?? '';
  if (x.placeholder) control.placeholder = x.placeholder;
  if (x.list) { control.setAttribute('list', name + '-list'); wrap.append(node(`<datalist id="${name}-list">${x.list.map((v) => `<option value="${esc(v)}">`).join('')}</datalist>`)); }
  wrap.append(control);
  if (hint) wrap.append(node(hint));
  return wrap;
}
const fresh = (files) => files.map((a) => bySlug(a.slug)).filter(Boolean);
const namesOf = (files) => fileNames(files);
// Runs a change, then goes back to the search with the changed file still highlighted.
async function finish(work) {
  const still = guard();
  const ok = await work;
  if (still() && stack.length > 1) home();
  else if (dialog.open && stack.length && !top().body) draw(selected?.key);
  return ok;
}

// ---- rows ----
const has = (words, ...texts) => { const t = texts.map(foldText).join(' '); return words.every((w) => t.includes(w)); };
const matching = (words, items) => items.filter((r) => has(words, r.label, r.sub || '', r.words || ''));
const link = (key, label, icon, view, extra) => ({ key, label, icon, stay: true, deeper: true, run: () => push(view()), ...extra });
const typeWord = (a) => (DRAWINGS[a.type] || [])[1] || TYPES[a.type] || a.type;
const typeIcon = (a) => (DRAWINGS[a.type] || ['page'])[0];
const homes = () => [S.baseUrl, S.artifactUrl, location.origin].filter(Boolean);
function fileRow(a) {
  // Which of the files with this title it is comes first, and is never cut off.
  const which = whichOf(a);
  const place = a.project && !which ? pathLabel(a.project) : '';
  const soon = !a.disabled && expiring(a) ? 'File ends in ' + timeLeft(a.expiresAt) : '';
  return {
    key: 'file:' + a.slug, kind: 'file', file: a, label: titleOf(a), which: !!which, sub: [which, titleOf(a) === a.slug || which.endsWith(fileName(a)) ? '' : fileName(a), place, soon].filter(Boolean).join(' ·\u00a0'),
    icon: typeIcon(a), meta: [typeWord(a), whoText(a), ago(shownAt(a))], run: () => visit('#a/' + encodeURIComponent(a.slug)), actions: () => fileView(a),
  };
}
function projectRow(path) {
  const n = S.projects.get(path)?.descendants;
  return { key: 'project:' + path, kind: 'project', label: pathLabel(path), icon: folderIcon(path), meta: (isShared(path) ? 'Shared, ' : '') + (n ? count(n, 'file') : 'Empty'), run: () => visit(projHash(path)), actions: () => projectView(path) };
}
const trashRow = (a, i, rows) => { const which = whichOf(a, [...(rows || []), ...S.items]); return { key: 'trash:' + a.slug, kind: 'trash', label: titleOf(a), which: !!which, sub: [which, which.endsWith(fileName(a)) ? '' : fileName(a)].filter(Boolean).join(' ·\u00a0'), icon: 'trash', meta: 'Will be deleted ' + fmtDate(a.purgeAt), stay: true, deeper: true, run: () => push(trashedView(a)), actions: () => trashedView(a) }; };
const keyState = (k) => (k.broken ? 'Broken' : k.disabled ? 'Turned off' : k.expiresAt && Date.parse(k.expiresAt) <= Date.now() ? 'Ended' : '');
function keyRow(k) {
  return { key: 'key:' + k.id, kind: 'key', label: k.name, sub: [k.prefix && k.prefix + '…', keyWords(k)].filter(Boolean).join(' ·\u00a0'), icon: 'key', meta: [keyState(k), usedWords(k.lastUsedAt)].filter(Boolean), stay: true, deeper: true, run: () => push(keyView(k)), actions: () => keyView(k) };
}
const savedRow = (s) => ({ key: 'saved:' + s.query, label: s.name, sub: s.name === s.query ? '' : s.query, icon: 'search', kind: 'saved', stay: true, verb: 'Search', run: () => { input.value = s.query; nav = false; draw(); }, actions: () => savedView(s) });

// What can be done from anywhere. A command that cannot work now says why instead.
function commands() {
  const blocked = publishBlock(), cfg = S.cfg || {};
  const adds = (row) => (blocked ? { ...row, stay: true, deeper: false, meta: 'Not now', run: () => toast(blocked, { error: true }) } : row);
  const list = [
    adds({ key: 'cmd:new', label: 'New file', icon: 'plus', stay: true, deeper: true, run: () => publish({}), words: 'publish paste upload drop quick add something' }),
    adds({ key: 'cmd:options', label: 'New file with options', icon: 'upload', run: () => openNew({}), words: 'publish address tags end date link preview' }),
    { key: 'cmd:project', label: 'New project', icon: 'folder-plus', run: () => newProject(currentProject()), words: 'create folder' },
    offers('redirect') && adds(link('cmd:short', 'New short link', 'link', () => shortLinkView(''), { words: 'redirect address url create' })),
    link('cmd:setup', 'Connect a tool', 'plug', setupView, { words: 'agent mcp codex cursor claude code opencode t3 terminal cli ci set up config snippet' }),
    { key: 'cmd:code', label: 'Connect your terminal', icon: 'code', run: () => window.open('/connect', '_blank', 'noopener'), words: 'approve allow connect device' },
    { key: 'cmd:new-key', label: 'New key', icon: 'key', stay: true, deeper: true, run: openCommandKey, words: 'create token api key' },
    link('cmd:keys', 'Manage keys', 'key', keysView, { words: 'api tokens turn off remove' }),
    link('cmd:trash', 'Find in Trash', 'trash', trashView, { words: 'deleted restore recover undelete' }),
    { key: 'cmd:signout', label: 'Sign out', icon: 'logout', run: () => signOutHere(), words: 'log out leave' },
    { key: 'cmd:help', label: 'Help and feedback', icon: 'help', run: () => openHelp(), words: 'support bug idea question guides shortcuts getting started' },
    { key: 'cmd:theme', label: isDark() ? 'Switch to light theme' : 'Switch to dark theme', icon: isDark() ? 'sun' : 'moon', run: toggleTheme, words: 'appearance colours dark light' },
    cfg.hosted && cfg.accountUrl && { key: 'cmd:plan', label: 'Your account', icon: 'open', run: () => window.open(cfg.accountUrl, '_blank', 'noopener'), words: 'billing plan upgrade subscription invoice' },
    isDesk(S.route) && S.route.name !== 'library' && S.tabs.get(locKey(S.route)) && { key: 'cmd:tab', label: 'Tab menu', icon: 'pin', run: () => tabActions($('tabMenu'), locKey(S.route)) },
  ];
  return list.filter(Boolean).map((c) => ({ counts: true, ...c }));
}
function pages() {
  const room = typeof usageData !== 'undefined' && usageData && usageData.limits;
  const to = (id, label, icon, words) => ({ counts: true, key: 'page:' + id, label, icon, words, run: () => visit('#' + id) });
  return [
    to('library', 'All files', 'files', 'library home'),
    ...[...views].filter(([, view]) => !view.quiet).map(([key, view]) => to(key, view.label, view.icon)),
    to('trash', 'Trash', 'trash'),
    to('connect', 'Connect', 'plug'),
    to('settings', 'Settings', 'sliders', 'preferences password'),
    { ...to('settings/room', 'Room left', 'gauge', 'storage space limit usage quota make room'), meta: room ? roomLine(room) : '' },
    to('settings/sharing', 'What people see', 'eye', 'toolbar markdown viewer'),
    to('settings/brand', 'Your name and logo', 'image', 'brand accent colour favicon'),
    to('settings/files', 'Your files', 'download', 'download everything export zip backup'),
    to('settings/about', 'About', 'help', 'version'),
  ];
}

// Key and Trash lists are read once per opening, when a search first needs them.
function lazy(name, read) {
  if (!asked.has(name)) {
    const mine = sameOpening();
    const entry = { rows: [], done: false };
    asked.set(name, entry);
    read().then((r) => {
      entry.done = true;
      if (!mine()) return;
      if (r.error) entry.error = r.error;
      else entry.rows = r.rows;
      if (stack.length === 1) draw(selected?.key);
    });
  }
  return asked.get(name);
}
const trashList = () => fromApi(api('GET', '/api/trash'), (data) => ({ rows: data }));
// The Connect screen starts clean on its first visit. Do that now, before a key is made or removed
// here, or the visit would throw it away.
const readyConnect = () => { if (!renderConnect.loaded) renderConnect(); };
const keyList = () => { readyConnect(); return fromApi(api('GET', '/api/keys'), (data) => { takeKeys(data); return { rows: CON.keys }; }); };
const libraryState = () => (S.loaded ? {} : S.loadError ? { note: 'Could not load your files. ' + S.loadError } : { note: 'Loading your files…', waiting: true });
const reloadRow = () => (!S.loaded && S.loadError ? [{ title: '', items: [{ key: 'reload', label: 'Try again', icon: 'refresh', stay: true, run: async () => { S.loadError = ''; draw(); await refresh(); if (dialog.open && !top().body) draw(); } }] }] : []);

function rootRows(text, words) {
  if (!words.length) return idleRows();
  const address = readAddress(text, homes());
  if (address && address.kind !== 'home') return Object.assign(addressRows(address), libraryState());
  const query = parseQuery(text, { now: Date.now(), projects: allPaths(), starred: (a) => stars.has(a.slug) });
  const found = S.loaded ? findFiles(S.items, query) : { named: [], understood: [], filters: query.explicit };
  const sections = [...reloadRow()];
  const c = query.completing;
  let hints = [];
  if (c && (FILTER_VALUES[c.key] || c.key === 'project' || c.key === 'tag')) {
    const values = c.key === 'project' ? ['none', ...allPaths()] : c.key === 'tag' ? [...new Set(S.items.flatMap((a) => a.tags || []))].sort() : FILTER_VALUES[c.key];
    const want = foldText(c.value);
    const written = (v) => c.key + ':' + (/\s/.test(v) ? '"' + v + '"' : v);
    hints = [{ title: 'Filter by ' + c.key, items: values.filter((v) => foldText(v) !== want && foldText(v).includes(want)).slice(0, 8).map((v) => ({
      key: 'fill:' + v, label: written(v), icon: 'tag', stay: true, verb: 'Add filter', offer: true,
      run: () => { input.value = text.slice(0, c.at) + written(v) + ' '; nav = false; draw(); },
    })) }];
  }
  // While the filter means nothing yet, finishing it comes first.
  const early = !c?.value || query.problems.length;
  if (early) sections.push(...hints);
  const fold = words.join(' ');
  const exact = (a) => foldText(a.slug) === fold || foldText(a.title) === fold;
  // "copy link plan" asks for the link by name, so those files come before anything else.
  const wanted = !found.named.some(exact) && /^copy link (.+)/.exec(fold);
  if (wanted) sections.push({ title: 'Copy link', items: searchArtifacts(S.items, wanted[1]).slice(0, 8).map((a) => ({ ...fileRow(a), key: 'copy:' + a.slug, icon: 'copy', verb: liveWords(a), run: () => copyLink(a) })) });
  const files = [];
  const group = (title, items) => files.push({ title, items: items.slice(0, MAX_ROWS + 1).map(fileRow) });
  if (found.understood.length) { group(found.filters.length > query.explicit.length ? 'Files with these words' : 'Files', found.named); group('Files that fit', found.understood); }
  else group('Files', found.named);
  // A file asked for by its whole name is what Enter is for.
  const named = found.named.some(exact);
  if (named) sections.push(...files);
  if (!query.explicit.length && !query.problems.length) {
    const projects = allPaths().map(projectRow), path = fold.replace(/ ?\/ ?/g, '/');
    const whole = projects.filter((p) => foldText(p.label).replaceAll(' / ', '/') === path);
    sections.push({ title: 'Actions', items: matching(words, commands()) }, { title: 'Go to', items: matching(words, pages()) },
      { title: 'Saved searches', items: matching(words, prefs.saved.map(savedRow)) },
      { title: 'Projects', items: [...whole, ...matching(words, projects).filter((p) => !whole.some((w) => w.key === p.key))].slice(0, 20) });
  }
  if (!named) sections.push(...files);
  if (!early) sections.push(...hints);
  if ((found.named.length || found.understood.length) && !prefs.saved.some((s) => s.query === text.trim())) {
    sections.push({ title: 'This search', items: [link('save', 'Save this search', 'star', () => saveView(text.trim()), { offer: true })] });
  }
  let waiting = false;
  if (!query.explicit.length && !query.problems.length && fold.length > 1) {
    const keys = lazy('keys', keyList), trash = lazy('trash', trashList);
    sections.push({ title: 'Keys', items: keys.rows.map(keyRow).filter((r) => has(words, r.label, r.sub)).slice(0, 5) });
    sections.push({ title: 'In Trash', items: searchArtifacts(trash.rows, text).slice(0, 5).map(trashRow) });
    waiting = !keys.done || !trash.done;
    const unread = ['keys', 'trash'].filter((n) => asked.get(n).error);
    if (unread.length) sections.push({ title: '', items: [{ key: 'reread', label: 'Search ' + unread.map((n) => (n === 'keys' ? 'keys' : 'Trash')).join(' and ') + ' again', sub: 'It could not be read just now.', icon: 'refresh', stay: true, offer: true, run: () => { unread.forEach((n) => asked.delete(n)); draw(); } }] });
  }
  Object.assign(sections, libraryState());
  // Keys and Trash are asked for separately: until they answer, nothing is known to be missing.
  if (waiting && !sections.some((x) => x.items.length)) sections.waiting = true;
  sections.read = [...found.filters, ...query.problems.map((label) => ({ label, problem: true }))];
  return sections;
}
function idleRows() {
  const all = commands(), places = pages(), keys = (list, wanted) => wanted.map((k) => list.find((r) => r.key === k)).filter(Boolean);
  const state = libraryState();
  if (S.loaded && !S.items.length && !S.projects.size) {
    return Object.assign([
      { title: 'Start here', items: keys(all, ['cmd:new', 'cmd:setup', 'cmd:help']) },
    ], { note: 'Nothing published yet. Paste text or drop a file here to publish it.' });
  }
  const often = [...all, ...places].map((r) => [r, uses(r.key)]).filter(([, w]) => w >= 1.5).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([r]) => r);
  const rest = (items) => items.filter((r) => !often.some((o) => o.key === r.key));
  // Files opened in this browser, then the newest ones to fill the list.
  const newest = [...S.items].sort((a, b) => (b.updatedAt || '').localeCompare(a.updatedAt || ''));
  const opened = [...new Set([...recent.map(bySlug).filter(Boolean), ...newest])].slice(0, 5);
  return Object.assign([
    ...reloadRow(),
    { title: 'Recent files', items: opened.map(fileRow) },
    { title: 'Recent projects', items: visitedProjects().filter((p) => S.projects.has(p)).slice(0, 3).map(projectRow) },
    { title: 'Used often', items: often },
    { title: 'Saved searches', items: prefs.saved.slice(0, 6).map(savedRow) },
    { title: 'Actions', items: rest(keys(all, ['cmd:new', 'cmd:project', 'cmd:setup', 'cmd:help', 'cmd:plan'])) },
    { title: 'Go to', items: rest(keys(places, ['page:library', 'page:connect', 'page:settings', 'page:settings/room', 'page:trash'])) },
  ], state);
}
function addressRows(address) {
  if (address.kind === 'web') {
    if (!offers('redirect')) return [];
    return [{ title: 'This address', items: [link('short', 'Make a short link to ' + new URL(address.url).host, 'link', () => shortLinkView(address.url), { sub: address.url })] }];
  }
  if (address.kind === 'project') return [{ title: 'From this link', items: S.projects.has(address.path) ? [projectRow(address.path)] : [] }];
  const a = bySlug(address.slug);
  if (a) return [{ title: 'From this link', items: [fileRow(a)] }];
  if (!S.loaded) return [];
  const trash = lazy('trash', trashList);
  const gone = trash.rows.find((t) => t.slug === address.slug);
  const out = [{ title: 'In Trash', items: gone ? [trashRow(gone)] : [] }];
  if (!trash.done) out.waiting = true;
  else if (!gone) out.read = [{ label: 'No file of yours is at /a/' + address.slug, problem: true }];
  return out;
}

// ---- one file ----
// Pinned copies and answers live on the page of a file; these rows go there.
const canPin = (a) => PINNABLE.has(a.type) && !shut(a) && (!S.limits.mode || S.limits.mode === 'active');
// The file page moves to its answers once they are read. Already on it, they are there to go to.
function readNotes(a) {
  const hash = '#a/' + encodeURIComponent(a.slug);
  // After the palette has closed and given focus back.
  if (location.hash === hash) return void setTimeout(() => focusPart('notesHead'), 50);
  S.showFeedback = a.slug;
  visit(hash);
}
function keepCopy(a) {
  visit('#a/' + encodeURIComponent(a.slug));
  const press = () => { const b = qs('#vFile [data-act=pin-new][data-id=""]'); if (b) { seen.disconnect(); b.click(); } return !!b; };
  const seen = new MutationObserver(press);
  if (press()) return;
  seen.observe($('vFile'), { childList: true, subtree: true });
  setTimeout(() => seen.disconnect(), 8000);
}
function fileView(a, message) {
  const slug = a.slug;
  const view = {
    name: 'actions', title: labelOf(a), about: slug, label: 'Actions for ' + labelOf(a), placeholder: 'Search actions', note: message,
    rows(text, words) {
      const f = bySlug(slug);
      if (!f) return [];
      const off = shut(f), isStarred = stars.has(slug);
      const group = (title, items) => ({ title, items: matching(words, items.filter(Boolean)) });
      return [
        group('Share', [
          !off && { key: 'copy', label: liveWords(f), sub: canAsk(f) ? liveSays(f) : '', wraps: true, icon: 'copy', run: () => copyLink(f) },
          !off && !!navigator.share && { key: 'share', label: shareWords(f) + '…', icon: 'share', run: () => shareFile(f) },
          !off && link('as', 'Copy as', 'code', () => copyView(f), { words: 'markdown html iframe embed qr code direct download link' }),
          canAsk(f) && { key: 'ask', label: REVIEW_WORDS, sub: reviewLine(f), wraps: true, icon: 'note', words: 'ask for an answer pinned copy saved give version reviewer client review', run: () => askForAnswer(f) },
          canPin(f) && { key: 'pin-copy', label: 'Save a copy of this version', icon: 'pin', words: 'pinned copy keep a copy for review', run: () => keepCopy(f) },
          !!f.feedbackCount && { key: 'notes', label: 'Read ' + count(f.feedbackCount, 'answer'), icon: 'note', words: 'feedback answers review notes', run: () => readNotes(f) },
        ]),
        group('Open', [
          { key: 'details', label: 'Open details', icon: 'files', run: () => visit('#a/' + encodeURIComponent(slug)) },
          !off && { key: 'tab', label: 'Open in a new tab', icon: 'open', run: () => openFile(f) },
          TOUCH && { key: 'peek', label: 'Preview', icon: 'eye', stay: true, run: () => push(previewView(f)) },
          { key: 'download', label: 'Download', icon: 'download', run: () => downloadFile(f), words: 'save source file' },
        ]),
        group('Organize', [
          link('rename', 'Rename', 'edit', () => renameView(f), { words: 'title' }),
          link('move', 'Move to project', 'move', () => moveView([f]), { meta: pathLabel(f.project) }),
          link('tag', 'Add tag', 'tag', () => tagView([f]), { meta: (f.tags || []).join(', ') }),
          { key: 'star', label: isStarred ? 'Unstar' : 'Star', icon: 'star', stay: true, run: () => { toggleStar(f); draw('star'); } },
          { key: 'pick', label: 'Select with others', icon: 'check', stay: true, words: 'multi bulk several', run: () => { picked.add(slug); home(); } },
        ]),
        group('Access', [
          link('access', 'Who can open it', 'globe', () => accessView([f]), { meta: whoText(f), words: 'visibility public private password access' }),
          link('expiry', 'Set end date', 'hourglass', () => endView([f]), { meta: f.expiresAt ? fmtDate(f.expiresAt, true) : 'No end date', words: 'ends expires expiry expiration' }),
          gated(f) && !off && { key: 'rotate', label: 'Change link…', icon: 'rotate', stay: true, danger: true, words: 'new link revoke old links', run: () => newLink(f) },
          f.disabled ? { key: 'toggle', label: 'Turn on…', icon: 'check', stay: true, words: 'enable link', run: () => turnFilesOn([f]) }
            : { key: 'toggle', label: 'Turn off…', icon: 'off', stay: true, words: 'disable link stop', run: () => turnFilesOff([f]) },
        ]),
        group('History', [
          f.type !== 'zip' && link('versions', 'Versions', 'history', () => versionsView(f), { words: 'version history previous compare restore bring back' }),
          { key: 'trash', label: 'Move to Trash…', icon: 'trash', danger: true, stay: true, words: 'delete remove', run: () => trashThem([f]) },
        ]),
      ];
    },
  };
  // The review link's date comes with the file's links, and the row is drawn again when it differs.
  if (canAsk(a)) lookReviewEnds(a, () => { if (dialog.open && top() === view) draw(selected?.key); });
  return view;
}
function manyView(files) {
  return {
    name: 'actions', title: count(files.length, 'file') + ' selected', label: 'Actions for ' + count(files.length, 'file'), placeholder: 'Search actions',
    rows(text, words) {
      const now = fresh(files);
      return [{ title: '', items: matching(words, [
        link('move', 'Move to project', 'move', () => moveView(now)),
        link('tag', 'Add tag', 'tag', () => tagView(now)),
        link('access', 'Who can open them', 'globe', () => accessView(now), { words: 'visibility public private password access' }),
        link('expiry', 'Set end date', 'hourglass', () => endView(now), { words: 'ends expires expiry' }),
        { key: 'download', label: 'Download', icon: 'download', run: async () => { for (const a of now) { await downloadFile(a); await new Promise((done) => setTimeout(done, 400)); } } },
        { key: 'copy', label: localServer() ? 'Copy for testing' : 'Copy links', icon: 'copy', run: () => copyLinks(now) },
        now.some((a) => !a.disabled) && { key: 'off', label: 'Turn off…', icon: 'off', stay: true, words: 'disable', run: () => turnFilesOff(now) },
        now.some((a) => a.disabled) && { key: 'on', label: 'Turn on…', icon: 'check', stay: true, words: 'enable', run: () => turnFilesOn(now) },
        { key: 'trash', label: 'Move to Trash…', icon: 'trash', danger: true, stay: true, words: 'delete remove', run: () => trashThem(now) },
      ].filter(Boolean)) }, { title: 'Selected', items: words.length ? [] : now.map((a) => ({ key: 'un:' + a.slug, label: titleOf(a), which: !!whichOf(a), sub: whichOf(a) || fileName(a), icon: 'x', stay: true, verb: 'Remove', run: () => {
        picked.delete(a.slug);
        files = files.filter((x) => x.slug !== a.slug);
        if (!files.length) return pop();
        top().title = heading.textContent = count(files.length, 'file') + ' selected';
        draw();
      } })) }];
    },
  };
}
function previewView(a) {
  return { name: 'preview', title: labelOf(a), about: a.slug, body(into) {
    into.innerHTML = '<div class="pal-sheet"><div class="pal-shot pv"></div></div>';
    const stop = new AbortController();
    this.onleave = () => stop.abort();
    preview(a, qs('.pal-shot', into), stop.signal);
  } };
}
const renameView = (a) => form({
  title: 'Rename ' + nameOf(a), ok: 'Rename', about: a.slug, focus: 'title', fields: [{ name: 'title', label: 'Title', value: titleOf(a), max: 200, hint: 'The link stays the same.' }],
  async submit({ title }) {
    const to = title.trim(), now = bySlug(a.slug);
    if (!to) return 'Type a title first.';
    if (!now) return 'This file is not in your library any more.';
    const still = guard();
    if (to === titleOf(now)) return void (still() && home());
    const item = { a: { ...now } };
    await sendChanges([item], { patch: () => ({ title: to }) });
    const r = item.result;
    if (!r.ok) {
      if (r.data.code !== 'changed_elsewhere') return 'The title is not saved. ' + whyNot(r);
      // The list is read again, so the next press saves over what is there now.
      await refresh();
      return 'This file was changed somewhere else. Press Enter to save your title over it.';
    }
    const after = bySlug(a.slug);
    if (after?.app) delete after.app.autoTitle;
    renderAll();
    toast('Renamed.');
    if (still()) homeTo('file:' + a.slug, to);
  },
});
function moveView(files) {
  const here = [...new Set(files.map((a) => a.project || ''))];
  return {
    name: 'choose', title: 'Move ' + namesOf(files), placeholder: 'Search or name a new project', about: files.length === 1 ? files[0].slug : null,
    rows(text, words) {
      const to = async (path) => {
        const note = widens(fresh(files), path);
        if (note && !await askFirst({ title: 'Move into a shared project?', body: note, ok: 'Move', danger: false })) return;
        await finish(moveFiles(files.map((a) => a.slug), path, { told: true }));
      };
      const paths = ['', ...allPaths()];
      const items = matching(words, paths.map((p) => ({ key: 'to:' + p, label: pathLabel(p), icon: p ? folderIcon(p) : 'inbox', meta: isShared(p) ? 'Shared' : '', current: here.length === 1 && here[0] === p, stay: true, verb: 'Move', run: () => to(p) })));
      const path = normPath(text);
      if (path && !pathError(path) && !paths.some((p) => foldText(p) === foldText(path))) items.push({ key: 'new', label: 'Create ' + pathLabel(path) + ' and move', icon: 'folder-plus', stay: true, run: async () => {
        const r = await createProject(path, { quiet: true });
        if (r.error) return toast(r.error, { error: true });
        to(r.path);
      } });
      return [{ title: 'Projects', items }];
    },
  };
}
const tagView = (files) => form({
  title: 'Tag ' + namesOf(files), ok: 'Add tag', about: files.length === 1 ? files[0].slug : null, focus: 'tag',
  fields: [{ name: 'tag', label: 'Tag', mono: true, list: [...new Set(S.items.flatMap((a) => a.tags || []))].sort(), hint: 'Lowercase letters, numbers and dashes. Other tags stay.' }],
  async submit({ tag }) {
    const t = cleanTag(tag);
    if (!t) return 'Type a tag first.';
    await finish(tagFiles(fresh(files), t));
  },
});

// ---- access ----
function accessView(files) {
  const now = [...new Set(files.map((a) => a.visibility || 'public'))];
  const one = files.length === 1;
  const set = (visibility, password) => finish(changeAccess(fresh(files), visibility, password));
  const option = (v, label, icon, sub, choose) => ({ key: v, label, sub, icon, current: now.length === 1 && now[0] === v, stay: true, run: choose });
  const same = (v) => now.length === 1 && now[0] === v;
  return {
    name: 'choose', title: 'Who can open ' + namesOf(files) + '?', placeholder: 'Search choices', about: one ? files[0].slug : null,
    rows: (text, words) => [{ title: '', items: matching(words, [
      option('private', 'Private', 'lock', 'Only people you send a private link to', async () => {
        if (same('private')) return pop();
        const still = ' ' + MAY_STILL(one ? 'the file' : 'one');
        const body = now.includes('password') ? 'The address and password you sent will stop opening ' + (one ? 'the file' : 'the files') + '.' + still + ' Send those people a private link instead.'
          : 'The plain address will stop opening.' + still + ' Send a private link to the people who need ' + (one ? 'it' : 'them') + '.';
        if (await askFirst({ title: 'Make ' + namesOf(files) + ' private?', body, ok: 'Make private', files })) set('private');
      }),
      option('password', 'Password', 'key', 'Anyone with the address and the password', async () => {
        const { pins, missed } = await withPins(files);
        const pinned = pinsSkipPassword(missed ? null : pins);
        const sent = now.includes('private') ? 'Anyone with the address and this password can open ' + (one ? 'it' : 'them') + '. Until now a private link was needed.' : same('password') ? 'The old password stops working.' : pinned ? '' : 'Links you already sent ask for this password.';
        push(form({
          title: 'Password for ' + namesOf(files), ok: 'Protect', focus: 'password', intro: [sent, pinned].filter(Boolean).join(' '),
          fields: [{ name: 'password', label: 'Password', type: 'password' }],
          submit: async ({ password }) => { if (!password) return 'Type a password first.'; await set('password', password); },
        }));
      }),
      option('public', 'Public', 'globe', 'Anyone with the address. Never listed or indexed', async () => {
        if (same('public')) return pop();
        if (await askFirst({ title: 'Make ' + namesOf(files) + ' public?', body: 'Anyone with the address can open ' + (one ? 'it' : 'them') + '.' + (now.includes('private') ? publicAgain(files) : ''), ok: 'Make public', files })) set('public');
      }),
    ]) }],
  };
}
function endView(files) {
  const lapsed = files.filter(expired);
  // A private file without an end has links of a set length, so its choice is not called "Never".
  const never = files.every((a) => a.visibility === 'private') ? neverWords('private') : 'Never';
  // A link copied before keeps the end it was made with.
  const earlier = files.some((a) => a.visibility === 'private') ? ' Links you copied earlier keep their own end.' : '';
  const before = new Map(files.map((a) => [a.slug, a.expiresAt || null]));
  const set = async (expiresAt) => {
    const until = expiresAt ? 'until ' + fmtFull(expiresAt) : 'with no end date';
    if (lapsed.length && !await askFirst({ title: 'Bring ' + namesOf(lapsed) + ' back?', body: 'The link ended. It works again ' + until + ', for the same people as before.', ok: 'Bring back', files: lapsed })) return;
    await finish(changeMany(fresh(files), {
      patch: () => ({ expiresAt }),
      doing: 'Saving the end date',
      message: (done) => fileNames(done) + (expiresAt ? (done.length === 1 ? ' ends ' : ' end ') + fmtFull(expiresAt) + '.' : (done.length === 1 ? ' has' : ' have') + ' no end date now.') + earlier,
      undo: lapsed.length ? undefined : (done) => changeMany(done, { patch: (a) => ({ expiresAt: before.get(a.slug) }), message: 'End date put back.' }),
    }));
  };
  const one = files.length === 1 ? files[0] : null;
  const current = one ? [one.expiresAt ? (lapsed.length ? 'File ended ' : 'File ends ') + fmtFull(one.expiresAt) + '.' : '', linksEndWords(one)].filter(Boolean).join(' ') : '';
  return {
    name: 'choose', title: 'When does ' + (files.length === 1 ? 'the file ' : '') + namesOf(files) + ' end?', placeholder: 'Search choices', note: current, about: files.length === 1 ? files[0].slug : null,
    rows: (text, words) => [{ title: '', items: matching(words, [
      ...[[1, 'Tomorrow'], [7, 'In 7 days'], [30, 'In 30 days'], [90, 'In 90 days']].map(([d, label]) => ({ key: 'd' + d, label, meta: fmtDate(endOfDay(isoDay(d))), icon: 'clock', stay: true, run: () => set(endOfDay(isoDay(d))) })),
      link('date', 'Choose a date', 'edit', () => form({
        title: 'End date for ' + namesOf(files), ok: 'Set end date', focus: 'day',
        fields: [{ name: 'day', label: 'File ends', type: 'date', min: isoDay(0) }, { name: 'time', label: 'At (optional)', type: 'time' }],
        submit: async ({ day, time }) => {
          if (!day) return 'Choose a date.';
          const at = endOfDay(day, time);
          if (!(Date.parse(at) > Date.now())) return 'That has already passed. Pick a later day or time.';
          await set(at);
        },
      })),
      { key: 'never', label: never, icon: 'x', current: files.every((a) => !a.expiresAt), stay: true, run: () => set(null) },
    ]) }],
  };
}
// Turning off and Trash end pinned copies. changes.js asks about those itself, so this asks only
// when there are none.
async function askUnlessPinned(files, question) {
  const still = guard();
  const { pins } = await withPins(files);
  if (!still()) return false;
  return !!pins.length || askFirst(question);
}
async function turnFilesOff(files) {
  const on = files.filter((a) => !a.disabled), one = on.length === 1;
  if (await askUnlessPinned(on, { title: 'Turn off ' + namesOf(on) + '?', body: (one ? 'Its link will' : 'Their links will') + ' not open until you turn ' + (one ? 'it' : 'them') + ' on. ' + MAY_STILL(one ? 'the file' : 'one') + ' Nothing is deleted.', ok: 'Turn off', files: on })) await finish(turnOff(fresh(on)));
}
async function turnFilesOn(files) {
  const off = files.filter((a) => a.disabled), a = off[0];
  if (!a) return;
  const who = { private: 'for people you sent a private link', password: 'for anyone with the password' }[a.visibility] || 'for anyone with the address';
  const body = off.length > 1 ? 'Their links work again, for the same people as before.' : expired(a) ? 'The link stays closed until you set a later end date.' : 'The link works again ' + who + '.';
  if (await askFirst({ title: 'Turn on ' + namesOf(off) + '?', body, ok: 'Turn on', files: off })) await finish(turnOn(fresh(off)));
}
async function newLink(a) {
  const still = guard();
  const { pins } = await withPins([a]);
  if (!still()) return;
  const body = 'Old links will stop opening. ' + MAY_STILL()
    + (pins.length ? ' This also ends ' + pinsCalled(pins) + ' for good.' : '')
    + (a.visibility === 'password' ? ' The address and the password stay.' : ' The file stays, and you get a new link to send.');
  if (!await askFirst({ title: 'Change the link of ' + nameOf(a) + '?', body, ok: 'Change link' })) return;
  const after = guard(), item = { a: { ...(bySlug(a.slug) || a) } };
  await sendChanges([item], { patch: () => ({ rotateToken: true }) });
  const r = item.result;
  if (!r.ok) {
    await refresh();
    return toast('The link is not changed. ' + whyNot(r), { error: true });
  }
  renderAll();
  const now = bySlug(a.slug) || a;
  delete now.rotateToken;
  const said = 'The link is new and the old ones no longer open. ' + liveWords(now) + ' gives you the new one.';
  if (after()) replace(fileView(now, said));
  else toast(said);
}
async function trashThem(files) {
  const one = files.length === 1;
  const body = (one ? 'Its link stops' : 'Their links stop') + ' opening. ' + MAY_STILL(one ? 'the file' : 'one') + ' Trash keeps ' + (one ? 'it' : 'them') + ' for 30 days.'
    + (files.some((a) => a.visibility === 'private') ? ' Undo within 10 minutes keeps the private links you sent. After that they stay dead.' : '')
    + (files.some((a) => S.detailDirty && S.route.slug === a.slug) ? ' Your unsaved changes on its page are lost.' : '');
  if (!await askUnlessPinned(files, { title: 'Move ' + namesOf(files) + ' to Trash?', body, ok: 'Move to Trash', files })) return;
  asked.delete('trash');
  await finish(trashFiles(fresh(files)));
}

// ---- copying in another format ----
const linkOf = async (a) => (a.visibility === 'private' ? mintLink(a) : canonicalLink(a));
const canDownloadDirect = (a) => a.type !== 'zip' && a.type !== 'redirect';
async function directLink(a) {
  const u = new URL(await linkOf(a));
  u.pathname = new URL(S.baseUrl).pathname.replace(/\/+$/, '') + '/a/' + a.slug + (a.type === 'pdf' ? '/file.pdf' : a.type === 'image' && a.image ? '/file.' + a.image.kind : '/source');
  u.searchParams.set('download', '1');
  return u.href;
}
// The copy starts inside the press, so the browser allows it even when the link arrives later.
function copy(text, message) {
  let value = '';
  const ready = typeof text === 'string' ? (value = text) : text.then((t) => (value = t));
  copyText(ready).then((ok) => {
    if (ok) { const here = onlyHere(value); return toast(here ? 'Copied for testing. ' + reachText(here) : message); }
    if (value) return copyByHand(value, 'Text to copy');
    text.catch((err) => toast(sentence(err.message) + ' Nothing was copied. Try again.', { error: true }));
  });
}
function copyView(a) {
  const title = titleOf(a), open = !gated(a);
  const as = (format, message) => () => copy(linkOf(a).then((url) => copyAs(format, { title, url, embed: canonicalLink(a) + '?raw=1' })), message);
  const here = onlyHere(canonicalLink(a));
  return {
    name: 'copy', title: 'Copy ' + nameOf(a), placeholder: 'Search formats', about: a.slug,
    note: [linksEndWords(a), here && reachText(here)].filter(Boolean).join(' '),
    rows: (text, words) => [{ title: '', items: matching(words, [
      { key: 'link', label: canAsk(a) ? 'Live link' : 'Link', sub: canAsk(a) ? LIVE_SAYS : '', icon: 'link', run: () => copyLink(a) },
      { key: 'markdown', label: 'Markdown', sub: '[title](link)', icon: 'markdown', run: as('markdown', 'Markdown link copied.') },
      { key: 'html', label: 'HTML', sub: '<a href="link">title</a>', icon: 'code', run: as('html', 'HTML link copied.') },
      { key: 'iframe', label: 'Embed', sub: '<iframe src="link">', icon: 'image', meta: open ? '' : 'Needs a public file', words: 'iframe', run: () => copy(copyAs('iframe', { title, embed: canonicalLink(a) + '?raw=1' }), open ? 'Embed code copied.' : 'Copied. Other sites cannot show this file until it is public.') },
      link('qr', 'QR code', 'qr', () => qrView(a), { meta: a.visibility === 'private' ? 'Needs a public file' : '' }),
      canDownloadDirect(a) && { key: 'direct', label: 'Direct download link', icon: 'download', run: () => copy(directLink(a), a.visibility === 'password' ? 'Copied. The reader has to open the normal link and type the password first.' : 'Direct download link copied.') },
    ].filter(Boolean)) }],
  };
}
function qrView(a) {
  const src = (format) => slugUrl(a) + '/qr?' + (format === 'png' ? 'format=png&scale=12' : 'scale=8');
  const here = onlyHere(canonicalLink(a));
  const message = [a.visibility === 'private' ? 'This file is private, so the code opens nothing. Make the file public first.' : a.visibility === 'password' ? 'A scan opens the password page.' : '', here && reachText(here)].filter(Boolean).join(' ');
  return { name: 'qr', title: 'QR code for ' + nameOf(a), about: a.slug, note: message, body(into) {
    into.innerHTML = `<div class="pal-qr"><img alt="QR code for ${esc(titleOf(a))}" src="${esc(src('svg'))}"><p class="mono">${esc(canonicalLink(a))}</p><div class="dlg-f"><button class="btn btn-blue" type="button">${ic('copy')}Copy image</button><a class="btn" href="${esc(src('png'))}" download="${esc(a.slug)}.png">PNG</a><a class="btn" href="${esc(src('svg'))}" download="${esc(a.slug)}.svg">SVG</a></div></div>`;
    qs('img', into).onerror = () => { qs('img', into).replaceWith(node('<p class="err" role="alert">The QR code could not be loaded. Go back and try again.</p>')); };
    const b = qs('button', into);
    b.onclick = async () => {
      try {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': fetch(src('png')).then((r) => { if (!r.ok) throw new Error(); return r.blob(); }) })]);
        toast('QR code copied.');
      } catch { toast('This browser did not copy the image. Download the PNG instead.', { error: true }); }
    };
    return b;
  } };
}

// ---- versions ----
function versionsView(a) {
  return {
    name: 'versions', title: 'Versions of ' + nameOf(a), placeholder: 'Search versions', about: a.slug,
    load: () => fromApi(api('GET', slugUrl(a) + '/versions'), (d) => d), empty: 'No earlier versions. One is kept each time you replace the file.',
    rows(text, words) {
      const revision = this.data?.revision;
      const items = (this.data?.versions || []).map((v) => ({
        key: v.id, label: versionTime(v.updatedAt, this.data.versions), sub: [TYPES[v.type] || v.type, Number(v.size).toLocaleString() + ' bytes', v.releaseNotes].filter(Boolean).join(' ·\u00a0'),
        icon: 'history', meta: ago(v.updatedAt), stay: true, deeper: true, verb: 'Compare', run: () => push(compareView(a, v, revision)),
      }));
      return [{ title: '', items: matching(words, items) }];
    },
  };
}
function compareView(a, v, listed) {
  const when = fmtFull(v.updatedAt);
  return { name: 'compare', title: 'Version from ' + when, about: a.slug, body(into) {
    const still = guard();
    into.innerHTML = '<div class="pal-diff"><p class="hint" role="status">Comparing…</p></div>';
    const box = into.firstElementChild;
    const now = bySlug(a.slug) || a;
    // Nothing to compare with when the stored file is gone; a version can still come back.
    const why = listed === null ? 'The stored file is missing. Bringing this version back repairs it.' : '';
    const done = (c) => {
      if (!still()) return;
      box.replaceChildren();
      if (c.error) {
        box.append(node(`<p class="err" role="alert">${esc(c.error)}</p>`), node('<button class="btn sm" type="button">Try again</button>'));
        qs('button', box).onclick = () => show(false);
        return qs('button', box).focus();
      }
      box.append(c.note ? node(`<p class="hint">${esc(c.note)}</p>`) : versionDiffNode(c, true));
      if (c.identical) return;
      const acts = node('<div class="dlg-f"><button class="btn" type="button">Back</button><button class="btn btn-blue" type="button">Bring back…</button></div>');
      acts.firstElementChild.onclick = () => pop();
      acts.lastElementChild.onclick = () => restore(a, v, c);
      into.append(acts);
      acts.lastElementChild.focus();
    };
    if (why) done({ note: why, revision: listed, live: { updatedAt: now.updatedAt } });
    else fromApi(api('GET', slugUrl(a) + '/versions/' + encodeURIComponent(v.id) + '/compare'), (d) => d).then(done);
  } };
}
async function restore(a, v, c) {
  const when = fmtFull(v.updatedAt), now = bySlug(a.slug) || a;
  const reach = { private: 'It stays private.', password: 'The same password still applies.' }[now.visibility] || 'Anyone with the address will see it.';
  if (S.detailDirty && S.route.slug === a.slug) return toast('Save or clear what you typed on the file’s page first.', { error: true });
  if (!await askFirst({ title: 'Bring back the version from ' + when + '?', body: 'It replaces the current content at the same link. ' + reach + ' The current content is kept under Versions.', ok: 'Bring back' })) return;
  const still = guard();
  const body = { visibility: now.visibility || 'public', updatedAt: c.live?.updatedAt || now.updatedAt };
  if (!APP_TYPES.has(v.type) && c.revision !== undefined) body.expectedRevision = c.revision;
  const r = await api('POST', slugUrl(a) + '/versions/' + encodeURIComponent(v.id) + '/restore', body);
  if (!r.ok) {
    const moved = ['content_changed', 'changed_elsewhere'].includes(r.data.code) || 'currentRevision' in r.data;
    if (moved) await refresh();
    const message = moved ? 'Not brought back. The file was changed somewhere else after you opened this. Open the version again to see what would change now.' : 'Not brought back. ' + whyNot(r);
    if (moved && still()) pop();
    return toast(message, { error: true });
  }
  await refresh();
  const back = 'The version from ' + when + ' is back, at the same link.';
  if (r.data.note && bySlug(a.slug)?.alt) readyToast(back + ' ' + r.data.note, ALT_TOAST, () => openAlt(a.slug));
  else toast([back, r.data.note].filter(Boolean).join(' '));
  if (still()) home();
}

// ---- Trash ----
function trashView() {
  return {
    name: 'trash', title: 'Trash', placeholder: 'Search deleted files', load: trashList, empty: 'Trash is empty. A file you move there stays for 30 days.',
    rows(text) { const all = this.data?.rows || []; return [{ title: '', items: (text.trim() ? searchArtifacts(all, text) : all).map(trashRow) }]; },
  };
}
function trashedView(a) {
  // Back to where this was opened from, with the lists read again.
  const after = async (work) => {
    const still = guard();
    await work;
    asked.delete('trash');
    for (const v of stack) if (v.name === 'trash') v.data = null;
    if (S.route.name === 'trash') await loadTrash();
    if (still()) pop();
  };
  return { name: 'actions', title: nameOf(a), label: 'Actions for ' + titleOf(a), placeholder: 'Search actions', note: 'In Trash. Will be deleted for good on ' + fmtDate(a.purgeAt, true) + '.', rows: (text, words) => [{ title: '', items: matching(words, [
    { key: 'restore', label: undoMinutes(a) ? 'Undo the move…' : 'Restore…', icon: 'rotate', stay: true, run: async () => {
      const keep = undoMinutes(a) > 0;
      // A late restore does not bring private links back, so it does not promise the same people.
      const body = !keep && a.visibility === 'private' ? 'The file returns to its old address. Send a new private link to anyone who needs it.'
        : 'It returns to the same address, for the same people as before.' + (keep ? ' The links you sent, review links and saved copies work again.' : '');
      if (await askFirst({ title: 'Restore ' + nameOf(a) + '?', body, ok: keep ? 'Undo' : 'Restore' })) after(restoreFiles([a], keep));
    } },
    { key: 'download', label: 'Download', icon: 'download', stay: true, run: async () => {
      const problem = await ownerDownload('trash', a.type === 'zip' ? a.slug + '.zip' : a.type === 'redirect' ? a.slug + '.txt' : fileName(a), a.slug);
      toast(problem ? 'Could not download ' + nameOf(a) + ': ' + problem : 'Download started.', { error: !!problem });
    } },
    { key: 'purge', label: 'Delete for good…', icon: 'trash', danger: true, stay: true, run: async () => {
      if (await askFirst({ title: 'Delete ' + nameOf(a) + ' for good?', body: 'You cannot undo this.', ok: 'Delete for good' })) after(purgeTrashed(a));
    } },
  ]) }] };
}

// ---- keys ----
function keysView() {
  return {
    name: 'keys', title: 'Keys', placeholder: 'Search keys', load: keyList, empty: 'No keys yet. ' + keySays(),
    rows(text, words) {
      return [{ title: '', items: (this.data?.rows || []).filter((k) => !CON.removing.has(k.id)).map(keyRow).filter((r) => has(words, r.label, r.sub)) },
        { title: '', items: matching(words, [{ key: 'new-key', label: 'New key', icon: 'plus', stay: true, words: 'create token', run: openCommandKey }]) }];
    },
  };
}
function keyView(k) {
  const after = async (work) => {
    const still = guard();
    await work;
    asked.delete('keys');
    for (const v of stack) if (v.name === 'keys') v.data = null;
    if (still()) pop();
  };
  const toggle = async () => {
    const question = k.disabled ? { title: 'Turn on “' + k.name + '”?', body: 'Anything that holds this key can use it again.', ok: 'Turn on' }
      : { title: 'Turn off “' + k.name + '”?', body: 'Whatever uses it stops working until you turn it on.', ok: 'Turn off' };
    if (!await askFirst(question)) return;
    const r = await api('PATCH', '/api/keys/' + encodeURIComponent(k.id), { disabled: !k.disabled });
    if (!r.ok) return toast(errText(r, 'Could not change the key'), { error: true });
    toast(k.disabled ? '“' + k.name + '” works again.' : '“' + k.name + '” is off. Turn it on to use it again.');
    after(loadKeys());
  };
  const remove = async () => {
    // connect.js asks by itself about a key used this week, and keeps an Undo for the others.
    const recently = !k.broken && Date.now() - ts(k.lastUsedAt) < 7 * DAY;
    if (!recently && !await askFirst({ title: 'Remove “' + k.name + '”?', body: usedWords(k.lastUsedAt) + '. Whatever uses it stops publishing at once.', ok: 'Remove key' })) return;
    if (!CON.keys) takeKeys([k]);
    after(removeKey(k));
  };
  const facts = k.broken ? 'It cannot be used. Remove it and make a new one.' : [keyWords(k), k.connectedFrom !== undefined && 'Made by artifacts connect', usedWords(k.lastUsedAt), endWords(k.expiresAt)].filter(Boolean).join('. ') + '.';
  return { name: 'key', title: 'Key “' + k.name + '”', label: 'Actions for the key ' + k.name, placeholder: 'Search actions', note: facts, rows: (text, words) => [{ title: '', items: matching(words, [
    !k.broken && !(k.expiresAt && Date.parse(k.expiresAt) <= Date.now()) && { key: 'toggle', label: k.disabled ? 'Turn on…' : 'Turn off…', icon: k.disabled ? 'check' : 'off', stay: true, words: 'enable disable', run: toggle },
    { key: 'remove', label: 'Remove…', icon: 'trash', danger: true, stay: true, words: 'revoke delete', run: remove },
  ].filter(Boolean)) }] };
}

// ---- projects ----
function projectView(path) {
  const name = pathLabel(path), tab = () => S.tabs.get(projHash(path));
  return { name: 'actions', title: name, label: 'Actions for the project ' + name, placeholder: 'Search actions', rows: (text, words) => {
    const info = S.projects.get(path);
    if (!info) return [];
    return [{ title: '', items: matching(words, [
      { key: 'open', label: 'Open', icon: 'folder', run: () => visit(projHash(path)) },
      { key: 'pin', label: tab()?.pinned ? 'Unpin tab' : 'Pin tab', icon: 'pin', stay: true, run: () => {
        if (!tab()) S.tabs.set(projHash(path), { path });
        togglePin(projHash(path));
        toast((tab().pinned ? 'Pinned ' : 'Unpinned ') + name + '.');
        draw('pin');
      } },
      depthOf(path) < 4 && { key: 'sub', label: 'New project inside', icon: 'folder-plus', run: () => newProject(path) },
      link('rename', 'Rename', 'edit', () => form({
        title: 'Rename ' + name, ok: 'Rename', focus: 'name', fields: [{ name: 'name', label: 'Name', value: leafOf(path), max: 64, hint: 'Links to the files do not change.' }],
        async submit(v) {
          const to = normPath([...path.split('/').slice(0, -1), v.name.replace(/\//g, ' ')].join('/'));
          if (!v.name.trim()) return 'Give it a name.';
          if (pathError(to)) return pathError(to);
          const still = guard();
          if (to !== path && !await renameProject(path, to)) return 'The project is not renamed.';
          if (to !== path) toast('Renamed to ' + leafOf(to) + '.');
          if (still()) homeTo('project:' + to, leafOf(to));
        },
      })),
      link('move', 'Move into', 'move', () => projectMoveView(path)),
      { key: 'delete', label: 'Delete project…', icon: 'trash', danger: true, stay: true, meta: info.descendants ? 'Holds ' + count(info.descendants, 'file') : '', run: async () => {
        const still = guard();
        await deleteProject(path);
        if (still() && !S.projects.has(path)) home();
      } },
    ].filter(Boolean)) }];
  } };
}
function projectMoveView(path) {
  const parent = parentOf(path);
  return { name: 'choose', title: 'Move ' + pathLabel(path) + ' into', placeholder: 'Search projects', rows: (text, words) => [{ title: '', items: matching(words, ['', ...allPaths()]
    .filter((p) => !under(p, path) && depthOf(p) + 1 + maxDepthBelow(path) <= 4)
    .map((p) => ({ key: 'into:' + p, label: p ? pathLabel(p) : 'Top level', icon: p ? folderIcon(p) : 'files', meta: isShared(p) ? 'Shared' : '', current: p === parent, stay: true, verb: 'Move', run: () => finish(moveProject(path, p)) }))) }] };
}

// ---- publishing ----
// The same run as every other way in (start.js): one result, with its progress, retry and errors.
// Answers what went wrong when the form should keep what was typed.
async function send(specs) {
  const blocked = publishBlock();
  if (blocked) return blocked;
  const still = guard();
  const joined = RUN.busy;
  const run = runPublishes(specs, specs.length === 1);
  const batch = RUN.jobs, revision = RUN.revision;
  const current = () => RUN.jobs === batch && RUN.revision === revision;
  const jobs = batch.slice(-specs.length);
  const done = () => jobs.filter((j) => j.state === 'done');
  const urlOf = (j) => shareUrlFor(bySlug(j.slug) || { slug: j.slug, type: j.spec.type, visibility: j.spec.fields.visibility }, j.url);
  const links = Promise.resolve(run).then(() => {
    // A newer upload can take over while the library refreshes. Leave its clipboard alone.
    if (!current() || !done().length) throw new Error('no current links');
    return done().map(urlOf).join('\n');
  });
  // Asked for inside the press, so the browser still lets the link be copied when it arrives.
  const copied = joined ? null : copyText(links, true);
  if (!copied) links.catch(() => {});
  const failure = await run;
  if (failure) {
    if ($('dDone').open) $('dDone').close();
    if (failure.cancelled) return 'Not published.';
    return failure.data.code === 'name_taken' ? 'Another file’s link already ends like that.' : 'Not published. ' + errText(failure, 'The server did not answer');
  }
  if (RUN.jobs !== batch) return;
  // The result stays; this closes under it, and focus later goes where it came from.
  const stayed = still();
  if (stayed) {
    const from = opener.get(dialog);
    if (from && $('dDone').open) opener.set($('dDone'), from);
    dialog.close();
  }
  // Someone who has moved on is told by the publish itself (start.js): no dialog follows them.
  if (!copied || !stayed) return;
  links.then((text) => copied.then((ok) => {
    if (!current()) return;
    const first = done()[0];
    if (!ok) return copyByHand(text, 'Link');
    const message = done().length > 1 ? 'Links copied.' : copyMessage(bySlug(first.slug) || { visibility: first.spec.fields.visibility }, text);
    // The result on screen says it in its own button; a message over it would hide the rest.
    const button = $('dDone').open && qs('#dDone [data-tcopy], #dDone [data-copyall]');
    if (!button) return toast(message);
    markCopied(button);
    announce(message);
  }), () => {});
}
function publish({ files, text }) {
  const blocked = publishBlock();
  if (blocked) return toast(blocked, { error: true });
  if (files?.some(needsJpeg)) return void readyPictures(files).then((ready) => publish({ files: ready, text }));
  let chosen = files;
  const kind = () => detectType(text || '') || 'md';
  const wrap = node('<div class="pal-src"><div class="pal-files"></div><label class="btn sm"><input class="sr" type="file" multiple><span></span></label></div>');
  const picker = qs('input', wrap);
  picker.accept = acceptList();
  const drawFiles = () => {
    qs('.pal-files', wrap).innerHTML = (chosen || []).map((f) => `<p>${ic('files')}<b>${esc(f.name)}</b><span>${f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB'}</span></p>`).join('');
    qs('label span', wrap).textContent = chosen ? 'Choose others' : 'Choose files';
  };
  picker.onchange = async () => { if (picker.files.length) { chosen = await readyPictures([...picker.files]); drawFiles(); picker.form?.dispatchEvent(new Event('input')); } };
  drawFiles();
  const byText = () => !chosen;
  // Text typed here is kept as it is in the New file form (drafts.js), and goes when this is closed.
  const draft = newDraftId();
  const keep = (v) => {
    if (document.body.dataset.state !== 'app') return;
    if (!chosen && v.text.trim()) keepDraft(draft, { kind: 'new', src: 'paste', type: detectType(v.text) || 'md', content: v.text, title: v.title.trim(), project: v.project, vis: v.visibility });
    else dropDraft(draft);
  };
  const view = form({
    name: 'publish', title: files ? 'Publish ' + (files.length === 1 ? files[0].name : count(files.length, 'file')) : 'New file', ok: 'Publish and copy link', focus: files || text ? 'submit' : 'text',
    fields: [
      { node: wrap },
      { name: 'text', label: 'Or paste text', type: 'textarea', value: text || '', placeholder: 'Markdown, HTML or a React component', when: byText, live: (v) => {
        keep(v);
        return UNKEPT.has(draft) ? unkeptSays(v.text) : v.text.trim() ? 'Looks like ' + (TYPES[detectType(v.text) || 'md']) + '.' : '';
      } },
      { name: 'title', label: 'Title (optional)', max: 200, placeholder: (text && guessTitle(kind(), text)) || 'Taken from the file', when: () => byText() || chosen.length === 1 },
      { name: 'project', label: 'Project', type: 'select', value: currentProject(), options: [['', 'No project'], ...allPaths().map((p) => [p, projectName(p)])], live: (v) => widens([v], v.project) },
      { name: 'visibility', label: 'Who can open it', type: 'seg', value: 'private', options: [['private', 'Private', 'lock'], ['password', 'Password', 'key'], ['public', 'Public', 'globe']] },
      { name: 'password', label: 'Password', type: 'password', when: (v) => v.visibility === 'password' },
    ],
    // Tags, an end date, an address of its own: the New file dialog, with what is here already.
    extra: { label: 'More options', run: (v) => { dropDraft(draft); dialog.close(); openNew({ files: chosen, text: chosen ? undefined : v.text || undefined, project: v.project }); } },
    async submit(v, touched) {
      if (!chosen && !v.text.trim()) return 'Paste something or choose a file first.';
      if (v.visibility === 'password' && !v.password) return 'Set a password first.';
      const fields = { project: v.project, visibility: v.visibility, ...(v.visibility === 'password' ? { password: v.password } : {}) };
      const title = v.title.trim(), explicit = { visibility: touched.has('visibility'), project: touched.has('project'), title: !!title };
      const specs = [];
      if (chosen) {
        for (const file of chosen) {
          const why = refusal(file);
          if (why) return why;
          const spec = fileSpec(file, fields);
          if (spec.error) return spec.error;
          if (chosen.length === 1 && title) { spec.fields.title = title; spec.nameTitle = false; }
          specs.push({ ...spec, explicit });
        }
      } else {
        const content = v.text, type = detectType(content) || 'md';
        if (type === 'redirect') {
          const why = badTarget(content.trim());
          if (why) return why;
        }
        const name = title || (type === 'redirect' ? '' : guessTitle(type, content));
        specs.push({ draft, name: name || 'pasted ' + (TYPES[type] || type), kind: 'inline', type, content: type === 'redirect' ? content.trim() : content, fields: { ...fields, ...(name ? { title: name } : {}) }, slug: name ? slugify(name) : undefined, autoSlug: !!name, explicit });
      }
      return send(specs);
    },
  });
  // Closed by the person. A session that ended closes it too, and keeps the text.
  view.onleave = () => { if (document.body.dataset.state === 'app' && !inRun(draft)) dropDraft(draft); };
  push(view);
}
function shortLinkView(url) {
  let suggested = '';
  try { const u = new URL(url); suggested = slugify((u.pathname.split('/').filter(Boolean).pop() || u.hostname.replace(/^www\./, '').split('.')[0]).replace(/\.[a-z0-9]+$/i, '')); } catch {}
  return form({
    name: 'short', title: 'New short link', ok: 'Create and copy link', focus: url ? 'address' : 'target',
    fields: [
      { name: 'target', label: 'Goes to', type: 'url', value: url, mono: true, placeholder: 'https://example.com/a/long/address' },
      { name: 'address', label: 'Short address (optional)', value: suggested, mono: true, address: true, placeholder: 'Made up if empty', live: (v) => v.address.trim() ? canonicalLink({ slug: v.address.trim() }) : '' },
      { name: 'visibility', label: 'Who can open it', type: 'seg', value: 'public', options: [['public', 'Public', 'globe'], ['private', 'Private', 'lock']], live: (v) => v.visibility === 'private' ? 'A private short link carries a key that stops working. Pick Public for print and QR codes. ' + widens([v], currentProject()) : 'Anyone with the short link reaches the address.' },
    ],
    async submit(v) {
      const target = v.target.trim(), slug = v.address.trim(), bad = badTarget(target);
      if (bad) return bad;
      if (slug && !SLUG_RE.test(slug)) return 'Use 3 to 64 lowercase letters, numbers and dashes.';
      if (slug && bySlug(slug)) return 'Another file’s link already ends like that.';
      return send([{ name: slug || 'short link', kind: 'inline', type: 'redirect', content: target, fields: { project: currentProject(), visibility: v.visibility }, slug: slug || undefined, autoSlug: false, explicit: {} }]);
    },
  });
}

// ---- saved searches ----
const saveView = (query) => form({
  title: 'Save this search', ok: 'Save', focus: 'name', fields: [{ name: 'name', label: 'Name', value: query, max: 80 }, { name: 'query', label: 'Search', value: query, mono: true, hint: 'Kept in this browser.' }],
  async submit({ name, query: text }) {
    if (!text.trim()) return 'Type a search first.';
    prefs.saved = [{ name: name.trim() || text.trim(), query: text.trim() }, ...prefs.saved.filter((s) => s.query !== text.trim() && s.query !== query)].slice(0, 30);
    savePrefs();
    toast('Search saved.');
    home();
  },
});
const savedView = (s) => ({ name: 'actions', title: s.name, label: 'Actions for the saved search ' + s.name, placeholder: 'Search actions', note: s.query, rows: (text, words) => [{ title: '', items: matching(words, [
  { key: 'run', label: 'Search', icon: 'search', stay: true, run: () => { home(); input.value = s.query; draw(); } },
  link('edit', 'Edit', 'edit', () => saveView(s.query)),
  { key: 'remove', label: 'Remove…', icon: 'trash', danger: true, stay: true, words: 'delete', run: async () => {
    if (!await askFirst({ title: 'Remove the saved search “' + s.name + '”?', body: 'No files change.', ok: 'Remove' })) return;
    prefs.saved = prefs.saved.filter((x) => x.query !== s.query);
    savePrefs();
    home();
  } },
]) }] });

// ---- the steps of Connect: the tool, then one command, or a key and what to paste ----
function setupView() {
  return { name: 'setup', title: 'Connect a tool', placeholder: 'Search tools', note: 'Step 1: choose the tool.', rows: (text, words) => [{ title: '', items: matching(words, Object.entries(TOOLS).map(([id, tool]) =>
    link('tool:' + id, tool.name, id === 'terminal' || id === 'ci' ? 'code' : 'plug', () => toolView(id), { sub: CONNECTS.has(id) ? 'One command in your terminal' : tool.head, verb: 'Choose', words: id }))) }] };
}
const lower = (words) => words.replace(/^./, (ch) => ch.toLowerCase());
function toolView(id) {
  const tool = TOOLS[id];
  return { name: 'snippet', title: 'Connect ' + (id === 'other' ? 'your tool' : tool.name), body(into) {
    // One choice of tool, shared with the Connect screen.
    CON.tool = id;
    store.set('dk-tool', id);
    readyConnect();
    const box = node('<div class="pal-connect"></div>');
    into.append(box);
    const made = CON.made.get(id), problem = unreachable(tool);
    const open = node('<button class="btn btn-ghost" type="button">Open Connect</button>');
    open.onclick = () => { dialog.close(); visit('#connect'); };
    if (problem) {
      box.append(node(`<p class="hint">${esc(problem)}</p>`), open);
      return open;
    }
    const byHand = (on) => { CON.byHand = on; renderConnect(); show(false); };
    const swap = (label, on) => { const b = node(`<button class="btn btn-ghost" type="button">${label}</button>`); b.onclick = () => byHand(on); return b; };
    const acts = (...buttons) => { const row = node('<div class="acts-row"></div>'); row.append(...buttons); return row; };
    // Where Connect offers one command, so does this, and no key is made here.
    if (oneCommand()) {
      box.append(node('<p class="kick">Step 2: run this in your terminal</p>'), ...commandNodes(tool), acts(swap('Do it by hand', true), open));
      return qs('.con-copy', box);
    }
    const why = noCommandWhy(), other = commandFits() ? [swap('Use one command instead', false)] : [];
    if (why) box.append(node(`<p class="hint">${esc(why)}</p>`));
    if (!made) {
      box.append(node('<p class="kick">Step 2: make a key</p>'), node('<p class="hint">The key can add and change files, cannot delete them, and has no end date. It is shown once, inside what you paste.</p>'), node('<p class="err" role="alert"></p>'));
      const make = node(`<button class="btn btn-blue" type="button">${ic('key')}Make a key for ${esc(id === 'other' ? 'your tool' : tool.name)}</button>`);
      make.onclick = async () => {
        const still = guard(), done = busy(make, 'Making…');
        const r = await api('POST', '/api/keys', { name: freeName(id === 'other' ? 'My tool' : tool.name), scopes: ['publish'] });
        done();
        if (!r.ok || !r.data.key) {
          qs('.err', box).textContent = r.status === 0 ? NO_CONNECTION : 'Could not make the key. ' + sentence(errText(r, 'The server did not answer')) + ' Try again.';
          return make.focus();
        }
        CON.made.set(id, { key: r.data.key, id: r.data.id, name: r.data.name, createdAt: r.data.createdAt });
        renderConnect();
        loadKeys();
        asked.delete('keys');
        if (still()) show(false);
        else toast('The key for ' + tool.name + ' is ready on Connect.');
      };
      box.append(acts(make, ...other, open));
      return make;
    }
    const c = { base: S.baseUrl, mcp: S.baseUrl + '/mcp', server: mcpName(), key: made.key, again: !!CON.keys && CON.keys.some((k) => k.id !== made.id && k.name.replace(/ \d+$/, '') === tool.name) };
    box.append(node(`<p class="kick">Step 3: ${esc(lower(tool.head))}</p>`));
    box.append(...tool.parts(c).filter(Boolean).map((p) => drawPart(p, tool)));
    if (tool.then) box.append(node(`<p class="hint">${esc(tool.then)}: “${esc(trySentence())}”</p>`));
    box.append(node('<p class="hint">This key is shown only once. Copy it before you close this tab.</p>'), acts(...other, open));
    return qs('.con-copy', box) || open;
  } };
}

// ---- opening and closing ----
function open() {
  if (stack.length && dialog.open) return;
  session++;
  readPrefs();
  picked = new Set();
  asked = new Map();
  sideKey = '';
  const typed = dialog.open ? input.value : '';
  stack = [{ name: 'root', title: 'Search or run', placeholder: 'Search, run or paste a link', rows: rootRows, query: typed }];
  openDlg(dialog);
  backToCommands();
  qs('.pal-wait', main).hidden = true;
  show(true, true);
}
dialog.addEventListener('closed', () => {
  session++;
  sideStop?.abort();
  clearTimeout(waitTimer);
  clearTimeout(sayTimer);
  for (const v of stack.splice(0).reverse()) v.onleave?.();
  rows = [];
  selected = null;
  picked.clear();
  list.replaceChildren();
  bodyBox.replaceChildren();
  side.replaceChildren();
  side.hidden = true;
  live.textContent = '';
  input.value = '';
  input.removeAttribute('aria-activedescendant');
  dialog.classList.remove('peeking', 'dropping');
});
// A link followed from a message over the palette goes where it says.
addEventListener('hashchange', () => { if (dialog.open) dialog.close(); });
// A batch of changes has ended, this palette's or an Undo pressed over it.
document.addEventListener('changes', () => {
  if (!dialog.open || !stack.length) return;
  if (CHANGING.doing) return note(CHANGING.doing + '…' + (CHANGING.total > 1 ? ' ' + CHANGING.done + ' of ' + CHANGING.total : ''));
  if (!top().body) draw(selected?.key);
});
PALETTE.open = open;
