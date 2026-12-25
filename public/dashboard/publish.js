// New file: the form, drop and paste, and the publish tickets.
'use strict';

// ---------------------------------------------------------------------------------------------
// New file
// ---------------------------------------------------------------------------------------------
// touched: the choices the person made in the form (access, project, title), as against the
// defaults it opened with. Updating a file that already exists applies only those.
const NEW = { files: [], typeTouched: false, touched: new Set(), tags: makeTagInput($('tags'), [], 'tagsLbl') };
const VIS_HELP = {
  private: () => 'Anyone with the link can open it, including people it gets forwarded to. ' + linkLength() + ' To limit who opens it, use a password.',
  password: () => 'Anyone with the address and the password. Send the password separately.',
  public: () => 'Anyone with the address. Never listed, and search engines are told not to index it.',
};
// How long a private link from this server lasts.
function linkLength() {
  if ($('expires').value) return 'Links last until the file ends.';
  const days = S.cfg && S.cfg.linkDays;
  return days ? 'Each link lasts ' + plural(Math.round(days), 'day') + '.' : 'Links have no end.';
}
// "File ends" is the file's own end. A private file without one says how long each link lasts
// instead of "Never", and the line under the field says when a link copied today would stop.
const neverWords = (vis) => {
  const days = S.cfg && S.cfg.linkDays;
  return vis === 'private' && days ? 'Each link: ' + plural(Math.round(days), 'day') : 'Never';
};
function syncFileEnd() {
  const vis = (qs('input[name=vis]:checked') || {}).value || 'private';
  qs('[data-preset-for=expires] [data-d="0"]').textContent = neverWords(vis);
  const day = $('expires').value;
  const ends = day ? Date.parse(endOfDay(day, $('expiresTime').value)) : NaN;
  const key = vis === 'private' ? keyEndsAt({ visibility: 'private', expiresAt: day ? new Date(ends).toISOString() : undefined }) : NaN;
  const at = [key, ends].filter(Number.isFinite);
  $('expiresSays').textContent = vis === 'private' && at.length ? 'Links you copy today end on ' + endsOn(Math.min(...at)) + '.' : '';
}
function projectOptions(sel, current, withNew) {
  sel.innerHTML = '<option value="">No project</option>' + allPaths().map((p) => `<option value="${esc(p)}">${esc(projectName(p))}</option>`).join('')
    + (withNew ? '<option value="__new__">New project…</option>' : '');
  sel.value = current && S.projects.has(current) ? current : '';
}
// The New form's project: an existing one, or a path typed in after "New project…", made when
// the file is published (an artifact's project is enough to bring a folder into being).
function syncNewProject() {
  const on = $('project').value === '__new__';
  $('projectNew').hidden = !on;
  $('projectNewHint').hidden = !on;
}
$('projectNew').addEventListener('input', () => tellShared());
$('project').addEventListener('change', () => {
  NEW.touched.add('project');
  syncNewProject();
  tellShared();
  if ($('project').value === '__new__') {
    if (!$('projectNew').value) $('projectNew').value = currentProject() ? currentProject() + '/' : '';
    $('projectNew').focus();
  }
});
$('title').addEventListener('input', () => NEW.touched.add('title'));
const currentProject = () => S.route.name === 'project' && S.projects.has(S.route.path) ? S.route.path : '';
function setSrc(v) {
  qsa('input[name=src]').forEach((r) => { r.checked = r.value === v; });
  $('srcFile').hidden = v !== 'file';
  $('srcPaste').hidden = v !== 'paste';
  $('srcLink').hidden = v !== 'link';
  $('title').placeholder = v === 'file' ? 'From the file' : v === 'link' ? 'e.g. Pricing shortlink' : 'Optional';
  // A shortlink is for printing and QR codes, and a private one's key lapses in 30 days, so it
  // starts Public. Any choice the person made stands, and a pasted address never changes access.
  if (!NEW.touched.has('vis') && !NEW.pasted) {
    const want = v === 'link' ? 'public' : 'private';
    qsa('input[name=vis]').forEach((r) => { r.checked = r.value === want; });
  }
  // Back on Paste after the type select jumped elsewhere (Redirect, PDF): show what fits.
  if (v === 'paste' && ['redirect', 'pdf', ...APP_TYPES].includes($('type').value)) {
    NEW.typeTouched = false;
    $('type').value = detectType($('content').value) || 'html';
    if ($('type').value === 'redirect') $('type').value = 'html';
  }
  syncVis();
  syncNewFields();
}
const srcNow = () => (qs('input[name=src]:checked') || {}).value || 'file';
function syncVis() {
  const v = (qs('input[name=vis]:checked') || {}).value || 'private';
  $('visHelp').textContent = v === 'private' && srcNow() === 'link'
    ? 'A private link stops working after a while, so a printed link or QR code would stop too. Pick Public for anything printed.'
    : VIS_HELP[v]();
  $('passwordWrap').hidden = v !== 'password';
  tellShared();
  syncFileEnd();
}
// The form's own sentence about a shared project, beside who can open the file.
function tellShared() {
  const to = $('project').value === '__new__' ? normPath($('projectNew').value) : $('project').value;
  const vis = (qs('input[name=vis]:checked') || {}).value || 'private';
  sharedNote($('sharedHint'), widens([{ visibility: vis }], to));
}
function syncNewFields() {
  const src = srcNow();
  const files = goodFiles(), left = NEW.files.length - files.length;
  const multi = src === 'file' && files.length > 1;
  // The button says what the press will do, also when some files stay behind.
  $('publish').lastChild.textContent = src === 'file' && files.length && left ? 'Publish ' + plural(files.length, 'file') + ', leave out ' + left
    : multi ? 'Publish ' + files.length + ' files' : 'Publish';
  // A redirect has no page to frame, an app's install page is never framed, and the zip and
  // app endpoints take no frame setting.
  const noFrame = src === 'link' || (src === 'file' && files.some((f) => ['zip', ...APP_TYPES].includes(extOf(f.name))));
  $('frameField').hidden = noFrame;
  $('notesField').hidden = !(src === 'file' && files.length && files.every((f) => APP_TYPES.has(extOf(f.name))));
  $('slug').disabled = multi;
  $('title').disabled = multi;
  $('slugHint').hidden = !multi;
  $('slugHint').textContent = multi ? 'Each file gets its own address and title from its name.' : '';
}
qsa('input[name=src]').forEach((r) => r.addEventListener('change', () => setSrc(r.value)));
qsa('input[name=vis]').forEach((r) => r.addEventListener('change', () => { NEW.touched.add('vis'); syncVis(); }));
const extOf = (name) => (String(name).split('.').pop() || '').toLowerCase();
// A server can accept fewer formats and smaller files. The form offers only what will be taken.
const offers = (type) => !S.limits.types || S.limits.types.includes(type);
const acceptList = () => ['html', 'jsx', 'tsx', 'md', 'bpmn', 'pdf', 'zip', ...APP_TYPES].filter(offers)
  .flatMap((t) => (t === 'html' ? ['.html', '.htm'] : t === 'md' ? ['.md', '.markdown'] : ['.' + t])).join(',');
