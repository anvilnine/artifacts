// New file: the form, drop and paste, and the publish tickets.
'use strict';

// ---------------------------------------------------------------------------------------------
// New file
// ---------------------------------------------------------------------------------------------
// touched: the choices the person made in the form (access, project, title), as against the
// defaults it opened with. Updating a file that already exists applies only those.
const NEW = { files: [], typeTouched: false, touched: new Set(), tags: makeTagInput($('tags'), [], 'tagsLbl') };
// id: the record this form is kept under (drafts.js). names: files chosen before a reload, to be chosen again.
Object.assign(NEW, { id: '', names: [] });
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
  // Back on Paste after the type select jumped elsewhere (Redirect, PDF, picture): show what fits.
  if (v === 'paste' && ['redirect', 'pdf', 'image', ...APP_TYPES].includes($('type').value)) {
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
  $('slugHint').textContent = multi ? 'Each file gets its own link and title from its name.' : '';
}
qsa('input[name=src]').forEach((r) => r.addEventListener('change', () => setSrc(r.value)));
qsa('input[name=vis]').forEach((r) => r.addEventListener('change', () => { NEW.touched.add('vis'); syncVis(); }));
const extOf = (name) => (String(name).split('.').pop() || '').toLowerCase();
// A server can accept fewer formats and smaller files. The form offers only what will be taken.
const offers = (type) => !S.limits.types || S.limits.types.includes(type);
const acceptList = () => ['html', 'jsx', 'tsx', 'md', 'bpmn', 'pdf', 'image', 'zip', ...APP_TYPES].filter(offers)
  .flatMap((t) => (t === 'html' ? ['.html', '.htm'] : t === 'md' ? ['.md', '.markdown'] : t === 'image' ? PICTURE_ACCEPT : ['.' + t])).join(',');
function offerTypes() {
  const { types, uploadBytes } = S.limits;
  $('fileIn').accept = acceptList();
  if (!types) return;
  for (const o of qsa('#type option')) if (!offers(o.value)) o.remove();
  if (!offers('redirect')) qs('input[name=src][value=link]').closest('label').remove();
  const mb = (uploadBytes || 0) / 1048576;
  // A picture is what most people try first, so it is said near the front.
  const names = [...new Set(types.filter((t) => t !== 'image').map((t) => (t === 'tsx' ? TYPES.jsx : TYPES[t] || t)))];
  if (offers('image')) names.splice(1, 0, 'a picture (PNG, JPG, WebP, GIF)');
  const said = names.join(', ');
  $('typeHint').textContent = said.charAt(0).toUpperCase() + said.slice(1) + '.' + (mb ? ' Up to ' + mb + ' MB a file' + (mb <= 7 ? '.' : offers('image') ? ', 7 MB for a PDF or a picture.' : offers('pdf') ? ', 7 MB for a PDF.' : '.') : '');
}
// ---- HEIC ----
// A HEIC photo goes up as a JPEG where the browser can draw it, as Safari can. Elsewhere it stays as it
// is, and is told what to do.
const isHeic = (file) => /\.hei[cf]$/i.test(file.name) || /^image\/hei[cf]$/.test(file.type);
const needsJpeg = (file) => isHeic(file) && !file.tried && offers('image');
const CANVAS_PIXELS_MAX = 16_000_000; // a phone cannot draw on a larger one

// Whether a HEIC says where it was taken. Its EXIF is a TIFF block after "Exif", which points to a
// GPS directory with a latitude. The conversion leaves all of it behind, so the owner hears of it.
function heicHasPlace(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 0, tries = 0; at + 16 < bytes.length && tries < 8; at++) {
    if (bytes[at] !== 0x45 || bytes[at + 1] !== 0x78 || bytes[at + 2] !== 0x69 || bytes[at + 3] !== 0x66 || bytes[at + 4] || bytes[at + 5]) continue;
    tries++;
    try {
      const tiff = at + 6, little = bytes[tiff] === 0x49;
      const u16 = (p) => view.getUint16(tiff + p, little), u32 = (p) => view.getUint32(tiff + p, little);
      // The entry of a directory with this tag, or -1.
      const entry = (ifd, tag) => { for (let i = 0, n = Math.min(u16(ifd), 200); i < n; i++) if (u16(ifd + 2 + i * 12) === tag) return ifd + 2 + i * 12; return -1; };
      const pointer = entry(u32(4), 0x8825);
      if (pointer >= 0 && entry(u32(pointer + 8), 2) >= 0) return true;
    } catch {} // a block that ends early
  }
  return false;
}

