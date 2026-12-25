// New file: the form, drop and paste, and the publish tickets.
'use strict';

// ---------------------------------------------------------------------------------------------
// New file
// ---------------------------------------------------------------------------------------------
// touched: the choices the person made in the form (access, project, title), as against the
// defaults it opened with. Updating a file that already exists applies only those.
const NEW = { files: [], typeTouched: false, touched: new Set(), tags: makeTagInput($('tags'), [], 'tagsLbl') };
const VIS_HELP = {
  private: 'Only people you send the link to. The link carries a key that stops working after 30 days, or when you rotate it.',
  password: 'Anyone with the address and the password. Send the password separately; the address alone asks for it.',
  public: 'Anyone with the address. Never listed, and search engines are told not to index it.',
};
function projectOptions(sel, current, withNew) {
  sel.innerHTML = '<option value="">No project</option>' + allPaths().map((p) => `<option value="${esc(p)}">${esc(pathLabel(p))}</option>`).join('')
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
$('project').addEventListener('change', () => {
  NEW.touched.add('project');
  syncNewProject();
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
  $('title').placeholder = v === 'file' ? 'Uses the file’s heading or name if empty' : v === 'link' ? 'e.g. Pricing shortlink' : 'Optional';
  // A shortlink is for printing and QR codes, and a private one's key lapses in 30 days, so it
  // starts Public. Any choice the person made stands.
  if (!NEW.touched.has('vis')) {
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
    ? 'A private shortlink carries a key that stops working after 30 days, so a printed link or QR code would stop working too. Pick Public for anything printed.'
    : VIS_HELP[v];
  $('passwordWrap').hidden = v !== 'password';
}
function syncNewFields() {
  const src = srcNow();
  const files = NEW.files;
  const multi = src === 'file' && files.length > 1;
  // A redirect has no page to frame, an app's install page is never framed, and the zip and
  // app endpoints take no frame setting.
  const noFrame = src === 'link' || (src === 'file' && files.some((f) => ['zip', ...APP_TYPES].includes(extOf(f.name))));
  $('frameField').hidden = noFrame;
  $('notesField').hidden = !(src === 'file' && files.length && files.every((f) => APP_TYPES.has(extOf(f.name))));
  $('slug').disabled = multi;
  $('title').disabled = multi;
  $('slugHint').hidden = !multi;
  $('slugHint').textContent = multi ? 'Each file gets its own slug and title from its name.' : '';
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
  $('typeHint').textContent = types.map((t) => TYPES[t] || t).join(', ') + '.' + (mb ? ' Up to ' + mb + ' MB a file' + (offers('pdf') && mb > 7 ? ', 7 MB for a PDF.' : '.') : '');
}
function setPicked(files) {
  NEW.files = [...files];
  const p = $('picked');
  p.hidden = !NEW.files.length;
  p.innerHTML = NEW.files.map((f) => esc(f.name) + ' · ' + (f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB')).join('<br>');
  $('pickHint').textContent = NEW.files.length ? 'Drop or choose again to change.' : 'Drag files here, or';
  syncNewFields();
}
$('fileIn').addEventListener('change', () => { setPicked($('fileIn').files); $('newErr').textContent = ''; });
const nd = $('newDrop');
['dragenter', 'dragover'].forEach((ev) => nd.addEventListener(ev, (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); nd.classList.add('over'); }));
nd.addEventListener('dragleave', () => nd.classList.remove('over'));
nd.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); nd.classList.remove('over'); setPicked(e.dataTransfer.files); });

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
  if (NEW.typeTouched) return;
  const t = detectType($('content').value);
  if (!t) { $('detected').textContent = ''; return; }
  if (t === 'redirect') { $('target').value = $('content').value.trim(); $('content').value = ''; setSrc('link'); $('target').focus(); return; }
  $('type').value = t;
  $('detected').textContent = '· looks like ' + (TYPES[t] || t);
});
$('type').addEventListener('change', () => {
  NEW.typeTouched = true;
  const t = $('type').value;
  $('detected').textContent = '';
  if (t === 'redirect') { setSrc('link'); $('target').focus(); }
  else if (t === 'pdf' || APP_TYPES.has(t)) { setSrc('file'); $('fileIn').accept = '.' + t; $('pickHint').textContent = 'Choose the .' + t + ' file, or drag it here.'; }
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

function openNew(opts) {
  const blocked = publishBlock();
  if (blocked) return toast(blocked, { error: true });
  opts = opts || {};
  $('newForm').reset();
  NEW.typeTouched = false;
  NEW.touched.clear();
  NEW.tags.set([]);
  $('fileIn').accept = acceptList();
  $('newErr').textContent = '';
  $('detected').textContent = '';
  $('moreOpts').open = false;
  $('slug').removeAttribute('aria-invalid');
  $('expires').min = isoDay(0);
  projectOptions($('project'), opts.project !== undefined ? opts.project : currentProject(), true);
  syncNewProject();
  setPicked(opts.files || []);
  setSrc(opts.text ? 'paste' : 'file');
  if (opts.text) { $('content').value = opts.text; $('content').dispatchEvent(new Event('input')); }
  syncVis();
  openDlg($('dNew'), opts.text ? $('content') : null);
}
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
  const err = (msg, el) => { $('newErr').textContent = msg; if (el) el.focus(); };
  const src = srcNow();
  const fields = commonFields();
  if (fields.visibility === 'password' && !fields.password) return err('Set a password, or pick Private.', $('password'));
  if ($('project').value === '__new__') {
    const bad = pathError(fields.project);
    if (bad) return err(bad, $('projectNew'));
  }
  if (fields.expiresAt && Date.parse(fields.expiresAt) <= Date.now()) { $('moreOpts').open = true; return err('That expiry has already passed. Pick a later day or time.', $('expires')); }
  const cardErr = badCardImage(fields.ogImage);
  if (cardErr) { $('moreOpts').open = true; return err(cardErr, $('ogImage')); }
  // Which of the form's choices were the person's own: an update in place applies only those.
  const explicit = { visibility: NEW.touched.has('vis'), project: NEW.touched.has('project'), title: NEW.touched.has('title') && !!$('title').value.trim() };
  $('slug').removeAttribute('aria-invalid');
  let slug = $('slug').value.trim();
  if (slug && !$('slug').disabled) {
    const s = slugify(slug);
    if (!SLUG_RE.test(slug)) { $('slug').value = s; $('slug').setAttribute('aria-invalid', 'true'); return err('Slugs are 3 to 64 lowercase letters, digits and dashes. Try “' + s + '”, filled in for you.', $('slug')); }
  }
  const title = $('title').disabled ? '' : $('title').value.trim();
  const specs = [];
  if (src === 'file') {
    if (!NEW.files.length) return err('Choose a file first, or switch to Paste.', $('fileIn').closest('label'));
    for (const f of NEW.files) {
      const spec = fileSpec(f, fields);
      if (spec.error) return err(spec.error);
      spec.explicit = explicit;
      if (NEW.files.length === 1) { if (title) { spec.fields.title = title; spec.nameTitle = false; } if (slug) { spec.slug = slug; spec.autoSlug = false; } }
      specs.push(spec);
    }
  } else if (src === 'paste') {
    const content = $('content').value;
    if (!content.trim()) return err('Paste some HTML, Markdown or a component first.', $('content'));
    const type = $('type').value;
    if (type === 'pdf' || APP_TYPES.has(type) || type === 'redirect') return err('That type is not pasted. Switch to ' + (type === 'redirect' ? 'Shortlink' : 'Upload') + '.');
    // No title typed: take the one the content already has (a heading, <title>, the component).
    const guessed = title || guessTitle(type, content);
    specs.push({ name: guessed || 'pasted ' + (TYPES[type] || type), kind: 'inline', type, content, fields: { ...fields, ...(guessed ? { title: guessed } : {}) }, slug: slug || (guessed ? slugify(guessed) : undefined), autoSlug: !slug && !!guessed, explicit });
  } else {
    const target = $('target').value.trim();
    const why = badTarget(target);
    if (why) return err(why, $('target'));
    // A titled shortlink gets a slug from its title, like a paste does.
    specs.push({ name: title || 'shortlink', kind: 'inline', type: 'redirect', content: target, fields: { ...fields, ...(title ? { title } : {}) }, slug: slug || (title ? slugify(title) : undefined), autoSlug: !slug && !!title, explicit });
  }
  $('dNew').close();
  const failure = await runPublishes(specs, true);
  if (!failure || !$('dDone').open || document.body.dataset.state !== 'app') return;
  $('dDone').close();
  $('newErr').textContent = errText(failure, 'Publish failed');
  const conflict = failure.status === 409 && failure.data.code !== 'no_room_files' && !!slug;
  if (conflict) $('slug').setAttribute('aria-invalid', 'true');
  openDlg($('dNew'), conflict ? $('slug') : $('newErr'));
});