function offerTypes() {
  const { types, uploadBytes } = S.limits;
  $('fileIn').accept = acceptList();
  if (!types) return;
  for (const o of qsa('#type option')) if (!offers(o.value)) o.remove();
  if (!offers('redirect')) qs('input[name=src][value=link]').closest('label').remove();
  const mb = (uploadBytes || 0) / 1048576;
  $('typeHint').textContent = [...new Set(types.map((t) => (t === 'tsx' ? TYPES.jsx : TYPES[t] || t)))].join(', ') + '.' + (mb ? ' Up to ' + mb + ' MB a file' + (offers('pdf') && mb > 7 ? ', 7 MB for a PDF.' : '.') : '');
}
// Why a chosen file cannot go up, in a line that fits beside its name, or ''.
function whyLeftOut(file) {
  const type = TYPE_BY_EXT[extOf(file.name)];
  if (!type || !offers(type)) return 'Not a format that can be published. The formats are below.';
  if (!file.size) return 'This file is empty.';
  const max = Math.min(type === 'pdf' ? PDF_MAX_BYTES : Infinity, S.limits.uploadBytes || Infinity);
  return file.size > max ? mbText(file.size) + ', over the ' + mbText(max) + ' limit.' : '';
}
const goodFiles = () => NEW.files.filter((f) => !whyLeftOut(f));
// One line for each file: what goes up, and what stays behind and why.
function setPicked(files) {
  NEW.files = [...files];
  fieldError('fileErr', '');
  const p = $('picked');
  p.hidden = !NEW.files.length;
  p.innerHTML = NEW.files.map((f, i) => {
    const why = whyLeftOut(f);
    const size = f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB';
    return `<li${why ? ' class="out"' : ''}><span class="nm">${esc(f.name)}</span><span class="sz">${size}</span><button class="btn btn-ghost sm ib" type="button" data-drop-file="${i}" aria-label="Remove ${esc(f.name)}">${ic('x')}</button>${why ? `<span class="why">${esc(why)}</span>` : ''}</li>`;
  }).join('');
  $('pickHint').textContent = TOUCH ? (NEW.files.length ? 'Choose again to change.' : 'One file or several.') : NEW.files.length ? 'Drop or choose again to change.' : 'Drag files here, or';
  syncNewFields();
}
$('picked').addEventListener('click', (e) => {
  const b = e.target.closest('[data-drop-file]');
  if (!b) return;
  const at = Number(b.dataset.dropFile);
  setPicked(NEW.files.filter((_, i) => i !== at));
  // The focus stays in the list, or goes back to choosing when the list is empty.
  (qsa('[data-drop-file]', $('picked'))[Math.min(at, NEW.files.length - 1)] || $('fileIn')).focus();
});
$('fileIn').addEventListener('change', () => { setPicked($('fileIn').files); $('fileIn').value = ''; $('newErr').textContent = ''; });
const nd = $('newDrop');
['dragenter', 'dragover'].forEach((ev) => nd.addEventListener(ev, (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); nd.classList.add('over'); }));
nd.addEventListener('dragleave', () => nd.classList.remove('over'));
nd.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); nd.classList.remove('over'); setPicked(e.dataTransfer.files); });