// The photo as a JPEG, turned right and no larger than the server takes, or null.
async function asJpeg(file) {
  const picture = new Image();
  picture.src = await readDataUrl(new Blob([file], { type: 'image/heic' }));
  await picture.decode();
  const max = Math.min(IMAGE_MAX_BYTES, S.limits.uploadBytes || Infinity);
  let scale = Math.min(1, Math.sqrt(CANVAS_PIXELS_MAX / (picture.naturalWidth * picture.naturalHeight)));
  for (let tries = 0; tries < 6; tries++, scale *= 0.8) {
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.floor(picture.naturalWidth * scale));
    canvas.height = Math.max(1, Math.floor(picture.naturalHeight * scale));
    canvas.getContext('2d').drawImage(picture, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.9));
    if (blob && blob.type === 'image/jpeg' && blob.size <= max) return new File([blob], file.name.replace(/\.hei[cf]$/i, '') + '.jpg', { type: 'image/jpeg' });
  }
  return null;
}

// Files on their way in, each HEIC made a JPEG where that works. `said` is what the result says of it.
async function readyPictures(files) {
  const ready = [];
  for (const file of files) {
    if (!needsJpeg(file)) { ready.push(file); continue; }
    let made = null;
    try {
      made = await asJpeg(file);
      if (made) made.said = heicHasPlace(new Uint8Array(await file.arrayBuffer())) ? 'Saved as a JPEG. We removed where this photo was taken.' : 'Saved as a JPEG.';
    } catch {} // this browser cannot draw it
    if (!made) file.tried = true;
    ready.push(made || file);
  }
  return ready;
}

// What a picture that cannot go up as it is gets told, or ''. A server without pictures says so for
// every kind of them, and one with pictures says what to do with the two kinds it does not take.
function pictureRefusal(file) {
  const ext = extOf(file.name);
  if (!offers('image')) return /^(png|jpe?g|gif|webp|svg|heic|heif|avif|bmp|tiff?)$/.test(ext) && offers('pdf') ? 'Dropkiln can’t publish a picture on its own yet. Save it as a PDF and choose that.' : '';
  if (ext === 'svg') return 'An SVG can carry scripts, so it is not taken on its own. Put it in a page.';
  if (ext === 'heic' || ext === 'heif') return 'Save this photo as a JPEG and choose that.';
  return '';
}
// Why a chosen file cannot go up, in a line that fits beside its name, or ''.
function whyLeftOut(file) {
  const type = TYPE_BY_EXT[extOf(file.name)];
  const picture = pictureRefusal(file);
  if (picture) return picture;
  if (!type || !offers(type)) return 'Not a format that can be published. The formats are below.';
  if (!file.size) return 'This file is empty.';
  const max = Math.min(typeMax(type), S.limits.uploadBytes || Infinity);
  return file.size > max ? mbText(file.size) + ', over the ' + mbText(max) + ' limit.' : '';
}
const goodFiles = () => NEW.files.filter((f) => !whyLeftOut(f));
// One line for each file: what goes up, and what stays behind and why.
function setPicked(files) {
  const pick = NEW.pick = (NEW.pick || 0) + 1; // a later choice wins over a photo still being read
  if ([...files].some(needsJpeg)) {
    // Nothing is chosen until the photo is read, so a press now publishes nothing half done.
    NEW.files = [];
    $('picked').hidden = true;
    $('pickHint').textContent = 'Reading the photo…';
    return void readyPictures([...files]).then((ready) => { if (pick === NEW.pick) setPicked(ready); });
  }
  NEW.files = [...files];
  fieldError('fileErr', '');
  $('roomWay').hidden = true;
  const p = $('picked');
  p.hidden = !NEW.files.length;
  p.innerHTML = NEW.files.map((f, i) => {
    const why = whyLeftOut(f);
    const size = f.size > 1048576 ? (f.size / 1048576).toFixed(1) + ' MB' : Math.max(1, Math.round(f.size / 1024)) + ' KB';
    return `<li${why ? ' class="out"' : ''}><span class="nm">${esc(f.name)}</span><span class="sz">${size}</span><button class="btn btn-ghost sm ib" type="button" data-drop-file="${i}" aria-label="Remove ${esc(f.name)}">${ic('x')}</button>${why ? `<span class="why">${esc(why)}</span>` : ''}</li>`;
  }).join('');
  $('pickHint').textContent = TOUCH ? (NEW.files.length ? 'Choose again to change.' : 'One file or several.') : NEW.files.length ? 'Drop or choose again to change.' : 'Drag files here, or';
  if (NEW.files.length) NEW.names = [];
  syncNewFields();
  if ($('dNew').open) keepNew();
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
    if (v && !$('slug').disabled && bySlug(v)) return 'Another file’s link already ends like that.';
    if (!v || $('slug').disabled || SLUG_RE.test(v)) return '';
    return 'Use 3 to 64 lowercase letters, numbers and dashes, for example “' + slugify(v) + '”.';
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
  if (await newVersion(next.a, next.file, next.to)) { NEW.draft = false; dropDraft(NEW.id); }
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
  else if (isBinary(t) || APP_TYPES.has(t)) { setSrc('file'); $('fileIn').accept = t === 'image' ? PICTURE_ACCEPT.join(',') : '.' + t; $('pickHint').textContent = 'Choose the ' + (t === 'image' ? 'picture' : '.' + t + ' file') + (TOUCH ? '.' : ', or drag it here.'); }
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
  $('roomWay').hidden = true;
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
  NEW.id = newDraftId();
  NEW.names = [];
  $('contentUnkept').hidden = true;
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
  // One kept from before is asked about, never put back by itself.
  const waiting = !NEW.draft && !opts.fresh && waitingDraft();
  if (waiting) return void offerDraft(opts, waiting);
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
  keepNew();
}
$('dNew').addEventListener('closed', () => { NEW.draft = !NEW.sending && (typedSomething() || NEW.names.length > 0); });
async function offerDraft(opts, kept) {
  const second = opts.text ? 'Start from clipboard' : opts.files ? 'Start with the new file' : 'Discard it and start new';
  const way = await askTwo({ title: 'You have an unfinished file', body: 'What you typed last time is still here.', first: 'Resume draft', second });
  if (way === 'first') return kept ? resumeNew(kept) : openNew({});
  if (way !== 'second') return;
  dropDraft(kept || NEW.id);
  NEW.draft = false;
  openNew({ ...opts, fresh: true });
}

