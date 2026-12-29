// The first run: arriving, the empty library, publishing and its result, what to do next, and help.
'use strict';

const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const REPO = 'https://github.com/anvilnine/artifacts';
const hosted = () => !!(S.cfg && S.cfg.hosted);
const mbText = (bytes) => { const mb = bytes / 1048576; return (mb >= 10 ? Math.round(mb) : mb.toFixed(1)) + ' MB'; };
const sentence = (text) => String(text || '').replace(/^./, (c) => c.toUpperCase()).replace(/([^.!?])$/, '$1.');

// What the server remembers about this owner: visits, the hidden strip and the moments already seen.
const START = { info: null, forced: false, welcomeGone: -1, drawn: '' };
let helpFrom = ''; // the screen Help was opened on
async function loadStart() {
  const r = await api('GET', '/api/start');
  if (r.ok) START.info = { ...r.data, seen: r.data.seen || [] };
}
// Without an answer everything counts as seen, so a failing server never replays a first-run moment.
const hasSeen = (name) => !START.info || START.info.seen.includes(name);
function markSeen(name) {
  if (hasSeen(name)) return;
  START.info.seen.push(name);
  api('PUT', '/api/start', { seen: name });
}

// ---------------------------------------------------------------------------------------------
// The kiln, drawn like the logo. The same 1254 grid, so the shapes are the logo's own.
// ---------------------------------------------------------------------------------------------
let kilns = 0;
function kilnSvg(cls) {
  const id = 'dk-kiln' + (++kilns);
  return `<svg class="kiln ${cls || ''}" viewBox="0 0 1254 1254" aria-hidden="true" focusable="false">
    <defs>
      <linearGradient id="${id}f" gradientUnits="userSpaceOnUse" x1="652" y1="670" x2="555" y2="1162"><stop offset="0" stop-color="#FFAE25"/><stop offset=".5" stop-color="#FF6412"/><stop offset="1" stop-color="#FF3918"/></linearGradient>
      <linearGradient id="${id}s" gradientUnits="userSpaceOnUse" x1="547" y1="874" x2="587" y2="1140"><stop offset="0" stop-color="#FFFDCE"/><stop offset="1" stop-color="#FFD133"/></linearGradient>
      <clipPath id="${id}m"><path d="M0 -600H1254V493H0Z"/></clipPath>
    </defs>
    <path class="niche" d="M0 1254V627A627 627 0 0 1 1254 627V1254Z" fill="#3118DF"/>
    <path d="M0 1108H1254V1254H0Z" fill="#220DBD"/>
    <g transform="translate(627 690) scale(.8) translate(-627 -620)">
      <path d="M270 98H884L1142 356V982Q1142 1142 982 1142H272Q112 1142 112 982V258Q112 98 270 98Z" fill="#F6F6FC"/>
      <path d="M884 98L1142 356H958Q884 356 884 282Z" fill="#CFCDEB"/>
      <path d="M310 1143V923A317 317 0 0 1 944 923V1143Z" fill="#100D1E"/>
      <g class="fire">
        <path d="M462 1108C420 1065 400 1010 405 960C412 880 460 830 520 795C585 757 640 715 612 665C700 700 760 790 730 888C765 875 778 855 778 833C840 890 865 985 838 1040C825 1070 808 1092 790 1108Z" fill="url(#${id}f)"/>
        <path class="core" d="M540 1108C505 1070 500 1020 518 975C545 915 600 875 636 860C625 895 640 925 668 950C705 985 730 1030 715 1075C708 1092 700 1100 692 1108Z" fill="url(#${id}s)"/>
      </g>
      <rect x="277" y="425" width="700" height="116" rx="58" fill="#100D1E"/>
      <g clip-path="url(#${id}m)"><g class="kiln-slip"><g transform="rotate(-6 627 490) translate(13 -21)">
        <path d="M470 252H726L818 344V540H410V312A60 60 0 0 1 470 252Z" fill="#FAF9FA" stroke="#7A75AF" stroke-width="22" stroke-linejoin="round"/>
        <path d="M726 252L818 344H758A32 32 0 0 1 726 312Z" fill="#FF8A19" stroke="#7A75AF" stroke-width="22" stroke-linejoin="round"/>
      </g></g></g>
    </g>
  </svg>`;
}
const flameSvg = '<svg class="flame" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 2c1 4 6 6.5 6 12a6 6 0 0 1-12 0c0-2.5 1.2-4 2.5-5 .2 1.5 1 2.5 2 3C11 8.5 10 5.5 12 2z" fill="#FF6412"/><path d="M12 12c2 2 3 3.5 3 5.2a3 3 0 0 1-6 0c0-1.7 1.5-2.7 3-5.2z" fill="#FFD133"/></svg>';

// ---------------------------------------------------------------------------------------------
// Arriving. A hosted owner comes from a kiln door that fills the window; this is its other side.
// ---------------------------------------------------------------------------------------------
function openDoor() {
  if (reduced()) return;
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('class', 'dk-door');
  svg.setAttribute('aria-hidden', 'true');
  const [night, rim, glow] = ['night', 'rim', 'glow'].map((name) => {
    const path = document.createElementNS(NS, 'path');
    path.setAttribute('class', name);
    svg.appendChild(path);
    return path;
  });
  const W = innerWidth, H = innerHeight, MS = 850;
  const from = { r: Math.min(W, H) * .13, y: H * .62 }, to = { r: Math.hypot(W / 2, H) + 80, y: H };
  const draw = (t) => {
    const e = t < .5 ? 4 * t ** 3 : 1 - (-2 * t + 2) ** 3 / 2;
    const r = from.r + (to.r - from.r) * e, y = from.y + (to.y - from.y) * e, left = W / 2 - r, right = W / 2 + r, foot = H + 80;
    const arch = `M${left} ${foot}V${y}A${r} ${r} 0 0 1 ${right} ${y}V${foot}`;
    night.setAttribute('d', `M0 0H${W}V${H}H0Z${arch}Z`);
    rim.setAttribute('d', arch);
    glow.setAttribute('d', arch);
  };
  draw(0);
  document.body.appendChild(svg);
  const done = () => { svg.remove(); removeEventListener('keydown', done); };
  addEventListener('keydown', done);
  svg.addEventListener('pointerdown', done);
  setTimeout(done, MS + 300);
  let began = 0;
  const step = (now) => {
    began ||= now;
    const t = Math.min(1, (now - began) / MS);
    draw(t);
    if (t < 1 && svg.isConnected) requestAnimationFrame(step);
    else done();
  };
  requestAnimationFrame(step);
}
// Until the list is in, a browser that has never shown a file here draws no placeholder cards:
// the page adds .dk-arriving itself, before the first drawing.
function arrive() {
  document.body.classList.remove('dk-arriving');
  if (!S.loaded || !hosted() || hasSeen('door')) return;
  if (!S.items.length && !S.projects.size && S.route.name === 'library') openDoor();
  markSeen('door');
}

// ---------------------------------------------------------------------------------------------
// The empty library
// ---------------------------------------------------------------------------------------------
function formatsText() {
  const names = [
    offers('html') && 'HTML', offers('md') && 'Markdown', (offers('jsx') || offers('tsx')) && 'React',
    offers('pdf') && 'PDF', offers('image') && 'a picture', offers('bpmn') && 'BPMN', offers('zip') && 'a zipped site',
    [...APP_TYPES].some(offers) && 'an app build',
  ].filter(Boolean);
  return names.length > 1 ? names.slice(0, -1).join(', ') + ' or ' + names[names.length - 1] : names[0] || '';
}
const localNote = () => (!S.cfg || !localServer() ? '' : hosted() ? 'Links work only on this computer.' : 'Links work only on this computer. Set BASE_URL to share them.');
const firstShowing = () => !$('vEmpty').hidden;
function renderFirst() {
  const slot = $('firstKiln');
  if (!slot.firstChild) slot.innerHTML = kilnSvg('lit');
  $('firstFormats').textContent = formatsText();
  $('firstPaste').hidden = !['html', 'md', 'jsx', 'tsx'].some(offers);
  $('firstSampleRow').hidden = !offers('html');
  $('firstLocal').hidden = !localNote();
  $('firstLocal').textContent = localNote();
}

// The picker publishes at once, as a drop does. The dialog with options stays under "New file".
let pickAt = null;
function pickFiles(at) {
  const blocked = publishBlock();
  if (blocked) return refuse(blocked);
  pickAt = at || null;
  $('quickIn').value = '';
  $('quickIn').accept = acceptList();
  $('quickIn').click();
}
const middleOf = (el) => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top }; };
$('quickIn').addEventListener('change', () => publishFiles([...$('quickIn').files], pickAt));
$('firstPick').addEventListener('click', () => pickFiles(middleOf($('firstPick'))));
$('firstPaste').addEventListener('click', () => {
  openNew({});
  setSrc('paste');
  setTimeout(() => $('content').focus(), 60);
});
qs('.bnav .up').addEventListener('click', (e) => {
  if (!firstShowing()) return;
  e.stopPropagation();
  pickFiles(middleOf(e.currentTarget));
});
$('firstSample').addEventListener('click', () => {
  $('firstErr').textContent = '';
  runPublishes([{ sample: true, name: 'private-links.html', kind: 'inline', type: 'html', content: SAMPLE_PAGE, fields: { visibility: 'private', title: 'How private links work' }, slug: 'private-links', autoSlug: true }]);
});