// A mistake shows under its field once the field is left, and goes while it is being fixed.
// Each check answers '' when there is nothing wrong.
const CHECKS = {
  target: () => ($('target').value.trim() ? badTarget($('target').value.trim()) : ''),
  slug: () => {
    const v = $('slug').value.trim();
    if (v && !$('slug').disabled && bySlug(v)) return 'Another file has that address.';
    if (!v || $('slug').disabled || SLUG_RE.test(v)) return '';
    return 'Use 3 to 64 lowercase letters, digits and dashes, for example “' + slugify(v) + '”.';
  },
  projectNew: () => ($('project').value === '__new__' && $('projectNew').value.trim() ? pathError(normPath($('projectNew').value)) || '' : ''),
  expires: () => ($('expires').value && Date.parse(endOfDay($('expires').value, $('expiresTime').value)) <= Date.now() ? 'That has already passed. Pick a later day or time.'
    : !$('expires').value && $('expiresTime').value ? 'Choose a date for this time, or clear the time.' : ''),
  ogImage: () => badCardImage($('ogImage').value.trim()),
};
const ERR_OF = { projectNew: 'projectErr' };
function fieldError(id, text) {
  const el = $(id);
  el.textContent = text;
  const field = $(id.replace(/Err$/, ''));
  if (field && field.matches('input, textarea')) text ? field.setAttribute('aria-invalid', 'true') : field.removeAttribute('aria-invalid');
}
const errOf = (id) => ERR_OF[id] || id + 'Err';
function checkField(id) {
  const why = CHECKS[id]();
  fieldError(errOf(id), why);
  if (id === 'slug') offerVersion();
  return why;
}
// An address that is taken: offer to send this as the next version of the file that has it.
function offerVersion() {
  const slug = $('slug').value.trim(), src = srcNow();
  const a = !$('slug').disabled && $('slugErr').textContent ? bySlug(slug) : null;
  const file = !a ? null : src === 'file' ? NEW.files[0]
    : src === 'paste' && $('content').value.trim() ? new File([$('content').value], slug + '.' + $('type').value) : null;
  const fits = a && (src === 'link' ? a.type === 'redirect' : file && !wrongFile(a, file));
  $('slugVersion').hidden = !fits;
  if (fits) $('slugVersion').textContent = 'Send it as a new version of ' + labelOf(a);
  NEW.next = fits ? { a, file, to: src === 'link' ? $('target').value.trim() : '' } : null;
}
$('slugVersion').addEventListener('click', async () => {
  const next = NEW.next;
  if (!next) return;
  $('dNew').close();
  // Kept as a draft until it went: cancelling the next dialog loses nothing.
  if (await newVersion(next.a, next.file, next.to)) NEW.draft = false;
});
for (const id of Object.keys(CHECKS)) {
  $(id).addEventListener('blur', () => checkField(id));
  $(id).addEventListener('input', () => fieldError(errOf(id), ''));
}
$('expiresTime').addEventListener('input', () => fieldError('expiresErr', ''));
for (const id of ['expires', 'expiresTime']) $(id).addEventListener('input', syncVis);
$('expiresTime').addEventListener('blur', () => checkField('expires'));
$('content').addEventListener('input', () => fieldError('contentErr', ''));
$('password').addEventListener('input', () => fieldError('passwordErr', ''));
$('slug').addEventListener('input', () => { $('slug').removeAttribute('aria-invalid'); $('slugVersion').hidden = true; });