// ---- kept while it is typed (drafts.js) ----
// Never the password: it is typed again.
const KEPT_FIELDS = ['type', 'content', 'target', 'title', 'slug', 'project', 'projectNew', 'expires', 'expiresTime', 'frame', 'description', 'ogImage', 'releaseNotes'];
function keepNew() {
  // While it goes up, the record says that it was sent.
  // A closed form writes nothing: what it still shows may be published, or discarded.
  if (!$('dNew').open || NEW.sending || document.body.dataset.state !== 'app') return;
  const typed = NEW.files.length || NEW.names.length || NEW.tags.get().length
    || ['content', 'target', 'title', 'slug', 'description', 'ogImage', 'releaseNotes', 'expires'].some((id) => $(id).value.trim());
  if (typed) {
    keepDraft(NEW.id, {
      kind: 'new', src: srcNow(), vis: (qs('input[name=vis]:checked') || {}).value, typeTouched: NEW.typeTouched,
      touched: [...NEW.touched], tags: NEW.tags.get(), files: NEW.files.length ? NEW.files.map((f) => f.name) : NEW.names,
      ...Object.fromEntries(KEPT_FIELDS.map((id) => [id, $(id).value])),
    });
  } else dropDraft(NEW.id);
  const unkept = UNKEPT.get(NEW.id);
  $('contentUnkept').hidden = !unkept;
  if (unkept) $('contentUnkeptSays').textContent = unkeptSays(unkept);
}
for (const event of ['input', 'change', 'keyup', 'focusout']) $('newForm').addEventListener(event, keepNew);
$('contentCopy').addEventListener('click', () => copyInto($('contentCopy'), $('content').value, 'Copy text'));
// The newest one that no publish on the screen holds.
function waitingDraft() {
  return draftIds().map((id) => [id, readDraft(id)]).filter(([id, d]) => d?.kind === 'new' && !inRun(id))
    .sort((a, b) => b[1].at - a[1].at)[0]?.[0];
}
// Back into the form as it was. A chosen file cannot be kept, so it is named.
function resumeNew(id) {
  const blocked = publishBlock();
  if (blocked) return toast(blocked, { error: true });
  if (NEW.draft && NEW.id === id) return openNew({});
  const d = readDraft(id);
  if (!d) return;
  resetNew(d.project);
  NEW.id = id;
  NEW.draft = true;
  NEW.touched = new Set(d.touched || []);
  setSrc(d.src || 'file');
  for (const field of KEPT_FIELDS) if (d[field] !== undefined) $(field).value = d[field];
  if (d.content) $('content').dispatchEvent(new Event('input'));
  if (d.type) $('type').value = d.type;
  NEW.typeTouched = !!d.typeTouched;
  for (const radio of qsa('input[name=vis]')) if (d.vis) radio.checked = radio.value === d.vis;
  NEW.tags.set(d.tags || []);
  NEW.names = d.files || [];
  syncNewProject();
  syncVis();
  syncNewFields();
  $('moreOpts').open = !!(d.project || d.tags?.length || d.expires || d.description || d.ogImage);
  if (NEW.names.length) $('pickHint').textContent = 'Choose ' + (NEW.names.length > 1 ? 'them' : 'it') + ' again: ' + NEW.names.join(', ');
  $('newClear').hidden = false;
  openDlg($('dNew'), d.src === 'paste' ? $('content') : null);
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
// What was typed stays: the form is as it was on the next press of New file.
$('roomWay').addEventListener('click', () => { $('dNew').close(); go('#settings/room'); });
$('newClear').addEventListener('click', () => { dropDraft(NEW.id); resetNew(); $('fileIn').focus(); });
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
  $('roomWay').hidden = true;
  // Every field says its own mistake, and the first one takes the focus.
  const wrong = [];
  const mark = (el, id, why) => { fieldError(id, why); if (why) wrong.push(el); };
  const good = goodFiles();
  // The lines say which files stay behind; only a choice with nothing to publish is a mistake.
  if (src === 'file') mark($('fileIn').closest('label'), 'fileErr', good.length ? '' : NEW.files.length ? 'None of these can be published. Choose another file.' : 'Choose a file first, or switch to Paste.');
  else if (src === 'paste') {
    const type = $('type').value;
    mark($('content'), 'contentErr', !$('content').value.trim() ? 'Paste some HTML, Markdown or a component first.'
      : isBinary(type) || APP_TYPES.has(type) || type === 'redirect' ? 'That type is not pasted. Switch to ' + (type === 'redirect' ? 'Short link' : 'Upload') + '.' : '');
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
  const draft = NEW.id;
  keepNew();
  changeDraft(draft, { sent: true });
  for (const spec of specs) spec.draft = draft;
  NEW.sending = true;
  $('dNew').close();
  let failure;
  try { failure = await runPublishes(specs, true); } finally { NEW.sending = false; }
  if (!failure) { NEW.draft = false; return; }
  // Nothing was published: the form comes back as it was.
  NEW.draft = true;
  changeDraft(draft, { sent: false });
  if (!$('dDone').open || document.body.dataset.state !== 'app') return;
  $('dDone').close();
  const code = failure.data.code;
  const taken = { name_taken: 'Another file’s link already ends like that. Choose another.', artifact_in_trash: 'A file in Trash holds that address. Choose another, or restore it.', rename_unfinished: 'A change of this address has not finished. Try again in a minute.', record_damaged: 'The record at this address is damaged and has to be repaired in storage.' }[code];
  // A refusal of the file itself is said under the file, not at the foot of the form.
  const aboutFile = !taken && src === 'file' && specs.length === 1 && [400, 413, 415, 422].includes(failure.status);
  const room = code === 'no_room_storage' && noRoomSays(failure, specs[0]);
  if (taken && !$('slug').disabled) { fieldError('slugErr', taken); offerVersion(); }
  else if (aboutFile) fieldError('fileErr', room ? room.text : sentence(publishWhy(failure)));
  else $('newErr').textContent = room ? room.text : publishWhy(failure);
  if (room?.way) {
    // Right under the words that offer it.
    $(aboutFile ? 'fileErr' : 'newErr').after($('roomWay'));
    $('roomWay').hidden = false;
  }
  openDlg($('dNew'), taken && !$('slug').disabled ? $('slug') : aboutFile ? $('fileIn') : $('newErr'));
});