// Said in the person's words, with what does work.
function refusal(file) {
  const ext = extOf(file.name), type = TYPE_BY_EXT[ext];
  if (pictureRefusal(file)) return pictureRefusal(file);
  if (!type || !offers(type)) {
    const what = ext && file.name.includes('.') ? ext.toUpperCase() + ' files' : '“' + file.name + '”';
    return `Dropkiln can’t publish ${what}. Try ${formatsText()}.`;
  }
  if (!file.size) return file.name + ' is empty.';
  const max = Math.min(typeMax(type), S.limits.uploadBytes || Infinity);
  if (file.size > max) return `${file.name} is ${mbText(file.size)}. The limit is ${mbText(max)}. Try zipping it or shrinking its images.`;
  return '';
}
function refuse(text) {
  if (!firstShowing()) return toast(text, { error: true });
  $('firstErr').textContent = text;
  const sheet = $('firstSheet');
  sheet.classList.remove('refused');
  void sheet.offsetWidth;
  sheet.classList.add('refused');
}
// One way in for drop, paste and the picker.
function publishFiles(files, at) {
  if (!files.length) return;
  if (files.some(needsJpeg)) return void readyPictures(files).then((ready) => publishFiles(ready, at));
  $('firstErr').textContent = '';
  $('firstSheet').classList.remove('refused');
  const blocked = publishBlock();
  if (blocked) return refuse(blocked);
  const project = currentProject();
  const fields = { project, visibility: 'private' };
  const specs = [], bad = [];
  for (const file of files) {
    const why = refusal(file);
    if (why) bad.push({ name: file.name, why }); else specs.push(fileSpec(file, fields));
  }
  if (!specs.length) return refuse(bad.map((b) => b.why).join(' '));
  // Some can go and some cannot: the list is shown first, and nothing is published by itself.
  if (bad.length) return openNew({ files: [...files] });
  const send = () => { runPublishes(specs); slipIn(specs.map((s) => s.name), at); };
  // Nothing was picked here, so a shared project is confirmed before anything goes up.
  if (!isShared(project)) return send();
  confirmDlg('Publish into a shared project?', sharedSays(project), 'Publish').then((ok) => { if (ok) send(); });
}
// The file is in your hand at once: a slip of paper where it was let go, then on its way in.
function slipIn(names, at) {
  const host = $('dDone');
  if (!host.open) return;
  const slip = document.createElement('div');
  slip.className = 'dk-slip';
  slip.setAttribute('aria-hidden', 'true');
  slip.textContent = names.length > 1 ? names.length + ' files' : names[0];
  const x = at ? at.x : innerWidth / 2, y = at ? at.y : innerHeight * .7;
  slip.style.left = x + 'px';
  slip.style.top = y + 'px';
  host.appendChild(slip);
  if (reduced() || !slip.animate) return void setTimeout(() => slip.remove(), 700);
  const to = middleOf($('tickets'));
  slip.animate([
    { transform: 'translate(-50%, -50%) scale(.7)', opacity: 0 },
    { transform: 'translate(-50%, -50%) rotate(-4deg)', opacity: 1, offset: .15 },
    { transform: 'translate(-50%, -50%) rotate(-4deg)', opacity: 1, offset: .55 },
    { transform: `translate(calc(-50% + ${to.x - x}px), calc(-50% + ${to.y - y + 24}px)) scale(.4)`, opacity: 0 },
  ], { duration: 650, easing: 'cubic-bezier(.2,.85,.25,1)' }).onfinish = () => slip.remove();
}

// Drop anywhere: the page dims and the target answers. Paste is the second way.
let dragDepth = 0;
const dropAllowed = () => document.body.dataset.state === 'app' && qsa('dialog[open]').every((d) => d === $('dDone'));
function endDrag() {
  dragDepth = 0;
  document.body.classList.remove('dk-drag');
  $('dragmask').classList.remove('on');
  $('dDone').classList.remove('over');
}
addEventListener('dragenter', (e) => {
  if (!hasFiles(e) || !dropAllowed()) return;
  dragDepth++;
  $('dragWhere').textContent = currentProject() ? 'Into ' + pathLabel(currentProject()) + (isShared(currentProject()) ? ', a shared project' : ', private') : 'Private until you share it';
  document.body.classList.add('dk-drag');
  $('dragmask').classList.add('on');
  $('dDone').classList.add('over');
});
addEventListener('dragleave', (e) => { if (hasFiles(e) && --dragDepth <= 0) endDrag(); });
addEventListener('dragover', (e) => { if (hasFiles(e)) e.preventDefault(); });
addEventListener('drop', (e) => {
  if (!hasFiles(e)) return;
  e.preventDefault();
  endDrag();
  if (dropAllowed()) publishFiles([...e.dataTransfer.files], { x: e.clientX, y: e.clientY });
});
addEventListener('paste', (e) => {
  if (e.target.closest('input,textarea,[contenteditable]') || !dropAllowed()) return;
  const files = [...(e.clipboardData.files || [])];
  if (files.length) { e.preventDefault(); publishFiles(files); return; }
  const text = e.clipboardData.getData('text');
  if (text && text.trim() && !$('dDone').open) { e.preventDefault(); openNew({ text }); }
});

// ---------------------------------------------------------------------------------------------
// One run of publishes, one dialog, whatever the way in. Files dropped meanwhile join the run.
// ---------------------------------------------------------------------------------------------
const RUN = { jobs: [], revision: 0, busy: false, refreshPending: false, landing: [], first: false };

function slipHtmlFor(name) {
  return `<p class="fname">${esc(name)}</p><p class="slip-state" role="status">Publishing…</p><div class="prog" aria-hidden="true"><i></i></div>`;
}
function addJob(spec) {
  // The same file chosen again after a try with no answer is the same upload: it is looked for first.
  spec.key = uploadKey(spec);
  const before = UNSURE.get(spec.key);
  if (before) Object.assign(spec, { sent: before, unsure: true });
  const el = document.createElement('div');
  el.className = 'slip';
  el.innerHTML = slipHtmlFor(spec.name);
  $('tickets').appendChild(el);
  const job = { spec, el, state: 'wait' };
  RUN.jobs.push(job);
  return job;
}
// A file that was refused beside ones that go up says why in the same list.
function addRefused({ name, why }) {
  const el = document.createElement('div');
  el.className = 'slip err';
  el.innerHTML = `<p class="fname">${esc(name)}</p><p class="slip-why" role="alert">${esc(why)}</p>`;
  $('tickets').appendChild(el);
  RUN.jobs.push({ spec: { name }, el, state: 'err' });
}
function setFoot(html) {
  $('doneFoot').innerHTML = html;
  $('doneFoot').hidden = !html;
}
const hideButton = '<button class="btn" type="button" data-close>Hide</button>';
function runTitle(text) {
  $('dDoneT').textContent = text;
  announce(text);
}
async function runPublishes(specs, fromForm = false, refused = []) {
  const blocked = publishBlock();
  if (blocked) return refuse(blocked);
  const joined = RUN.busy;
  if (!joined) {
    RUN.jobs = [];
    RUN.fileDraft = '';
    RUN.owner = S.user;
    RUN.first = !hasSeen('first') && S.loaded && !S.items.length;
    PUBLISHED_NOW.clear();
    $('tickets').innerHTML = '';
    $('doneNext').innerHTML = '';
    $('dDone').classList.remove('flare');
  }
  for (const spec of specs) addJob(spec);
  for (const file of refused) addRefused(file);
  runTitle(RUN.jobs.length === 1 ? 'Publishing…' : 'Publishing ' + RUN.jobs.length + ' files…');
  setFoot(hideButton);
  openDlg($('dDone'), $('dDoneT'));
  if (joined) return;
  return drainRun(fromForm);
}
async function sendJob(job) {
  const { spec, el } = job;
  job.state = 'up';
  const bar = qs('.prog i', el), state = qs('.slip-state', el);
  if (spec.unsure) state.textContent = 'Looking in your library…';
  // An uploaded page with a heading or <title> is named after it, as a paste is.
  if (spec.nameTitle && spec.kind === 'inline' && TEXT_TYPES.has(spec.type)) {
    try {
      spec.content = await spec.file.text();
      const title = guessTitle(spec.type, spec.content);
      // A substring can keep the whole decoded file alive after the upload.
      if (title) spec.fields.title = title.split('').join('');
    } catch {}
  }
  return publishOnce(spec, (f) => {
    bar.style.width = Math.round(f * 100) + '%';
    state.textContent = f < 1 ? 'Uploading ' + Math.floor(f * 100) + '%' : (spec.kind === 'app' ? 'Reading the build…' : 'Publishing…');
  }, RUN.jobs.length === 1);
}
async function drainRun(fromForm) {
  RUN.busy = true;
  RUN.namesLoaded = false;
  // A refusal covers only the jobs already queued when it arrived.
  let checkThrough = 0, full = false;
  for (let i = 0; i < RUN.jobs.length; i++) {
    const job = RUN.jobs[i];
    if (job.state !== 'wait') continue;
    const { spec } = job;
    let needsSlot = i < checkThrough && spec.file && spec.autoSlug && !spec.sent && !spec.unsure &&
      !spec.choice && !spec.update && !bySlug(spec.slug) && !PUBLISHED_NOW.has(spec.slug);
    // Another tab may have made room during an upload or a name check. Check once per group of new files.
    if (needsSlot && !full && document.body.dataset.state === 'app') {
      const room = (await api('GET', '/api/usage')).data?.limits;
      full = !room || room.files >= room.limitFiles;
      if (!full) checkThrough = 0;
      else {
        // A file created in another tab can be updated even when there is no room for a new one.
        RUN.namesLoaded = await loadData(true);
        if (RUN.namesLoaded) {
          renderAll();
          needsSlot = !bySlug(spec.slug);
        }
      }
    }
    let r;
    // After the session ended nothing more is sent. The files wait for the sign-in.
    if (document.body.dataset.state !== 'app') r = { ok: false, status: 401, data: {} };
    else if (needsSlot && full) r = { ok: false, held: true, data: {} };
    else {
      full = false;
      try {
        r = await sendJob(job);
      } catch (err) {
        noteError('Reading a file failed: ' + err.message);
        r = { ok: false, status: -1, data: { error: 'This file could not be read. Choose it again.' } };
      }
    }
    if (r.status === 409 && r.data?.code === 'no_room_files') checkThrough = RUN.jobs.length;
    // A way to what takes the room is offered only when something does.
    if (r.data?.code === 'no_room_storage') r.parts = await api('GET', '/api/usage').then((u) => u.data?.limits?.parts);
    if (r.ok && r.data.slug) {
      arrived(job, r);
      const bar = qs('.prog i', job.el);
      if (bar) bar.style.width = '100%';
    } else if (fromForm && RUN.jobs.length === 1 && !r.unsure && !r.conflict && !r.changed && r.status !== 401) {
      // The form still holds everything that was typed; it says what went wrong.
      RUN.busy = false;
      RUN.jobs = [];
      if (RUN.refreshPending) finishRun();
      return r;
    } else {
      job.state = 'err';
      showFailure(job, r);
      if (r.status === 401) keepUnsent(job);
      // What is in the library already needs no draft.
      if (r.conflict?.same) dropDraft(job.spec.draft);
    }
  }
  // A retry can put an earlier file back in the queue while another upload is in progress.
  if (RUN.jobs.some((job) => job.state === 'wait')) return drainRun(false);
  RUN.busy = false;
  await finishRun();
}
// The session ended before this one went: what can be kept of it is kept (drafts.js).
function keepUnsent(job) {
  const { spec } = job;
  if (spec.sample) return;
  if (spec.draft) return changeDraft(spec.draft, { sent: false });
  const more = { kind: 'new', vis: spec.fields.visibility, project: spec.fields.project || '', title: spec.fields.title || '' };
  if (spec.file) {
    // The names of one run's files, in one record.
    spec.draft = RUN.fileDraft ||= newDraftId();
    const files = RUN.jobs.filter((j) => j.spec.draft === spec.draft && j.state === 'err').map((j) => j.spec.name);
    return keepDraft(spec.draft, { ...more, title: '', src: 'file', files });
  }
  spec.draft = newDraftId();
  keepDraft(spec.draft, spec.type === 'redirect' ? { ...more, src: 'link', target: spec.content } : { ...more, src: 'paste', type: spec.type, content: spec.content });
}
// A draft goes once everything sent from it has arrived, or was let go.
function settleDraft(id) {
  if (!id) return;
  const left = RUN.jobs.filter((j) => j.spec.draft === id && j.state !== 'done');
  if (!left.length) return dropDraft(id);
  const d = rawDraft(id);
  if (d?.src === 'file') keepDraft(id, { ...d, files: left.map((j) => j.spec.name), sent: false });
}
function arrived(job, r, lastRequest = listRequest) {
  PUBLISHED_NOW.add(r.data.slug);
  job.listAtUpload = lastRequest;
  job.updatedAt = r.data.updatedAt;
  const blank = job.spec.type === 'html' && looksBlank(job.spec.content) ? BLANK_SAYS : '';
  Object.assign(job, { state: 'done', unsure: false, signedOut: false, absent: false, trash: false, found: !!r.found, slug: r.data.slug, url: r.data.url, visibility: r.data.visibility, replaced: r.replaced, warn: r.warn, note: [job.spec.said, r.data.note, blank].filter(Boolean).join(' '), problem: r.data.shows === false ? r.data.problem : '', loads: r.data.loads });
  // Keep the file for the preview, but release its decoded text after a successful upload.
  if (job.spec.file && RUN.jobs.length > 1) delete job.spec.content;
  settleDraft(job.spec.draft);
}