function guessTitle(type, text) {
  let m = null;
  if (type === 'md') m = /^\s*#\s+(.+)$/m.exec(text);
  else if (type === 'html') m = /<title[^>]*>([^<]+)<\/title>/i.exec(text) || /<h1[^>]*>([\s\S]*?)<\/h1>/i.exec(text);
  else if (type === 'bpmn') m = /<(?:\w+:)?process\b[^>]*\bname="([^"]+)"/i.exec(text);
  else if (type === 'jsx' || type === 'tsx') { const c = /export\s+default\s+function\s+([A-Z]\w*)/.exec(text); return c ? c[1].replace(/([a-z])([A-Z])/g, '$1 $2') : ''; }
  return m ? m[1].replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim().slice(0, 200) : '';
}
function fileSpec(file, fields) {
  const ext = extOf(file.name);
  const type = TYPE_BY_EXT[ext];
  if (!type) return { error: '“' + file.name + '” is a .' + ext + ' file. Dropkiln publishes HTML, Markdown, JSX, TSX, BPMN, PDF, ZIP, APK, AAB, IPA, DMG, PKG, MSIX and DEB.' };
  if (type === 'pdf' && file.size > PDF_MAX_BYTES) return { error: '“' + file.name + '” is ' + (file.size / 1048576).toFixed(1) + ' MB, over the 7 MB PDF limit.' };
  const f = { ...fields };
  if (type === 'zip' || APP_TYPES.has(type)) delete f.frame;
  // nameTitle: the title is only the file name, so a heading inside the file may replace it.
  const nameTitle = !f.title;
  if (!f.title) f.title = prettyName(file.name);
  return { name: file.name, kind: type === 'zip' ? 'zip' : APP_TYPES.has(type) ? 'app' : 'inline', type, file, fields: f, slug: slugify(file.name), autoSlug: true, nameTitle };
}
function queryOf(slug, fields, type) {
  const q = new URLSearchParams();
  if (slug) q.set('slug', slug);
  if (type) q.set('type', type);
  // Never the password: a URL lands in proxy and tunnel logs. See sendSpec.
  for (const k of ['title', 'project', 'visibility', 'expiresAt', 'description', 'ogImage']) if (fields[k]) q.set(k, fields[k]);
  if (fields.tags && fields.tags.length) q.set('tags', fields.tags.join(','));
  return q;
}
// The zip and app endpoints read their options from the query string, so a password file goes
// up private and gets its password in a PATCH body straight after.
async function sendRaw(spec, slug, onProgress) {
  const pw = spec.fields.visibility === 'password' ? spec.fields.password : '';
  const fields = pw ? { ...spec.fields, visibility: 'private' } : spec.fields;
  const r = spec.kind === 'zip'
    ? await upload('POST', '/api/artifacts/zip?' + queryOf(slug, fields), spec.file, 'application/zip', onProgress)
    : await upload('POST', '/api/artifacts/app?' + queryOf(slug, fields, spec.type), spec.file, 'application/octet-stream', onProgress);
  if (r.ok && pw && r.data.slug) {
    const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(r.data.slug), { visibility: 'password', password: pw });
    if (!p.ok) r.warn = 'Published as Private: the password could not be set (' + errText(p) + '). Set it on the file’s page.';
  }
  if (r.ok) await sendNotes(r, r.data.slug, spec.fields.releaseNotes);
  return r;
}
// Release notes follow the build in a body: long ones do not fit in a URL.
async function sendNotes(r, slug, releaseNotes) {
  if (!releaseNotes) return;
  const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(slug), { releaseNotes });
  if (!p.ok) r.warn = [r.warn, 'The release notes were not saved (' + errText(p) + '). Add them on the file’s page.'].filter(Boolean).join(' ');
}
async function sendSpec(spec, slug, onProgress) {
  if (spec.kind === 'zip' || spec.kind === 'app') return sendRaw(spec, slug, onProgress);
  let content = spec.content;
  if (content === undefined) content = spec.type === 'pdf' ? await readDataUrl(spec.file) : await spec.file.text();
  spec.content = content;
  const body = { content, type: spec.type, ...spec.fields };
  if (slug) body.slug = slug;
  return api('POST', '/api/artifacts', body);
}
// Same name as a file already on the desk: offer to update it in place (same link) or copy.
// An update takes the new content plus whatever the person chose in the form (access, project,
// title, and any tags, expiry, frame or link preview they filled in); the rest stays as it was.
async function replaceInstead(spec, slug, onProgress) {
  const a = bySlug(slug);
  if (!a || a.type === 'zip' || spec.kind === 'zip') return null;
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
  const changes = [vis && 'access (' + VIS[vis] + ')', 'project' in meta && 'project (' + pathLabel(meta.project) + ')', meta.title && 'title', meta.tags && 'tags', meta.expiresAt && 'expiry', 'frame' in meta && 'frame', (meta.description || meta.ogImage) && 'link preview'].filter(Boolean);
  const v = await ask({ title: '“' + slug + '” is already on your desk', body: 'Publish this as a new version of it, or as a separate copy with its own link?', choices: [
    { value: 'replace', label: 'Update “' + titleOf(a) + '”', desc: 'Same link, new content. ' + (changes.length ? 'Also applies the ' + changes.join(', ') + ' you set.' : 'Keeps its access (' + accessText(a) + '), project and title.') },
    { value: 'copy', label: 'Publish a copy', desc: 'A new file with a new link. The old one stays as it is.' },
  ], current: 'replace', okText: 'Continue' });
  if (v === null) return { cancelled: true };
  if (v !== 'replace') return null;
  let r;
  if (spec.kind === 'app') {
    const q = queryOf(null, { ...meta, visibility: vis === 'password' ? 'private' : vis }, spec.type);
    if (meta.project === '') q.set('project', '');
    r = await upload('PUT', '/api/artifacts/' + encodeURIComponent(slug) + '/app?' + q, spec.file, 'application/octet-stream', onProgress);
  } else {
    if (spec.content === undefined) spec.content = spec.type === 'pdf' ? await readDataUrl(spec.file) : await spec.file.text();
    const body = { content: spec.content, type: spec.type, ...meta };
    if (vis) { body.visibility = vis; if (vis === 'password') body.password = f.password; }
    r = await api('PUT', '/api/artifacts/' + encodeURIComponent(slug), body);
  }
  if (r.ok && spec.kind === 'app' && vis === 'password') {
    const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(slug), { visibility: 'password', password: f.password });
    if (!p.ok) r.warn = 'Updated, but the password could not be set (' + errText(p) + '). Set it on the file’s page.';
  }
  if (r.ok && spec.kind === 'app') await sendNotes(r, slug, f.releaseNotes);
  if (r.ok) { r.replaced = true; if (!r.data.slug) r.data.slug = slug; }
  return r;
}
// Slugs this run has already taken, so two files with one name in a batch never meet a 409.
const PUBLISHED_NOW = new Set();
async function publishSpec(spec, onProgress, single) {
  let slug = spec.slug;
  // A name already on the desk is known here, so ask before sending rather than after a 409.
  const taken = spec.autoSlug && (!!bySlug(slug) || PUBLISHED_NOW.has(slug));
  let r = taken ? { ok: false, status: 409, data: {} } : await sendSpec(spec, slug, onProgress);
  // A full library answers 409 too, and another name would not help.
  if (r.status === 409 && r.data.code !== 'no_room_files' && spec.autoSlug) {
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

// One run of publishes, one dialog of tickets, whatever the way in: New, drop or paste.
async function runPublishes(specs, fromForm = false) {
  // A drop or a paste lands here without passing a button.
  const blocked = publishBlock();
  if (blocked) return toast(blocked, { error: true });
  PUBLISHED_NOW.clear();
  $('dDoneT').textContent = specs.length === 1 ? 'Publishing…' : 'Publishing ' + specs.length + ' files…';
  $('tickets').innerHTML = '';
  $('doneNext').innerHTML = '';
  $('doneFoot').innerHTML = `<button class="btn btn-blue" type="button" data-close>Done</button>`;
  const tickets = specs.map((spec) => {
    const t = document.createElement('div');
    t.className = 'ticket';
    t.innerHTML = `<p class="fname">${esc(spec.name)}</p><div class="tt">Publishing…</div><div class="prog" aria-hidden="true"><i></i></div>`;
    $('tickets').appendChild(t);
    return t;
  });
  openDlg($('dDone'), $('dDoneT'));
  const done = [];
  for (let i = 0; i < specs.length; i++) {
    const spec = specs[i], t = tickets[i];
    const bar = qs('.prog i', t);
    // An uploaded page with a heading or <title> is named after it, as a paste is.
    if (spec.nameTitle && spec.kind === 'inline' && TEXT_TYPES.has(spec.type)) {
      try { spec.content = await spec.file.text(); const g = guessTitle(spec.type, spec.content); if (g) spec.fields.title = g; } catch {}
    }
    const r = await publishSpec(spec, (f) => {
      bar.style.width = Math.round(f * 100) + '%';
      qs('.tt', t).textContent = f < 1 ? 'Uploading ' + Math.floor(f * 100) + '%' : (spec.kind === 'app' ? 'Reading the build…' : 'Publishing…');
    }, specs.length === 1);
    if (!r.ok && specs.length === 1 && fromForm) return r;
    if (r.ok && r.data.slug) PUBLISHED_NOW.add(r.data.slug);
    if (r.ok && r.data.slug) done.push({ t, spec, slug: r.data.slug, url: r.data.url, replaced: r.replaced, warn: r.warn });
    else { t.classList.add('err'); qs('.tt', t).textContent = r.cancelled ? 'Not published.' : errText(r, 'Publish failed'); qs('.prog', t).remove(); }
  }
  if (done.length) {
    await loadData();
    for (const d of done) { S.rank.set(d.slug, -(++S.rankSeq)); S.landed.add(d.slug); }
    renderAll();
  }
  for (const d of done) {
    fillTicket(d.t, bySlug(d.slug) || { slug: d.slug, type: d.spec.type, title: d.spec.fields.title, visibility: d.spec.fields.visibility }, d.url, d.replaced);
    if (d.warn) { const w = document.createElement('p'); w.className = 'err'; w.setAttribute('role', 'alert'); w.textContent = d.warn; d.t.insertBefore(w, qs('.cstate', d.t)); }
  }
  const drawn = done.filter((d) => AUTO_PREVIEW_TYPES.has(d.spec.type)).map((d) => d.slug);
  if (S.previewsAuto && drawn.length) pollPreviews(drawn, 0);
  const failed = specs.length - done.length;
  $('dDoneT').textContent = !done.length ? 'Nothing was published' : failed ? done.length + ' published, ' + failed + ' failed' : done.length === 1 ? (done[0].replaced ? 'Updated, same link' : 'It’s on your desk') : done.length + ' files on your desk';
  announce($('dDoneT').textContent);
  if (done.length === 1) {
    const a = bySlug(done[0].slug);
    $('doneNext').innerHTML = `<p class="kick">What happens next</p><ul class="next">
        <li>${ic('check')}<span><b>Share the link.</b> Nothing was copied for you; press Copy when you are ready.</span></li>
        <li>${ic('rotate')}<span><b>Updating keeps the link.</b> Drop a new version with the same name, or use Replace on the file’s page.</span></li>
        <li>${ic('clock')}<span><b>Change who can open it</b>, set an expiry or move it on the file’s page.</span></li></ul>`;
    if (a) $('doneFoot').innerHTML = `<a class="btn" href="#a/${encodeURIComponent(a.slug)}" data-close>Open file page</a><button class="btn btn-blue" type="button" data-close>Done</button>`;
  }
}
function shareUrlFor(a, minted) {
  if (a.visibility === 'private' && minted) return minted;
  return canonicalLink(a);
}
function accessLine(a, url) {
  if (a.visibility === 'private') {
    const exp = keyExpiry(url);
    const end = Math.min(exp || Infinity, a.expiresAt ? Date.parse(a.expiresAt) : Infinity);
    return ic('lock') + ' <span>Private link. The key in it works until <b>' + esc(Number.isFinite(end) ? fmtFull(end) : 'it lapses') + '</b>; rotate the link to cut off every copy sooner.</span>';
  }
  if (a.visibility === 'password') return ic('key') + ' <span>Asks for the password. Send the password separately: the link alone is not enough.</span>';
  return ic('globe') + ' <span>Public. Anyone with this address can open it.</span>';
}
function fillTicket(t, a, mintedUrl, replaced) {
  const url = shareUrlFor(a, mintedUrl);
  t.classList.remove('err');
  t.innerHTML = `<p class="fname">${esc(fileName(a))}</p><div class="tt">${esc(titleOf(a))}${replaced ? ' <span class="badge ok">new version</span>' : ''}</div>
      <div class="linkchip"><code title="${esc(url)}">${linkChipText(url)}</code><button class="btn sm" type="button" data-tcopy>${ic('copy')}Copy</button>${navigator.share ? `<button class="btn sm" type="button" data-tshare>${ic('share')}Share</button>` : ''}<a class="btn btn-ghost sm ib" href="${esc(needsKey(a) ? url : canonicalLink(a))}" target="_blank" rel="noopener noreferrer" aria-label="Open in a new tab">${ic('open')}</a></div>
      <p class="hint" style="display:flex;gap:6px;align-items:flex-start">${accessLine(a, url)}</p>
      <p class="cstate" role="status"></p>
      <div class="pv-offer">${ic('image')}<span class="hint">${a.preview ? 'Has a preview image.' : S.previewsAuto && AUTO_PREVIEW_TYPES.has(a.type) ? 'A preview is being drawn for the desk. You can pick your own image instead.' : 'Add a preview image so this is easy to spot on the desk.'}</span><button class="btn sm" type="button" data-tpv>${a.preview ? 'Replace image' : 'Choose image'}</button></div>`;
  qs('[data-tcopy]', t).addEventListener('click', () => {
    const st = qs('.cstate', t);
    copyText(url).then((ok) => {
      st.className = 'cstate ' + (ok ? 'ok' : 'bad');
      st.textContent = ok ? copyMessage(a, url) : 'Could not copy. Select the link and copy it by hand.';
      if (!ok) copyByHand(url);
    });
  });
  openWithKey(qs('a[target]', t), a);
  const sh = qs('[data-tshare]', t);
  if (sh) sh.addEventListener('click', () => navigator.share({ title: titleOf(a), url }).catch(() => {}));
  qs('[data-tpv]', t).addEventListener('click', () => pickPreview(a, () => {
    const o = qs('.pv-offer .hint', t);
    if (o) o.textContent = 'Preview image set.';
  }));
}

// Drop anywhere on the page: the files publish into the project on screen, private by default.
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
let dragDepth = 0;
addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || document.body.dataset.state !== 'app' || document.querySelector('dialog[open]')) return;
  dragDepth++;
  $('dragWhere').textContent = currentProject() ? 'Into ' + pathLabel(currentProject()) + ', private' : 'Private until you share it';
  $('dragmask').classList.add('on');
});
addEventListener('dragleave', (e) => { if (!hasFiles(e)) return; if (--dragDepth <= 0) { dragDepth = 0; $('dragmask').classList.remove('on'); } });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  dragDepth = 0;
  $('dragmask').classList.remove('on');
  if (document.body.dataset.state !== 'app' || document.querySelector('dialog[open]')) return;
  const files = [...e.dataTransfer.files];
  if (!files.length) return;
  const fields = { project: currentProject(), visibility: 'private' };
  const specs = [];
  const bad = [];
  for (const f of files) { const s = fileSpec(f, fields); if (s.error) bad.push(s.error); else specs.push(s); }
  if (bad.length && !specs.length) return toast(bad[0], { error: true });
  if (bad.length) toast(bad.join(' '), { error: true });
  runPublishes(specs);
});
addEventListener('paste', (e) => {
  if (document.body.dataset.state !== 'app' || e.target.closest('input,textarea,[contenteditable]') || document.querySelector('dialog[open]')) return;
  const files = [...(e.clipboardData.files || [])].filter((f) => TYPE_BY_EXT[extOf(f.name)]);
  if (files.length) { e.preventDefault(); openNew({ files }); return; }
  const text = e.clipboardData.getData('text');
  if (text && text.trim()) { e.preventDefault(); openNew({ text }); }
});