// ---- a page that shows nothing ----
// Said after publishing, and only of a page that surely shows nothing: no words, no script, style,
// picture, drawing, frame or form, nothing but empty boxes. Any doubt says nothing.
const BLANK_SAYS = 'This page looks empty. Open it before you share it.';
const BLANK_BOXES = new Set(['div', 'span', 'p', 'main', 'section', 'article', 'header', 'footer', 'nav', 'aside', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'b', 'i', 'em', 'strong', 'small', 'br', 'wbr', 'template']);
// Attributes that paint nothing without a style or a script.
const BLANK_ATTRS = /^(id|class|lang|dir|role|title|aria-.*|data-.*)$/;
function looksBlank(html) {
  // A script or a style can draw anything, and is not looked into.
  if (typeof html !== 'string' || html.length > 200000 || /<(script|style)\b|\sstyle\s*=|stylesheet/i.test(html)) return false;
  const page = new DOMParser().parseFromString(html, 'text/html');
  const plain = (el) => [...el.attributes].every((a) => BLANK_ATTRS.test(a.name));
  if (page.querySelector('meta[http-equiv=refresh i]') || [...page.head.children].some((el) => !['TITLE', 'META', 'LINK', 'BASE'].includes(el.tagName))) return false;
  return page.body.tagName === 'BODY' && !page.body.textContent.trim() && [page.documentElement, page.body].every(plain)
    && [...page.body.querySelectorAll('*')].every((el) => BLANK_BOXES.has(el.localName) && plain(el));
}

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
  if (pictureRefusal(file)) return { error: pictureRefusal(file) };
  // The dialog lists the formats right above, so they are not said twice.
  if (!type) return { error: '“' + file.name + '” cannot be published. Choose one of the formats above.' };
  if (file.size > typeMax(type)) return { error: '“' + file.name + '” is ' + (file.size / 1048576).toFixed(1) + ' MB, over the 7 MB ' + (type === 'pdf' ? 'PDF' : 'picture') + ' limit.' };
  const f = { ...fields };
  const said = file.said;
  if (type === 'zip' || APP_TYPES.has(type)) delete f.frame;
  // nameTitle: the title is only the file name, so a heading inside the file may replace it.
  const nameTitle = !f.title;
  // The server names a desktop package, and moves that on with each version. It also names a React
  // page, the same way for every client.
  if (Object.hasOwn(DESKTOP_TYPES, type) || (!f.title && (type === 'jsx' || type === 'tsx'))) f.filename = file.name;
  else if (!f.title) f.title = prettyName(file.name);
  return { name: file.name, kind: type === 'zip' ? 'zip' : APP_TYPES.has(type) ? 'app' : 'inline', type, file, fields: f, slug: slugify(file.name), autoSlug: true, nameTitle, ...(said && { said }) };
}
function queryOf(slug, fields, type) {
  const q = new URLSearchParams();
  if (slug) q.set('slug', slug);
  if (type) q.set('type', type);
  // Never the password: a URL lands in proxy and tunnel logs. See sendSpec.
  for (const k of ['title', 'project', 'visibility', 'expiresAt', 'description', 'ogImage', 'filename']) if (fields[k]) q.set(k, fields[k]);
  if (fields.tags && fields.tags.length) q.set('tags', fields.tags.join(','));
  if (typeof fields.frame === 'boolean') q.set('frame', fields.frame);
  return q;
}
// A zip, an app build, a pdf and a picture go up as they are, with their fields in the address.
const goesRaw = (spec) => spec.kind !== 'inline' || isBinary(spec.type);
// Their password goes in a header: an address lands in logs.
const passwordHeader = (password) => ({ 'X-Artifact-Password': encodeURIComponent(password) });
async function sendRaw(spec, slug, onProgress) {
  const { fields } = spec;
  // What follows the file itself. A try that got no answer does it once the file is found.
  const after = (r) => sendNotes(r, r.data.slug, fields.releaseNotes);
  const headers = { ...sending(spec, slug, { after }), ...(fields.visibility === 'password' && passwordHeader(fields.password)) };
  const r = spec.kind === 'zip'
    ? await upload('POST', '/api/artifacts/zip?' + queryOf(slug, fields), spec.file, 'application/zip', onProgress, headers)
    : await upload('POST', (spec.kind === 'app' ? '/api/artifacts/app?' : '/api/artifacts?') + queryOf(slug, fields, spec.type), spec.file, 'application/octet-stream', onProgress, headers);
  const said = heard(r);
  if (said.ok) await after(said);
  return said;
}
// Release notes follow the build in a body: long ones do not fit in a URL.
async function sendNotes(r, slug, releaseNotes) {
  if (!releaseNotes) return;
  const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(slug), { releaseNotes });
  if (!p.ok) r.warn = [r.warn, 'The release notes were not saved (' + errText(p) + '). Add them on the file’s page.'].filter(Boolean).join(' ');
}
const sendJson = (method, url, body, onProgress, headers) => upload(method, url, JSON.stringify(body), 'application/json', onProgress, headers);