// The compiler's two refusals, and too many at once, in the owner's words.
function publishWhy(r) {
  if (r.data.code === 'react_compiler_limit') return 'This page is too large to build here. Build it as a site and publish it as a zip.';
  if (r.status === 429) return 'The server is busy right now. Wait a moment, then try again.';
  if (r.data.code === 'answer_lost') return UNCONFIRMED + ' Look at the file before you send it again.';
  if (r.status === 0) return NO_CONNECTION;
  return errText(r, 'Could not publish it');
}
// What this one needs and what is free, as the server measured them. `way` says that there is
// something to look at that could make room.
function noRoomSays(r, spec) {
  const said = errText(r, 'Not enough room');
  const need = /needs (.+?) and (.+?) of (.+?) is free/.exec(said);
  if (!need) return { text: sentence(said), way: false };
  const [, needs, free, limit] = need;
  const page = !spec.file;
  const what = page ? 'This page' : 'This file';
  // Bigger than all the room there is: removing something would not help.
  if (parseFloat(needs) > parseFloat(limit)) return { text: `${what} does not fit. The limit is ${limit.replace('.0 ', ' ')}.`, way: false };
  const way = Object.values(r.parts || {}).some((bytes) => bytes > 0);
  const numbers = needs === free ? `${what} needs a little more than the ${free} you have free.` : `${what} needs ${needs}. You have ${free} free.`;
  const twice = said.includes('stored twice') ? ' It is stored twice, as you sent it and as the finished page.' : '';
  return { text: numbers + twice + (page ? ' Make it smaller' : ' Choose a smaller file') + (way ? ', or review what uses your space.' : '.'), way };
}
// What went wrong, in words, and what to do about it.
function problemOf(r, spec) {
  const text = errText(r, 'Publish failed');
  // A live file has the name. Nothing was sent, and the person says what happens.
  if (r.conflict) {
    const { slug, same, links } = r.conflict;
    if (same) return { text: 'This file is already in your library.', actions: [{ label: 'Open file', hash: '#a/' + encodeURIComponent(slug) }, { label: 'Publish a separate copy', choose: 'copy' }] };
    const there = bySlug(slug);
    return { text: 'A live file has this name' + (there ? ': ' + nameOf(there) + '.' : '.'), actions: [{ label: links ? 'Update the live file' : 'Update it, same link', choose: 'update' }, { label: 'Publish as a new file', choose: 'copy' }] };
  }
  if (r.changed) return { text: r.unsent ? 'This file was changed somewhere else. Nothing was sent.' : LIVE_CHANGED, actions: [{ label: 'Compare versions', compare: r.data.slug }] };
  const account = hosted() && S.cfg.accountUrl ? [{ label: 'See plans', href: S.cfg.accountUrl }] : [];
  const retry = { label: 'Try again', retry: true };
  const look = { label: 'Check the library', check: true };
  if (r.cancelled) return { text: 'Not published.', actions: [] };
  // Until the outcome is known nothing here says that it failed, and nothing sends it again unasked.
  if (r.data.code === 'upload_running') return { text: 'It is still uploading. Check again in a moment.', actions: [{ label: 'Check again', check: true }] };
  if (r.unreachable) return { text: UNCONFIRMED + ' There is still no connection.', actions: [look] };
  // Said before "not confirmed": it is why, and part of the file can be there.
  const full = storageText(r);
  if (full) return { text: full, actions: hosted() ? [look, { label: 'Report this', report: true }] : [look] };
  if (r.unsure) return { text: UNCONFIRMED, actions: [look] };
  if (r.absent) return { text: spec.sent?.replacing ? 'It still has the old version.' : 'It is not in your library.', actions: [retry] };
  if (r.trash) return { text: 'It was published, and is in Trash now.', actions: [{ label: 'Open Trash', hash: '#trash' }] };
  if (r.status === 401) return { text: `${spec.name} wasn’t uploaded. Try again.`, actions: [retry, { label: 'Cancel', cancel: true }] };
  if (r.data.code === 'react_compiler_limit' || r.status === 429) return { text: publishWhy(r), actions: r.status === 429 ? [retry] : [] };
  if (r.status === 0) return { text: NO_CONNECTION, actions: [retry] };
  if (r.held || r.data.code === 'no_room_files') {
    const actions = [retry, { label: 'Make room', href: '#room' }, ...account];
    if (r.held) return { text: 'This file wasn’t uploaded because your library was full.', actions };
    const max = /holds (\d+) files/.exec(text);
    return { text: `Your library is full${max ? ': it holds ' + plural(+max[1], 'file') : ''}. Move one to Trash to make room.`, actions };
  }
  if (r.data.code === 'no_room_storage') {
    const room = noRoomSays(r, spec);
    return { text: room.text, actions: [...(room.way ? [{ label: 'Review storage', hash: '#settings/room' }] : []), ...account] };
  }
  if (r.status === 403 && /paused/.test(text)) return { text: hosted() ? 'Uploads are paused.' : sentence(text), actions: hosted() && S.cfg.accountUrl ? [{ label: 'Go to your account', href: S.cfg.accountUrl }] : [] };
  if (r.status >= 500) return { text: `Something went wrong while publishing ${spec.name}. Check the file before you try again.`, actions: [retry, { label: 'Report this', report: true }] };
  return { text: sentence(text), actions: r.status === 429 ? [retry] : [] };
}
function showFailure(job, r) {
  const problem = problemOf(r, job.spec);
  Object.assign(job, { unsure: !!r.unsure, signedOut: r.status === 401, absent: !!r.absent, trash: !!r.trash, waits: r.conflict ? (r.conflict.same ? 'same' : 'name') : '', changed: !!r.changed });
  job.problem = problem.text;
  // A question about a name is not a mistake, so it is not drawn as one.
  job.el.className = r.conflict ? 'slip' : 'slip err';
  job.el.innerHTML = `<p class="fname">${esc(job.spec.name)}</p><p class="slip-why" role="alert">${esc(problem.text)}</p><div class="slip-acts"></div>`;
  const acts = qs('.slip-acts', job.el);
  for (const action of problem.actions) {
    const el = document.createElement(action.href ? 'a' : 'button');
    // Alone on the screen, the way on is the filled button.
    el.className = 'btn sm' + (action === problem.actions[0] && (action.check || action.retry) && RUN.jobs.length === 1 ? ' btn-blue' : '');
    el.textContent = action.label;
    if (action.check) el.dataset.check = '';
    if (action.retry) el.setAttribute('aria-label', action.label + ' for ' + job.spec.name);
    if (action.href) {
      el.href = action.href; el.target = '_blank'; el.rel = 'noopener noreferrer';
      el.setAttribute('aria-label', action.label + ' (opens in a new tab)');
    } else el.type = 'button';
    el.addEventListener('click', () => {
      if (action.hash) { $('dDone').close(); go(action.hash); }
      if (action.report) { $('dDone').close(); reportError(); }
      if (action.retry) retryJob(job);
      if (action.choose) { job.spec.choice = action.choose; retryJob(job); }
      if (action.compare) compareJob(job, action.compare);
      if (action.check) checkUpload(job, el);
      if (action.cancel) dropJob(job);
    });
    acts.appendChild(el);
  }
}
// Looks, and then says what is there.
async function checkUpload(job, button) {
  const done = busy(button, 'Looking…');
  const revision = RUN.revision, sending = RUN.busy;
  const pending = () => document.body.dataset.state === 'app' && RUN.jobs.includes(job) && job.state === 'err' && job.el.contains(button);
  // Another file can finish a retry without changing this row.
  const current = () => pending() && RUN.revision === revision && RUN.busy === sending;
  const r = await lookForUpload(job.spec, pending);
  if (!pending() || r?.status === 401) return done();
  const lastRequest = listRequest;
  // The list on screen agrees with what is about to be said.
  if (current() && !r?.unreachable) await loadData(true, current);
  done();
  if (!pending()) return;
  if (r) keep(job.spec, r);
  else { job.spec.unsure = false; UNSURE.delete(job.spec.key); }
  if (!RUN.busy) RUN.revision++;
  if (r && r.ok) arrived(job, r, lastRequest);
  else showFailure(job, r || { ok: false, status: 0, absent: true, data: {} });
  await finishRun();
  if (!r || !r.ok) qs('.slip-acts .btn', job.el)?.focus({ preventScroll: true });
}
// Their version beside the live one, with what was chosen still in hand until it is sent or let go.
async function compareJob(job, slug) {
  await loadData(true);
  const a = bySlug(slug);
  if (!a) return toast('The file is no longer at this address.', { error: true });
  $('dDone').close();
  if (a.type === 'redirect') return go('#a/' + encodeURIComponent(slug));
  const draft = job.spec.file || new File([job.spec.content], slug + '.' + job.spec.type);
  if (await newVersion(a, draft, '', null, true)) {
    UNSURE.delete(job.spec.key);
    job.el.remove();
    RUN.jobs.splice(RUN.jobs.indexOf(job), 1);
    settleDraft(job.spec.draft);
  } else if (document.body.dataset.state === 'app') openDlg($('dDone'), $('dDoneT'));
}
function dropJob(job) {
  if (!RUN.busy) RUN.revision++;
  job.el.remove();
  RUN.jobs.splice(RUN.jobs.indexOf(job), 1);
  settleDraft(job.spec.draft);
  if (!RUN.jobs.length) return $('dDone').close();
  finishRun();
}
// After a sign-in. The chosen files stayed in memory, for the same account only.
function resumeRun() {
  if (RUN.owner && RUN.owner !== S.user) return forgetUploads();
  if (!RUN.jobs.some((j) => (j.state === 'err' && (j.signedOut || j.unsure)) || (j.state === 'done' && !j.filled))) return;
  openDlg($('dDone'), $('dDoneT'));
  finishRun();
}
function forgetUploads() {
  Object.assign(RUN, { jobs: [], landing: [], owner: '', refreshPending: false });
  $('tickets').innerHTML = '';
  UNSURE.clear();
  UNSURE_VERSIONS.clear();
  NEW.draft = false;
}
function retryJob(job) {
  if (job.state !== 'err') return;
  // A try with no answer is looked for first, which works also where nothing new may be sent.
  // Another tab may have made room, and an update needs no new file.
  const blocked = publishBlock({ checkFiles: false });
  if (blocked && !job.spec.unsure) return toast(blocked, { error: true });
  job.state = 'wait';
  job.el.className = 'slip';
  job.el.innerHTML = slipHtmlFor(job.spec.name);
  runTitle('Publishing…');
  setFoot(hideButton);
  $('dDoneT').focus();
  if (!RUN.busy) {
    RUN.revision++;
    drainRun(false);
  }
}