function detectType(text) {
  const s = text.trim();
  if (!s) return null;
  if (offers('redirect') && /^https?:\/\/\S+$/i.test(s)) return 'redirect';
  if (offers('bpmn') && /<(\w+:)?definitions\b[\s\S]*bpmn/i.test(s)) return 'bpmn';
  if (/^\s*(import\s[^;]+from\s|export\s+default\b)/m.test(s)) {
    return /\binterface\s+\w+\s*\{|\btype\s+\w+\s*=|:\s*(React\.)?(FC|ReactNode|JSX\.Element)\b|\(\s*\w+\s*:\s*\w+|\}\s*:\s*\{[^}]*:|\}\s*:\s*[A-Z]\w*\s*\)|useState<\w/.test(s) ? 'tsx' : 'jsx';
  }
  if (/^\s*</.test(s)) return 'html';
  return 'md';
}
$('content').addEventListener('input', () => {
  const t = detectType($('content').value);
  // A web address could be meant either way, so it stays as typed and a short link is offered.
  $('linkOffer').hidden = t !== 'redirect';
  if (t === 'redirect') NEW.pasted = true;
  if (NEW.typeTouched) return;
  $('detected').textContent = !t || t === 'redirect' ? '' : '· looks like ' + (TYPES[t] || t);
  if (t && t !== 'redirect') $('type').value = t;
});
$('linkOfferButton').addEventListener('click', () => {
  $('target').value = $('content').value.trim();
  $('content').value = '';
  $('linkOffer').hidden = true;
  setSrc('link');
  $('target').focus();
});
$('type').addEventListener('change', () => {
  NEW.typeTouched = true;
  const t = $('type').value;
  $('detected').textContent = '';
  if (t === 'redirect') {
    if (detectType($('content').value) === 'redirect') { $('linkOfferButton').click(); return; }
    setSrc('link');
    $('target').focus();
  }
  else if (t === 'pdf' || APP_TYPES.has(t)) { setSrc('file'); $('fileIn').accept = '.' + t; $('pickHint').textContent = 'Choose the .' + t + ' file' + (TOUCH ? '.' : ', or drag it here.'); }
});
qsa('[data-preset-for]').forEach((box) => box.addEventListener('click', (e) => {
  const b = e.target.closest('[data-d]');
  if (!b) return;
  const d = +b.dataset.d;
  const input = $(box.dataset.presetFor);
  input.value = d ? isoDay(d) : '';
  if (!d && $(box.dataset.presetFor + 'Time')) $(box.dataset.presetFor + 'Time').value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
}));

function resetNew(project) {
  $('newForm').reset();
  NEW.typeTouched = false;
  NEW.draft = false;
  NEW.pasted = false;
  $('linkOffer').hidden = true;
  NEW.touched.clear();
  NEW.tags.set([]);
  $('fileIn').accept = acceptList();
  $('newErr').textContent = '';
  $('detected').textContent = '';
  $('moreOpts').open = false;
  for (const id of ['fileErr', 'contentErr', 'targetErr', 'slugErr', 'passwordErr', 'projectErr', 'expiresErr', 'ogImageErr']) fieldError(id, '');
  $('slugVersion').hidden = true;
  $('expires').min = isoDay(0);
  projectOptions($('project'), project !== undefined ? project : currentProject(), true);
  syncNewProject();
  setPicked([]);
  setSrc('file');
  $('newClear').hidden = true;
}
// Whether the person has put anything into the form that closing it should not throw away.
const typedSomething = () => NEW.files.length > 0 || NEW.tags.get().length > 0
  || ['content', 'target', 'title', 'slug', 'password', 'description', 'ogImage', 'releaseNotes', 'expires'].some((id) => $(id).value.trim());
function openNew(opts) {
  const blocked = publishBlock();
  if (blocked) return toast(blocked, { error: true });
  opts = opts || {};
  // Something new beside an unfinished file: the person says which one, and nothing is lost until then.
  if (NEW.draft && (opts.files || opts.text)) return void offerDraft(opts);
  // What was typed and not published is still there.
  if (!NEW.draft) {
    resetNew(opts.project);
    setPicked(opts.files || []);
    setSrc(opts.text ? 'paste' : 'file');
    if (opts.text) { $('content').value = opts.text; $('content').dispatchEvent(new Event('input')); }
  }
  syncVis();
  $('newClear').hidden = !NEW.draft;
  openDlg($('dNew'), opts.text ? $('content') : null);
}
$('dNew').addEventListener('closed', () => { NEW.draft = !NEW.sending && typedSomething(); });
async function offerDraft(opts) {
  const way = await askTwo({ title: 'You have an unfinished file', body: 'What you typed last time is still here.', first: 'Resume draft', second: opts.text ? 'Start from clipboard' : 'Start with the new file' });
  if (way === 'first') return openNew({});
  if (way !== 'second') return;
  NEW.draft = false;
  openNew(opts);
}
// Two plain buttons and neither one preselected: nothing happens until one is pressed.
function askTwo({ title, body, node, first, second }) {
  const box = document.createElement('div');
  if (node) box.append(node);
  const row = document.createElement('div');
  row.className = 'two-ways';
  row.innerHTML = `<button class="btn" type="button" data-way="first">${esc(first)}</button><button class="btn" type="button" data-way="second">${esc(second)}</button>`;
  box.append(row);
  let way = null;
  row.addEventListener('click', (e) => {
    const button = e.target.closest('[data-way]');
    if (!button) return;
    way = button.dataset.way;
    $('dAsk').close();
  });
  return ask({ title, body, node: box, noOk: true, focus: $('dAskCancel') }).then(() => way);
}
$('newClear').addEventListener('click', () => { resetNew(); $('fileIn').focus(); });
document.addEventListener('click', (e) => { if (e.target.closest('[data-new]')) openNew({}); });