// One press is one file, or one new version. Each upload has an id of its own and every retry sends it
// again, so the server answers with what it already has. getRandomValues also works over plain HTTP.
const newUploadId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((b) => b.toString(16).padStart(2, '0')).join('');
function sending(spec, slug, rest) {
  spec.sent = { id: spec.sent?.id || newUploadId(), slug, ...rest };
  return { 'X-Upload-Id': spec.sent.id };
}
const LIVE_CHANGED = 'The live file changed. We couldn’t confirm your version.';
// The file holds something that this press cannot be told to have sent, so no link to it is offered.
// `unsent` says that nothing went out: somebody else was there first.
const liveChanged = (slug, unsent) => ({ ok: false, status: 409, changed: true, unsent, data: { code: 'live_changed', slug } });
// An upload that arrived and was written over is not live. No answer, or a server on the way that
// failed: the file may be there.
const heard = (r) => (r.ok && r.data.newer ? liveChanged(r.data.slug) : Object.assign(r, { unsure: r.data.code === 'answer_lost' || r.status >= 500 }));
// The uploads that got no answer, by what was sent: the same file chosen again is the same upload.
const UNSURE = new Map();
const uploadKey = (spec) => JSON.stringify([spec.kind, spec.type, spec.file ? [spec.file.name, spec.file.size, spec.file.lastModified] : spec.content, spec.slug, spec.fields]);
// The new versions from a dialog that got no answer, by file.
const UNSURE_VERSIONS = new Map();
// Whether the file still holds what it held when a version was sent.
const untouched = (live, was) => live.contentUpdatedAt === was.was && live.createdAt === was.createdAt;
// Asks what became of an upload that got no answer. Answers as a publish does, or null when it is
// not there, so that sending it again is safe.
async function lookForUpload(spec, stillCurrent) {
  const { id, slug, replacing, after } = spec.sent;
  const unreachable = { ok: false, status: 0, unsure: true, unreachable: true, data: { code: 'answer_lost' } };
  const query = new URLSearchParams({ ...(slug && { slug }), ...(replacing && { of: 'version' }) });
  const r = await api('GET', '/api/uploads?' + query, undefined, { headers: { 'X-Upload-Id': id } });
  if (r.status === 401) return r;
  if (!r.ok) return unreachable;
  const { state } = r.data;
  if (state === 'running') return { ok: false, status: 409, unsure: true, data: { code: 'upload_running' } };
  if (state === 'trash') return { ok: false, status: 409, trash: true, data: { code: 'artifact_in_trash' } };
  if (state === 'newer' || state === 'unknown') return liveChanged(r.data.slug || slug);
  if (state !== 'published') {
    if (!replacing) return null;
    // Only a file that nothing touched is known to hold the old version still.
    if (!await loadData(true, stillCurrent)) return unreachable;
    const live = bySlug(slug);
    return live && untouched(live, replacing) ? null : liveChanged(slug);
  }
  const found = { ok: true, status: replacing ? 200 : 201, data: r.data, replaced: !!replacing, found: true };
  await after?.(found);
  return found;
}
async function sendSpec(spec, slug, onProgress) {
  if (goesRaw(spec)) return sendRaw(spec, slug, onProgress);
  const content = await contentOf(spec);
  const body = { content, type: spec.type, ...spec.fields };
  if (slug) body.slug = slug;
  return heard(await sendJson('POST', '/api/artifacts', body, onProgress, sending(spec, slug)));
}
// The text of a spec, read from its file once.
async function contentOf(spec) {
  if (spec.content === undefined) spec.content = await spec.file.text();
  return spec.content;
}