async function finishRun() {
  // A retry, library check or cancellation can change the same batch during a refresh.
  const batch = RUN.jobs, revision = RUN.revision;
  const current = () => RUN.jobs === batch && RUN.revision === revision;
  const done = batch.filter((j) => j.state === 'done');
  const failed = batch.filter((j) => j.state === 'err');
  const open = () => $('dDone').open;
  // Signed out meanwhile: the list waits, and resumeRun() shows it after the sign-in.
  const locked = () => document.body.dataset.state !== 'app';
  if (locked() || RUN.busy) return;
  const unsure = failed.filter((j) => j.unsure);
  // A file with no answer may be there, so the list is read for that too.
  // A failed batch can finish a pending read unless another refresh already did.
  if (done.length || unsure.length) RUN.refreshPending = { after: listRequest };
  else if (RUN.refreshPending && appliedRequest > RUN.refreshPending.after) RUN.refreshPending = false;
  const pending = RUN.refreshPending;
  if (pending) {
    const owner = RUN.owner;
    const read = await loadData(!done.length && !!unsure.length, () => !locked() && RUN.owner === owner);
    if (locked()) return;
    const waiting = RUN.refreshPending;
    if (read && pending === waiting) RUN.refreshPending = false;
    if (!current()) {
      if (read && waiting) renderAll();
      return;
    }
    for (const job of done) S.rank.set(job.slug, -(++S.rankSeq));
    if (done.some((j) => j.replaced) && START.info) START.info.steps.versioned = true;
    renderAll();
  }
  if (!batch.length) return; // The form shows its own error.
  // Links that were sent for an earlier version do not move, so a new version says what they show.
  for (const job of done) {
    if (!job.filled && job.replaced && !job.problem) {
      const stays = await staysBehind(bySlug(job.slug));
      if (!current()) return;
      job.stays = stays;
    }
  }
  if (locked() || !current() || RUN.busy || batch.some((j) => j.state === 'wait' || j.state === 'up')) return;
  // A page that cannot be shown gets no "live" and no flame.
  const broken = done.filter((j) => j.problem);
  const first = RUN.first && done.length === 1 && !done[0].replaced && !broken.length;
  for (const job of done) {
    // A waiting row can belong to a previous file at this address, even with the same access.
    const live = bySlug(job.slug) || FRESH.waiting.get(job.slug);
    const known = ts(job.result?.updatedAt) || ts(job.updatedAt), listed = ts(live?.updatedAt);
    const confirmed = known && listed ? listed >= known : FRESH.rowsRequest > job.listAtUpload;
    // A replacement keeps the original title and end date unless the owner changed them.
    const previous = job.replaced && live?.createdAt && live.createdAt === job.spec.sent?.replacing?.createdAt ? live : null;
    // A ZIP can be live even when the separate request to save its settings failed.
    const fields = job.spec.kind === 'zip' && job.warn ? null : job.spec.fields;
    const a = live && confirmed ? live : job.result || {
      slug: job.slug, type: job.spec.type, visibility: job.visibility || fields?.visibility,
      title: (job.spec.explicit?.title && fields?.title) || previous?.title || fields?.title,
      ...(previous && { expiresAt: fields?.expiresAt || previous.expiresAt }),
    };
    // Canceling another upload can leave one file to announce, even if its row was already drawn.
    job.result = a;
    if (job.filled) continue;
    job.filled = true;
    const alone = RUN.jobs.length === 1;
    if (job.problem) fillBroken(job.el, a, job.url, job.problem, alone);
    else if (alone) fillTicket(job.el, a, job.url, job.replaced, { source: job.spec.content ?? job.spec.file, moment: first ? 'first' : 'done', password: job.warn ? '' : job.spec.fields.password, stays: job.stays });
    else fillRow(job.el, a, job.url, job.replaced, job.stays);
    const loads = !job.problem && loadsLine(job.loads);
    if (loads) job.el.insertAdjacentHTML('beforeend', `<p class="result-loads">${esc(loads)}</p>`);
    // Before the link is copied: what the server did to a picture.
    if (job.note) {
      const words = job.replaced && a.alt ? ` <a href="#a/${encodeURIComponent(a.slug)}" data-close data-alt>${ALT_WORDS}</a>` : '';
      // Above every button that copies a link: under the file's name, or above a row's buttons.
      const said = `<p class="result-loads">${esc(job.note)}${words}</p>`, name = qs('.result-name', job.el);
      if (name) name.insertAdjacentHTML('afterend', said);
      else (qs('.slip-acts', job.el) || job.el.lastElementChild).insertAdjacentHTML('beforebegin', said);
      qs('[data-alt]', job.el)?.addEventListener('click', () => { S.showAlt = a.slug; });
    }
    if (job.warn) job.el.insertAdjacentHTML('beforeend', `<p class="err" role="alert">${esc(job.warn)}</p>`);
    // Several pictures are told where the words go, in one line under them all (saySeveral).
    if (!job.problem && a.type === 'image' && !a.alt) alone ? offerWords(job.el, a) : (job.el.undescribed = true);
  }
  saySeveral();
  const every = (key) => failed.every((j) => j[key]);
  const waiting = failed.filter((j) => j.signedOut && !j.unsure).length;
  const chooses = failed.filter((j) => j.waits).length;
  const refusedCount = failed.length - unsure.length - waiting - chooses;
  const others = (chooses ? ', ' + chooses + ' waiting for you' : '') + (refusedCount ? ', ' + refusedCount + ' didn’t' : '') + (waiting ? ', ' + waiting + ' not uploaded' : '') + (unsure.length ? ', ' + unsure.length + ' not confirmed' : '');
  const title = !done.length ? (unsure.length ? 'Not confirmed yet' : every('signedOut') ? 'Not uploaded' : every('absent') ? (failed.every((j) => j.spec.sent?.replacing) ? 'Not updated' : 'Not in your library') : every('trash') ? 'In Trash'
    : chooses === failed.length ? (failed.every((j) => j.waits === 'same') ? 'Nothing new to publish' : 'Choose what to do') : every('changed') ? 'Not confirmed' : 'Nothing was published')
    : broken.length && done.length === 1 && !failed.length ? 'Published, but it cannot be shown yet'
      : broken.length ? done.length + ' published, ' + broken.length + ' cannot be shown yet' + others
        : failed.length ? done.length + ' published' + others
          : done.length > 1 ? done.length + ' files are live'
            : done[0].found ? (done[0].replaced ? 'Your version is live.' : 'It is in your library')
              : done[0].replaced ? (done[0].stays ? 'Updated the live file.' : 'Updated. Same link.')
                : first ? 'Your first ' + nounOf(done[0].spec.type) + ' is live' : 'Your ' + nounOf(done[0].spec.type) + ' is live';
  runTitle(title);
  if (done.length === 1 && !done[0].replaced && !broken.length && !failed.length) $('dDoneT').insertAdjacentHTML('afterbegin', flameSvg);
  setFoot(done.length - broken.length > 1 ? `<button class="btn btn-blue" type="button" data-copyall>${ic('copy')}${copyAllWords()}</button>` : '');
  if (done.length) {
    RUN.landing.push(...done.map((j) => j.slug));
    if (done.length > broken.length) markSeen('first');
    // The browser still holds each picture it sent, so its small copy costs no download.
    for (const job of done) if (job.spec.type === 'image' && job.spec.file) { const a = bySlug(job.slug); if (a) keepSmall(a, job.spec.file); }
    const drawn = done.filter((d) => !d.problem && AUTO_PREVIEW_TYPES.has(d.spec.type)).map((d) => d.slug);
    if (S.previewsAuto && drawn.length) pollPreviews(drawn, 0);
  }
  if (open()) {
    if (first && !reduced()) $('dDone').classList.add('flare');
    // After the dialog has placed its own first focus, which a quick publish can still be waiting for.
    const copy = qs('[data-tfix], [data-act=send-review], [data-tcopy], [data-check]', $('tickets'));
    if (copy) setTimeout(() => { if ($('dDone').contains(document.activeElement)) copy.focus({ preventScroll: true }); }, 60);
    return;
  }
  // The dialog was put away while this ran: the result is not lost.
  land();
  if (failed.length) {
    const said = unsure.length ? (failed.length === 1 ? 'We could not confirm the upload of ' + failed[0].spec.name + '.' : 'We could not confirm every upload.')
      : chooses === failed.length ? (chooses === 1 ? failed[0].spec.name + ' is waiting for your choice.' : chooses + ' files are waiting for your choice.')
      : failed.length === 1 ? failed[0].spec.name + ' was not published.' : failed.length + ' files were not published.';
    return readyToast(said, 'Show', () => openDlg($('dDone'), $('dDoneT')), true);
  }
  if (done.length > 1) return readyToast(done.length + ' files are ready.', 'Show', () => openDlg($('dDone'), $('dDoneT')));
  if (broken.length) return readyToast(broken.length === 1 ? '“' + broken[0].spec.name + '” was published, but it cannot be shown yet.' : broken.length + ' pages cannot be shown yet.', 'Show', () => openDlg($('dDone'), $('dDoneT')));
  if (done.length) {
    const a = done[0].result, url = shareUrlFor(a, done[0].url);
    readyToast('“' + labelOf(a) + '” is ready.' + (done[0].note ? ' ' + done[0].note : ''), liveWords(a, url), (button) => { const ready = lasting(a, url); ready.then(noteCopied); copyInto(button, ready, liveWords(a, url)).then((ok) => { if (ok) ready.then((got) => offerFirst(a, got)); }); });
  }
}
const nounOf = (type) => (['html', 'md', 'jsx', 'tsx'].includes(type) ? 'page' : type === 'zip' ? 'site' : type === 'redirect' ? 'short link' : type === 'image' ? 'picture' : 'file');

// The new cards land when the dialog is out of the way, not behind it.
function land() {
  const slugs = RUN.landing.splice(0);
  if (!slugs.length || !isDesk(S.route)) return;
  for (const slug of slugs) S.landed.add(slug);
  renderAll();
  setTimeout(() => qsa('.card.landed').forEach((c) => c.classList.remove('landed')), 1700);
  // The button that started this may be gone with the empty library: go to what it made.
  const at = document.activeElement;
  if (at === document.body || !at.getClientRects().length) {
    reach(slugs[0]);
    (qs(`#items [data-s="${slugs[0]}"] :is(.ttl, .t a)`) || $('main')).focus({ preventScroll: true });
  }
}
$('dDone').addEventListener('closed', () => {
  $('dDone').classList.remove('flare', 'over');
  // Closed by the sign-in screen, not by the person.
  if (document.body.dataset.state !== 'app') return;
  if (RUN.busy) return toast('Still publishing. You’ll see it here when it’s ready.');
  land();
});