function commonFields() {
  const p = $('project').value === '__new__' ? normPath($('projectNew').value) : $('project').value;
  const f = { project: p, visibility: (qs('input[name=vis]:checked') || {}).value || 'private' };
  if (f.visibility === 'password') f.password = $('password').value;
  const tags = NEW.tags.get();
  if (tags.length) f.tags = tags;
  if ($('expires').value) f.expiresAt = endOfDay($('expires').value, $('expiresTime').value);
  if (!$('frameField').hidden && $('frame').value !== 'default') f.frame = $('frame').value === 'on';
  const d = $('description').value.replace(/\s+/g, ' ').trim();
  if (d) f.description = d;
  if ($('ogImage').value.trim()) f.ogImage = $('ogImage').value.trim();
  if (!$('notesField').hidden && $('releaseNotes').value.trim()) f.releaseNotes = $('releaseNotes').value.trim();
  return f;
}
$('newForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const src = srcNow();
  const fields = commonFields();
  $('newErr').textContent = '';
  // Every field says its own mistake, and the first one takes the focus.
  const wrong = [];
  const mark = (el, id, why) => { fieldError(id, why); if (why) wrong.push(el); };
  const good = goodFiles();
  // The lines say which files stay behind; only a choice with nothing to publish is a mistake.
  if (src === 'file') mark($('fileIn').closest('label'), 'fileErr', good.length ? '' : NEW.files.length ? 'None of these can be published. Choose another file.' : 'Choose a file first, or switch to Paste.');
  else if (src === 'paste') {
    const type = $('type').value;
    mark($('content'), 'contentErr', !$('content').value.trim() ? 'Paste some HTML, Markdown or a component first.'
      : type === 'pdf' || APP_TYPES.has(type) || type === 'redirect' ? 'That type is not pasted. Switch to ' + (type === 'redirect' ? 'Short link' : 'Upload') + '.' : '');
  } else mark($('target'), 'targetErr', badTarget($('target').value.trim()));
  if (fields.visibility === 'password') mark($('password'), 'passwordErr', fields.password ? '' : 'Set a password, or pick Private.');
  for (const id of ['slug', 'projectNew', 'expires', 'ogImage']) if (CHECKS[id]()) { checkField(id); wrong.push($(id)); }
  if ($('project').value === '__new__' && !$('projectNew').value.trim()) mark($('projectNew'), 'projectErr', 'Name the project, or pick one.');
  if (wrong.length) {
    if (wrong[0].closest('#moreOpts')) $('moreOpts').open = true;
    wrong[0].focus();
    // The focus may have been there already, when Enter sent the form.
    showInSheet(wrong[0]);
    return;
  }
  // Which of the form's choices were the person's own: an update in place applies only those.
  const explicit = { visibility: NEW.touched.has('vis'), project: NEW.touched.has('project'), title: NEW.touched.has('title') && !!$('title').value.trim() };
  const slug = $('slug').disabled ? '' : $('slug').value.trim();
  const title = $('title').disabled ? '' : $('title').value.trim();
  const specs = [];
  if (src === 'file') {
    for (const f of good) {
      const spec = fileSpec(f, fields);
      spec.explicit = explicit;
      if (good.length === 1) { if (title) { spec.fields.title = title; spec.nameTitle = false; } if (slug) { spec.slug = slug; spec.autoSlug = false; } }
      specs.push(spec);
    }
  } else if (src === 'paste') {
    const content = $('content').value, type = $('type').value;
    // No title typed: take the one the content already has (a heading, <title>, the component).
    const guessed = title || guessTitle(type, content);
    specs.push({ name: guessed || 'pasted ' + (TYPES[type] || type), kind: 'inline', type, content, fields: { ...fields, ...(guessed ? { title: guessed } : {}) }, slug: slug || (guessed ? slugify(guessed) : undefined), autoSlug: !slug && !!guessed, explicit });
  } else {
    // A titled short link gets an address from its title, like a paste does.
    specs.push({ name: title || 'short link', kind: 'inline', type: 'redirect', content: $('target').value.trim(), fields: { ...fields, ...(title ? { title } : {}) }, slug: slug || (title ? slugify(title) : undefined), autoSlug: !slug && !!title, explicit });
  }
  NEW.sending = true;
  $('dNew').close();
  let failure;
  try { failure = await runPublishes(specs, true); } finally { NEW.sending = false; }
  if (!failure) { NEW.draft = false; return; }
  // Nothing was published: the form comes back as it was.
  NEW.draft = true;
  if (!$('dDone').open || document.body.dataset.state !== 'app') return;
  $('dDone').close();
  const code = failure.data.code;
  const taken = { name_taken: 'Another file has that address. Choose another.', artifact_in_trash: 'A file in Trash holds that address. Choose another, or restore it.', rename_unfinished: 'A change of this address has not finished. Try again in a minute.', record_damaged: 'The record at this address is damaged and has to be repaired in storage.' }[code];
  // A refusal of the file itself is said under the file, not at the foot of the form.
  const aboutFile = !taken && src === 'file' && specs.length === 1 && [400, 413, 415, 422].includes(failure.status);
  if (taken && !$('slug').disabled) { fieldError('slugErr', taken); offerVersion(); }
  else if (aboutFile) fieldError('fileErr', sentence(publishWhy(failure)));
  else $('newErr').textContent = publishWhy(failure);
  openDlg($('dNew'), taken && !$('slug').disabled ? $('slug') : aboutFile ? $('fileIn') : $('newErr'));
});