// ---- A name that a live file has ----
// The files of a zip, by the name, size and checksum that its own directory gives.
function zipList(buffer) {
  const view = new DataView(buffer), files = [];
  let end = buffer.byteLength - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) return null;
  let at = view.getUint32(end + 16, true);
  for (let i = view.getUint16(end + 10, true); i; i--) {
    const long = view.getUint16(at + 28, true);
    const name = new TextDecoder().decode(new Uint8Array(buffer, at + 46, long));
    files.push([name, view.getUint32(at + 16, true), view.getUint32(at + 24, true)]);
    at += 46 + long + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  // The server keeps neither folders nor what a computer adds, and drops one folder around all of it.
  const kept = files.filter(([name]) => !name.endsWith('/') && !name.startsWith('__MACOSX/') && !/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(name));
  const top = kept[0]?.[0].split('/')[0] + '/';
  const cut = kept.every(([name]) => name.startsWith(top)) ? top.length : 0;
  return JSON.stringify(kept.map(([name, ...rest]) => [name.slice(cut), ...rest]).sort());
}
const sameBytes = (x, y) => { const a = new Uint8Array(x), b = new Uint8Array(y); return a.length === b.length && a.every((v, i) => v === b[i]); };
// A failed source read leaves the name in doubt. Another tab may have deleted the file.
async function sameContent(spec, a) {
  if (a.type !== spec.type) return false;
  try {
    if (a.type === 'redirect') return new URL(spec.content).href === a.target;
    if (APP_TYPES.has(a.type)) {
      if (a.app?.size !== spec.file.size) return false;
      if (crypto.subtle && a.app.sha256) {
        const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', await spec.file.arrayBuffer()));
        return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('') === a.app.sha256;
      }
    }
    const res = await fetch('/api/artifacts/' + encodeURIComponent(a.slug) + '/source', { headers: csrfHeader(), credentials: 'same-origin' });
    if (!res.ok) return null;
    if (a.type === 'zip') { const list = zipList(await spec.file.arrayBuffer()); return !!list && zipList(await res.arrayBuffer()) === list; }
    if (isBinary(a.type) || APP_TYPES.has(a.type)) return sameBytes(await res.arrayBuffer(), await spec.file.arrayBuffer());
    return (await res.text()) === (await contentOf(spec));
  } catch {
    return null;
  }
}
// A file of one kind cannot be the next version of another: a site, an app build, or a single page.
const canFollow = (spec, a) => (a.type === 'zip') === (spec.kind === 'zip') && APP_TYPES.has(spec.type) === APP_TYPES.has(a.type);
// The links that were sent for one version of a file. They do not move to the next one.
async function sentLinks(a) {
  if (!PINNABLE.has(a.type) || a.disabled || expired(a)) return 0;
  const r = await api('GET', '/api/artifacts/' + encodeURIComponent(a.slug) + '/pins');
  return (r.ok && r.data.pins?.length) || 0;
}
// Same name as a live file: offer to update it in place (same link) or copy.
// An update takes the new content plus whatever the person chose in the form (access, project,
// title, and any tags, expiry, frame or link preview they filled in); the rest stays as it was.
// Answers null for "as a new file".
async function replaceInstead(spec, slug, onProgress) {
  const a = bySlug(slug);
  if (!a || !canFollow(spec, a)) return null;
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
  // Asked once: a second try of the same update goes on as chosen, against the same version.
  let asked = spec.update?.slug === slug ? spec.update : null;
  if (!asked) {
    // The version on the page when the question is asked. A newer one made meanwhile is not overwritten.
    let revision;
    if (spec.kind === 'inline') {
      const now = await api('GET', '/api/artifacts/' + encodeURIComponent(slug) + '/versions');
      if (!now.ok) return now;
      revision = now.data.revision;
    }
    asked = { slug, was: a.contentUpdatedAt, createdAt: a.createdAt, revision };
    // Chosen in the list, with nothing more to say about it, is chosen.
    const chosen = spec.choice === 'update' && spec.kind === 'inline' && !changes.length && spec.seen === a.contentUpdatedAt;
    const guard = spec.kind === 'app' ? guardBox(spec.type, false) : null;
    let way = 'first';
    if (!chosen) {
      const box = await liveFile(a);
      const note = document.createElement('p');
      note.className = 'hint';
      note.textContent = changes.length ? 'Updating also applies the ' + changes.join(', ') + ' you set.' : 'Updating keeps who can open it, the project and the title.';
      const moved = 'project' in meta ? widens([{ ...a, ...(vis && { visibility: vis }) }], meta.project) : '';
      if (moved) note.textContent += ' ' + moved;
      box.append(note);
      if (a.type === 'zip') box.append(notKeptBox(a));
      if (guard && !guard.el.hidden) box.append(guard.el);
      way = await askTwo({ title: 'A live file has this name', body: 'Is “' + spec.name + '” a newer ' + nameOf(a) + ', or something else?', node: box, first: +box.dataset.links ? 'Update the live file' : 'Update it, same link', second: 'Publish as a new file' });
    }
    if (way === null) return { cancelled: true };
    if (way !== 'first') return null;
    asked.installable = !!guard?.on();
    spec.update = asked;
  }
  // New files leave the settings of a website alone, so what was chosen goes on its own. Private and
  // a password go before the files, which are then never open to more people than chosen. The rest
  // follows them, or the old files would be open to more.
  const site = spec.kind === 'zip';
  const access = vis ? { visibility: vis, ...(vis === 'password' && { password: f.password }) } : {};
  const closes = site && !!vis && vis !== 'public';
  const rest = site ? { ...meta, ...(!closes && access) } : {};
  const after = async (r) => {
    if (Object.keys(rest).length) {
      const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(slug), rest);
      if (!p.ok) r.warn = 'Updated, but what you set could not be saved (' + errText(p) + '). Set it on the file’s page.';
      else {
        r.data.updatedAt = p.data.updatedAt;
        if (rest.visibility) Object.assign(r.data, { visibility: p.data.visibility, url: p.data.url });
      }
    }
    if (spec.kind === 'app') await sendNotes(r, slug, f.releaseNotes);
  };
  await loadData(true);
  const live = bySlug(slug);
  if (live && !untouched(live, asked)) return liveChanged(slug, !spec.tried);
  if (closes) {
    const p = await api('PATCH', '/api/artifacts/' + encodeURIComponent(slug), access);
    if (!p.ok) return p;
  }
  const again = spec.tried;
  spec.tried = true;
  const headers = sending(spec, slug, { replacing: { was: asked.was, createdAt: asked.createdAt }, after });
  let r;
  if (goesRaw(spec)) {
    const binary = isBinary(spec.type);
    const q = queryOf(null, { ...(!site && { ...meta, visibility: vis }), ...(f.filename && { filename: f.filename }) }, site ? '' : spec.type);
    if (!site && meta.project === '') q.set('project', '');
    // A pdf and a picture name the version they go on top of; a zip and a build name the file.
    if (binary && asked.revision !== undefined) q.set('expectedRevision', asked.revision);
    else if (asked.createdAt) q.set('createdAt', asked.createdAt);
    const route = spec.kind === 'zip' ? '/zip' : spec.kind === 'app' ? '/app' + (asked.installable ? '/installable' : '') : '';
    r = await upload('PUT', '/api/artifacts/' + encodeURIComponent(slug) + route + '?' + q, spec.file, spec.kind === 'zip' ? 'application/zip' : 'application/octet-stream', onProgress,
      { ...headers, ...(!site && vis === 'password' && passwordHeader(f.password)) });
    if (!r.ok && asked.installable && guardProblem(r)) r.data = { ...r.data, error: guardProblem(r) };
    if (r.data.code === 'content_changed') return liveChanged(slug, !again);
  } else {
    const body = { content: await contentOf(spec), type: spec.type, ...meta };
    if (asked.revision !== undefined) body.expectedRevision = asked.revision;
    if (vis) { body.visibility = vis; if (vis === 'password') body.password = f.password; }
    r = await sendJson('PUT', '/api/artifacts/' + encodeURIComponent(slug), body, onProgress, headers);
    if (r.data.code === 'content_changed') return liveChanged(slug, !again);
  }
  const said = heard(r);
  if (said.ok) { await after(said); said.replaced = true; if (!said.data.slug) said.data.slug = slug; }
  return said;
}
// The live file as the owner knows it: its picture, where it is, who has it and when it changed.
async function liveFile(a) {
  const copies = await sentLinks(a);
  const who = a.disabled ? 'Nobody, it is turned off' : expired(a) ? 'Nobody, it has ended'
    : a.visibility === 'private' ? 'Everyone you sent a private link' : a.visibility === 'password' ? 'Everyone with the address and the password' : 'Everyone with the address';
  const box = document.createElement('div');
  box.className = 'live-file';
  box.dataset.links = copies;
  box.innerHTML = `<div class="shot">${pagePicture(a, 'Picture of ' + titleOf(a))}</div>
    <dl><dt>Project</dt><dd>${esc(a.project ? pathLabel(a.project) : 'No project')}</dd>
    <dt>Who has it</dt><dd>${esc(who + (copies ? ', and ' + plural(copies, 'review link or saved copy', 'review links and saved copies') : ''))}</dd>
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
  const known = spec.autoSlug && bySlug(slug);
  const taken = known || (spec.autoSlug && PUBLISHED_NOW.has(slug));
  let r = taken ? { ok: false, status: 409, data: { code: 'name_taken' } } : await sendSpec(spec, slug, onProgress);
  // Another name helps only when the name is the trouble.
  if (r.data.code === 'name_taken' && spec.autoSlug) {
    // Two files of one run that have one name are both new.
    if (spec.choice !== 'copy' && !PUBLISHED_NOW.has(slug)) {
      // A source alone cannot tell us that a file was renamed, retitled or changed to another type.
      // Only the list refused this name. The server never saw it, so a failed list read leaves it worth a try.
      const listOnly = known && !single && !spec.choice && !spec.sent && !spec.update;
      const fromList = listOnly && RUN.namesLoaded;
      let same = null;
      if (fromList && known.updatedAt && known.type === spec.type && spec.type !== 'redirect' && !APP_TYPES.has(spec.type)) {
        const [live, match] = await Promise.all([
          api('GET', '/api/artifacts/' + encodeURIComponent(slug) + '/versions'),
          sameContent(spec, known),
        ]);
        if (live.ok && live.data.type === known.type && live.data.updatedAt === known.updatedAt && bySlug(slug) === known) same = match;
      }
      if (same === null) {
        RUN.namesLoaded = await loadData(true);
        if (!RUN.namesLoaded) return { ok: false, status: document.body.dataset.state === 'app' ? 0 : 401, data: {} };
        renderAll();
      }
      const there = bySlug(slug);
      // The address is free now. With no local match the next try sends the original name to the server.
      if (!there && listOnly) return publishSpec(spec, onProgress, single);
      if (there && canFollow(spec, there)) {
        const chosen = spec.update?.slug === slug;
        if (!chosen && (same ?? await sameContent(spec, there))) return { ok: false, status: 409, conflict: { slug, same: true }, data: { code: 'name_taken' } };
        // Many at once: this one waits in the list, and the others go on.
        if (!chosen && !single && spec.choice !== 'update') {
          spec.seen = there.contentUpdatedAt;
          return { ok: false, status: 409, conflict: { slug, links: await sentLinks(there) }, data: { code: 'name_taken' } };
        }
        const rep = await replaceInstead(spec, slug, onProgress);
        if (rep && rep.cancelled) return { ok: false, status: 0, data: { error: 'Not published: you cancelled.' }, cancelled: true };
        if (rep) return rep;
      }
    }
    slug = slug.slice(0, 59).replace(/-+$/, '') + '-' + Math.random().toString(36).slice(2, 6);
    r = await sendSpec(spec, slug, onProgress);
  }
  return r;
}

// Dropping, pasting, the run of publishes and its result are in start.js.
const hasFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