function readyToast(text, label, act, failed) {
  const row = document.createElement('div');
  row.className = 'toast on ready' + (failed ? ' err' : '');
  row.setAttribute('role', 'status');
  row.innerHTML = `<span class="dot"></span><span class="msg"></span><button class="btn sm" type="button" data-a></button><button class="btn btn-ghost sm ib" type="button" data-x aria-label="Dismiss">${ic('x')}</button>`;
  qs('.msg', row).textContent = text;
  const action = qs('[data-a]', row);
  action.textContent = label;
  row._done = () => row.remove();
  action.addEventListener('click', () => { if (label === 'Show') row.remove(); act(action); });
  qs('[data-x]', row).addEventListener('click', () => row.remove());
  placeToasts();
  $('toasts').insertBefore(row, $('toast'));
  return row;
}

// ---------------------------------------------------------------------------------------------
// The result: the page itself, small, its link, and who can open it.
// ---------------------------------------------------------------------------------------------
function shareUrlFor(a, minted) {
  return a.visibility === 'private' && minted ? minted : canonicalLink(a);
}
// `many` when it is said of more than one link.
function whoLine(a, url, many = canAsk(a)) {
  const file = a.expiresAt ? Date.parse(a.expiresAt) : NaN;
  const fileEnds = Number.isFinite(file) ? ' The file ends on ' + linkDay(file) + '.' : '';
  const link = many ? 'one of these links' : 'this link';
  // With two links there is no one end to say here: each link says its own, beside its button.
  if (canAsk(a)) {
    if (a.visibility === 'password') return 'People with the live link also need the password. Send it separately.';
    return 'Anyone with ' + link + ' can open it' + (a.visibility === 'private' ? ', also if it is forwarded.' : '.');
  }
  if (a.visibility === 'private') {
    const ends = [keyExpiry(url), file].filter(Number.isFinite);
    return 'Anyone with ' + link + ' can open it, also if it is forwarded.' + (ends.length ? ' Links you copy today end on ' + linkDay(Math.min(...ends)) + '.' : '');
  }
  if (a.visibility === 'password') return 'People with the link also need the password. Send it separately.' + fileEnds;
  return 'Anyone with the link can open it.' + fileEnds;
}
// A publish answers with a link of the usual length. A private file that ends later gets one that
// lasts as long as the file does.
function lasting(a, url) {
  const short = a.visibility === 'private' && linkDaysFor(a) && !(keyExpiry(url) >= Date.parse(a.expiresAt));
  return short ? mintLink(a).catch(() => url) : Promise.resolve(url);
}
const copyAllWords = () => (localServer() ? 'Copy all for testing' : 'Copy all links');
// "Copy link" turns into "Copied" where it stands, without changing size. `url` may still be on its way.
function copyInto(button, url, label, message) {
  return copyText(url).then((ok) => {
    if (!ok) { Promise.resolve(url).then((u) => copyByHand(u)); return false; }
    // Also when no click led here; copyText() has already marked a pressed one.
    markCopied(button);
    const words = typeof message === 'function' ? message() : message;
    if (words) announce(words);
    return true;
  });
}
// In a dialog a hint belongs with what it is about, above the dialog's own buttons and not under them.
function intoDialog(dialog, row) {
  const box = qs('.dlg', dialog), foot = qs(':scope > .dlg-f, :scope > form > .dlg-f', box);
  if (foot) foot.before(row);
  else box.append(row);
  dialog.addEventListener('close', () => row.remove(), { once: true });
}
// At the first share, once: how a client will see who sent it. Gone for good once it was closed.
function offerSender() {
  const brand = (S.cfg && S.cfg.branding) || {};
  if (brand.productName || brand.logoUrl || hasSeen('sender') || qs('#senderLine')) return;
  const dialog = qsa('dialog[open]').pop();
  const row = document.createElement('div');
  row.id = 'senderLine';
  row.className = dialog ? 'sender-line' : 'toast on ready sender-line';
  row.setAttribute('role', 'status');
  row.innerHTML = `<span class="msg">Your client sees the Dropkiln logo, not your name. <a href="#settings/brand">Add your name and logo</a></span><button class="btn btn-ghost sm ib" type="button" aria-label="Close">${ic('x')}</button>`;
  const close = () => { row.remove(); markSeen('sender'); };
  row._done = () => row.remove();
  qs('button', row).addEventListener('click', close);
  qs('a', row).addEventListener('click', () => { close(); for (const d of qsa('dialog[open]')) d.close(); });
  if (dialog) intoDialog(dialog, row);
  else {
    placeToasts();
    $('toasts').insertBefore(row, $('toast'));
  }
}
// After the first link a library hands out, once: that link with the words around it. The line about
// the sender waits for the next one.
function offerFirst(a, url) {
  if (hasSeen('message') || onlyHere(url)) return offerSender();
  markSeen('message');
  const dialog = qsa('dialog[open]').pop();
  const row = document.createElement('div');
  row.className = (dialog ? '' : 'toast on ready ') + 'sender-line first-message';
  row.setAttribute('role', 'status');
  // A review link opens without the password, so only the file's own address says there is one.
  const asks = a.visibility === 'password' && url === canonicalLink(a) ? ' It asks for a password, which I send separately.' : '';
  // The link ends its own line: a full stop right after it could be taken as part of it.
  const message = 'Here is ' + titleOf(a) + ': ' + url + '\nIt opens in your browser, no account needed.' + asks;
  row.innerHTML = `<span class="msg">Sending it to somebody?</span><button class="btn sm" type="button" data-say>${ic('note')}Copy with a message</button><button class="btn btn-ghost sm ib" type="button" data-x aria-label="Close">${ic('x')}</button>`;
  qs('[data-say]', row).addEventListener('click', () => copyText(message).then((ok) => { if (!ok) copyByHand(message, 'Message'); else announce('Message copied.'); }));
  row._done = () => row.remove();
  qs('[data-x]', row).addEventListener('click', () => row.remove());
  if (dialog) intoDialog(dialog, row);
  else {
    placeToasts();
    $('toasts').insertBefore(row, $('toast'));
  }
}
// The page itself, small, drawn the way the file page draws it (file.js). `source` is what was just
// published, when it is still at hand.
function paintPage(box, a, source) {
  // The folded corner would cut into a picture, so a picture has the plain box.
  box.classList.toggle('whole', a.type === 'image');
  // A picture just sent is at hand, so it is not fetched again.
  if (a.type === 'image' && !a.preview && source instanceof Blob) return void readDataUrl(source).then((url) => paintPage(box, a, url));
  if (a.type === 'image' && !a.preview && typeof source === 'string' && source.startsWith('data:')) {
    box.innerHTML = shotWrap(a, `<img class="shot${wholeClass(a)}" alt="" src="${esc(source)}">`);
    return;
  }
  if (a.preview || a.type === 'image') {
    box.innerHTML = shotWrap(a, pvImg(a, 'shot'));
    return wirePreviews(box);
  }
  if (!LIVE_TYPES.has(a.type)) return;
  const doc = a.type === 'html' && typeof source === 'string' && source.length <= LIVE_BYTES
    ? Promise.resolve(source).then(quietPage) : pageDocument(a.slug, a.type);
  doc.then((html) => {
    if (!box.isConnected || html === null) return;
    const frame = safeFrame(html);
    frame.setAttribute('aria-hidden', 'true');
    box.style.setProperty('--fit', box.clientWidth / 1000);
    frame.addEventListener('load', () => frame.classList.add('in'));
    box.appendChild(frame);
  }).catch(() => {});
}
// One published file, filling the dialog. The file page uses it too, for a copy.
function fillTicket(el, a, mintedUrl, replaced, opts) {
  opts = opts || {};
  let url = shareUrlFor(a, mintedUrl);
  const ready = lasting(a, url).then((u) => (url = u));
  const here = onlyHere(url), ask = canAsk(a);
  const moment = reduced() ? '' : opts.moment || '';
  el.className = 'result' + (moment ? ' moment-' + moment : '');
  const copyButton = `<button class="btn btn-blue" type="button" data-tcopy>${ic('copy')}${liveWords(a, url)}</button>`;
  const shareButton = navigator.share && TOUCH ? `<button class="btn" type="button" data-tshare>${ic('share')}${shareWords(a)}</button>` : '';
  const bothButton = opts.password && a.visibility === 'password' ? `<button class="btn result-both" type="button" data-tboth>${ic('key')}Copy link and password</button>` : '';
  // The dialog's title already says that the link is the same. Links left behind say what to send instead.
  el.innerHTML = `<div class="stage"><div class="page"><div class="pv" aria-hidden="true">${miniature(a)}</div></div>${moment === 'first' ? `<div class="stage-kiln">${kilnSvg('fed')}</div>` : ''}</div>
    <div class="result-name"><p class="result-title" dir="auto">${esc(titleOf(a))}</p><p class="result-file">${esc(fileName(a))}</p></div>
    ${opts.stays ? '' : `${ask ? `<div class="result-links">${linkPairs(a, { url, live: copyButton + shareButton, review: `<button class="btn" type="button" data-tanswer>${ic('note')}${REVIEW_WORDS}</button>` })}</div>` : ''}<div class="result-acts">${ask ? bothButton : copyButton + shareButton + bothButton}</div>`}
    <p class="result-who">${esc(whoLine(a, url))}</p>
    <p class="result-change"><a data-topen href="${esc(needsKey(a) ? url : canonicalLink(a))}" target="_blank" rel="noopener noreferrer">Open</a><span aria-hidden="true">&nbsp;·&nbsp;</span><a href="#a/${encodeURIComponent(a.slug)}" data-close>Change who can open it</a></p>
    ${here ? reachNote(here) : ''}`;
  const copy = qs('[data-tcopy]', el);
  if (copy) copy.addEventListener('click', () => { ready.then(noteCopied); copyInto(copy, ready, liveWords(a, url), () => copyMessage(a, url)).then((ok) => { if (ok) offerFirst(a, url); }); });
  if (ask && !opts.stays) followReview(el, a);
  if (opts.stays) qs('.result-name', el).after(leftLinks(a, opts.stays));
  ready.then(() => {
    if (!el.isConnected) return;
    qs('.result-who', el).textContent = whoLine(a, url);
    const live = qs('[data-live-says]', el);
    if (live && !opts.stays) live.textContent = liveSays(a, url);
  });
  const answer = qs('[data-tanswer]', el);
  if (answer) answer.addEventListener('click', () => askForAnswer(bySlug(a.slug) || a, answer));
  openWithKey(qs('[data-topen]', el), a);
  const both = qs('[data-tboth]', el);
  if (both) both.addEventListener('click', () => copyInto(both, linkAndPassword(url, opts.password), 'Copy link and password', 'Link and password copied, on two lines.'));
  const share = qs('[data-tshare]', el);
  if (share) share.addEventListener('click', () => navigator.share({ title: titleOf(a), url }).then(() => { noteCopied(url); offerSender(); }, () => {}));
  if (replaced && !opts.stays) qs('.result-acts', el).insertAdjacentHTML('beforeend', `<button class="btn" type="button" data-tmessage>${ic('note')}Copy a message</button>`);
  qs('[data-tmessage]', el)?.addEventListener('click', () => copyMessageFor(bySlug(a.slug) || a));
  paintPage(qs('.page', el), a, opts.source);
}
function fillRow(el, a, mintedUrl, replaced, stays) {
  let url = shareUrlFor(a, mintedUrl);
  const ready = lasting(a, url).then((u) => {
    if (url !== u && el.isConnected) {
      el.dataset.url = u;
      saySeveralSoon();
    }
    url = u;
    return u;
  });
  el.className = 'slip done';
  // A file whose earlier links stay behind says its two links in its own block.
  el.says = () => {
    const two = canAsk(a) && !stays, at = two && liveEnd(a, url);
    return { who: whoLine(a, url, true), two, live: at ? linkDay(at) : '', review: two ? linkDay(REVIEW_ENDS.get(a.slug) || reviewEnds(a)) : '' };
  };
  el.innerHTML = `<p class="result-title" dir="auto">${esc(titleOf(a))}</p><p class="fname">${esc(fileName(a))}${replaced ? ' ·\u00a0new version, same link' : ''}</p>
    <p class="result-who" hidden></p>
    <div class="slip-acts">${stays ? '' : `<button class="btn sm" type="button" data-tcopy>${liveWords(a, url)}</button>${canAsk(a) ? `<button class="btn sm btn-ghost" type="button" data-tanswer>${REVIEW_WORDS}</button>` : ''}`}<a class="btn sm btn-ghost" data-topen href="${esc(needsKey(a) ? url : canonicalLink(a))}" target="_blank" rel="noopener noreferrer">Open</a></div>`;
  el.dataset.url = url;
  if (stays) qs('.slip-acts', el).before(leftLinks(a, stays));
  const copy = qs('[data-tcopy]', el);
  if (copy) copy.addEventListener('click', async () => {
    ready.then(noteCopied);
    const ok = await copyInto(copy, ready, liveWords(a, url), () => copyMessage(a, url));
    if (ok && copy.isConnected) offerFirst(a, url);
  });
  const answer = qs('[data-tanswer]', el);
  if (answer) answer.addEventListener('click', () => askForAnswer(bySlug(a.slug) || a, answer));
  openWithKey(qs('[data-topen]', el), a);
  // A file that was here before may already have a review link for this version, with its own end.
  if (replaced && canAsk(a) && !stays) lookReviewEnds(a, saySeveralSoon);
}
// Refresh the summary once when several links change together.
let sayingSoon = false;
function saySeveralSoon() {
  if (sayingSoon) return;
  sayingSoon = true;
  queueMicrotask(() => { sayingSoon = false; saySeveral(); });
}
function saySeveral() {
  qs('#tickets > .result-shared')?.remove();
  const rows = qsa('#tickets > .slip.done').filter((el) => el.says);
  if (!rows.length) return;
  const facts = rows.map((el) => el.says()), { all, each } = severalSays(facts);
  rows.forEach((el, i) => {
    const line = qs('.result-who', el);
    line.textContent = each[i];
    line.hidden = !each[i];
  });
  const box = document.createElement('div');
  box.className = 'result-shared';
  if (rows.some((el) => el.undescribed)) all.push('To say what a picture shows, for a client who cannot see it, open it and look under Details.');
  box.innerHTML = all.map((words) => `<p>${esc(words)}</p>`).join('') + (facts.some((f) => f.two) ? hearsLine() : '');
  if (box.innerHTML) $('tickets').append(box);
}
// A picture nobody has described is only a name to somebody who cannot see it. Its owner is offered the
// words here, once: they are not asked for, and the field goes with the sheet.
function offerWords(el, a) {
  const form = document.createElement('form');
  form.className = 'result-words';
  form.noValidate = true;
  form.innerHTML = `<label for="wordsNow">What does the picture show?</label><p class="hint" id="wordsNowSays">Read out to a client who cannot see it.</p>
    <div class="with-btn"><input type="text" id="wordsNow" maxlength="300" autocomplete="off" aria-describedby="wordsNowSays"><button class="btn" type="submit">Save</button></div><p class="err" role="alert"></p>`;
  // Last, so nothing above it moves and the links stay the first thing to press.
  el.append(form);
  const input = qs('input', form);
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const alt = input.value.trim();
    if (!alt) return input.focus();
    const done = busy(qs('button', form), 'Saving…');
    const r = await api('PATCH', fileApi(a), { alt });
    done();
    if (!r.ok) { qs('.err', form).textContent = errText(r, 'Could not save. Try again.'); return; }
    const live = bySlug(a.slug);
    if (live) live.alt = alt;
    const held = form.contains(document.activeElement);
    form.innerHTML = '<p class="hint">Saved. A client who cannot see the picture hears it.</p>';
    announce('Description saved.');
    if (held) qs('[data-tcopy]', el)?.focus({ preventScroll: true });
  });
  $('dDone').addEventListener('closed', () => form.remove(), { once: true });
}
// A published page that cannot be shown: what is wrong, and the way to put it right.
function fillBroken(el, a, mintedUrl, problem, alone) {
  const url = shareUrlFor(a, mintedUrl);
  el.className = alone ? 'result broken' : 'slip err';
  el.innerHTML = `<div class="result-name"><p class="result-title">${esc(titleOf(a))}</p><p class="result-file">${esc(fileName(a))}</p></div>
    <p class="result-problem" role="alert">${esc(problem)}</p>
    <div class="${alone ? 'result-acts' : 'slip-acts'}">
      <button class="btn ${alone ? 'btn-blue' : 'sm'}" type="button" data-tfix>${ic('upload')}Send a fixed version</button>
      <a class="btn ${alone ? '' : 'sm btn-ghost'}" data-topen href="${esc(needsKey(a) ? url : canonicalLink(a))}" target="_blank" rel="noopener noreferrer">${ic('open')}Open</a>
    </div>
    ${alone ? '<p class="result-who">The link stays the same when you send it.</p>' : ''}`;
  openWithKey(qs('[data-topen]', el), a);
  qs('[data-tfix]', el).addEventListener('click', () => {
    $('dDone').close();
    go('#a/' + encodeURIComponent(a.slug));
    setTimeout(() => { const file = bySlug(a.slug); if (file) newVersion(file); }, 60);
  });
}
// Libraries a page fetches from elsewhere, as the server names them. It works for most readers.
function loadsLine(loads) {
  if (!loads || !loads.length) return '';
  const names = [...new Set(loads.map((l) => l.name).filter((n) => !/^[a-z]+:/i.test(n)))];
  const hosts = [...new Set(loads.map((l) => l.host))];
  const list = (items) => (items.length > 1 ? items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1] : items[0]);
  const what = !names.length ? 'code' : names.length > 3 ? plural(names.length, 'library', 'libraries') : list(names);
  return 'This page loads ' + what + ' from ' + list(hosts) + '. A reader whose network blocks it sees “Try again”.';
}
$('doneFoot').addEventListener('click', (e) => {
  const all = e.target.closest('[data-copyall]');
  if (!all) return;
  const urls = qsa('#tickets [data-url]').map((el) => el.dataset.url);
  urls.forEach(noteCopied);
  copyInto(all, urls.join('\n'), copyAllWords(), localServer() ? 'Copied for testing.' : 'Links copied.').then((ok) => { if (ok) offerSender(); });
});