function guessTitle(type, text) {
  let m = null;
  if (type === 'md') m = /^\s*#\s+(.+)$/m.exec(text);
  else if (type === 'html') m = /<title[^>]*>([^<]+)<\/title>/i.exec(text) || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(text);
  else if (type === 'bpmn') m = /<(?:\w+:)?process\b[^>]*\bname="([^"]+)"/i.exec(text);
  return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
}
function fileSpec(file, fields) {
  const ext = extOf(file.name);
  const type = TYPE_BY_EXT[ext];
  // The dialog lists the formats right above, so they are not said twice.
  if (!type) return { error: '“' + file.name + '” cannot be published. Choose one of the formats above.' };
  if (type === 'pdf' && file.size > PDF_MAX_BYTES) return { error: '“' + file.name + '” is ' + (file.size / 1048576).toFixed(1) + ' MB, over the 7 MB PDF limit.' };
  const f = { ...fields };
  if (type === 'zip' || APP_TYPES.has(type)) delete f.frame;
  // nameTitle: the title is only the file name, so a heading inside the file may replace it.
  const nameTitle = !f.title;
  // The server names a desktop package, and moves that on with each version. It also names a React
  // page, the same way for every client.
  if (Object.hasOwn(DESKTOP_TYPES, type) || (!f.title && (type === 'jsx' || type === 'tsx'))) f.filename = file.name;
  else if (!f.title) f.title = prettyName(file.name);
  return { name: file.name, kind: type === 'zip' ? 'zip' : APP_TYPES.has(type) ? 'app' : 'inline', type, file, fields: f, slug: slugify(file.name), autoSlug: true, nameTitle };
}
function queryOf(slug, fields, type) {
  const q = new URLSearchParams();
  if (slug) q.set('slug', slug);
  if (type) q.set('type', type);
  // Never the password: a URL lands in proxy and tunnel logs. See sendSpec.
  for (const k of ['title', 'project', 'visibility', 'expiresAt', 'description', 'ogImage', 'filename']) if (fields[k]) q.set(k, fields[k]);
  if (fields.tags && fields.tags.length) q.set('tags', fields.tags.join(','));
  return q;
}
// The zip and app endpoints read their options from the query string, so a password file goes
// up private and gets its password in a PATCH body straight after.
async function sendRaw(spec, slug, onProgress) {
  const pw = spec.fields.visibility === 'password' ? spec.fields.password : '';
  const fields = pw ? { ...spec.fields, visibility: 'private' } : spec.fields;
  // What follows the file itself. A try that got no answer does it once the file is found.
  const after = async (r) => {
    if (pw && r.data.slug) {
      const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(r.data.slug), { visibility: 'password', password: pw });
      if (!p.ok) r.warn = 'Published as Private: the password could not be set (' + errText(p) + '). Set it on the file’s page.';
    }
    await sendNotes(r, r.data.slug, spec.fields.releaseNotes);
  };
  const headers = sending(spec, slug, { after });
  const r = spec.kind === 'zip'
    ? await upload('POST', '/api/artifacts/zip?' + queryOf(slug, fields), spec.file, 'application/zip', onProgress, headers)
    : await upload('POST', '/api/artifacts/app?' + queryOf(slug, fields, spec.type), spec.file, 'application/octet-stream', onProgress, headers);
  if (r.ok) await after(r);
  return heard(r);
}
// Release notes follow the build in a body: long ones do not fit in a URL.
async function sendNotes(r, slug, releaseNotes) {
  if (!releaseNotes) return;
  const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(slug), { releaseNotes });
  if (!p.ok) r.warn = [r.warn, 'The release notes were not saved (' + errText(p) + '). Add them on the file’s page.'].filter(Boolean).join(' ');
}
const sendJson = (method, url, body, onProgress, headers) => upload(method, url, JSON.stringify(body), 'application/json', onProgress, headers);