// ---------------------------------------------------------------------------------------------
// Undo: the card comes back to its place with one outline.
// ---------------------------------------------------------------------------------------------
const undoToastBase = undoToast;
undoToast = function undoWithOutline(msg, action, opts) {
  return undoToastBase(msg, () => {
    // Every match counts, drawn or not: a card drawn later by scrolling did not come back.
    const before = new Set(S.shown || []);
    const watch = new MutationObserver(() => {
      for (const el of qsa('#items [data-s]')) {
        if (before.has(el.dataset.s)) continue;
        before.add(el.dataset.s);
        el.classList.add('restored');
        setTimeout(() => el.classList.remove('restored'), 1600);
      }
    });
    watch.observe($('items'), { childList: true, subtree: true });
    setTimeout(() => watch.disconnect(), 4000);
    action();
  }, opts);
};

// ---------------------------------------------------------------------------------------------
// Above the first files: welcome back, and the next three things.
// ---------------------------------------------------------------------------------------------
// What the server counted of the first month, only what is more than zero.
function monthSays({ files, pages, answers, yes }) {
  const parts = [plural(files, pages ? 'page' : 'file')];
  if (answers) parts.push(plural(answers, 'answer'));
  if (yes) parts.push(answers === 1 ? 'a yes' : yes + ' of them yes');
  return 'Your first month: ' + parts.join(', ') + '.';
}
// Answers first, then what ends, then what arrived. Answers and endings are said on any visit; put
// away, the strip comes back when another answer arrives. The line about the first month is said on
// one visit, under them.
function welcomeBack() {
  const since = ts(START.info && START.info.previousVisitAt);
  const returned = !!since && new Date(since).toDateString() !== new Date().toDateString();
  const answers = unreadTotal();
  if (answers <= START.welcomeGone) return '';
  // What arrived while the owner was away, not what they publish during this visit.
  const arrived = ts(START.info && START.info.lastVisitAt);
  const fresh = returned ? S.items.filter((a) => ts(a.createdAt) > since && ts(a.createdAt) <= arrived).length : 0;
  const links = S.limits.mode === 'closed' ? [] : S.items.filter(linkEnding).sort((a, b) => ts(a.linkEndsAt) - ts(b.linkEndsAt));
  const files = S.items.filter((a) => fileEndsThisWeek(a) && !linkEnding(a)).length;
  const month = START.info && START.info.month;
  if (!answers && !links.length && !files && !fresh && !month) return '';
  const days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(since).setHours(0, 0, 0, 0)) / DAY);
  const when = days <= 1 ? 'yesterday' : days < 7 ? new Intl.DateTimeFormat('en', { weekday: 'long' }).format(since) : longDate.format(since);
  const soon = (words) => `<a href="#expiring" data-soon>${words}</a>`;
  // One answer is waiting: go to it, not to a list with one card.
  const one = answers === 1 && S.items.find(unreadOf);
  const parts = [
    answers ? `<a class="answered" ${one ? `href="#a/${encodeURIComponent(one.slug)}" data-notes="${esc(one.slug)}"` : 'href="#answers"'}>${plural(answers, 'answer')} from ${answers === 1 ? 'a client' : 'clients'}</a>` : '',
    links.length === 1 ? `<span>${soon('1 link you sent ends ' + esc(dayWords(ts(links[0].linkEndsAt))))}: <span dir="auto">${esc(labelOf(links[0]))}</span> <button class="btn sm" type="button" data-renew="${esc(links[0].slug)}" aria-label="Copy a new link of ${esc(nameOf(links[0]))}">Copy a new one</button></span>`
      : links.length ? soon(links.length + ' links you sent end this week') : '',
    files ? soon(plural(files, 'file') + (files === 1 ? ' ends' : ' end') + ' this week') : '',
    fresh ? `<span>${fresh} new since ${esc(when)}</span>` : '',
  ].filter(Boolean);
  const back = returned || month;
  const first = month ? `<span class="first-month">${flameSvg}<span>${monthSays(month)}</span></span>` : '';
  return `<div class="welcome"><h2${back ? '' : ' class="sr"'}>${back ? 'Welcome back' : 'For you'}</h2><p>${parts.join(' <span aria-hidden="true">·</span> ')}${first}</p><button class="btn btn-ghost sm ib" type="button" data-welcome-x aria-label="Dismiss">${ic('x')}</button></div>`;
}
// The newest file that opens. The first two steps are about it, and name it.
const stepFile = () => S.items.filter((a) => !a.disabled && !expired(a) && a.shows !== false && a.type !== 'redirect').sort((x, y) => ts(y.createdAt) - ts(x.createdAt))[0] || S.items[0];
function nextSteps() {
  const info = START.info;
  // Nobody can open a link while the account is closed, so there is nothing to try.
  if (!info || S.limits.mode === 'closed') return '';
  const brand = (S.cfg && S.cfg.branding) || {};
  const done = [info.seen.includes('tried'), info.steps.versioned, info.steps.keyUsed, Boolean(brand.productName || brand.logoUrl)];
  if (!START.forced && (info.hidden || S.items.length >= 5 || done.every(Boolean))) return '';
  // By its title, and by more only when another file has the same one.
  const a = stepFile(), name = '“\u2068' + labelOf(a) + '\u2069”', app = APP_TYPES.has(a.type);
  const url = canonicalLink(a);
  // Copying is not looking: the step is ticked only by the person who looked.
  const tried = START.copied === a.slug
    ? ['Copied. Open ' + name + ' in a private window, then say so here', '<button class="btn sm" type="button" data-step="seen">I saw it</button>']
    : ['Open ' + name + ' in a private window to see what others see', `<button class="btn sm" type="button" data-step="try">${liveWords(a, url)}</button>`];
  const rows = [
    tried,
    [(TOUCH ? 'Choose a ' : 'Drop a ') + (app ? 'new build' : 'new version') + ' of ' + name + '. The link stays the same', `<button class="btn sm" type="button" data-step="version">${TOUCH ? 'Choose file' : 'Open'}</button>`],
    ['Publish from your agent or terminal', '<a class="btn sm" href="#connect">Connect</a>'],
    ['Put your name on what clients see', `<form class="step-name" data-name-form novalidate><input type="text" id="stepName" maxlength="40" autocomplete="organization" aria-label="Your name or business name" placeholder="Name or business" value="${esc(START.name || '')}"><button class="btn sm" type="submit">Save</button><span class="err" id="stepNameErr" role="alert"></span></form>`],
  ];
  return `<section class="next-strip" aria-labelledby="nextT">
    <div class="next-head"><h2 id="nextT" tabindex="-1">Next, if you like</h2><button class="btn btn-ghost sm" type="button" data-next-hide>Hide</button></div>
    <ol>${rows.map(([text, action], i) => `<li class="${done[i] ? 'done' : ''}"><span class="tick" aria-hidden="true">${done[i] ? ic('check') : ''}</span><span class="what">${esc(text)}${done[i] ? '<span class="sr"> (done)</span>' : ''}</span>${done[i] ? '' : action}</li>`).join('')}</ol>
  </section>`;
}
$('startTop').addEventListener('input', (e) => {
  if (e.target.id !== 'stepName') return;
  START.name = e.target.value;
  qs('#stepNameErr').textContent = '';
});
$('startTop').addEventListener('submit', async (e) => {
  e.preventDefault();
  const form = e.target, input = qs('#stepName');
  if (form.dataset.busy) return;
  const name = input.value.trim();
  if (!name) { qs('#stepNameErr').textContent = 'Type the name your clients know you by.'; return input.focus(); }
  form.dataset.busy = '1';
  const stop = busy(qs('button', form), 'Saving…');
  const r = await api('PUT', '/api/config', { branding: { productName: name } });
  stop();
  delete form.dataset.busy;
  if (!r.ok) { qs('#stepNameErr').textContent = 'Not saved. Your name is still here. Press Save again.'; return input.focus(); }
  adoptConfig(r.data);
  renderStart();
  $('main').focus({ preventScroll: true });
  toast('Saved. Clients see your name the next time they open a link.');
});
function renderStart() {
  if (firstShowing()) renderFirst();
  if (S.loaded) store.set('dk-has-files', S.items.length || S.projects.size ? '1' : '');
  if (S.loadError) document.body.classList.remove('dk-arriving');
  const html = S.loaded && S.items.length && S.route.name === 'library' ? welcomeBack() + nextSteps() : '';
  if (html === START.drawn) return;
  START.drawn = html;
  // What had the keyboard keeps it. When it is gone, the page does not lose the person.
  const box = $('startTop'), at = box.contains(document.activeElement) ? document.activeElement : null;
  box.innerHTML = html;
  if (!at) return;
  const href = at.getAttribute('href'), renew = at.dataset.renew;
  const same = at.id ? qs('#' + CSS.escape(at.id), box) : href ? qs(`a[href="${CSS.escape(href)}"]`, box) : renew ? qs(`[data-renew="${CSS.escape(renew)}"]`, box)
    : at.dataset.step ? qs(`[data-step="${at.dataset.step}"]`, box) : null;
  (same || $('main')).focus({ preventScroll: true });
}
$('startTop').addEventListener('click', async (e) => {
  if (e.target.closest('[data-welcome-x]')) {
    START.welcomeGone = unreadTotal();
    // Put away once, the first month is gone on every device.
    if (START.info && START.info.month) { markSeen('month'); delete START.info.month; }
    renderStart();
    $('main').focus({ preventScroll: true });
    return;
  }
  if (e.target.closest('[data-next-hide]')) {
    const r = await api('PUT', '/api/start', { hidden: true });
    if (!r.ok) return toast(errText(r, 'Could not hide this'), { error: true });
    START.info.hidden = true;
    START.forced = false;
    renderStart();
    $('main').focus({ preventScroll: true });
    return toast('Hidden. Help and feedback brings it back.');
  }
  const step = e.target.closest('[data-step]');
  if (!step) return;
  const a = stepFile();
  if (step.dataset.step === 'version') return go('#a/' + encodeURIComponent(a.slug));
  if (step.dataset.step === 'seen') {
    markSeen('tried');
    renderStart();
    return qs('#nextT')?.focus({ preventScroll: true });
  }
  const url = a.visibility === 'private' ? mintLink(a) : Promise.resolve(canonicalLink(a));
  url.catch(() => {});
  if (!await copyText(url)) return url.then((u) => copyByHand(u), () => toast('Could not make the link of ' + nameOf(a) + '. Nothing changed. Press again.', { error: true }));
  toast('Copied the link of ' + nameOf(a) + '. Paste it into a private window.');
  START.copied = a.slug;
  renderStart();
  qs('#startTop [data-step=seen]')?.focus({ preventScroll: true });
});

// ---------------------------------------------------------------------------------------------
// Help and feedback
// ---------------------------------------------------------------------------------------------
const PROMPTS = {
  bug: 'What happened, and what did you expect?',
  idea: 'What would you like to do, and how would it help?',
  question: 'What would you like to know?',
};
const DRAFT_KEY = 'dk-feedback';
const kindNow = () => (qs('input[name=helpKind]:checked') || {}).value || 'bug';
function pageName() {
  const names = { library: 'Library', project: 'Project', file: 'File page', connect: 'Connect', settings: 'Settings', trash: 'Trash' };
  if (firstShowing()) return 'Empty library';
  return names[S.route.name] || views.get(S.route.name)?.label || 'Library';
}
function browserName() {
  const ua = navigator.userAgent;
  const found = [['Edge', /Edg\/(\d+)/], ['Firefox', /(?:Firefox|FxiOS)\/(\d+)/], ['Chrome', /(?:Chrome|CriOS)\/(\d+)/], ['Safari', /Version\/(\d+).*Safari/]]
    .map(([name, re]) => [name, re.exec(ua)]).find(([, m]) => m);
  const system = /iPhone|iPad/.test(ua) ? 'iOS' : /Android/.test(ua) ? 'Android' : /Mac/.test(ua) ? 'macOS' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : 'unknown system';
  return (found ? found[0] + ' ' + found[1][1] : 'Unknown browser') + ', ' + system;
}