// One press is one file. Each upload has an id of its own and every retry sends it again, so the
// server answers with the file it already has. getRandomValues also works over plain HTTP.
const newUploadId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
function sending(spec, slug, rest) {
  spec.sent = { id: spec.sent?.id || newUploadId(), slug, ...rest };
  return { 'X-Upload-Id': spec.sent.id };
}
// No answer, or a server on the way that failed: the file may be there.
const heard = (r) => Object.assign(r, { unsure: r.data.code === 'answer_lost' || r.status >= 500 });
// The uploads that got no answer, by what was sent: the same file chosen again is the same upload.
const UNSURE = new Map();
const uploadKey = (spec) => JSON.stringify([spec.kind, spec.type, spec.file ? [spec.file.name, spec.file.size, spec.file.lastModified] : spec.content, spec.slug, spec.fields]);
// Asks whether an upload that got no answer arrived. Answers as a publish does, or null when it is not there.
async function lookForUpload(spec) {
  const { id, slug, replacing, after } = spec.sent;
  const unreachable = { ok: false, status: 0, unsure: true, unreachable: true, data: { code: 'answer_lost' } };
  let found;
  if (replacing) {
    // A new version has no id on the server. The file says whether its content moved.
    if (!await loadData(true)) return unreachable;
    const live = bySlug(slug);
    if (!live || live.contentUpdatedAt === replacing.was) return null;
    // The private link needs its key, which only the server can make.
    const url = live.visibility === 'private' ? await mintLink(live).catch(() => undefined) : canonicalLink(live);
    found = { ok: true, status: 200, replaced: true, data: { slug, url } };
  } else {
    const r = await api('GET', '/api/uploads' + (slug ? '?slug=' + encodeURIComponent(slug) : ''), undefined, { headers: { 'X-Upload-Id': id } });
    if (r.status === 401) return r;
    if (!r.ok) return unreachable;
    if (r.data.state === 'running') return { ok: false, status: 409, unsure: true, data: { code: 'upload_running' } };
    if (r.data.state === 'trash') return { ok: false, status: 409, trash: true, data: { code: 'artifact_in_trash' } };
    if (r.data.state !== 'published') return null;
    found = { ok: true, status: 201, data: r.data };
  }
  found.found = true;
  await after?.(found);
  return found;
}
async function sendSpec(spec, slug, onProgress) {
  if (spec.kind === 'zip' || spec.kind === 'app') return sendRaw(spec, slug, onProgress);
  let content = spec.content;
  if (content === undefined) content = spec.type === 'pdf' ? await readDataUrl(spec.file) : await spec.file.text();
  spec.content = content;
  const body = { content, type: spec.type, ...spec.fields };
  if (slug) body.slug = slug;
  return heard(await sendJson('POST', '/api/artifacts', body, onProgress, sending(spec, slug)));
}
// Same name as a file already on the desk: offer to update it in place (same link) or copy.
// An update takes the new content plus whatever the person chose in the form (access, project,
// title, and any tags, expiry, frame or link preview they filled in); the rest stays as it was.
async function replaceInstead(spec, slug, onProgress) {
  const a = bySlug(slug);
  if (!a || (a.type === 'zip') !== (spec.kind === 'zip')) return null;
  if (APP_TYPES.has(spec.type) !== APP_TYPES.has(a.type)) return null;
  const ex = spec.explicit || {};
  const f = spec.fields;
  const meta = {};
  if (ex.title && f.title) meta.title = f.title;
  if (ex.project) meta.project = f.project || '';
  if (f.tags && f.tags.length) meta.tags = f.tags;
  if (f.expiresAt) meta.expiresAt = f.expiresAt;
  if ('frame' in f) meta.frame = f.frame;
  if (f.description) meta.description = f.description;
  if (f.ogImage) meta.ogImage = f.ogImage;
  const vis = ex.visibility ? f.visibility : '';
  const changes = [vis && 'access (' + VIS[vis] + ')', 'project' in meta && 'project (' + pathLabel(meta.project) + ')', meta.title && 'title', meta.tags && 'tags', meta.expiresAt && 'end date', 'frame' in meta && 'toolbar', (meta.description || meta.ogImage) && 'link preview'].filter(Boolean);
  // The version on the page when the question is asked. A newer one made meanwhile is not overwritten.
  let revision;
  if (spec.kind === 'inline') {
    const now = await api('GET', '/api/artifacts/' + encodeURIComponent(slug) + '/versions');
    if (!now.ok) return now;
    revision = now.data.revision;
  }
  const createdAt = a.createdAt;
  const guard = spec.kind === 'app' ? guardBox(spec.type, false) : null;
  const box = await liveFile(a);
  const note = document.createElement('p');
  note.className = 'hint';
  note.textContent = changes.length ? 'Updating also applies the ' + changes.join(', ') + ' you set.' : 'Updating keeps who can open it, the project and the title.';
  const moved = 'project' in meta ? widens([{ ...a, ...(vis && { visibility: vis }) }], meta.project) : '';
  if (moved) note.textContent += ' ' + moved;
  box.append(note);
  if (a.type === 'zip') box.append(notKeptBox(a));
  if (guard && !guard.el.hidden) box.append(guard.el);
  // Asked once: a second try of the same update goes on as chosen.
  const way = spec.update === slug ? 'first' : await askTwo({ title: 'A live file has this name', body: 'Is “' + spec.name + '” a newer ' + nameOf(a) + ', or something else?', node: box, first: 'Update it, same link', second: 'Publish as a new file' });
  if (way === null) return { cancelled: true };
  if (way !== 'first') return null;
  spec.update = slug;
  const after = async (r) => {
    if (spec.kind !== 'inline' && vis === 'password') {
      const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(slug), { visibility: 'password', password: f.password });
      if (!p.ok) r.warn = 'Updated, but the password could not be set (' + errText(p) + '). Set it on the file’s page.';
    }
    if (spec.kind === 'app') await sendNotes(r, slug, f.releaseNotes);
  };
  // Read just before it goes, so that a change seen later is this one.
  await loadData(true);
  sending(spec, slug, { replacing: { was: (bySlug(slug) || a).contentUpdatedAt }, after });
  let r;
  if (spec.kind !== 'inline') {
    const q = queryOf(null, { ...meta, visibility: vis === 'password' ? 'private' : vis, ...(f.filename && { filename: f.filename }) }, spec.kind === 'app' ? spec.type : '');
    if (meta.project === '') q.set('project', '');
    if (createdAt) q.set('createdAt', createdAt);
    const route = spec.kind === 'zip' ? '/zip' : '/app' + (guard && guard.on() ? '/installable' : '');
    r = await upload('PUT', '/api/artifacts/' + encodeURIComponent(slug) + route + '?' + q, spec.file, spec.kind === 'zip' ? 'application/zip' : 'application/octet-stream', onProgress);
    if (!r.ok && guard && guardProblem(r)) r.data = { ...r.data, error: guardProblem(r) };
  } else {
    if (spec.content === undefined) spec.content = spec.type === 'pdf' ? await readDataUrl(spec.file) : await spec.file.text();
    const body = { content: spec.content, type: spec.type, ...meta };
    if (revision !== undefined) body.expectedRevision = revision;
    if (vis) { body.visibility = vis; if (vis === 'password') body.password = f.password; }
    r = await sendJson('PUT', '/api/artifacts/' + encodeURIComponent(slug), body, onProgress);
    if (r.data.code === 'content_changed') {
      await loadData();
      renderAll();
      r.data = { ...r.data, error: 'This file was changed somewhere else. Check it, then publish again.' };
    }
  }
  if (r.ok) { await after(r); r.replaced = true; if (!r.data.slug) r.data.slug = slug; }
  return heard(r);
}
// The live file as the owner knows it: its picture, where it is, who has it and when it changed.
async function liveFile(a) {
  const pins = PINNABLE.has(a.type) && !a.disabled && !expired(a) ? await api('GET', '/api/artifacts/' + encodeURIComponent(a.slug) + '/pins') : null;
  const copies = (pins && pins.ok && pins.data.pins?.length) || 0;
  const who = a.disabled ? 'Nobody, it is turned off' : expired(a) ? 'Nobody, it has ended'
    : a.visibility === 'private' ? 'Everyone you sent a private link' : a.visibility === 'password' ? 'Everyone with the address and the password' : 'Everyone with the address';
  const box = document.createElement('div');
  box.className = 'live-file';
  box.innerHTML = `<div class="shot">${pagePicture(a, 'Picture of ' + titleOf(a))}</div>
    <dl><dt>Project</dt><dd>${esc(a.project ? pathLabel(a.project) : 'No project')}</dd>
    <dt>Who has it</dt><dd>${esc(who + (copies ? ', and ' + plural(copies, 'pinned copy', 'pinned copies') : ''))}</dd>
    <dt>Last changed</dt><dd>${esc(fmtFull(a.updatedAt))}</dd></dl>`;
  wirePreviews(box);
  return box;
}
// Slugs this run has already taken, so two files with one name in a batch never meet a 409.
const PUBLISHED_NOW = new Set();
async function publishOnce(spec, onProgress, single) {
  // The last try got no answer. Look before anything is sent again.
  if (spec.unsure) {
    const found = await lookForUpload(spec);
    if (found) return keep(spec, found);
  }
  return keep(spec, await publishSpec(spec, onProgress, single));
}
// What is known of the outcome stays with the upload.
function keep(spec, r) {
  // A session that ended says nothing about the try before it.
  if (r.status === 401) return r;
  spec.unsure = !!r.unsure;
  if (r.unsure) UNSURE.set(spec.key, spec.sent); else UNSURE.delete(spec.key);
  return r;
}
async function publishSpec(spec, onProgress, single) {
  // The address of the last try is asked again, so the server can tell that it is the same upload.
  let slug = spec.sent ? spec.sent.slug : spec.slug;
  // A name already on the desk is known here, so ask before sending rather than after a 409.
  const taken = spec.autoSlug && (!!bySlug(slug) || PUBLISHED_NOW.has(slug));
  let r = taken ? { ok: false, status: 409, data: { code: 'name_taken' } } : await sendSpec(spec, slug, onProgress);
  // Another name helps only when the name is the trouble.
  if (r.data.code === 'name_taken' && spec.autoSlug) {
    if (single) {
      const rep = await replaceInstead(spec, slug, onProgress);
      if (rep && rep.cancelled) return { ok: false, status: 0, data: { error: 'Not published: you cancelled.' }, cancelled: true };
      if (rep) return rep;
    }
    slug = slug.slice(0, 59).replace(/-+$/, '') + '-' + Math.random().toString(36).slice(2, 6);
    r = await sendSpec(spec, slug, onProgress);
  }
  return r;
}

// Dropping, pasting, the run of publishes and its result are in start.js.
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