// The last unexpected error, with addresses, names and titles taken out.
const LAST = { text: '', at: 0 };
function scrub(value) {
  let s = String(value || '').replace(/https?:\/\/[^\s)]+/g, '(address)').replace(/[“"`'][^“”"`']*[”"`']/g, '“…”')
    .replace(/\/(a|api\/artifacts|api\/trash)\/[^\s/?]+/g, '/$1/…');
  for (const a of S.items) for (const own of [a.title, a.slug]) if (own && own.length > 3) s = s.split(own).join('…');
  return s.slice(0, 300);
}
function noteError(what) {
  LAST.text = scrub(what);
  LAST.at = Date.now();
}
const apiBase = api;
api = async function apiNoted(method, url, body, opts) {
  const r = await apiBase(method, url, body, opts);
  if (r.status >= 500 && url !== '/api/feedback') noteError(`${method} ${url.split('?')[0]} answered ${r.status}: ${r.data.error || ''}`);
  return r;
};
const uploadBase = upload;
upload = async function uploadNoted(method, url, ...rest) {
  const r = await uploadBase(method, url, ...rest);
  if (r.status >= 500) noteError(`${method} ${url.split('?')[0]} answered ${r.status}: ${r.data.error || ''}`);
  return r;
};
// An error toast that follows a server failure offers to report it.
const toastBase = toast;
toast = function toastWithReport(msg, opts) {
  if (!opts || !opts.action) $('toastReport').hidden = !(opts && opts.error && Date.now() - LAST.at < 1000);
  return toastBase(msg, opts);
};
$('toastReport').addEventListener('click', () => { hideToast(); reportError(); });
let lastCrash = 0;
function crashed(message, where) {
  if (!message || /ResizeObserver|AbortError|NotAllowedError/.test(message) || Date.now() - lastCrash < 10000) return;
  lastCrash = Date.now();
  noteError(message + (where ? ' at ' + where : ''));
  if (document.body.dataset.state === 'app') toast('Something went wrong on this page.', { error: true });
}
addEventListener('error', (e) => crashed(e.message, e.filename ? e.filename.split('/').pop() + ':' + e.lineno : ''));
addEventListener('unhandledrejection', (e) => crashed(e.reason && (e.reason.name + ': ' + e.reason.message), ''));

const detailsNow = () => ({
  version: (S.cfg && S.cfg.version) || 'unknown',
  page: helpFrom || pageName(),
  browser: browserName(),
  screen: `${innerWidth}×${innerHeight}, ${isDark() ? 'dark' : 'light'}`,
  lastError: LAST.text || 'none',
});
const DETAIL_NAMES = { version: 'Version', page: 'Page', browser: 'Browser', screen: 'Screen', lastError: 'Last error' };
const detailText = (d) => Object.entries(d).map(([k, v]) => DETAIL_NAMES[k] + ': ' + v).join('\n');
const viaGithub = () => !S.cfg || S.cfg.feedback !== 'send';

function syncHelp() {
  const github = viaGithub();
  $('helpTextLabel').textContent = PROMPTS[kindNow()];
  $('helpSeen').textContent = detailText(detailsNow());
  $('helpSend').textContent = github ? 'Continue on GitHub' : 'Send';
  $('helpNote').textContent = github ? 'This will be public. Remove anything private.' : hosted() ? 'We reply to your account email.' : '';
  $('helpSecurity').hidden = !github;
}
function saveDraft() {
  try { sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ kind: kindNow(), text: $('helpText').value })); } catch {}
}
function openHelp(opts) {
  opts = opts || {};
  helpFrom = pageName();
  let draft = {};
  try { draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || '{}'); } catch {}
  const kind = opts.kind || draft.kind || 'bug';
  qsa('input[name=helpKind]').forEach((r) => { r.checked = r.value === kind; });
  $('helpText').value = opts.text !== undefined ? opts.text : draft.text || '';
  $('helpGuides').href = (S.cfg && S.cfg.helpUrl) || REPO + '/tree/main/docs';
  $('helpGuides').textContent = S.cfg && S.cfg.helpUrl ? helpPageWords() : 'Read the guides';
  $('helpMain').hidden = false;
  $('helpThanks').hidden = true;
  $('helpFail').hidden = true;
  $('helpTextErr').textContent = '';
  $('helpKeys').hidden = true;
  $('helpKeysBtn').setAttribute('aria-expanded', 'false');
  $('helpSeen').hidden = true;
  $('helpSee').setAttribute('aria-expanded', 'false');
  syncHelp();
  openDlg($('dHelp'), opts.text !== undefined ? $('helpText') : $('helpGuides'));
}
function reportError() {
  openHelp({ kind: 'bug', text: 'I got this error: ' + LAST.text + '\n\nWhat I was doing: ' });
}
document.addEventListener('click', (e) => { if (e.target.closest('[data-help]') && !$('dHelp').open) openHelp(); });
qsa('input[name=helpKind]').forEach((r) => r.addEventListener('change', () => { syncHelp(); saveDraft(); }));
$('helpText').addEventListener('input', () => { $('helpTextErr').textContent = ''; $('helpText').removeAttribute('aria-invalid'); saveDraft(); });
$('helpSee').addEventListener('click', () => {
  const show = $('helpSeen').hidden;
  $('helpSeen').hidden = !show;
  $('helpSee').setAttribute('aria-expanded', String(show));
  syncHelp();
});
$('helpKeysBtn').addEventListener('click', () => {
  const show = $('helpKeys').hidden;
  const mod = MAC ? '⌘' : 'Ctrl';
  $('helpKeys').innerHTML = [[mod + ' K', 'Search or run'], ['/', 'Search files'], [mod + ' V', 'Paste to publish'], ['Arrows', 'Move between files'], ['Enter', 'Open the chosen file'], ['Shift F10', 'Its menu (or the menu key)'], ['X', 'Select it'], ['C', 'Copy its link'], ['F2', 'Rename it'], ['Space', 'Preview it'], [mod + ' Z', 'Undo'], [mod + ' B', 'Show or hide the sidebar'], ['Esc', 'Close']]
    .map(([key, what]) => `<div><dt><kbd>${key}</kbd></dt><dd>${what}</dd></div>`).join('');
  $('helpKeys').hidden = !show;
  $('helpKeysBtn').setAttribute('aria-expanded', String(show));
});
$('helpStart').addEventListener('click', async () => {
  const r = await api('PUT', '/api/start', { hidden: false });
  if (!r.ok) return toast(errText(r, 'Could not bring the steps back'), { error: true });
  if (START.info) START.info.hidden = false;
  START.forced = true;
  $('dHelp').close();
  go('#library');
  setTimeout(() => (qs('#nextT') || $('firstPick')).focus(), 60);
});

function issueUrl(kind, text, details) {
  const title = text.split('\n')[0].slice(0, 60);
  const extra = details ? '\n\n' + detailText(details) : '';
  const q = new URLSearchParams({ title });
  if (kind === 'bug') { q.set('template', 'bug.yml'); q.set('problem', text + extra); if (details) q.set('version', details.version); }
  else if (kind === 'idea') { q.set('template', 'idea.yml'); q.set('idea', text + extra); }
  else q.set('body', text + extra);
  return REPO + '/issues/new?' + q;
}
// The words stay where they are, and there is another way out.
function helpFailed(message, copy, link) {
  const box = $('helpFail');
  box.hidden = false;
  box.innerHTML = `<p>${esc(message)}</p><div class="slip-acts"><button class="btn sm" type="button">Copy it</button>${link ? `<a class="btn sm btn-ghost" href="${esc(link.href)}" target="_blank" rel="noopener noreferrer">${esc(link.label)}</a>` : ''}</div>`;
  const button = qs('button', box);
  button.addEventListener('click', () => copyInto(button, copy, 'Copy it'));
}
guardSubmit($('helpForm'), async () => {
  const text = $('helpText').value.trim(), kind = kindNow();
  $('helpFail').hidden = true;
  if (!text) {
    $('helpTextErr').textContent = 'Write a few words first.';
    $('helpText').setAttribute('aria-invalid', 'true');
    return $('helpText').focus();
  }
  const details = $('helpDetails').checked ? detailsNow() : null;
  const copy = text + (details ? '\n\n' + detailText(details) : '');
  if (viaGithub()) {
    const tab = window.open(issueUrl(kind, text, details), '_blank');
    if (tab) tab.opener = null;
    return helpFailed(tab ? 'Finish it in the GitHub tab.' : 'Your browser blocked the new tab.', copy, { href: issueUrl(kind, text, details), label: 'Open GitHub' });
  }
  const r = await api('POST', '/api/feedback', { kind, text, details: details || undefined });
  if (!r.ok) return helpFailed(errText(r, 'Your message was not sent.') + ' Your words are still here.', copy, S.cfg.helpUrl ? { href: S.cfg.helpUrl, label: 'Get help another way' } : null);
  try { sessionStorage.removeItem(DRAFT_KEY); } catch {}
  $('helpText').value = '';
  $('helpMain').hidden = true;
  $('helpThanks').hidden = false;
  qs('p', $('helpThanks')).textContent = hosted() ? 'Thank you, we reply to your account email.' : 'Thank you, your message is sent.';
  qs('button', $('helpThanks')).focus();
});

// ---------------------------------------------------------------------------------------------
// A page for people with nothing at hand. It is a file like any other.
// ---------------------------------------------------------------------------------------------
const SAMPLE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>How private links work</title>
<style>
@font-face { font-family: 'Bricolage'; src: url('/fonts/bricolage.woff2?v=2') format('woff2'); font-weight: 700 800; font-display: swap; }
:root { color-scheme: light dark; --wall: #EDEEF9; --paper: #FFFFFF; --ink: #0C0B15; --muted: #4B4766; --line: #CFCDE3; --blue: #2E16DF; --tint: #E4E0FF; }
@media (prefers-color-scheme: dark) { :root { --wall: #0C0B15; --paper: #201F37; --ink: #F0EFF7; --muted: #B6B2D2; --line: #3A3760; --blue: #ADA3FF; --tint: #2B2566; } }
* { box-sizing: border-box; }
body { margin: 0; background: var(--wall); color: var(--ink); font: 17px/1.6 system-ui, -apple-system, 'Segoe UI', sans-serif; padding: 48px 20px; }
main { max-width: 640px; margin: 0 auto; background: var(--paper); border-radius: 20px; padding: 48px clamp(24px, 6vw, 56px); box-shadow: 0 24px 48px -24px rgba(20, 18, 60, .35); }
h1, h2 { font-family: 'Bricolage', 'Arial Narrow', sans-serif; font-weight: 800; letter-spacing: -.02em; line-height: 1.05; }
h1 { font-size: clamp(38px, 8vw, 56px); margin: 0 0 16px; }
h2 { font-size: 24px; margin: 0 0 6px; }
.eyebrow { margin: 0 0 12px; color: var(--blue); font-weight: 600; font-size: 14px; }
.lead { color: var(--muted); font-size: 20px; margin: 0; }
.address { margin: 32px 0 8px; padding: 16px 18px; border-radius: 12px; border: 1.5px solid var(--line); font: 500 15px/1.5 ui-monospace, Menlo, Consolas, monospace; overflow-wrap: anywhere; }
.address b { background: var(--tint); color: var(--blue); border-radius: 6px; padding: 2px 6px; font-weight: 600; }
.caption { margin: 0; font-size: 14px; color: var(--muted); }
ol { list-style: none; margin: 40px 0 0; padding: 0; counter-reset: n; }
li { display: grid; grid-template-columns: 40px 1fr; gap: 16px; padding: 24px 0; border-top: 1.5px solid var(--line); counter-increment: n; }
li::before { content: counter(n); display: grid; place-items: center; width: 40px; height: 40px; border-radius: 50%; background: var(--tint); color: var(--blue); font-weight: 600; }
li p { margin: 0; color: var(--muted); }
footer { margin-top: 24px; font-size: 14px; color: var(--muted); }
</style>
</head>
<body>
<main>
<p class="eyebrow">A sample page</p>
<h1>This page has a private link.</h1>
<p class="lead">Only someone with the whole link can open it. There is no list of pages to browse, and search engines are asked to stay away.</p>
<p class="address">/a/private-links<b>?k=a-long-key-made-for-you</b></p>
<p class="caption">The marked part is the key. Without it, this address shows nothing.</p>
<ol>
<li><div><h2>Send the link you copied</h2><p>The key leaves the address bar once the page opens. Forward the copied link, not the address from the bar.</p></div></li>
<li><div><h2>It ends by itself</h2><p>A key has a last day, shown when you publish. Copy the link again for a new one.</p></div></li>
<li><div><h2>You can cut it off</h2><p>Change the link on the file’s page and the old links stop opening. Or delete the file. Someone who already opened it may still have a copy.</p></div></li>
<li><div><h2>Or open it another way</h2><p>Each file can be private, behind a password, or public. You choose, and you can change your mind.</p></div></li>
</ol>
<footer>Delete this page whenever you like.</footer>
</main>
</body>
</html>
`;
