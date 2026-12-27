// The page of a file: its link and who can open it first, then new versions, then what is rarer.
// Also the real page drawn small, what a version changes, and the preview, QR and embed dialogs.
'use strict';

// ---------------------------------------------------------------------------------------------
// Preview images
// ---------------------------------------------------------------------------------------------
// Automatic previews are drawn after the publish answers, so look again a few times and swap
// the miniature for the picture when it lands. Only the desk is redrawn: a form on the file
// page is never reset under someone typing.
function pollPreviews(slugs, tries) {
  setTimeout(async () => {
    const r = await previewRows(slugs);
    if (!r.ok || !Array.isArray(r.data)) return;
    let changed = false;
    for (const fresh of r.data) {
      if (!slugs.includes(fresh.slug) || !fresh.preview) continue;
      const a = bySlug(fresh.slug);
      if (a && (!a.preview || a.preview.updatedAt !== fresh.preview.updatedAt)) { a.preview = fresh.preview; changed = true; }
    }
    if (changed && isDesk(S.route)) renderLibrary();
    const missing = slugs.filter((x) => { const a = bySlug(x); return a && !a.preview; });
    if (missing.length && tries < 4) pollPreviews(missing, tries + 1);
  }, 5000 + tries * 4000);
}
// Files just published are the newest, and the list comes newest first, so a short read holds them.
// The whole list is read only when it does not: a failed read, or newer files that pushed one out.
async function previewRows(slugs) {
  const want = slugs.length + 10;
  const r = await api('GET', '/api/artifacts?limit=' + want);
  const rows = r.ok && Array.isArray(r.data) ? r.data : null;
  if (rows && (rows.length < want || slugs.every((x) => rows.some((a) => a && a.slug === x)))) return r;
  return api('GET', '/api/artifacts');
}
const PREVIEW_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
function pickPreview(a, after) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = PREVIEW_TYPES.join(',');
  input.addEventListener('change', async () => {
    const f = input.files[0];
    if (!f) return;
    if (!PREVIEW_TYPES.includes(f.type)) return toast('Use a PNG, JPEG or WebP image. SVG is not accepted.', { error: true });
    if (f.size > PREVIEW_MAX_BYTES) return toast('That image is ' + (f.size / 1048576).toFixed(1) + ' MB; the limit is 2 MB.', { error: true });
    const r = await api('PUT', '/api/artifacts/' + encodeURIComponent(a.slug) + '/preview', undefined, { raw: f, type: f.type });
    if (!r.ok) return toast(errText(r, 'Could not set the picture'), { error: true });
    const live = bySlug(a.slug);
    if (live) live.preview = r.data.preview;
    toast('Picture set.');
    renderAll();
    if (after) after();
  });
  input.click();
}
async function removePreview(a) {
  const r = await api('DELETE', '/api/artifacts/' + encodeURIComponent(a.slug) + '/preview');
  if (!r.ok) return toast(errText(r, 'Could not remove the picture'), { error: true });
  delete a.preview;
  toast('Picture removed. The page itself is shown again.');
  renderAll();
}
async function regenPreview(a, btn) {
  const done = busy(btn, 'Drawing…');
  const r = await api('POST', '/api/artifacts/' + encodeURIComponent(a.slug) + '/preview/refresh');
  done();
  if (!r.ok) return toast(errText(r, 'Could not draw a picture'), { error: true });
  a.preview = r.data.preview;
  toast('Picture redrawn.');
  renderAll();
}

// ---------------------------------------------------------------------------------------------
// The real page, small
//
// HTML and Markdown are drawn in a frame with an empty sandbox: an origin of its own, no scripts,
// no forms, no way to click or tab into it. The policy written into the document also stops it
// asking the network for anything, this server included. The dashboard's own policy still applies
// underneath. The text comes from this address only: never from the files address, never with a key.
// ---------------------------------------------------------------------------------------------
const LIVE_TYPES = new Set(['html', 'md']);
const LIVE_BYTES = 1536 * 1024;
const FRAME_RULES = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:";

// The box a page is drawn in, around `inside`, which stays until the page is there.
function liveBox(a, inside) {
  const data = LIVE_TYPES.has(a.type) ? ` data-live="${esc(a.slug)}" data-type="${a.type}" data-v="${esc(a.updatedAt || '')}"` : '';
  return `<div class="live"${data} inert aria-hidden="true">${inside}</div>`;
}
// What stands for a file wherever it is shown large: the stored picture, the page itself, or the
// drawing of its type (miniature() in library.js).
function pagePicture(a, alt) {
  return a.preview || a.type === 'image' ? shotWrap(a, pvImg(a, 'shot', alt)) : liveBox(a, miniature(a));
}
// What the frame would refuse anyway is taken out first, so a refusal does not fill the console.
// This is for quiet only: the sandbox and the policy are what protect the dashboard.
const SILENT = 'script, link, meta[http-equiv], iframe, frame, object, embed, video, audio, source';
const quietCss = (css) => css.replace(/@import[^;]*;?|@font-face\s*\{[^}]*\}/gi, '').replace(/url\((?!\s*['"]?data:)(?:"[^"]*"|'[^']*'|[^)]*)\)/gi, 'none');
function quietPage(html) {
  // A <base> is reported even in a document that only gets parsed, so it goes before that.
  const doc = new DOMParser().parseFromString(html.replace(/<base\b[^>]*>/gi, ''), 'text/html');
  for (const el of qsa(SILENT, doc)) el.remove();
  for (const el of qsa('*', doc)) {
    for (const { name, value } of [...el.attributes]) {
      if (name.startsWith('on') || (['src', 'srcset', 'poster', 'background'].includes(name) && !value.startsWith('data:'))) el.removeAttribute(name);
      else if (name === 'style') el.setAttribute(name, quietCss(value));
    }
    if (el.localName === 'style') el.textContent = quietCss(el.textContent);
  }
  return (doc.doctype ? '<!doctype html>' : '') + doc.documentElement.outerHTML;
}
// The frame's own rules go right after the doctype: anywhere later could be inside a comment.
function safeFrame(html) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', '');
  frame.setAttribute('referrerpolicy', 'no-referrer');
  frame.tabIndex = -1;
  frame.title = '';
  const doctype = (/^\s*<!doctype[^>]*>/i.exec(html) || [''])[0];
  frame.srcdoc = doctype + '<meta http-equiv="Content-Security-Policy" content="' + FRAME_RULES + '">' + html.slice(doctype.length);
  return frame;
}
// The text of an answer, or null when there is none or it is too big to draw. A 204 can still
// carry an empty body stream, so it is checked by status.
async function readSome(res) {
  if (!res.ok || res.status === 204 || !res.body) return null;
  const reader = res.body.getReader(), parts = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > LIVE_BYTES) { reader.cancel(); return null; }
    parts.push(value);
  }
  return new Blob(parts).text();
}
// An HTML file is its own page. A Markdown file's page is made by the server. `preview=1` asks the
// server for an empty 204 instead of an HTML source too big to draw.
const pageDocument = (slug, type, signal) => fetch('/api/artifacts/' + encodeURIComponent(slug) + (type === 'md' ? '/page' : '/source?preview=1'), { headers: csrfHeader(), credentials: 'same-origin', signal })
  .then(readSome).then((html) => (html === null ? null : quietPage(html)));
const liveDocs = new Map(); // slug + version -> promise of the document, or null
function fitFrame(box) { if (box.clientWidth) box.style.setProperty('--fit', box.clientWidth / 1000); }
const liveSizer = 'ResizeObserver' in window ? new ResizeObserver((entries) => { for (const e of entries) fitFrame(e.target); }) : null;
// Resolves once the page is in the box or will not be. `stopped` gets the box of a read that gave
// way, so it can be asked for again.
function showLive(box, signal, stopped) {
  const { live: slug, type, v } = box.dataset;
  const key = slug + ' ' + v;
  let doc = liveDocs.get(key);
  if (!doc) {
    doc = pageDocument(slug, type, signal).catch((err) => (err.name === 'AbortError' ? undefined : null));
    liveDocs.set(key, doc);
    if (liveDocs.size > 60) liveDocs.delete(liveDocs.keys().next().value);
  }
  return doc.then((html) => {
    if (html === undefined) { liveDocs.delete(key); return stopped?.(); }
    // A failed load keeps the drawing and is asked again the next time the file is drawn.
    if (html === null) { liveDocs.delete(key); return; }
    if (!stillDrawn(box) || qs('iframe', box)) return;
    const frame = safeFrame(html);
    frame.addEventListener('load', () => box.classList.add('lit'));
    fitFrame(box);
    box.append(frame);
    if (liveSizer) liveSizer.observe(box);
  });
}
// wirePreviews() (library.js) calls this when a `[data-live]` box, ours or a card's, comes near
// the screen. A card keeps its drawing underneath until the page is there.
CARD_PAGE.draw = (holder, a, signal) => {
  if (holder.classList.contains('live')) return showLive(holder, signal, () => pvObserver?.observe(holder));
  if (!LIVE_TYPES.has(a.type) || qs('.live', holder)) return;
  holder.insertAdjacentHTML('beforeend', liveBox(a, ''));
  const box = qs(':scope > .live', holder);
  return showLive(box, signal, () => { box.remove(); pvObserver?.observe(holder); });
};

// ---------------------------------------------------------------------------------------------
// What a version changes, from GET /versions/:id/compare. Text nodes only: it is somebody's source.
// The server says what bringing the version back would do. "Compare" (`since`) reads forwards in
// time instead: green is new since that version, red was there before.
// ---------------------------------------------------------------------------------------------
function versionDiffNode(c, since) {
  const box = document.createElement('div');
  box.className = 'changes';
  const add = (tag, cls, text) => {
    const el = document.createElement(tag);
    el.className = cls;
    el.textContent = text;
    box.append(el);
    return el;
  };
  const sized = (v) => (TYPES[v.type] || v.type) + (v.size === undefined ? '' : ', ' + Number(v.size).toLocaleString() + ' bytes');
  if (c.identical) { add('p', 'changes-sum', 'This version is the same as the current one.'); return box; }
  if (!c.hunks) {
    add('p', 'changes-sum', (c.type === c.live.type ? 'These files cannot be compared line by line.' : 'This version is another kind of file.'));
    add('p', 'hint', 'Current: ' + sized(c.live) + '. This version: ' + sized(c) + '.');
    return box;
  }
  const count = (mark) => c.hunks.reduce((n, h) => n + h.lines.filter((l) => l[0] === mark).length, 0);
  const red = count(since ? '+' : '-'), green = count(since ? '-' : '+');
  const atLeast = c.cut ? 'At least ' : '';
  add('p', 'changes-sum', since ? atLeast + plural(green, 'line') + ' added since then, ' + plural(red, 'line') + ' removed.'
    : 'If you bring it back: ' + atLeast.toLowerCase() + plural(red, 'line') + ' removed, ' + plural(green, 'line') + ' added.');
  add('p', 'hint', (since ? 'Green lines are new since that version. Red lines were there before.' : 'Red lines are in the current version and would go. Green lines would come back.')
    + (c.cut ? ' Only the first part of the changes is shown.' : ''));
  // Turned round, each run of changed lines still shows the red ones first.
  const turned = (hunk) => {
    const out = [];
    let run = [];
    const end = () => { out.push(...run.filter((l) => l[0] === '-'), ...run.filter((l) => l[0] === '+')); run = []; };
    for (const text of hunk.lines) {
      if (text[0] === ' ') { end(); out.push(text); } else run.push((text[0] === '-' ? '+' : '-') + text.slice(1));
    }
    end();
    return out;
  };
  const lines = add('div', 'changes-lines', '');
  lines.tabIndex = 0;
  lines.setAttribute('role', 'region');
  lines.setAttribute('aria-label', 'Changed lines');
  for (const hunk of c.hunks) {
    const head = document.createElement('b');
    head.textContent = 'Around line ' + hunk.line;
    lines.append(head);
    for (const text of since ? turned(hunk) : hunk.lines) {
      const el = document.createElement(text[0] === '-' ? 'del' : text[0] === '+' ? 'ins' : 'span');
      el.textContent = (text[0] === '-' ? '−' : text[0]) + ' ' + text.slice(1);
      lines.append(el);
    }
  }
  return box;
}
// An older version put together from the current text and the changes. The caller checks the size:
// a line the server shortened for showing would not add up.
function rebuildText(live, hunks) {
  const lines = live.split('\n'), out = [];
  let at = 0;
  for (const { line, lines: changed } of hunks) {
    while (at < line - 1) out.push(lines[at++]);
    for (const text of changed) {
      if (text[0] === ' ') out.push(lines[at++]);
      else if (text[0] === '-') at++;
      else out.push(text.slice(1));
    }
  }
  return out.concat(lines.slice(at)).join('\n');
}
// The whole saved version from the comparison `c` and the live text, or null. The changes apply only
// to the text they were taken from, so a write between the two reads leaves the excerpt.
function rebuiltVersion(size, c, live) {
  if (!c.ok || live === null || !c.data.hunks || c.data.cut || live.revision !== c.data.revision) return null;
  const built = rebuildText(live.text, c.data.hunks);
  return new TextEncoder().encode(built).length === size ? built : null;
}

// ---------------------------------------------------------------------------------------------
// The page. It is painted part by part: a part is rewritten only when what it says changes, and
// what somebody has typed but not saved is carried over.
// ---------------------------------------------------------------------------------------------
const SOUGHT = { slug: '', at: 0, busy: false };
const FILE = { slug: '', key: '', versions: null, pins: null, pinList: null, notes: null, yes: '', fresh: '', again: '', after: '', revised: null, msg: {}, titling: false, pending: '', unseen: new Set() };
const fileApi = (a, tail = '') => '/api/artifacts/' + encodeURIComponent(a.slug) + tail;
const current = () => bySlug(FILE.slug);
const linkShut = (a) => a.disabled || expired(a) || S.limits.mode === 'closed';
// Only a reply can say the source is missing (null). Until then the revision is unknown.
const currentRevision = () => FILE.versions?.revision;

function crumbsHtml(project) {
  let html = `<a href="#library">${ic('back')}Library</a>`;
  if (project) {
    const segs = project.split('/');
    segs.forEach((s, i) => {
      const path = segs.slice(0, i + 1).join('/');
      html += `<span class="sep" aria-hidden="true">/</span><a href="${esc(projHash(path))}" data-drop="${esc(path)}">${esc(s)}</a>`;
    });
  }
  return `<nav class="crumbs" aria-label="Breadcrumb">${html}</nav>`;
}

// ---- keeping what was typed ----
// Saved controls (choices that save themselves) carry data-auto and are never kept.
const edited = (el) => !el.dataset.auto && (el.type === 'checkbox' ? el.checked !== el.defaultChecked : el.value !== el.defaultValue);
const typedFields = (root) => qsa('input[data-f], textarea[data-f]', root).filter(edited);
const focusKey = (el) => el.id ? '#' + CSS.escape(el.id)
  : el.dataset.f ? `[data-f="${el.dataset.f}"]`
    : el.dataset.act ? `[data-act="${el.dataset.act}"]` + (el.dataset.id !== undefined ? `[data-id="${CSS.escape(el.dataset.id)}"]` : '') + (el.dataset.ed !== undefined ? `[data-ed="${el.dataset.ed}"]` : '')
      : el.name ? `[name="${el.name}"][value="${CSS.escape(el.value)}"]`
        : el.tagName === 'SUMMARY' ? 'summary' : '';
function put(name, html) {
  const el = qs(`#vFile [data-part="${name}"]`);
  if (!el || el._html === html) return false;
  const kept = typedFields(el).map((f) => ({ name: f.dataset.f, value: f.value, was: f.defaultValue }));
  const active = el.contains(document.activeElement) ? document.activeElement : null;
  const key = active ? focusKey(active) : '';
  let caret = null;
  try { if (active && active.selectionStart !== null) caret = [active.selectionStart, active.selectionEnd]; } catch {}
  const open = qsa('details', el).map((d) => d.open);
  el.innerHTML = html;
  el._html = html;
  qsa('details', el).forEach((d, i) => { if (open[i] !== undefined) d.open = open[i]; });
  let moved = false;
  for (const k of kept) {
    const field = qs(`[data-f="${k.name}"]`, el);
    if (!field) continue;
    if (field.defaultValue !== k.was && field.defaultValue !== k.value) moved = true;
    field.value = k.value;
  }
  if (moved) {
    const note = document.createElement('p');
    note.className = 'saved bad';
    note.setAttribute('role', 'alert');
    note.textContent = 'This was also changed somewhere else. What you typed is still here. Check it before you save.';
    (el.firstElementChild || el).append(note);
  }
  if (key) {
    const next = qs(key, el);
    if (next) {
      next.focus({ preventScroll: true });
      if (caret) try { next.setSelectionRange(...caret); } catch {}
    }
  }
  return true;
}
// Forces a part to be drawn again, to take back a choice that was not saved.
function repaintPart(name) {
  const el = qs(`#vFile [data-part="${name}"]`);
  if (el) el._html = null;
}
// The little word beside a part that saves itself.
const said = (name) => {
  const m = FILE.msg[name];
  return `<p class="saved${m && m.bad ? ' bad' : ''}" role="status" data-said="${name}">${m ? (m.bad ? '' : ic('check')) + esc(m.bad || m.ok) : ''}</p>`;
};
function say(name, message, bad) {
  const line = qs(`#vFile [data-said="${name}"]`);
  FILE.msg[name] = message ? { [bad ? 'bad' : 'ok']: message } : null;
  if (line) { line.className = 'saved' + (bad ? ' bad' : ''); line.textContent = message; }
}

// ---- words ----
// When a private link copied now would stop, and the file's own end, whichever comes first.
function linkEnd(a) {
  const key = a.visibility === 'private' ? keyEndsAt(a) : NaN;
  const file = a.expiresAt ? Date.parse(a.expiresAt) : NaN;
  const ends = [key, file].filter(Number.isFinite);
  return ends.length ? Math.min(...ends) : 0;
}
// The other of the two ends: not the file's, but that of a link copied today.
function linksEndWords(a) {
  if (a.visibility !== 'private' || linkShut(a)) return '';
  const end = linkEnd(a);
  const links = canAsk(a) ? 'Live links' : 'Links';
  return end ? links + ' you copy today end on ' + endsOn(end) + '.' : links + ' you copy today have no end.';
}
function whoSentence(a) {
  if (a.disabled) return 'Nobody can open it while it is turned off.';
  if (expired(a)) return 'Nobody can open it since the link ended' + (fmtDate(a.expiresAt, true) ? ' on ' + fmtDate(a.expiresAt, true) : '') + '.';
  if (S.limits.mode === 'closed') return 'Nobody can open it while ' + closedWhat() + ' is closed.';
  const end = linkEnd(a);
  // With two links, each says its own end beside its button.
  const two = canAsk(a);
  const until = end && !two ? ' until ' + (end - Date.now() < 2 * DAY ? fmtFull(end) : fmtDate(end, true)) : '';
  if (a.visibility === 'private') return 'Anyone with ' + (two ? 'one of these links' : 'a link you copy now') + ' can open it' + until + ', also if it is forwarded.';
  if (two && end) return a.visibility === 'password' ? 'Anyone with this address and the password can open it.' : 'Anyone with this address can open it.';
  const tail = until || ', with no end date';
  if (a.visibility === 'password') return 'Anyone with this address and the password can open it' + tail + '.';
  return 'Anyone with this address can open it' + tail + '.';
}
const VIS_WORDS = {
  private: 'Only a private link opens it. Copying the link makes one.',
  password: 'The address asks for a password. Send the password separately.',
  public: 'The plain address opens it. It is never listed, and search engines are told not to index it.',
};
const versionWords = (revision, savedAt) => revision && revision === currentRevision() ? 'the current version'
  : 'the version from ' + fmtFull(savedAt);
const shortId = (revision) => revision ? `<code class="vid" title="Version number">${esc(revision.slice(0, 6))}</code>` : '';
const bytesText = (n) => n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : n >= 1024 ? Math.round(n / 1024) + ' KB' : n + ' bytes';
const DECISIONS = { 'looks-good': 'Looks good', 'needs-changes': 'Needs changes' };

// ---- the parts ----
// A client's yes stands first on the page: who, their words, and which version it was about.
function yesHtml(a) {
  const n = Array.isArray(FILE.notes) && FILE.notes.find((x) => x.id === FILE.yes);
  if (!n) return '';
  const current = currentRevision();
  const about = !current || !n.revision ? '' : n.revision === current ? 'About the version on this page.'
    : 'About ' + versionFrom(n.savedAt) + '. You have published a newer one since.';
  const meta = [n.pinName ? `<span dir="auto">${esc(n.pinName)}</span>` : '', `<span>${timeHtml(n.createdAt)}</span>`].filter(Boolean).join('');
  return `<section class="yes-news${FILE.unseen.has(n.id) ? ' new-yes' : ''}" aria-labelledby="yesHead">${flameSvg}<div>
    <p class="yes-head" id="yesHead" tabindex="-1">${n.name ? `<bdi>${esc(n.name)}</bdi>` : 'Your client'} said yes.</p>
    ${n.note ? `<blockquote dir="auto">${esc(n.note)}</blockquote>` : ''}
    ${about ? `<p>${esc(about)}</p>` : ''}
    <p class="answer-meta">${meta}</p>
    <p class="hint">Get a signature if you need one.</p>
  </div></section>`;
}
function statusHtml(a) {
  const box = (kind, text, acts, live = true) => `<div class="file-status ${kind}"${live ? ' role="status"' : ''}><p>${esc(text)}</p><div class="acts-row">${acts}</div></div>`;
  const download = `<button class="btn sm" type="button" data-act="download">${ic('download')}Download</button>`;
  // The banner above says what is closed and where to go; this is about this file.
  if (S.limits.mode === 'closed') return box('bad', 'You can still download this file.', download);
  // Just turned off here: this box is the message, so its button is the Undo and no toast repeats it.
  const just = FILE.justOff?.slug === a.slug && FILE.justOff;
  if (a.disabled) return box('warn', 'Turned off. Its link does not open until you turn it on. You can still download the file.' + (just && just.pins ? ' ' + just.pins : ''), `<button class="btn sm" type="button" data-act="toggle">${just ? 'Undo' : 'Turn on'}</button>` + download, !just);
  if (expired(a)) return box('warn', 'Remove the end date, or set a later one, to open the link again. You can still download the file.', `<button class="btn sm" type="button" data-act="end" data-ed="0">Remove the end date</button>` + download);
  const unsure = UNSURE_VERSIONS.get(versionKeyOf(a));
  if (unsure && !unsure.absent) return box('warn', 'We could not confirm your last version.', '<button class="btn sm" type="button" data-act="check-version">Check this version</button>');
  if (FILE.versions && FILE.versions.revision === null) return box('bad', 'The stored file is missing. Send a new version to repair it. The link stays the same.', `<button class="btn sm" type="button" data-act="replace">${ic('upload')}Send the file again</button>`);
  // The tester is only told to ask for another link; what has to change is said here, to the owner.
  if (a.type === 'ipa' && S.cfg && !S.cfg.hosted && String(S.artifactUrl).startsWith('http:')) return box('warn', 'iPhones install apps only from an https address, and this server is on http. Put it behind HTTPS. Until then testers get the file only.', '');
  if (a.shows === false) return box('bad', 'This page cannot be shown yet. ' + a.problem, `<button class="btn btn-blue sm" type="button" data-act="replace">${ic('upload')}Send a fixed version</button>`);
  return '';
}
function headHtml(a) {
  const appLine = appLineOf(a);
  const title = FILE.titling
    ? `<form class="title-form" data-title novalidate><input type="text" data-f="title" maxlength="200" aria-label="Title" value="${esc(titleOf(a))}"><button class="btn sm" type="submit">Save</button><button class="btn btn-ghost sm" type="button" data-act="title-cancel">Cancel</button></form>`
    : `<div class="title-row"><h1 id="dTitle" tabindex="-1" dir="auto" class="${FILE.fullTitle ? '' : 'clamp'}">${esc(titleOf(a))}</h1><button class="btn btn-ghost sm ib" type="button" data-act="title" aria-label="Edit the title" title="Edit the title">${ic('edit')}</button></div>
    <button class="linkbtn title-more" type="button" data-act="title-full" aria-expanded="${!!FILE.fullTitle}" hidden>${FILE.fullTitle ? 'Shorten the title' : 'Show full title'}</button>`;
  return `<div>${title}<p class="file-line"><code>${stars.has(a.slug) ? '★ ' : ''}${esc(fileName(a))}</code><span>${esc(TYPES[a.type] || a.type)}${appLine ? ' ·&nbsp;' + esc(appLine) : ''} ·&nbsp;updated ${timeHtml(a.contentUpdatedAt || a.updatedAt)}</span></p>${said('title')}</div>`;
}
const nextVersion = (a) => (a.type === 'redirect' ? ['retarget', 'Change destination', 'link'] : APP_TYPES.has(a.type) ? ['rebuild', 'New build', 'upload'] : ['replace', 'New version', 'upload']);
function newVersionButton(a) {
  const [act, words, icon] = nextVersion(a);
  return `<button class="btn" type="button" data-act="${act}">${ic(icon)}${words}</button>`;
}
function linkHtml(a) {
  const url = canonicalLink(a);
  const off = linkShut(a);
  const notes = Array.isArray(FILE.notes) ? FILE.notes.length : 0;
  const kind = a.visibility === 'private' ? 'Private link' : a.visibility === 'password' ? 'Link that asks for the password' : 'Public link';
  const here = onlyHere(url);
  const ask = canAsk(a);
  const copy = `<button class="btn${(a.shows === false && !off) || (FILE.fresh && FILE.revised && ask) ? '' : ' btn-blue'}" type="button" data-act="copy"${off ? ' disabled' : ''}${ask ? ' aria-describedby="links-live"' : ''}>${ic('copy')}${liveWords(a, url)}</button>`;
  const share = navigator.share && TOUCH && !off ? `<button class="btn" type="button" data-act="share">${ic('share')}${shareWords(a)}</button>` : '';
  return `<div class="linkbox">
    <div class="linkchip big"><code title="${esc(url)}" aria-label="${kind}">${linkChipText(url)}${a.visibility === 'private' ? '<span class="k">?k=…</span>' : ''}</code></div>
    ${ask ? linkPairs(a, { url, reviewsAt: reviewEnds(a, FILE.pins, currentRevision()), id: 'links', live: copy + share, review: `<button class="btn ask-btn" type="button" data-act="ask" aria-describedby="links-review">${ic('note')}${REVIEW_WORDS}</button>` }) : ''}
    <div class="go-row">
      ${ask ? '' : copy}
      <button class="btn" type="button" data-act="open"${off ? ' disabled' : ''}>${ic('open')}Open</button>
      ${ask ? '' : share}
      ${newVersionButton(a)}
    </div>
    <p class="who-can">${esc(whoSentence(a))}</p>
    ${FILE.password && a.visibility === 'password' && !off ? `<button class="btn sm with-password" type="button" data-act="copy-both">${ic('key')}Copy link and password</button>` : ''}
    ${!a.disabled && !expired(a) && locks(a.visibility) && isShared(a.project) ? `<p class="shared-note">${esc(sharedSays(a.project))}</p>` : ''}
    ${here ? reachNote(here) : ''}
    ${linkEnding(a) ? `<p class="local">A link you sent ends ${esc(dayWords(ts(a.linkEndsAt)))}. ${liveWords(a, url)} gives a new one.</p>` : ''}
    ${a.type === 'zip' && !off ? '<p class="hint ask-says">Answers work for single pages, not for zipped sites yet.</p>' : ''}
    ${notes ? `<p class="waiting"><button class="linkbtn" type="button" data-act="notes">${plural(notes, 'answer')}</button> from your review links.</p>` : ''}
  </div>`;
}
function freshHtml(a) {
  if (!FILE.fresh) return '';
  if (FILE.revised) return revisedHtml(a);
  const message = a.type === 'redirect' || linkShut(a) ? '' : `<button class="btn sm" type="button" data-act="message">${ic('note')}Copy a message</button>`;
  const ask = canAsk(a) ? `<button class="btn sm" type="button" data-act="ask">${ic('note')}${REVIEW_WORDS}${FILE.again ? ' for ' + esc(FILE.again) : ''}</button>` : '';
  const copy = FILE.copy && !linkShut(a) ? `<button class="btn sm" type="button" data-act="copy">${ic('copy')}${liveWords(a)}</button>` : '';
  const words = altButton(a);
  return `<div class="fresh" role="status"><p>${ic('check')}<b>${esc(FILE.fresh)}</b></p>${copy || message || ask || words ? `<div class="acts-row">${copy}${message}${ask}${words}</div>` : ''}<button class="btn btn-ghost sm ib fresh-x" type="button" data-act="fresh-close" aria-label="Dismiss">${ic('x')}</button></div>`;
}
// A new picture keeps the words written about the one before, so their field is one press away.
const ALT_WORDS = 'Change the description';
const ALT_TOAST = 'Change it'; // beside a sentence that names it, in the narrow room of a phone
const altButton = (a) => (a.type === 'image' && a.alt ? `<button class="btn sm" type="button" data-act="alt">${ic('note')}${ALT_WORDS}</button>` : '');
function focusAlt() {
  const field = qs('#vFile [data-f=alt]');
  if (!field) return false;
  field.scrollIntoView({ block: 'center', behavior: reduced() ? 'auto' : 'smooth' });
  field.focus({ preventScroll: true });
  return true;
}
function openAlt(slug) {
  if (FILE.slug === slug && !$('vFile').hidden && focusAlt()) return;
  S.showAlt = slug;
  go('#a/' + encodeURIComponent(slug));
}
// After a revision for somebody who answered: what their link shows now, and which link to send.
function revisedHtml(a, { link } = FILE.revised, says = FILE.fresh, own = true) {
  const ask = canAsk(a);
  const send = (act, words, icon, first) => `<button class="btn sm${first ? ' btn-blue' : ''}" type="button" data-act="${act}">${ic(icon)}${words}</button>`;
  // On the file's page the lines are under the link just below; elsewhere they come with these buttons.
  const links = linkShut(a) ? '' : ask && !own ? linkPairs(a, { reviewFirst: true, live: send('send-live', liveWords(a), 'copy'), review: send('send-review', REVIEW_WORDS, 'note', true) })
    : `<div class="acts-row">${ask ? send('send-review', REVIEW_WORDS, 'note', true) : ''}${send('send-live', liveWords(a), 'copy')}</div>`;
  const words = own && altButton(a) ? `<div class="acts-row">${altButton(a)}</div>` : '';
  const then = link && !linkShut(a) ? `<p class="sent-link" role="status">${esc(link.said)}</p><div class="acts-row">${send('send-message', 'Copy a message', 'note')}</div>` : '';
  const close = own ? `<button class="btn btn-ghost sm ib fresh-x" type="button" data-act="fresh-close" aria-label="Dismiss">${ic('x')}</button>` : '';
  return `<div class="fresh revised"${own ? ' id="freshResult" tabindex="-1"' : ''}><p role="status">${ic('check')}<b>${esc(says)}</b></p>${links}${then}${words}${close}</div>`;
}
// What the links sent for earlier versions still show, or null when none stays behind.
async function staysBehind(a) {
  if (!a || !PINNABLE.has(a.type)) return null;
  const [pins, versions] = await Promise.all([api('GET', fileApi(a, '/pins')), api('GET', fileApi(a, '/versions'))]);
  const behind = pins.ok && versions.ok && leftBehind(a.slug, pins.data.pins, versions.data.revision);
  return behind ? { says: behind.says, after: behind.after, revision: versions.data.revision } : null;
}
// The same block and the same links as on the file's page, for a result elsewhere.
function leftLinks(a, { says, revision, after }) {
  const box = document.createElement('div');
  box.className = 'left-links';
  const revised = { revision, link: null };
  const draw = () => {
    box.innerHTML = revisedHtml(a, revised, says, false);
    if (canAsk(a) && !linkShut(a)) followReview(box, a);
  };
  box.addEventListener('click', async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    if (b.dataset.act === 'send-message') return copyRevisionMessage(a, revised.link);
    const link = await revisionLink(a, b, b.dataset.act === 'send-review' ? 'review' : 'live', revision, after);
    if (!link) return;
    revised.link = link;
    draw();
    offerFirst(a, link.url);
    qs('[data-act=send-message]', box)?.focus({ preventScroll: true });
  });
  draw();
  return box;
}
function shotHtml(a) {
  // A code or a frame for a link that does not open would be a dead one.
  const off = linkShut(a);
  const open = !a.visibility || a.visibility === 'public';
  const qr = !off && (open || a.visibility === 'password');
  // An install page is never framed: its Install button has to move the whole window.
  const embed = !off && open && a.type !== 'redirect' && !APP_TYPES.has(a.type);
  const dropHint = a.type === 'redirect' || (S.limits.mode && S.limits.mode !== 'active') ? '' : TOUCH ? 'A new version keeps the link.' : 'Drop a file anywhere on this page to send a new version. The link stays the same.';
  return `<div class="shot">${pagePicture(a, 'Picture of ' + titleOf(a))}${a.disabled ? '<span class="hatch"></span>' : ''}</div>
    <div class="under">
      ${dropHint ? `<p class="hint">${dropHint}</p>` : ''}
      <div class="acts-row">
        ${qr ? `<button class="btn btn-ghost sm" type="button" data-act="qr">${ic('qr')}QR code</button>` : ''}
        ${embed ? `<button class="btn btn-ghost sm" type="button" data-act="embed">${ic('code')}Embed</button>` : ''}
        ${off ? '' : `<button class="btn btn-ghost sm" type="button" data-act="download">${ic('download')}Download</button>`}
      </div>
    </div>
    ${off || qr && embed || a.type === 'redirect' || APP_TYPES.has(a.type) ? '' : `<p class="hint">${qr ? 'Embeds need a public link.' : 'QR codes need a public or password link. Embeds need a public one.'}</p>`}`;
}
function accessHtmlOf(a) {
  const vis = FILE.pending || a.visibility || 'public';
  const exp = expiryParts(a.expiresAt);
  const asking = vis === 'password';
  const hasPassword = a.visibility === 'password';
  // A list that has not arrived, or did not, is not an empty one.
  const pinned = !PINNABLE.has(a.type) || a.disabled || expired(a) ? [] : Array.isArray(FILE.pins) ? FILE.pins : null;
  const skips = pinsSkipPassword(pinned);
  const see = pinned?.length ? ` <button class="linkbtn" type="button" data-act="see-pins">See ${pinned.length === 1 ? 'it' : 'them'}</button>` : '';
  return `<section class="panel" aria-labelledby="accessHead"><h2 id="accessHead">Who can open it</h2>
    <div class="seg" role="radiogroup" aria-labelledby="accessHead">${Object.entries(VIS).map(([k, l]) => `<label><input type="radio" name="dVis" data-auto="1" value="${k}"${vis === k ? ' checked' : ''}><span>${ic(k === 'private' ? 'lock' : k === 'password' ? 'key' : 'globe')}${l}</span></label>`).join('')}</div>
    <p class="hint vis-words">${VIS_WORDS[vis]}</p>
    ${asking ? `<div class="field"><label for="dPassword">${hasPassword ? 'New password' : 'Password'}</label><input type="password" id="dPassword" data-f="password" autocomplete="new-password" aria-describedby="dPasswordErr"><span class="hint">${hasPassword ? 'Leave it empty to keep the current one.' : esc(skips || 'People need it to open the file. Links you already sent will ask for it too.') + ' Nothing changes until you save it.' + see}</span><span class="err" id="dPasswordErr" role="alert"></span></div>
    <button class="btn sm" type="button" data-act="set-password" hidden>${hasPassword ? 'Change password' : 'Protect with this password'}</button>` : ''}
    ${a.visibility === 'password' && openWithout() ? `<p class="hint open-without">${openWithout()} <button class="linkbtn" type="button" data-act="see-pins">See ${FILE.pins.length === 1 ? 'it' : 'them'}</button></p>` : ''}
    <div class="field end-date"><label for="dExpires">File ends</label>
      <span class="colorrow"><input type="date" id="dExpires" data-f="expires" value="${esc(exp.day === '?' ? '' : exp.day)}" min="${isoDay(0)}" aria-describedby="dEndErr"><input type="time" data-f="expTime" value="${esc(exp.time)}" aria-label="End time (optional)" title="Time of day, optional. Empty means the end of the day."></span>
      <span class="presets" role="group" aria-label="End date presets">${[['7', '1 week'], ['30', '30 days'], ['90', '90 days'], ['0', neverWords(a.visibility || 'public')]].map(([d, l]) => `<button type="button" data-act="end" data-ed="${d}">${l}</button>`).join('')}</span>
      ${linksEndWords(a) ? `<span class="hint links-end">${esc(linksEndWords(a))}</span>` : ''}
      <span class="err" id="dEndErr" role="alert"></span></div>
    ${gated(a) && !expired(a) ? `<div class="relink"><button class="btn sm" type="button" data-act="rotate">${ic('rotate')}Change link</button><span class="hint">Stops the links you have already sent.</span></div>` : ''}
    ${said('access')}
  </section>`;
}
// A review link or saved copy opens without the password of the file, also one made before it was set.
const openWithout = () => (Array.isArray(FILE.pins) && FILE.pins.length ? FILE.pins.length + ' ' + copiesNoun(FILE.pins) + ' still ' + (FILE.pins.length === 1 ? 'opens' : 'open') + ' without it.' : '');
// What a client wrote comes first and large. Who could have written it is said once, under them.
function notesHtml() {
  if (FILE.notes && FILE.notes.error) return `<section class="panel"><h2 id="notesHead" tabindex="-1">Answers</h2><p class="err">${esc(FILE.notes.error)}</p><button class="btn sm" type="button" data-act="reload">Try again</button></section>`;
  if (!FILE.notes || !FILE.notes.length) return '';
  const a = current();
  const send = a && a.type !== 'redirect' && !linkShut(a) && (!S.limits.mode || S.limits.mode === 'active');
  // A yes is not a signature. The owner is told once: at the top of the page, or else beside the newest one.
  const yes = !FILE.notes.some((n) => n.id === FILE.yes) && [...FILE.notes].reverse().find((n) => n.decision === 'looks-good');
  const rows = [...FILE.notes].reverse().map((n) => {
    const about = n.revision && n.revision === currentRevision() ? 'About the current version' : 'About the version from ' + fmtFull(n.savedAt);
    const meta = [FILE.unseen.has(n.id) ? '<span class="new">New</span>' : '', n.note && DECISIONS[n.decision] ? `<b class="${n.decision}">${DECISIONS[n.decision]}</b>` : '', n.pinName ? `<span dir="auto">${esc(n.pinName)}</span>` : '', n.name ? `<span>Signed <bdi>${esc(n.name)}</bdi></span>` : '', `<span>${timeHtml(n.createdAt)}</span>`].filter(Boolean).join('');
    return `<li>
    <p class="answer-words${n.note ? '' : ' ' + (n.decision || '')}" dir="auto">${esc(n.note || DECISIONS[n.decision] || '')}</p>
    <p class="answer-meta">${meta}</p>
    <p class="hint"${n.revision ? ` title="Version ${esc(n.revision.slice(0, 6))}"` : ''}>${esc(about)}</p>
    ${n === yes ? '<p class="hint yes-says">Get a signature if you need one.</p>' : ''}
    ${send && n.decision === 'needs-changes' ? `<div class="acts-row"><button class="btn sm" type="button" data-act="revise" data-id="${esc(n.id)}" aria-label="New version for ${esc(roundOf(n.pinName, n.pinnedAt))}, answer of ${esc(fmtFull(n.createdAt))}">${ic('upload')}New version</button></div>` : ''}
    <button class="btn btn-ghost sm ib note-del" type="button" data-act="note-del" data-id="${esc(n.id)}" aria-label="Delete the answer sent ${esc(fmtFull(n.createdAt))}" title="Delete this answer">${ic('trash')}</button></li>`;
  }).join('');
  return `<section class="panel" aria-labelledby="notesHead"><h2 id="notesHead" tabindex="-1">Answers</h2>
    <p class="answers-of" dir="auto">${esc(titleOf(a))}</p>
    <ul class="rows answers">${rows}</ul>
    <p class="hint">From someone with the review link. Names are not checked.</p>
    ${FILE.notes.length > 1 ? `<button class="btn btn-ghost sm" type="button" data-act="note-del-all">Delete all ${FILE.notes.length}</button>` : ''}
  </section>`;
}
const pinWords = (p) => (onlyHere(p.url) ? 'Copy for testing' : p.feedback ? REVIEW_WORDS : 'Copy link');
// In the list each button says which round it hands out, or "this link" under a name of its own.
const rowWords = (p) => (onlyHere(p.url) ? 'Copy for testing' : /^Round \d+$/.test(p.name || '') ? 'Copy ' + p.name + ' link' : 'Copy this link');
const canPinNow = (a) => PINNABLE.has(a.type) && !!FILE.pins && typeof currentRevision() === 'string' && !linkShut(a) && (!S.limits.mode || S.limits.mode === 'active');
function pinsHtml() {
  if (FILE.pins?.failed) return `<section class="panel" aria-labelledby="pinsHead"><h2 id="pinsHead" tabindex="-1">Review links and saved copies</h2><p class="hint" role="alert">Could not load your review links and saved copies. The links you sent are not affected.</p><button class="btn sm" type="button" data-act="reload">Try again</button></section>`;
  if (!Array.isArray(FILE.pins)) return '';
  const ended = endedShown();
  if (!FILE.pins.length && !ended.length) return '';
  const a = current();
  const gone = ended.map((e) => {
    const label = e.name || 'The link made ' + pinTimeFmt.format(new Date(e.createdAt));
    // Said only when the answers are here and none came through this link.
    const silent = e.feedback && Array.isArray(FILE.notes) && !FILE.notes.some((n) => n.pinId === e.id);
    return `<li><p class="hint"><span dir="auto">${esc(label)}</span> ended on ${esc(fmtDate(e.end))}.${silent ? ' No answer.' : ''}</p>${a && canPinNow(a)
      ? `<div class="acts-row"><button class="btn sm" type="button" data-act="pin-again" data-id="${esc(e.id)}" aria-label="Make a new link in place of ${esc(label)}">Make a new link</button></div>` : ''}</li>`;
  }).join('');
  const rows = [...FILE.pins].reverse().map((p) => {
    const what = p.name ? 'Version of ' + pinTimeFmt.format(new Date(p.savedAt)) + ' ·\u00a0link made ' + pinTimeFmt.format(new Date(p.createdAt)) + '. ' : '';
    const label = pinLabel(p, FILE.pins);
    return `<li><p class="row-top"><b dir="auto" title="Version ${esc(String(p.revision || '').slice(0, 6))}">${esc(label)}</b></p>
    <p class="hint">${esc(what)}Ends ${esc(fmtFull(p.expiresAt))}. ${p.feedback ? 'Takes answers.' : 'The reader can only look.'}</p>
    <div class="acts-row">
      <button class="btn sm" type="button" data-act="pin-copy" data-id="${esc(p.id)}" aria-label="${rowWords(p)}${/^Round \d+$/.test(p.name || '') ? '' : ': ' + esc(label)}">${ic('copy')}${rowWords(p)}</button>
      <button class="btn btn-ghost sm" type="button" data-act="pin-date" data-id="${esc(p.id)}" aria-label="Change the name or date: ${esc(label)}">Edit</button>
      <button class="btn btn-ghost sm" type="button" data-act="pin-answers" data-id="${esc(p.id)}" aria-label="${p.feedback ? 'Stop answers' : 'Allow answers'}: ${esc(label)}">${p.feedback ? 'Stop answers' : 'Allow answers'}</button>
      <button class="btn btn-ghost sm" type="button" data-act="pin-end" data-id="${esc(p.id)}" aria-label="End it: ${esc(label)}">End it</button>
    </div></li>`;
  }).join('');
  return `<section class="panel" aria-labelledby="pinsHead"><h2 id="pinsHead" tabindex="-1">Review links and saved copies</h2>
    ${rows ? '<p class="hint">Each link keeps showing one version, whatever you change later, to anyone who has it. Turning the file off or moving it to Trash ends them, and undoing that within 10 minutes brings them back. A new link or address ends them for good.</p>' : ''}
    <ul class="rows">${rows}${gone}</ul></section>`;
}
// A link that ended keeps its line until a new one has taken over its name.
const endedShown = () => (FILE.pinList?.ended || []).filter((e) => !(e.name && FILE.pins.some((p) => p.name === e.name && p.createdAt > e.end)));
// A new link for whoever had the ended one: the same name, and answers if it took them.
async function linkAgain(a, button, id) {
  const ended = endedShown().find((e) => e.id === id);
  if (!ended) return;
  const made = await copyReviewLink(a, button, { another: true, name: ended.name, feedback: !!ended.feedback });
  if (!made) return;
  await refreshPins(a);
  await linkDialog(a, made.pin, { copied: made.copied });
}
function versionsHtml(a) {
  if (a.type === 'zip') return '';
  const head = `<h2 id="versionHeading" tabindex="-1">Versions</h2>`;
  if (!FILE.versions) return `<section class="panel">${head}<p class="hint" id="versions">Loading…</p></section>`;
  if (FILE.versions.error) return `<section class="panel">${head}<p class="err" id="versions">${esc(FILE.versions.error)}</p><button class="btn sm" type="button" data-act="reload">Try again</button></section>`;
  const { limit, versions } = FILE.versions;
  const keep = (id, label) => canPinNow(a) ? `<button class="btn btn-ghost sm" type="button" data-act="pin-new" data-id="${esc(id)}">${ic('pin')}${label}</button>` : '';
  const note = (text) => text ? `<p class="note" dir="auto">${esc(text)}</p>` : '';
  const rows = versions.map((v) => {
    const comparable = TEXT_TYPES.has(v.type) && TEXT_TYPES.has(a.type);
    return `<li><p class="row-top"><b>${esc(versionTime(v.updatedAt, versions))}</b><span>${esc(v.type !== a.type ? (TYPES[v.type] || v.type) + ', ' : '')}${bytesText(v.size)}</span></p>${note(v.releaseNotes)}
      <div class="acts-row">
        <button class="btn btn-ghost sm" type="button" data-version-preview data-act="v-see" data-id="${esc(v.id)}">See it</button>
        ${comparable ? `<button class="btn btn-ghost sm" type="button" data-act="v-compare" data-id="${esc(v.id)}">Compare</button>` : ''}
        <button class="btn btn-ghost sm" type="button" data-version-restore data-act="v-restore" data-id="${esc(v.id)}">Bring back</button>
        ${PINNABLE.has(v.type) ? keep(v.id, 'Save a copy of this version') : ''}
      </div></li>`;
  }).join('');
  return `<section class="panel" aria-labelledby="versionHeading">${head}
    <ul class="rows" id="versions">
      <li class="now"><p class="row-top"><b>Current version</b><span>${timeHtml(a.contentUpdatedAt || a.updatedAt)}</span></p>${note(a.app && a.app.releaseNotes)}
        <div class="acts-row">${keep('', 'Save a copy of this version')}</div></li>
      ${rows}
    </ul>
    ${versions.length ? '' : '<p class="hint">Earlier versions show up here after you send a new one.</p>'}
    <details class="keep"><summary>${ic('chev')}Keeps the last ${plural(limit, 'version')}</summary>
      <label class="field"><span>Versions to keep, the current one included</span><select id="keepVersions" data-auto="1">${Array.from({ length: 10 }, (_, i) => `<option${limit === i + 1 ? ' selected' : ''}>${i + 1}</option>`).join('')}</select></label></details>
    ${said('versions')}
  </section>`;
}
function detailsHtml(a) {
  const fstate = a.frame === true ? 'on' : a.frame === false ? 'off' : 'auto';
  const frameable = a.type !== 'redirect' && !APP_TYPES.has(a.type);
  const pdfMode = (a.pdf && a.pdf.mode) || 'standard';
  const pdfDl = !(a.pdf && a.pdf.download === false);
  const option = (value, label, on) => `<option value="${value}"${on ? ' selected' : ''}>${label}</option>`;
  const canRegen = S.previewsAuto && AUTO_PREVIEW_TYPES.has(a.type) && !(a.preview && a.preview.source === 'upload') && !a.disabled;
  const projects = `<option value="">No project</option>` + allPaths().map((p) => option(esc(p), esc(projectName(p)), a.project === p)).join('');
  return `<form class="panel" id="detailForm" data-slug="${esc(a.slug)}" novalidate><h2>Details</h2>
    <div class="field"><label for="dProject">Project</label><div class="with-btn"><select data-f="project" data-auto="1" id="dProject">${projects}</select><button class="btn ib" type="button" data-act="newproj-here" aria-label="New project" title="New project">${ic('folder-plus')}</button></div></div>
    <div class="field"><span id="dTagsLbl">Tags</span><div class="tagbox" data-tags></div></div>
    ${a.type === 'image' ? `<label class="field"><span>What does the picture show? (optional)</span><input type="text" data-f="alt" maxlength="300" value="${esc(a.alt || '')}"></label><p class="hint">Read out to somebody who cannot see it. Without it, they hear “Picture without a description” and the title.</p>` : ''}
    ${APP_TYPES.has(a.type) ? `<label class="field"><span>Release notes for testers</span><textarea data-f="releaseNotes" rows="5" maxlength="4000" placeholder="What changed in this build">${esc(a.app && a.app.releaseNotes || '')}</textarea></label>` : ''}
    <details class="more-set"><summary>${ic('chev')}${a.type === 'image' ? 'Toolbar and link preview' : frameable ? 'Toolbar, link preview and picture' : 'Link preview and picture'}</summary>
      <div>
      ${frameable ? `<fieldset><legend>Toolbar over the page</legend><div class="seg" role="radiogroup" aria-label="Toolbar over the page">${[['auto', 'Usual'], ['on', 'On'], ['off', 'Off']].map(([k, l]) => `<label><input type="radio" name="dFrame" data-auto="1" value="${k}"${fstate === k ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div><p class="hint">The slim bar with the title, a theme switch and a download link. Usual is ${S.frame.enabled ? (S.frame.default ? 'on' : 'off') : 'off (turned off for every file)'}.</p></fieldset>` : ''}
      ${a.type === 'pdf' ? `<div class="row2"><label class="field"><span>PDF view</span><select data-f="pdfMode" data-auto="1">${option('standard', 'With controls', pdfMode === 'standard')}${option('presentation', 'A page at a time', pdfMode === 'presentation')}${option('minimal', 'The document only', pdfMode === 'minimal')}</select></label>
        <label class="field"><span>Download button</span><select data-f="pdfDl" data-auto="1">${option('on', 'Shown', pdfDl)}${option('off', 'Hidden', !pdfDl)}</select></label></div><p class="hint">Hiding the button is not protection: the file can still be saved.</p>` : ''}
      ${a.type !== 'redirect' || a.description || a.ogImage ? `<p class="hint">${esc(previewNote(a))}</p>
        <label class="field"><span>Line under the title in chat apps</span><input type="text" data-f="description" maxlength="300" value="${esc(a.description || '')}"></label>
        <label class="field"><span>Picture address for chat apps</span><input type="url" data-f="ogImage" value="${esc(a.ogImage || '')}" placeholder="https://example.com/card.png" autocapitalize="none" spellcheck="false"></label>` : ''}
      ${a.type === 'image' ? '' : `<div class="field"><span>Picture on this page and in your library</span><div class="acts-row">
        <button class="btn sm" type="button" data-act="pv-up">${ic('image')}${a.preview ? 'Replace picture' : 'Upload picture'}</button>
        ${canRegen ? `<button class="btn sm" type="button" data-act="pv-regen">${ic('refresh')}${a.preview ? 'Draw again' : 'Draw one'}</button>` : ''}
        ${a.preview ? `<button class="btn btn-ghost sm" type="button" data-act="pv-rm">Remove</button>` : ''}
      </div><span class="hint">PNG, JPEG or WebP, up to 2 MB.</span></div>`}
      <p class="hint">Made ${esc(fmtFull(a.createdAt))}.${a.contentUpdatedAt && a.contentUpdatedAt !== a.updatedAt ? ' Settings changed ' + esc(fmtFull(a.updatedAt)) + '.' : ''}</p>
      </div>
    </details>
    <p class="err" data-ferr role="alert"></p>
    <div class="form-foot" hidden><button class="btn" type="submit">Save changes</button><span class="hint">Not saved yet</span></div>
    ${said('details')}
  </form>`;
}
function rareHtml(a) {
  const row = (title, text, button) => `<li><p><b>${title}</b><span class="hint">${text}</span></p>${button}</li>`;
  const btn = (act, label, cls) => `<button class="btn sm${cls || ''}" type="button" data-act="${act}">${label}</button>`;
  return `<details class="panel rare"><summary>${ic('chev')}Turn off, rename or delete</summary>
    <ul class="rows">
      ${row('Rename link', 'The address changes. The old one stops opening.', btn('rename', 'Rename link'))}
      ${row(a.disabled ? 'Turn on' : 'Turn off', a.disabled ? 'The link works again.' : 'Its link will not open until you turn it on. ' + MAY_STILL(), btn('toggle', a.disabled ? 'Turn on' : 'Turn off'))}
      ${row('Duplicate', 'A second file with its own link.', btn('dup', 'Duplicate'))}
      ${row('Move to Trash', 'You can bring it back for 30 days.', btn('trash', 'Move to Trash'))}
      ${row('Delete for good', 'No way back after a few seconds.', btn('delete', 'Delete for good', ' btn-danger'))}
    </ul></details>`;
}

function paintFile(a) {
  qs('#vFile [data-part="crumbs"]').innerHTML = crumbsHtml(a.project);
  put('yes', yesHtml(a));
  put('status', statusHtml(a));
  put('head', headHtml(a));
  syncTitle();
  put('link', linkHtml(a));
  put('fresh', freshHtml(a));
  if (put('shot', shotHtml(a))) wirePreviews(qs('#vFile [data-part="shot"]'));
  put('access', accessHtmlOf(a));
  put('notes', notesHtml());
  put('pins', pinsHtml());
  put('versions', versionsHtml(a));
  if (put('details', detailsHtml(a))) wireTags(a);
  put('rare', rareHtml(a));
  syncSaves();
  // Buttons that a paused or closed server refuses look off and say why.
  if (typeof syncBlocked === 'function') syncBlocked();
  if (S.showFeedback === a.slug && Array.isArray(FILE.notes)) {
    S.showFeedback = '';
    // A yes is at the top of the page, where the person already is. Anything else is under Answers.
    const yes = qs('#yesHead');
    if (yes) yes.focus({ preventScroll: true });
    else focusPart('notesHead');
  }
  // Once everything above the field is in, or it would be pushed out of view. After the page's own
  // placing of the focus.
  if (S.showAlt === a.slug && FILE.versions && FILE.pins && FILE.notes) { S.showAlt = ''; setTimeout(focusAlt); }
}
// A long title stops at three lines, with the rest one press away.
function syncTitle() {
  const h = qs('#vFile #dTitle'), more = qs('#vFile [data-act=title-full]');
  if (h && more) more.hidden = !FILE.fullTitle && h.scrollHeight <= h.clientHeight + 1;
}
addEventListener('resize', syncTitle);
document.fonts?.ready.then(syncTitle);
const repaint = () => { const a = current(); if (a && !$('vFile').hidden) paintFile(a); };
function focusPart(id) {
  const el = qs('#' + id);
  if (!el) return;
  el.scrollIntoView({ block: 'start', behavior: reduced() ? 'auto' : 'smooth' });
  el.focus({ preventScroll: true });
}
// A button shows only when there is something to save, and leaving asks while there is.
function syncSaves() {
  const v = $('vFile');
  const typed = new Set(typedFields(v).map((f) => f.dataset.f));
  const show = (sel, on) => { const el = qs(sel, v); if (el) el.hidden = !on; };
  show('[data-act="set-password"]', typed.has('password') || (FILE.pending === 'password'));
  show('#detailForm .form-foot', ['releaseNotes', 'description', 'ogImage', 'alt'].some((k) => typed.has(k)));
  // A date on its way to the server is not unsaved work.
  if (FILE.savingEnd) { typed.delete('expires'); typed.delete('expTime'); }
  S.detailDirty = typed.size > 0;
}
function wireTags(a) {
  const box = qs('#vFile [data-tags]');
  const editor = makeTagInput(box, a.tags || [], 'dTagsLbl');
  // Tags save themselves as soon as a chip comes or goes.
  new MutationObserver(() => {
    const live = current();
    if (!live || !box.isConnected) return;
    const tags = qsa('.tagchip', box).map((c) => c.textContent.trim());
    if (tags.join() !== (live.tags || []).join()) change(live, 'details', { tags: editor.get() });
  }).observe(box, { childList: true });
}

// What this page knows beyond the list: versions, pinned copies and answers.
async function loadFile(a) {
  const key = FILE.key;
  const still = () => FILE.key === key && FILE.slug === a.slug;
  const jobs = [];
  FILE.readingVersions = a.type === 'zip' ? null : api('GET', fileApi(a, '/versions'));
  if (FILE.readingVersions) jobs.push(FILE.readingVersions.then((r) => {
    if (!still()) return;
    FILE.versions = r.ok ? r.data : { error: errText(r, 'Could not read the versions') };
    repaint();
  }));
  if (PINNABLE.has(a.type)) jobs.push(api('GET', fileApi(a, '/pins')).then((r) => {
    if (!still()) return;
    // Not loaded is not none: the panel says so, and the button to pin stays.
    FILE.pins = r.ok ? r.data.pins : { failed: true };
    FILE.pinList = r.ok ? r.data : null;
    repaint();
  }));
  else FILE.pins = null;
  jobs.push(api('GET', fileApi(a, '/feedback')).then((r) => {
    if (!still()) return;
    const wasOpen = Array.isArray(FILE.notes);
    // With no answers on record there is nothing to say about a list that did not arrive.
    FILE.notes = r.ok ? r.data.responses : !a.feedbackCount ? [] : { error: errText(r, 'Could not read the answers') };
    FILE.yes = (r.ok && r.data.yes) || '';
    if (r.ok) a.feedbackCount = r.data.responses.length;
    if (r.ok) noteYes(a);
    FILE.key = fileKey(a);
    repaint();
    if (r.ok) openedAnswers(a, r.data, wasOpen);
  }));
  await Promise.all(jobs);
}
// The card says a yes that stands, so it hears of one as soon as this page does.
function noteYes(a) {
  const live = bySlug(a.slug), n = FILE.notes.find((x) => x.id === FILE.yes);
  if (!live) return;
  if (n) live.yes = { savedAt: n.savedAt, ...(n.name && { by: n.name }) };
  else delete live.yes;
}
const fileKey = (a) => [a.createdAt, a.updatedAt, a.feedbackCount || 0].join(' ');
// The answers are on the screen, so the owner has read them, on every device. A tab nobody is
// looking at has read nothing: coming back to it loads the file again.
function openedAnswers(a, { responses, unread }, wasOpen) {
  if (!unread || document.hidden) return;
  const fresh = responses.slice(-unread);
  // Arrived while the page was open, maybe far below where the owner is. A yes has its flame.
  if (wasOpen && fresh.some((n) => !FILE.unseen.has(n.id) && n.decision !== 'looks-good')) toast('A new answer is here, under Answers.');
  for (const n of fresh) FILE.unseen.add(n.id);
  repaint();
  const at = responses[responses.length - 1].createdAt;
  api('POST', fileApi(a, '/feedback/seen'), { read: at, cheered: at }).then((r) => {
    if (!r.ok) return;
    const live = bySlug(a.slug);
    if (live && !r.data.unread) delete live.answers;
    syncAnswers();
  });
}
// The round a link is, by the name the owner knows it.
const roundName = (name) => /^Round \d+$/.test(name) ? name : '“' + name + '”';
const roundOf = (pinName, pinnedAt) => pinName ? roundName(pinName) : 'the link made ' + pinTimeFmt.format(new Date(pinnedAt));
// The same link in a sentence about who has it: by the name its reader typed, when they typed one.
const linkOf = (reader, pinName, pinnedAt) => reader ? reader + '’s link' : roundOf(pinName, pinnedAt);
const startOfSentence = (words) => words.replace(/^./, (c) => c.toUpperCase());
// "the version from Dec 24", or the time of day for one from today. In the page's own format.
const clockFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
function versionFrom(savedAt) {
  const at = new Date(savedAt);
  return 'the version from ' + (dayOf(at) === dayOf(new Date()) ? clockFmt.format(at) + ' today' : fmtDate(savedAt));
}
// What the link of an answer shows beside a new version. `pins` are the links still open.
function answeredLinkSays(n, pins, verb, revision) {
  const name = startOfSentence(linkOf(n.name, n.pinName, n.pinnedAt));
  if (!Array.isArray(pins)) return name + ' does not move to a newer version.';
  const pin = pins.find((p) => p.id === n.pinId);
  if (!pin) return name + ' has ended.';
  return name + (pin.revision === revision ? ' shows this same version.' : ' ' + verb + ' ' + versionFrom(pin.savedAt) + '.');
}
// The pinned links that stay behind a new version published without an answer. `again` is the one
// reader to ask again, when there is just one and they signed.
function leftBehind(slug, pins, revision) {
  const older = pins.filter((p) => p.revision !== revision);
  if (!older.length) return null;
  const notes = FILE.slug === slug && Array.isArray(FILE.notes) ? FILE.notes : [];
  const reader = (p) => [...notes].reverse().find((n) => n.pinId === p.id && n.name)?.name || '';
  if (older.length > 1) return { again: '', after: '', says: 'The ' + older.length + (older.every((p) => p.feedback) ? ' review' : '') + ' links still show earlier versions.' };
  const again = reader(older[0]);
  return { again, after: older[0].name, says: startOfSentence(linkOf(again, older[0].name, older[0].createdAt)) + ' still shows the old one.' };
}
// The answer that was pressed first, then what the other links still wait for: changes asked about
// the version on the screen, unless the same link has said "Looks good" since.
function askedHtml(revision, asked) {
  const waiting = FILE.notes.filter((n, i) => n.id !== asked.id && n.revision === revision && n.decision !== 'looks-good'
    && !FILE.notes.slice(i + 1).some((later) => later.pinId === n.pinId && later.decision === 'looks-good')).reverse();
  const one = (n) => `<p class="nv-who">${[n.name ? 'Signed <bdi>' + esc(n.name) + '</bdi>' : '', n.revision === revision ? '' : 'About ' + esc(versionFrom(n.savedAt))].filter(Boolean).join(' ·&nbsp;')}</p>
    ${n.note ? `<blockquote dir="auto">${esc(n.note)}</blockquote>` : '<p>They did not write what to change.</p>'}`;
  const also = waiting.length ? `<h3>Also waiting</h3><ul>${waiting.map((n) => `<li><p><b dir="auto">${esc(startOfSentence(roundOf(n.pinName, n.pinnedAt)))}</b></p>${one(n)}</li>`).join('')}</ul>` : '';
  return `<aside class="nv-words" aria-label="What was asked" tabindex="0"><h3 dir="auto">${esc(startOfSentence(roundOf(asked.pinName, asked.pinnedAt)))} asked for changes</h3>${one(asked)}${also}
    <p class="hint">From someone with the review link. Names are not checked.</p></aside>`;
}
// After "Needs changes", the client's words about the version on the screen, newest first.
function wantedChanges(a, revision) {
  if (FILE.slug !== a.slug || !Array.isArray(FILE.notes)) return '';
  const about = FILE.notes.filter((n) => n.revision === revision && n.decision !== 'looks-good');
  if (!about.some((n) => n.decision === 'needs-changes')) return '';
  const words = about.filter((n) => n.note).reverse().slice(0, 3);
  return `<aside class="nv-words" aria-label="What your client wrote"><h3>Your client asked for changes</h3>
    ${words.map((n) => `<blockquote dir="auto">${esc(n.note)}</blockquote>`).join('') || '<p>They did not write what to change.</p>'}
    <p class="hint">From someone with the review link. Names are not checked.</p></aside>`;
}
async function reloadFile() {
  await loadData();
  FILE.key = '';
  renderAll();
}

function renderDetail(slug) {
  const v = $('vFile');
  const a = bySlug(slug);
  if (!S.loaded || !a) {
    FILE.slug = '';
    S.detailDirty = false;
    // A tool may have published it after this page was loaded, so the server is asked once.
    const look = S.loaded && !(SOUGHT.slug === slug && (SOUGHT.busy || Date.now() - SOUGHT.at < 5000));
    if (look) {
      Object.assign(SOUGHT, { slug, busy: true });
      loadData().finally(() => {
        Object.assign(SOUGHT, { busy: false, at: Date.now() });
        if (S.route.name === 'file' && S.route.slug === slug) renderAll();
      });
    }
    v.innerHTML = !S.loaded || (SOUGHT.slug === slug && SOUGHT.busy)
      ? crumbsHtml(null) + (S.loadError ? loadErrorHtml() : `<div class="skel file-skel"></div>`)
      : crumbsHtml(null) + `<div class="empty-desk"><h1>Nothing at this address</h1><p>No file is called “${esc(slug)}”. It may have been renamed or deleted.</p><a class="btn" href="#library">${ic('back')}Back to the library</a></div>`;
    return;
  }
  if (FILE.slug !== slug || !qs('.detail', v)) {
    Object.assign(FILE, { slug, key: '', versions: null, pins: null, pinList: null, notes: null, yes: '', fresh: '', again: '', after: '', revised: null, msg: {}, titling: false, pending: '', unseen: new Set(), fullTitle: false, password: '', justOff: null });
    S.detailDirty = false;
    const part = (...names) => names.map((n) => `<div data-part="${n}"></div>`).join('');
    v.innerHTML = `${part('crumbs')}<div class="detail"><div class="lift"><div class="lift-in">${part('yes', 'status', 'head', 'link', 'fresh', 'shot')}</div></div>
      <div class="side">${part('access', 'notes', 'pins', 'versions', 'details', 'rare')}</div></div>`;
  }
  const key = fileKey(a);
  if (FILE.key !== key) { FILE.key = key; loadFile(a); }
  paintFile(a);
}
addEventListener('hashchange', () => { const r = parseRoute(); if (r.name !== 'file' || r.slug !== FILE.slug) FILE.slug = ''; });
// Coming back to the tab: another browser, a tool or a reviewer may have been here.
// lookAgain() asks for the list with no-cache, so an unchanged one costs a 304, and redraws this page
// when the file changed or left. A read begun before this moment, such as a hidden tab's, is not
// taken as the answer. The file's versions, links and answers are then read again, unless that
// redraw already did. A list that does not arrive leaves the page as it was. Trash is counted again
// while the sidebar hides it, or when the last count failed.
document.addEventListener('visibilitychange', async (e) => {
  // A page that says its file is missing looks too: the file may be back.
  if (document.hidden || document.body.dataset.state !== 'app' || S.route.name !== 'file') return;
  const { slug, key } = FILE;
  if (!S.trashCount || S.trashUnsure) countTrash();
  if (!await lookAgain(true, e.timeStamp)) return;
  if (S.route.name === 'file' && FILE.slug === slug && FILE.key === key && current()) { FILE.key = ''; renderAll(); }
});

// ---------------------------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------------------------
// What the server did not do, and how the file is instead. No words of the server's own: they do
// not say either.
function notSaved(a, body) {
  const is = a.visibility === 'password' ? 'behind its password' : (a.visibility || 'public');
  if ('visibility' in body) {
    if (body.visibility === 'password') return a.visibility === 'password' ? 'Could not change the password. The old one still works.' : 'Could not protect it with a password. It is still ' + is + '.';
    return 'Could not make it ' + body.visibility + '. It is still ' + is + '.';
  }
  if ('expiresAt' in body) return 'Could not change the end date. ' + (a.expiresAt ? 'It still ends on ' + fmtDate(a.expiresAt, true) + '.' : 'It still has no end date.');
  if ('rotateToken' in body) return 'Could not change the link. The links you sent still work.';
  if ('title' in body) return 'Could not change the title. It is as it was.';
  if ('project' in body) return 'Could not move it. It is still in ' + (a.project ? pathLabel(a.project) : 'no project') + '.';
  if ('tags' in body) return 'Could not save the tags. They are as they were.';
  if ('frame' in body) return 'Could not change the toolbar. It is as it was.';
  if ('pdf' in body) return 'Could not change the PDF view. It is as it was.';
  return 'Could not save this. The file is as it was.';
}
// Whether the file already is what was asked for. Asked when the answer was lost on the way.
function isSaved(a, body, before) {
  return Object.entries(body).every(([k, v]) => {
    if (k === 'rotateToken' || k === 'password') return false;
    if (k === 'undo') return true;
    if (k === 'releaseNotes') return ((a.app && a.app.releaseNotes) || '') === v;
    if (k === 'visibility') return (a.visibility || 'public') === v && (v !== 'password' || before.visibility !== 'password');
    if (k === 'expiresAt') return (a.expiresAt || null) === (v || null);
    if (k === 'tags') return (a.tags || []).join() === v.join();
    if (k === 'pdf' || k === 'frame') return JSON.stringify(a[k] ?? null) === JSON.stringify(v);
    return (a[k] || '') === (v || '');
  });
}
const whyFile = (r, typed, a, body) => {
  if (r.data.code === 'changed_elsewhere') return 'This file was changed somewhere else. Nothing was saved.' + (typed ? ' What you typed is still here.' : ' This is how it is now.');
  const kept = typed ? ' What you typed is still here.' : '';
  if (r.status >= 500) return notSaved(a, body) + kept + ' Try again.';
  if (r.status === 404) return 'It is no longer at this address.';
  return errText(r, notSaved(a, body));
};
// One change to this file. The server refuses it when the file moved on since the page read it;
// then the list is read again and the page says so. `quiet` when a message says what changed, so that
// it is not also called "Saved".
async function change(a, part, body, typed, quiet) {
  say(part, 'Saving…');
  const item = { a: { ...a } };
  await sendChanges([item], { patch: () => body });
  let r = item.result, lost = '';
  // No answer, or a broken one, does not say whether it was saved. The list does.
  if (!r.ok && (r.status === 0 || r.status >= 500)) {
    const read = await loadData();
    const live = read && bySlug(a.slug);
    if (live && isSaved(live, body, a)) r = { ok: true, status: 200, data: {} };
    else if (r.status === 0) lost = live && !('rotateToken' in body) && !('password' in body)
      ? notSaved(live, body) + (typed ? ' What you typed is still here.' : '') + ' Check your connection, then try again.'
      : 'No answer from the server, so it is not known whether this was saved. Check your connection, then look again.';
  }
  if (r.ok) {
    const live = bySlug(body.slug || a.slug);
    if (live && 'releaseNotes' in body) { live.app = { ...live.app, releaseNotes: body.releaseNotes || undefined }; delete live.releaseNotes; }
    FILE.msg[part] = quiet ? null : { ok: 'Saved' };
    setTimeout(() => { if (FILE.msg[part] && FILE.msg[part].ok) { say(part, ''); } }, 4000);
  } else {
    FILE.msg[part] = { bad: lost || whyFile(r, typed, a, body) };
    if (r.data.code === 'changed_elsewhere' || r.status === 404) await loadData();
    repaintPart(part);
  }
  deriveProjects();
  renderAll();
  return r;
}
let arrowing = false;
// The choice saves itself, so a shared project is confirmed before it does.
async function setProject(a, to) {
  if (widens([a], to) && !(await confirmDlg('Move into a shared project?', widens([a], to), 'Move'))) {
    repaintPart('details');
    repaint();
    setTimeout(() => qs('#dProject')?.focus(), 30);
    return;
  }
  change(a, 'details', { project: to });
}
// The message with the Undo of the last access change, which a new choice makes out of date.
let accessUndo = null;
async function setAccess(a, vis) {
  const was = a.visibility || 'public';
  FILE.pending = vis === 'password' && was !== 'password' ? 'password' : '';
  if (FILE.pending || vis === was) {
    repaint();
    // Arrows walk through the choices: a field that took the focus would stop them halfway.
    if (vis === 'password' && !arrowing) qs('#dPassword')?.focus();
    return;
  }
  // A choice that was not taken goes back, and the focus with it, also after the dialog's own return.
  const no = () => { repaintPart('access'); repaint(); setTimeout(() => qs('#vFile input[name=dVis]:checked')?.focus(), 30); };
  if (vis === 'public' && !(await confirmDlg('Make ' + nameOf(a) + ' public?', 'Anyone with the address can open it.' + (was === 'private' ? publicAgain([a]) : ''), 'Make public'))) return no();
  if (vis === 'private' && was === 'password' && !(await confirmDlg('Stop using the password?', 'The address and password you sent will stop opening the file. ' + MAY_STILL() + ' Send those people a private link instead.', 'Make private'))) return no();
  const toasted = (was === 'public' && vis === 'private') || (was === 'private' && vis === 'public');
  const r = await change(a, 'access', { visibility: vis }, false, toasted);
  if (r.ok) accessUndo?._done('dismiss');
  // Undo puts back what was. After "Now public" that includes the private links already sent.
  const undo = (body, words) => ({ action: async () => {
    const live = current();
    if (!live || live.slug !== a.slug) return;
    const back = await change(live, 'access', body, false, !!words);
    if (back.ok && words) toast(words(back.data));
  } });
  if (r.ok && was === 'public' && vis === 'private') {
    accessUndo = toast('Now private. Links you sent before do not open any more. Copy a new one.', undo({ visibility: 'public' }, () => 'Public again. Anyone with the address can open it.'));
  } else if (r.ok && was === 'private' && vis === 'public') {
    accessUndo = toast('Now public. Anyone with the address can open it.', undo({ visibility: 'private', undo: true },
      (data) => data.linksRestored ? 'Private again. The links you sent work again.' : 'Private again. Links you sent before do not open. Copy a new one.'));
  }
}
const underField = (id, text) => { const el = qs('#' + id); if (el) el.textContent = text; };
async function setPassword(a) {
  const input = qs('#dPassword');
  if (!input.value) { underField('dPasswordErr', 'Type a password first.'); input.focus(); return; }
  const password = input.value;
  const r = await change(a, 'access', { visibility: 'password', password }, true);
  if (!r.ok) return;
  accessUndo?._done('dismiss');
  // Held in this page only, so both can be copied once while it is still known.
  FILE.password = password;
  const next = qs('#dPassword');
  if (next) next.value = '';
  FILE.pending = '';
  repaint();
  if (openWithout()) announce(openWithout());
  qs('#vFile [name=dVis][value=password]')?.focus();
}
async function setEnd(a, days) {
  const day = qs('#vFile [data-f=expires]'), time = qs('#vFile [data-f=expTime]');
  let iso;
  if (days !== undefined) iso = days ? endOfDay(isoDay(days)) : null;
  else {
    if (!day.value && time.value) { underField('dEndErr', 'Choose a date for this time, or press Never.'); day.focus(); return; }
    iso = day.value ? endOfDay(day.value, time.value) : null;
    if (iso && Date.parse(iso) <= Date.now()) { underField('dEndErr', 'That has already passed. Pick a later day or time.'); day.focus(); return; }
  }
  // What was typed is dropped only once it is saved, or when a preset takes its place.
  const fields = [day, time].filter(Boolean);
  if (days !== undefined) for (const f of fields) f.value = f.defaultValue;
  const was = a.expiresAt || null;
  if (days === undefined && iso === was) return;
  FILE.savingEnd = true;
  syncSaves();
  // One save at a time, each on top of what the one before it wrote.
  const typed = days === undefined;
  const r = await (FILE.endSave = Promise.resolve(FILE.endSave).then(() => change(current() || a, 'access', { expiresAt: iso }, typed, typed)));
  FILE.savingEnd = false;
  if (!r.ok) return syncSaves();
  if (a.visibility === 'private') say('access', (typed ? '' : 'Saved. ') + 'Links you copied earlier keep their own end.');
  for (const f of qsa('#vFile [data-f=expires], #vFile [data-f=expTime]')) f.value = f.defaultValue;
  syncSaves();
  // A date typed and left was saved without a press, so it can be taken back.
  if (days === undefined) toast(iso ? 'It ends on ' + fmtFull(iso) + '.' : 'It has no end date now.', { action: () => { const live = bySlug(a.slug); if (live) change(live, 'access', { expiresAt: was }); } });
}
// The date and time are one field: leaving the pair saves what was typed in it.
function endLeft() {
  const a = current(), day = qs('#vFile [data-f=expires]'), time = qs('#vFile [data-f=expTime]');
  if (!a || !day || (day.value === day.defaultValue && time.value === time.defaultValue && !day.validity.badInput && !time.validity.badInput)) return;
  if (day.validity.badInput || time.validity.badInput) return underField('dEndErr', 'That is not a whole date.');
  setEnd(a);
}
async function saveTitle(a, form) {
  const title = qs('input', form).value.trim();
  const done = () => { FILE.titling = false; qs('#vFile [data-part=head] [data-f]')?.remove(); repaintPart('head'); repaint(); qs('#dTitle')?.focus(); };
  if (!title || title === titleOf(a)) return done();
  const r = await change(a, 'title', { title }, true);
  if (r.ok) done();
  else qs('#vFile [data-f=title]')?.focus();
}
function linkBox(a, url, note, words = liveWords(a, url)) {
  const box = document.createElement('div');
  box.innerHTML = `<div class="linkchip"><code title="${esc(url)}">${linkChipText(url)}</code><button class="btn sm" type="button">${ic('copy')}${words}</button></div><p class="cstate" role="status"></p>`;
  qs('button', box).addEventListener('click', () => copyText(url).then((ok) => {
    const st = qs('.cstate', box);
    st.className = 'cstate ' + (ok ? 'ok' : 'bad');
    st.textContent = ok ? note : 'Could not copy; select the link by hand.';
    if (!ok) copyByHand(url);
  }));
  return box;
}
// Said before a change that ends the pinned copies, and only when there are some. The same words as
// pinsMayEnd() in changes.js.
function pinsEndText() {
  // Not loaded is not none: what could end is still said.
  if (FILE.pins?.failed) return ' This also ends your review links and saved copies for good.';
  const pins = Array.isArray(FILE.pins) ? FILE.pins : [];
  return pins.length ? ' This also ends ' + pinsCalled(pins) + ' for good.' : '';
}
async function changeLink(a) {
  const body = 'Old links will stop opening. ' + MAY_STILL() + pinsEndText()
    + (a.visibility === 'password' ? ' The address and the password stay.' : ' The file stays, and you get a new link to send.');
  if (!(await confirmDlg('Change the link of ' + nameOf(a) + '?', body, 'Change link', true))) return;
  const r = await change(current() || a, 'access', { rotateToken: true });
  if (!r.ok) return;
  // A file with an end date gets a link that lasts until then, which the change's own answer does not.
  // For a password file the answer is the plain address, which still asks for the password.
  const url = linkDaysFor(a) ? await mintLink(current() || a).catch(() => r.data.url) : r.data.url;
  ask({ title: 'The link is new', body: a.visibility === 'password' ? 'Old links and browsers need the password again. The address still asks for it.' : 'The old links no longer open. Send this one. It is not copied yet.', node: linkBox(a, url, copyMessage(a, url)), noOk: true, cancelText: 'Done' });
}
async function renameSlug(a) {
  if (S.detailDirty) return toast('Save or clear what you typed first.', { error: true });
  const v = await ask({ title: 'Rename the link of ' + nameOf(a) + '?', body: 'Every link already sent, printed or made into a QR code to ' + hostOf() + '/a/' + a.slug + ' will stop opening. ' + MAY_STILL() + pinsEndText(),
    input: { label: 'New end of the link', value: a.slug, mono: true, address: true, hint: hostOf() + '/a/…' }, okText: 'Rename link', danger: true,
    validate: async (x) => {
      const s = x.trim();
      if (s === a.slug) return 'The link already ends like that.';
      if (!SLUG_RE.test(s)) return 'Use 3 to 64 lowercase letters, numbers and dashes, starting with a letter or number.';
      const item = { a: { ...a } };
      await sendChanges([item], { patch: () => ({ slug: s }) });
      const r = item.result;
      if (r.ok) return '';
      if (r.data.code === 'name_taken') return 'Another file’s link already ends like that.';
      if (r.data.code === 'changed_elsewhere') { await loadData(); return 'This file was changed somewhere else. Close this and look, then try again.'; }
      return errText(r, 'Could not rename the link');
    } });
  if (v === null) return;
  const s = v.trim();
  const rank = S.rank.get(a.slug);
  forget(a.slug, s);
  S.rank.set(s, rank);
  FILE.slug = '';
  await loadData();
  go('#a/' + encodeURIComponent(s));
  toast('The address is now /a/' + s + '.');
}
async function deleteFile(a) {
  if (!(await confirmDlg('Delete ' + nameOf(a) + ' for good?', 'The link stops opening for everyone and the file is removed' + (Array.isArray(FILE.pins) && FILE.pins.length ? ', with ' + pinsCalled(FILE.pins) : '') + '. ' + MAY_STILL() + ' You can undo for a few seconds.', 'Delete for good', true))) return;
  S.detailDirty = false;
  const back = a.project ? projHash(a.project) : '#library';
  const row = deleteLater([a]);
  go(back);
  const u = row && qs('[data-u]', row);
  if (u) setTimeout(() => u.focus(), 60);
}

// ---------------------------------------------------------------------------------------------
// New version: the button, or a file dropped anywhere on the page. The link never changes.
// ---------------------------------------------------------------------------------------------
const GUARD_LABEL = 'Keep the current build if this one cannot be installed';
const GUARD_HINT = {
  ipa: 'Checks the signing profile, and that the server uses HTTPS. It does not check the devices, the signature or the iOS version.',
  aab: 'Checks that an installable APK can be made from the bundle.',
};
function guardBox(type, on) {
  const label = document.createElement('label');
  label.className = 'radio-card';
  label.innerHTML = `<input type="checkbox"${on ? ' checked' : ''}><div><b>${GUARD_LABEL}</b><span></span></div>`;
  const set = (ext) => { label.hidden = !GUARD_HINT[ext]; qs('span', label).textContent = GUARD_HINT[ext] || ''; };
  set(type);
  return { el: label, set, on: () => !label.hidden && qs('input', label).checked };
}
// The server names a route; a person has a box to untick.
function guardProblem(r) {
  return r.data.code === 'build_not_installable' ? errText(r).replace('Send it to the /app route without /installable', 'Untick “' + GUARD_LABEL + '”') : '';
}
// A zipped site has no versions: the next one takes its place, so the old one is offered first.
function notKeptBox(a) {
  const box = document.createElement('div');
  box.className = 'not-kept';
  box.innerHTML = `<p><b>The site there now is not kept.</b> Download it first.</p><button class="btn sm" type="button">${ic('download')}Download</button>`;
  qs('button', box).addEventListener('click', (e) => downloadFile(a, e.currentTarget));
  return box;
}
const acceptFor = (a) => APP_TYPES.has(a.type) ? [...APP_TYPES].map((t) => '.' + t).join(',')
  : a.type === 'zip' ? '.zip' : a.type === 'pdf' ? '.pdf,application/pdf' : a.type === 'image' ? PICTURE_ACCEPT.join(',') : '.html,.htm,.jsx,.tsx,.md,.markdown,.bpmn';
// Why this file cannot be the next version of that one, or ''.
function wrongFile(a, file) {
  const type = TYPE_BY_EXT[extOf(file.name)];
  if (APP_TYPES.has(a.type)) return APP_TYPES.has(type) ? '' : 'Choose an app build (APK, AAB, IPA, DMG, PKG, MSIX or DEB).';
  if (a.type === 'zip') return type === 'zip' ? '' : 'Choose a zipped site (.zip).';
  if (a.type === 'pdf') return type !== 'pdf' ? 'Choose a PDF.' : file.size > PDF_MAX_BYTES ? 'That PDF is over the 7 MB limit.' : '';
  if (a.type === 'image') return type !== 'image' ? 'Choose a PNG, JPEG, WebP or GIF picture.' : file.size > IMAGE_MAX_BYTES ? 'That picture is over the 7 MB limit.' : '';
  return TEXT_TYPES.has(type) ? '' : 'Choose an HTML, Markdown, React or BPMN file.';
}
// Answers true once the new version is live. `to` is a redirect's new target, when it was typed already.
// `asked` is the answer whose "Publish a revision" was pressed. `compare` opens on the live version
// beside `dropped`, after a send that could not be confirmed. `check` asks at once what became of the last one.
const versionKeyOf = (a) => a.slug + '|' + a.createdAt;
async function newVersion(a, dropped, to, asked, compare, check) {
  if (a.type === 'redirect') return retarget(a, to);
  if (S.limits.mode && S.limits.mode !== 'active') return toast(publishBlock(), { error: true });
  const app = APP_TYPES.has(a.type), zip = a.type === 'zip', text = !app && !zip && !isBinary(a.type);
  // The version the page shows now. A new one made elsewhere since is refused, not overwritten.
  // Asked from a card, there is no page to have read it: the server is asked.
  let revision = FILE.slug === a.slug ? currentRevision() : undefined;
  if (!app && !zip && revision === undefined) {
    // A second read could pick up an edit made after the owner pressed New version.
    const pending = FILE.slug === a.slug && !FILE.versions && FILE.readingVersions;
    // On a slow line this takes a while. The button says so, and takes no second press.
    const free = dropped ? () => {} : busy(pressed, 'Opening…');
    const r = await (pending || api('GET', fileApi(a, '/versions')));
    free();
    if (!r.ok) return toast(errText(r, 'Could not read the file. Try again'), { error: true });
    revision = r.data.revision;
  }
  const createdAt = a.createdAt;
  const box = document.createElement('div');
  box.innerHTML = `<div class="drop nv-drop">${ic('upload')}<p class="picked" hidden></p><p class="hint">${TOUCH ? 'Pick the new file' : 'Drag the new file here, or'}</p><label class="btn sm"><input type="file" class="sr" accept="${acceptFor(a)}">Choose a file</label></div>
    ${text ? `<details class="paste"><summary>${ic('chev')}Paste the text instead</summary><label class="field"><span>New text</span><textarea rows="6" spellcheck="false"></textarea></label></details>` : ''}
    ${app ? `<label class="field"><span>Release notes for testers (optional)</span><textarea rows="4" maxlength="4000" placeholder="What changed in this build"></textarea></label>` : ''}
    <p class="hint kept">${asked ? esc(answeredLinkSays(asked, FILE.pins, 'keeps showing')) + ' The live link will show the new one.' : 'The link and who can open it stay as they are.'}${zip ? '' : ' The version there now is kept under Versions.'}</p>
    <p class="hint progress" role="status"></p>
    <div class="conflict unconfirmed" role="alert" hidden><p><b>${UNCONFIRMED}</b></p><button class="btn sm" type="button">Check this version</button></div>
    <div class="conflict changed" role="alert" hidden><p><b>This file was changed somewhere else.</b> Nothing was sent. What you chose is still here.</p><button class="btn sm" type="button">See the other version</button><div class="theirs"></div></div>`;
  const wanted = asked ? askedHtml(revision, asked) : text || isBinary(a.type) ? wantedChanges(a, revision) : '';
  if (wanted) {
    const mine = document.createElement('div');
    mine.className = 'nv-mine';
    mine.append(...box.childNodes);
    box.innerHTML = wanted;
    box.append(mine);
    box.className = 'nv-split';
  }
  const paste = qs('.paste textarea', box);
  const input = qs('input[type=file]', box), picked = qs('.picked', box), drop = qs('.drop', box);
  const notes = app ? qs('textarea', box) : null;
  const conflict = qs('.changed', box), unconfirmed = qs('.unconfirmed', box), progress = qs('.progress', box);
  const guard = app ? guardBox('', false) : null;
  if (guard) qs('.kept', box).before(guard.el);
  if (zip) qs('.kept', box).before(notKeptBox(a));
  let file = null, pick = 0;
  // What was typed is kept in this tab until it is published, also through a reload or a new sign-in
  // (drafts.js). `held` is what was kept last time and has not been put back.
  const draftId = versionDraftId(a);
  let held = readDraft(draftId), line = null;
  const unkeptLine = document.createElement('p');
  unkeptLine.className = 'unkept';
  unkeptLine.setAttribute('role', 'status');
  unkeptLine.hidden = true;
  unkeptLine.innerHTML = '<span></span><button class="btn sm" type="button">Copy text</button>';
  qs('.kept', box).before(unkeptLine);
  qs('button', unkeptLine).addEventListener('click', (e) => copyInto(e.currentTarget, UNKEPT.get(draftId), 'Copy text'));
  const keep = () => {
    const text = paste?.value.trim() ? paste.value : held?.text || '';
    const said = notes?.value.trim() ? notes.value : held?.notes || '';
    const fileName = file?.name || held?.fileName || '';
    if (text || said || fileName) keepDraft(draftId, { kind: 'version', slug: a.slug, createdAt: a.createdAt, name: titleOf(a), text, notes: said, fileName });
    else dropDraft(draftId);
    unkeptLine.hidden = !UNKEPT.has(draftId);
    if (!unkeptLine.hidden) qs('span', unkeptLine).textContent = unkeptSays(UNKEPT.get(draftId));
  };
  const letGo = () => { held = null; line?.remove(); line = null; };
  let resume = null;
  if (held && (held.text || held.notes || held.fileName)) {
    const words = [held.text ? 'Text you typed last time is still here.' : held.notes ? 'Release notes you typed last time are still here.' : '', held.fileName ? 'Choose ' + held.fileName + ' again.' : ''].filter(Boolean).join(' ');
    line = document.createElement('p');
    line.className = 'resume';
    line.innerHTML = `<span>${esc(words)}</span><span class="resume-acts">${held.text || held.notes ? '<button class="btn sm" type="button" data-resume>Resume</button>' : ''}<button class="btn sm btn-ghost" type="button" data-discard>Discard</button></span>`;
    (qs('.paste', box) || qs('.kept', box)).before(line);
    resume = qs('[data-resume]', line) && (() => {
      const d = held;
      letGo();
      if (paste && d.text) { paste.value = d.text; paste.closest('details').open = true; paste.focus(); }
      if (notes && d.notes) { notes.value = d.notes; notes.focus(); }
      keep();
    });
    qs('[data-resume]', line)?.addEventListener('click', resume);
    qs('[data-discard]', line).addEventListener('click', () => { letGo(); keep(); (qs('input[type=file]', box) || paste).focus(); });
  }
  for (const field of [paste, notes]) field?.addEventListener('input', () => { letGo(); keep(); });
  const take = (next) => {
    const mine = ++pick; // a later choice wins over a photo still being read
    if (next && needsJpeg(next)) {
      file = null;
      picked.hidden = false;
      picked.textContent = 'Reading the photo…';
      return void readyPictures([next]).then(([ready]) => { if (mine === pick) take(ready); });
    }
    file = next || null;
    picked.hidden = !file;
    picked.textContent = file ? file.name + ' ·\u00a0' + bytesText(file.size) : '';
    if (guard) guard.set(file ? extOf(file.name) : '');
    $('dAskErr').textContent = file ? wrongFile(a, file) : '';
    if (file && !wrongFile(a, file)) keep();
  };
  input.addEventListener('change', () => take(input.files[0]));
  for (const ev of ['dragenter', 'dragover']) drop.addEventListener(ev, (e) => { if (!hasFiles(e)) return; e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', (e) => { if (!hasFiles(e)) return; e.preventDefault(); drop.classList.remove('over'); take(e.dataTransfer.files[0]); });
  // Look first: only then is there a button to put your own over it.
  let waiting = false;
  // One press is one version. A send that got no answer keeps its id until it is known what became of
  // it, also when this dialog is closed or the session ends.
  const versionKey = versionKeyOf(a);
  let sent = UNSURE_VERSIONS.get(versionKey) || null, checking = false, was = a.contentUpdatedAt;
  const hold = (next) => {
    sent = next;
    if (next) next.absent = false;
    if (next) UNSURE_VERSIONS.set(versionKey, next); else UNSURE_VERSIONS.delete(versionKey);
    unconfirmed.hidden = !next;
  };
  unconfirmed.hidden = !sent;
  qs('button', unconfirmed).addEventListener('click', () => { checking = true; $('askForm').requestSubmit(); });
  // The box says it all; a red line under it would read as a second failure.
  const block = (words) => {
    waiting = true;
    conflict.hidden = false;
    qs('.theirs', conflict).textContent = '';
    if (words) {
      qs('p', conflict).innerHTML = words;
      qs('button', conflict).textContent = 'Compare versions';
    }
    setTimeout(() => { $('dAskErr').textContent = ''; $('dAskOk').disabled = true; qs('button', conflict).focus(); });
    return 'Nothing was sent.';
  };
  const changed = () => {
    hold(null);
    return block('<b>The live file changed.</b> We couldn’t confirm your version.');
  };
  qs('button', conflict).addEventListener('click', async (e) => {
    const done = busy(e.currentTarget, 'Loading…');
    await loadData();
    const live = bySlug(a.slug);
    const r = live && await api('GET', fileApi(a, '/versions'));
    done();
    const theirs = qs('.theirs', conflict);
    if (!live || !r.ok) { theirs.textContent = !live ? 'The file is no longer at this address.' : errText(r, 'The other version did not load. Press See the other version again'); return; }
    revision = r.data.revision;
    was = live.contentUpdatedAt;
    theirs.innerHTML = `<p class="hint">Changed ${esc(fmtFull(live.updatedAt))}.${r.data.limit > 1 ? ' It is kept under Versions if you replace it.' : ' Only 1 version is kept, so replacing it deletes it.'}</p><div class="shot">${pagePicture(live, 'The other version')}</div>`;
    if (!LIVE_TYPES.has(live.type) && !live.preview && TEXT_TYPES.has(live.type)) {
      const source = await fetch(fileApi(a, '/source'), { headers: csrfHeader() }).then(readSome).catch(() => null);
      if (source !== null) { const pre = document.createElement('pre'); pre.className = 'version-source'; pre.textContent = source.slice(0, 4000); qs('.shot', theirs).replaceWith(pre); }
    }
    wirePreviews(theirs);
    waiting = false;
    $('dAskOk').disabled = false;
    $('dAskOk').textContent = 'Replace it with mine';
    $('dAskErr').textContent = '';
  });
  let result = null, blank = false;
  // Why nothing more can be said or sent now, or '' with `result` when the version is live.
  const confirmed = (found) => {
    if (found.ok) { hold(null); dropDraft(draftId); result = found; return ''; }
    if (found.changed) return changed();
    if (found.data.code === 'upload_running') return 'It is still uploading. Check again in a moment.';
    if (found.unreachable) return UNCONFIRMED + ' There is still no connection.';
    if (found.status === 401) return 'Sign in, then check again.';
    hold(null);
    return 'This file is in Trash now.';
  };
  const send = async () => {
    const typed = paste ? paste.value : '';
    const only = checking;
    checking = false;
    const key = JSON.stringify(file ? [file.name, file.size, file.lastModified] : typed);
    const again = !!sent;
    if (sent) {
      const found = await lookForUpload({ sent });
      if (found) {
        // What was chosen since goes on top of the version that did arrive.
        if (!found.ok || only || sent.key === key || (!file && !typed.trim())) return confirmed(found);
        hold(null);
        await loadData(true);
        was = bySlug(a.slug)?.contentUpdatedAt;
        revision = found.data.revision ?? revision;
      } else if (only) {
        unconfirmed.hidden = true;
        sent.absent = true;
        return 'It still has the old version.';
      }
      else if (sent.key !== key) hold(null);
    }
    if (!file && !typed.trim()) return text ? 'Choose a file, or paste the new text.' : 'Choose a file.';
    const why = file ? wrongFile(a, file) : '';
    if (why) return why;
    const onProgress = (f) => { progress.textContent = f < 1 ? 'Uploading ' + Math.floor(f * 100) + '%' : app ? 'Reading the build…' : 'Publishing…'; };
    const releaseNotes = app ? notes.value.trim() : '';
    if (!sent) {
      // Read just before it goes, so that a change seen later is this one.
      if (await loadData(true)) was = bySlug(a.slug)?.contentUpdatedAt ?? was;
    }
    const press = sent || { id: newUploadId(), key, slug: a.slug, revision, replacing: { was, createdAt } };
    keep();
    changeDraft(draftId, { sent: true });
    press.after = app ? (r) => sendNotes(r, r.data.slug, releaseNotes) : undefined;
    const headers = { 'X-Upload-Id': press.id };
    // What the page said about the version before would read as said about this one.
    if (FILE.slug === a.slug) { FILE.fresh = ''; FILE.revised = null; }
    let r;
    if (app) {
      const ext = extOf(file.name);
      const q = new URLSearchParams({ type: ext, filename: file.name });
      if (createdAt) q.set('createdAt', createdAt);
      r = await upload('PUT', fileApi(a, '/app' + (guard.on() ? '/installable' : '') + '?' + q), file, 'application/octet-stream', onProgress, headers);
    } else if (zip) {
      r = await upload('PUT', fileApi(a, '/zip' + (createdAt ? '?createdAt=' + encodeURIComponent(createdAt) : '')), file, 'application/zip', onProgress, headers);
    } else if (file && isBinary(a.type)) {
      // `null` says the stored file is missing and this repairs it. An address writes it as the word.
      const q = new URLSearchParams({ type: a.type, ...(press.revision !== undefined && { expectedRevision: press.revision }) });
      r = await upload('PUT', fileApi(a, '?' + q), file, 'application/octet-stream', onProgress, headers);
    } else {
      const content = !file ? typed : await file.text();
      const body = { content, type: file ? TYPE_BY_EXT[extOf(file.name)] : a.type };
      blank = body.type === 'html' && looksBlank(content);
      // `null` says the stored file is missing and this repairs it.
      if (press.revision !== undefined) body.expectedRevision = press.revision;
      r = await sendJson('PUT', fileApi(a), body, onProgress, headers);
    }
    progress.textContent = '';
    // Only an upload that got no answer may have arrived.
    if (!heard(r).unsure && r.data.code !== 'upload_running') changeDraft(draftId, { sent: false });
    if (r.ok && r.data.newer) return changed();
    if (r.ok) { hold(null); dropDraft(draftId); result = r; if (app) await sendNotes(r, a.slug, releaseNotes); return ''; }
    if (heard(r).unsure || r.data.code === 'upload_running') {
      hold(press);
      setTimeout(() => { $('dAskErr').textContent = ''; qs('button', unconfirmed).focus(); });
      return ' ';
    }
    // A session that ended says nothing about an earlier try of the same press.
    if (r.status !== 401) hold(null);
    // On a second try "nothing was sent" would be a guess.
    if (r.data.code === 'content_changed') return again ? changed() : block();
    if (r.data.code === 'changed_elsewhere') return 'This address holds another file now. Nothing was sent. Close this and look.';
    return (app && guardProblem(r)) || publishWhy(r);
  };
  $('dAskOk').disabled = false;
  const answer = ask({ title: (app && !asked ? 'New build of ' : 'New version of ') + nameOf(a), node: box, okText: app && !asked ? 'Publish new build' : 'Publish new version', focus: dropped ? $('dAskOk') : input,
    validate: async () => (waiting ? 'Look at the other version first.' : send()) });
  // Once the dialog is up, so its opening does not clear what this says about the file.
  if (dropped) take(dropped);
  if (check && sent) qs('button', unconfirmed).click();
  // Asked for from the line under the library: put back, once the dialog has placed its focus.
  if (S.resumeDraft === draftId && resume) setTimeout(resume, 60);
  S.resumeDraft = '';
  if (compare) {
    block('<b>The live file changed.</b> We couldn’t confirm your version.');
    qs('button', conflict).click();
  }
  const ok = await answer;
  $('dAskOk').disabled = false;
  // A file chosen and then cancelled, with nothing typed, leaves no draft.
  if (ok === null && file && !sent && document.body.dataset.state === 'app') {
    const d = rawDraft(draftId);
    if (d && !d.text && !d.notes) dropDraft(draftId);
  }
  if (ok === null || !result) { if ((waiting || sent) && document.body.dataset.state === 'app') await reloadFile(); return; }
  // The closing dialog would give focus back to the answer, far down the page, and it can do so
  // after the result has taken it.
  if (asked) opener.delete($('dAsk'));
  const said = result.found ? 'Your version is live.' : app ? 'New build' + (result.data.app && result.data.app.version ? ' ' + result.data.app.version : '') + ' is live at the same link.' : 'New version is live at the same link.';
  const note = [file?.said, result.data.note, blank && BLANK_SAYS].filter(Boolean).join(' ');
  await published(result.data.slug || a.slug, said, result.warn, { ...result.data, note }, asked, result.found);
  return true;
}
// After the content changed: say so where it happened, and offer what comes next. A page that cannot
// be shown is not "live": the box at the top of its page says why.
async function published(slug, message, warn, answer, asked, found) {
  if (answer && answer.shows === false) { message = ''; warn = 'Published, but it cannot be shown yet.' + (warn ? ' ' + warn : ''); }
  await loadData();
  const live = bySlug(slug);
  if (live && S.previewsAuto) pollPreviews([slug], 0);
  // A pinned link never moves, so what those links show is said instead of "same link".
  let revised = null, again = '', after = '';
  if (message && live && PINNABLE.has(live.type)) {
    const r = await api('GET', fileApi(live, '/pins'));
    const pins = r.ok ? r.data.pins : null;
    const revision = answer?.revision ?? (await api('GET', fileApi(live, '/versions'))).data.revision;
    if (asked && FILE.slug === slug) {
      message = (found ? 'Your version is live. ' : 'Published. ') + answeredLinkSays(asked, pins, 'still shows', revision);
      revised = { revision, link: null, after: asked.pinName };
    } else {
      const behind = pins && leftBehind(slug, pins, revision);
      if (behind) { message = message.replace(/,? at the same link\.$/, '.') + ' ' + behind.says; again = behind.again; after = again ? behind.after : ''; }
    }
  }
  // What the server did to a picture, said after the rest so that the words above can be rewritten.
  const note = answer?.note || '';
  if (note && message) message += ' ' + note;
  FILE.key = '';
  if (FILE.slug === slug) { FILE.fresh = message; FILE.again = again; FILE.after = after; FILE.revised = revised; FILE.copy = !!found; FILE.pins = null; }
  renderAll();
  // On the file's own page the green line says it, so a message would say it twice. A version that was
  // checked for comes with its link.
  if (FILE.slug !== slug && found && !warn) {
    // It carries a link, so it names the file, and it goes with the page it was said on.
    const said = readyToast(message.replace(/^Your version is live\./, () => '“' + labelOf(live || { slug }) + '” is live.'), liveWords(live || { slug }), () => copyLink(bySlug(slug)));
    addEventListener('hashchange', () => said.remove(), { once: true });
  }
  else if (FILE.slug !== slug && note && live?.alt && !warn) readyToast(message, ALT_TOAST, () => openAlt(slug));
  else if (FILE.slug !== slug) toast([message, warn].filter(Boolean).join(' '), warn ? { error: true } : undefined);
  else if (warn) toast(warn, { error: true });
  else if (!revised) announce(message);
  // The answer that was pressed may be far down the page, so the result is brought into view.
  const result = revised && qs('#vFile #freshResult');
  if (result) {
    result.focus({ preventScroll: true });
    result.scrollIntoView({ block: 'nearest' });
    return;
  }
  qs(answer && answer.shows === false ? '#vFile [data-part=status] [data-act=replace]' : '#vFile [data-part=link] [data-act=copy]')?.focus({ preventScroll: true });
}
async function retarget(a, to) {
  let revision = a.revision;
  const url = await ask({ title: 'Change the destination of ' + nameOf(a), body: 'The link stays the same, so links you sent, printed or made into a QR code keep working.', input: { label: 'Goes to', value: to || a.target || '', url: true, type: 'url', placeholder: 'https://example.com/where-it-goes' }, okText: 'Change destination',
    validate: async (v) => {
      const u = v.trim();
      const why = badTarget(u);
      if (why) return why;
      // A PUT, not a PATCH: the target is the content, validated like a publish.
      const r = await api('PUT', fileApi(a), { content: u, type: 'redirect', ...(revision !== undefined && { expectedRevision: revision }) });
      if (r.ok) return '';
      if (r.data.code === 'content_changed') {
        revision = r.data.currentRevision;
        await loadData();
        return 'This file was changed somewhere else. It goes to ' + (bySlug(a.slug)?.target || 'another address') + ' now. Press again to use yours.';
      }
      return errText(r).replace(/^content /, 'target ');
    } });
  if (url === null) return;
  await reloadFile();
  toast('It now goes to ' + url.trim() + '.');
  return true;
}

// Dropping on the page of a file means a new version of it, not a new file.
let fileDrag = 0;
const dropsOnFile = (e) => hasFiles(e) && document.body.dataset.state === 'app' && S.route.name === 'file' && current() && current().type !== 'redirect' && !qs('dialog[open]');
function endFileDrag() {
  fileDrag = 0;
  document.body.classList.remove('dk-drag');
  $('dragmask').classList.remove('on');
}
addEventListener('dragenter', (e) => {
  // Set as a drag begins, never as it ends: the words would change while the overlay fades.
  const here = dropsOnFile(e);
  if (hasFiles(e)) qs('#dragmask b').textContent = here ? 'Drop to send a new version' : 'Drop to publish';
  if (!here) return;
  e.stopPropagation();
  fileDrag++;
  $('dragWhere').textContent = titleOf(current()) + '. The link stays the same.';
  document.body.classList.add('dk-drag');
  $('dragmask').classList.add('on');
}, true);
addEventListener('dragleave', (e) => { if (!dropsOnFile(e)) return; e.stopPropagation(); if (--fileDrag <= 0) endFileDrag(); }, true);
addEventListener('drop', (e) => {
  if (!dropsOnFile(e)) return;
  e.preventDefault();
  e.stopPropagation();
  endFileDrag();
  if (e.dataTransfer.files.length > 1) return toast('Drop one file to send a new version. “New file” publishes several.', { error: true });
  newVersion(current(), e.dataTransfer.files[0]);
}, true);
addEventListener('dragend', endFileDrag);

// ---------------------------------------------------------------------------------------------
// Pinned copies and answers
// ---------------------------------------------------------------------------------------------
const canAsk = (a) => PINNABLE.has(a.type) && !linkShut(a) && a.shows !== false && (!S.limits.mode || S.limits.mode === 'active');

// ---- the two links, each said before it is copied ----
// A link that nobody else can open is offered for what it is good for. Beside a review link the other
// one is the live link; a file that takes no answers has only a link.
const liveWords = (a, url = canonicalLink(a)) => (onlyHere(url) ? 'Copy for testing' : canAsk(a) ? 'Copy live link' : 'Copy link');
const REVIEW_WORDS = 'Copy review link';
const shareWords = (a) => (canAsk(a) ? 'Share live link' : 'Share link');
const LIVE_SAYS = 'Latest version. Takes no answers.';
// Each link says its own end. For the live link: the end inside it, else what one copied now gets.
function liveEnd(a, url = '') {
  const key = a.visibility === 'private' && keyExpiry(url);
  return key ? Math.min(key, Date.parse(a.expiresAt) || Infinity) : linkEnd(a);
}
function liveSays(a, url) {
  const at = liveEnd(a, url);
  return LIVE_SAYS + (at ? ' Works until ' + linkDay(at) + '.' : '');
}
const OPENS_WITHOUT = 'Anyone with this review link can open this version without the password.';
// When a review link copied now stops: the one this version already has, else a week from now, and
// never after the file itself.
function reviewEnds(a, pins, revision) {
  const open = revision && Array.isArray(pins) && pins.filter((p) => p.feedback && p.revision === revision).pop();
  const max = S.cfg && S.cfg.linkMaxDays;
  const at = Date.parse(open ? open.expiresAt : aWeek(max ? new Date(Date.now() + max * DAY).toISOString() : ''));
  const file = Date.parse(a.expiresAt);
  return file < at ? file : at;
}
const reviewSays = (at) => 'This version. Takes answers until ' + linkDay(at) + '.';
// Where the links of a file are not loaded: what was last seen, then what the server has now.
const REVIEW_ENDS = new Map();
const reviewLine = (a) => reviewSays(REVIEW_ENDS.get(a.slug) || reviewEnds(a));
function lookReviewEnds(a, then) {
  Promise.all([api('GET', fileApi(a, '/pins')), api('GET', fileApi(a, '/versions'))]).then(([pins, versions]) => {
    if (!pins.ok || !versions.ok) return;
    const before = reviewLine(a);
    REVIEW_ENDS.set(a.slug, reviewEnds(a, pins.data.pins, versions.data.revision));
    if (reviewLine(a) !== before) then(reviewLine(a));
  });
}
// A hosted copy also says how its owner hears of an answer.
const hearsSays = () => (!(S.cfg && S.cfg.hosted) ? '' : S.cfg.events ? 'We email you when they answer, unless you turned that off.' : 'The answer shows up in your library.');
const hearsLine = () => (hearsSays() ? `<p class="hint hears">${hearsSays()}</p>` : '');
// Each link: its own buttons, and right under them what it gives and until when.
function linkPairs(a, { live, review, url, reviewsAt, id = '', reviewFirst = false }) {
  const pair = (buttons, says, mark, more = '') => `<div class="link-pair"><div class="link-acts">${buttons}</div><p class="link-says" ${mark}>${esc(says)}</p>${more}</div>`;
  const pairs = [
    pair(live, liveSays(a, url), `data-live-says${id && ` id="${id}-live"`}`),
    pair(review, reviewsAt ? reviewSays(reviewsAt) : reviewLine(a), `data-review-says${id && ` id="${id}-review"`}`, hearsLine()),
  ];
  return `<div class="link-pairs">${(reviewFirst ? pairs.reverse() : pairs).join('')}</div>`;
}
// The review link's end is looked up after the block is on the screen.
function followReview(box, a) {
  const line = [...qsa('[data-review-says]', box)].pop();
  lookReviewEnds(a, (says) => { line.textContent = says; });
}
// Several files: what is the same for all stands once under them, and a row says only what differs.
// Each row is {who, two, live, review}: who can open it, and for two links the day each one ends.
function severalSays(rows) {
  const two = rows.filter((r) => r.two);
  const same = (list, key) => new Set(list.map((r) => r[key])).size === 1;
  const who = same(rows, 'who'), live = same(two, 'live'), review = same(two, 'review');
  const all = two.length ? [
    'Live link: latest version. Takes no answers.' + (live && two[0].live ? ' Works until ' + two[0].live + '.' : ''),
    'Review link: this version. Takes answers' + (review ? ' until ' + two[0].review : '') + '.',
  ] : [];
  if (who) all.push(rows[0].who);
  const each = rows.map((r) => [
    who ? '' : r.who,
    r.two && !live && r.live ? 'Live link works until ' + r.live + '.' : '',
    r.two && !review ? 'Review link takes answers until ' + r.review + '.' : '',
  ].filter(Boolean).join(' '));
  return { all, each };
}

// ---- when a pinned link ends: the end of a day, said with the reader's own clock and zone ----
const cutoffFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long', day: 'numeric', month: 'long', hour: 'numeric', minute: '2-digit', timeZoneName: 'short' });
// `keep` is the end a link has now, which stays when its day is left alone. `latest` is the server's maximum.
function cutoffOf(day, { keep, latest } = {}) {
  if (!day) return { error: 'Choose a date.' };
  let at = keep && day === dayOf(new Date(keep)) ? Date.parse(keep) : Date.parse(endOfDay(day));
  const cut = !!latest && at > Date.parse(latest);
  if (cut) at = Date.parse(latest);
  if (!(at > Date.now())) return { error: 'Choose a later date.' };
  return { iso: new Date(at).toISOString(), says: 'The link ends ' + cutoffFmt.format(at) + '.' + (cut ? ' That is the latest this server allows.' : '') };
}
const aWeek = (latest) => cutoffOf(dayOf(new Date(Date.now() + 7 * DAY)), { latest }).iso;
function endField(start, opts) {
  const box = document.createElement('div');
  box.innerHTML = `<label class="field"><span>Link ends on</span><input type="date" min="${isoDay(0)}" value="${dayOf(new Date(start))}"></label><p class="hint cutoff" role="status"></p>`;
  const input = qs('input', box), line = qs('.cutoff', box);
  const say = () => { line.textContent = cutoffOf(input.value, opts).says || ''; };
  input.addEventListener('input', say);
  say();
  return { box, read: () => cutoffOf(input.value, opts) };
}
const nameField = (value) => `<label class="field"><span>Name for this link</span><input type="text" data-name maxlength="40" dir="auto" autocomplete="off" value="${esc(value || '')}"><span class="hint">Only you see it.</span></label>`;

const pinWhy = (r) => r.data.code === 'content_changed' ? 'This file was changed somewhere else. Nothing was made. Close this and look, then press again.'
  : r.data.code === 'pin_limit' ? 'This file has as many review links and saved copies as it can hold. End one first.'
    : r.status === 0 ? 'There is no connection to the server. Nothing was made. Press again.' : 'Could not make the link. Nothing was changed. Press again.';
async function refreshPins(a) {
  if (S.route.name !== 'file' || FILE.slug !== a.slug) return;
  await loadFile(current() || a);
  repaint();
}

// The link of a pinned copy, ready to send: what it shows, who can open it, until when, its name.
async function linkDialog(a, pin, { title, copied, had } = {}) {
  const here = onlyHere(pin.url);
  const done = here ? 'Copied for testing.' : 'Link copied.';
  const box = document.createElement('div');
  box.innerHTML = nameField(pin.name);
  const link = linkBox(a, pin.url, done, pinWords(pin));
  if (copied) Object.assign(qs('.cstate', link), { className: 'cstate ok', textContent: done });
  box.append(link);
  if (here) box.insertAdjacentHTML('beforeend', reachNote(here));
  let another = false;
  if (had) {
    box.insertAdjacentHTML('beforeend', '<button class="linkbtn" type="button" data-another>Make another link, for someone else</button>');
    qs('[data-another]', box).addEventListener('click', () => { another = true; $('dAsk').close(); });
  }
  const input = qs('input[data-name]', box);
  const body = nameOf(a) + ', the version of ' + fmtFull(pin.savedAt) + '. Anyone with this link sees that version'
    + (pin.feedback ? ' and can answer. No account needed.' : '.') + (a.visibility === 'password' ? ' This link opens without the password.' : '') + ' ' + cutoffOf(dayOf(new Date(pin.expiresAt)), { keep: pin.expiresAt }).says;
  // One sheet at a time: the result of a publish makes room for the link it just made. It comes back
  // only when it has other files to hand out.
  const sheet = $('dDone'), back = sheet.open && RUN.jobs.length > 1;
  if (sheet.open) {
    // What was typed about a picture and not saved yet is saved, not dropped with the sheet.
    const words = qs('#wordsNow');
    if (words?.value.trim()) words.form.requestSubmit();
    sheet.close();
  }
  const closed = ask({ title: title || (here ? 'Test link ready' : 'Send this to your client'), body, node: box, noOk: true, cancelText: 'Done', focus: qs('button', link) });
  // Inside the dialog, which is open by now.
  if (copied) offerFirst(a, pin.url);
  await closed;
  if (back && document.body.dataset.state === 'app') openDlg(sheet, $('dDoneT'));
  const name = input.value.trim();
  if (name !== (pin.name || '')) {
    const r = await api('PATCH', fileApi(a, '/pins/' + encodeURIComponent(pin.id)), { name });
    if (!r.ok) toast('The name of the link was not saved. The link works. Press Edit under Review links and saved copies.', { error: true });
    await refreshPins(a);
  }
  if (another) askForAnswer(a, null, true);
}

// The next round of a link keeps the name that says whose it is: "Acme, June, round 2". A link with
// no name of its own gets the server's "Round 2".
function nextRound(name, pins) {
  if (!name || /^Round \d+$/.test(name)) return '';
  const [, base = name, was = '1'] = /^(.*), round (\d+)$/i.exec(name) || [];
  const taken = new Set(pins.map((p) => p.name));
  for (let n = Number(was) + 1; ; n++) {
    const tail = ', round ' + n;
    // A name has room for 40 characters.
    const next = [...base].slice(0, 40 - tail.length).join('').trimEnd() + tail;
    if (!taken.has(next)) return next;
  }
}
// The link that asks about the version there now. One already made for it is handed out again,
// unless another is wanted. `expected` is a version the file must still be.
async function reviewLink(a, { another, expected, after, name, feedback = true } = {}) {
  const [list, versions] = await Promise.all([api('GET', fileApi(a, '/pins')), api('GET', fileApi(a, '/versions'))]);
  if (!list.ok || !versions.ok) throw new Error(pinWhy(list.ok ? versions : list));
  const revision = expected || versions.data.revision;
  if (revision !== versions.data.revision) throw new Error('This file was changed somewhere else. Nothing was made. Look at it, then press again.');
  const open = !another && list.data.pins.filter((p) => p.feedback && p.revision === revision).pop();
  if (open) return { pin: open, had: true };
  const r = await api('POST', fileApi(a, '/pins'), { expectedRevision: revision, feedback, name: name || nextRound(after, list.data.pins) || list.data.suggestedName, expiresAt: aWeek(list.data.latestExpiry) });
  if (!r.ok) throw new Error(pinWhy(r));
  return { pin: r.data, had: false };
}
// One press: that link, made and in the hand. It opens without the password, so a password file
// asks first, and the copy starts inside the press that agrees.
let asking = false;
async function copyReviewLink(a, button, options) {
  if (a.visibility !== 'password') return makeReviewLink(a, button, options);
  let made = null;
  await ask({ title: REVIEW_WORDS, body: OPENS_WITHOUT, okText: REVIEW_WORDS, validate: async () => { made = await makeReviewLink(a, null, options); return ''; } });
  return made;
}
async function makeReviewLink(a, button, options) {
  if (asking) return null;
  asking = true;
  const stop = busy(button, 'Making the link…');
  let made = null, problem = '';
  const url = reviewLink(a, options).then((m) => (made = m).pin.url);
  // Asked for inside the press, so the browser still lets the link be copied when it arrives.
  const wrote = copyText(url);
  try { await url; } catch (err) { problem = err.message || pinWhy({ data: {} }); } finally { asking = false; stop(); }
  if (problem) { toast(problem, { error: true }); return null; }
  return { ...made, copied: await wrote };
}
async function askForAnswer(a, button, another, after) {
  const made = await copyReviewLink(a, button, { another, after });
  if (!made) return;
  await refreshPins(a);
  await linkDialog(a, made.pin, { copied: made.copied, had: made.had, title: made.had ? 'You already have a link for this version' : '' });
}

// ---- which link goes to the client after a revision ----
async function sendRevision(a, button, kind) {
  const revised = FILE.revised;
  const link = await revisionLink(a, button, kind, revised.revision, revised.after);
  if (!link || FILE.revised !== revised) return;
  revised.link = link;
  repaint();
  if (!qs('dialog[open]')) offerFirst(a, link.url);
}
// Copies the link of that kind, and says what it is. Null when there is none.
async function revisionLink(a, button, kind, revision, after) {
  let url = '', said = '';
  if (kind === 'review') {
    const made = await copyReviewLink(a, button, { expected: revision, after });
    if (!made) return null;
    url = made.pin.url;
    const here = onlyHere(url);
    const called = made.pin.name ? roundName(made.pin.name) + ' link' : 'Review link';
    said = called + (here ? ' copied for testing. ' + reachText(here) : ' copied. It shows the new version and takes answers until ' + fmtDate(made.pin.expiresAt) + '.') + (a.visibility === 'password' ? ' It opens without the password.' : '');
    if (!made.copied) copyByHand(url, 'Link');
    await refreshPins(a);
  } else {
    const link = a.visibility === 'private' ? mintLink(a) : Promise.resolve(canonicalLink(a));
    let problem = '';
    link.then((u) => { url = u; }, (err) => { problem = err.message; });
    const copied = await copyText(link);
    if (!url) { toast(problem.replace(/\.?$/, '.') + ' Try again.', { error: true }); return null; }
    const here = onlyHere(url), end = a.visibility === 'private' && keyExpiry(url);
    said = here ? 'Live link copied for testing. ' + reachText(here)
      : 'Live link copied. It always shows the latest version and takes no answers.' + (end ? ' It ends on ' + endsOn(end) + '.' : '') + (a.visibility === 'password' ? ' Send the password separately.' : '');
    if (!copied) copyByHand(url, 'Link');
  }
  return { url, said };
}
async function copyRevisionMessage(a, { url } = FILE.revised.link) {
  const text = 'Here is the new version. Please look again: ' + url;
  if (!(await copyText(text))) return copyByHand(text, 'Message');
  const here = onlyHere(url);
  if (here) return toast('Message copied for testing. ' + reachText(here));
  offerSender();
  toast('Message copied.' + (a.visibility === 'password' ? ' Send the password separately.' : ' Paste it to your client.'));
}

async function pinNew(a, versionId) {
  const revision = currentRevision(), latest = FILE.pinList?.latestExpiry;
  const box = document.createElement('div');
  box.innerHTML = nameField(FILE.pinList?.suggestedName);
  const end = endField(aWeek(latest), { latest });
  box.append(end.box);
  box.insertAdjacentHTML('beforeend', '<label class="radio-card"><input type="checkbox" checked><div><b>Allow answers</b><span>The reader can say yes or no and write a few words. No account needed.</span></div></label>');
  const name = qs('input[data-name]', box);
  let pin = null, copied = false;
  const ok = await ask({ title: 'Save a copy of this version', body: 'You get a private link that keeps showing this version, even after you change the file. Anyone with the link can open it' + (a.visibility === 'password' ? ', without the password.' : '.') + (versionId ? ' It shows the file’s title as it is now.' : ''), node: box, okText: 'Save copy', focus: name,
    validate: async () => {
      const cut = end.read();
      if (cut.error) return cut.error;
      const sent = api('POST', fileApi(a, '/pins'), { expectedRevision: revision, expiresAt: cut.iso, name: name.value, feedback: qs('input[type=checkbox]', box).checked, ...(versionId && { versionId }) });
      // Asked for inside the press, so the browser still lets the link be copied when it arrives.
      const wrote = copyText(sent.then((r) => { if (!r.ok) throw new Error(); return r.data.url; }));
      const r = await sent;
      if (!r.ok) return pinWhy(r);
      pin = r.data;
      copied = await wrote;
      return '';
    } });
  if (ok === null || !pin) return;
  FILE.fresh = '';
  FILE.revised = null;
  await refreshPins(a);
  await linkDialog(a, pin, { copied, title: pin.feedback ? 'Your review link' : 'Your saved copy' });
}
async function pinChange(a, id, what) {
  const pin = FILE.pins.find((p) => p.id === id);
  if (!pin) return;
  const url = fileApi(a, '/pins/' + encodeURIComponent(id));
  const called = pinCalled(pin, FILE.pins), Called = called.replace(/^./, (c) => c.toUpperCase());
  const after = async (message) => { await loadFile(a); repaint(); focusPart(qs('#pinsHead') ? 'pinsHead' : 'versionHeading'); toast(message); };
  if (what === 'copy') {
    if (S.limits.mode === 'closed') return toast(closedWords(), { error: true });
    let copied = false;
    if (a.visibility === 'password' && pin.feedback) {
      const agreed = await ask({ title: REVIEW_WORDS, body: OPENS_WITHOUT, okText: REVIEW_WORDS, validate: async () => { copied = await copyText(pin.url); return ''; } });
      if (agreed === null) return;
    } else copied = await copyText(pin.url);
    if (!copied) return copyByHand(pin.url, 'Link');
    const here = onlyHere(pin.url);
    toast(here ? 'Copied ' + called + ' for testing. ' + reachText(here) : 'Copied ' + called + '. It ends on ' + fmtFull(pin.expiresAt) + '.');
    return offerFirst(a, pin.url);
  }
  if (what === 'date') {
    const latest = FILE.pinList?.latestExpiry, box = document.createElement('div');
    box.innerHTML = nameField(pin.name);
    const end = endField(pin.expiresAt, { keep: pin.expiresAt, latest });
    box.append(end.box);
    const name = qs('input[data-name]', box);
    const ok = await ask({ title: pin.name ? 'Edit ' + pinCalled(pin, FILE.pins) : pin.feedback ? 'Edit this review link' : 'Edit this saved copy', body: pinLabel({ ...pin, name: '' }, FILE.pins) + '. The link stays the same.', node: box, okText: 'Save', focus: name,
      validate: async () => {
        const cut = end.read();
        if (cut.error) return cut.error;
        const r = await api('PATCH', url, { name: name.value, ...(cut.iso !== pin.expiresAt && { expiresAt: cut.iso }) });
        return r.ok ? '' : 'Could not save. The link is as it was. Press Save again.';
      } });
    return ok === null ? undefined : after('Saved.');
  }
  if (what === 'answers') {
    const r = await api('PATCH', url, { feedback: !pin.feedback });
    return r.ok ? after(pin.feedback ? 'Answers stopped for ' + called + '.' : Called + ' takes answers again.') : toast('Could not change that. The link is as it was. Press again.', { error: true });
  }
  const shows = pin.name ? 'It shows the version of ' + pinTimeFmt.format(new Date(pin.savedAt)) + ' and was made ' + pinTimeFmt.format(new Date(pin.createdAt)) + '. ' : pinLabel(pin, FILE.pins) + '. ';
  if (!(await confirmDlg(pin.name ? 'End ' + called + '?' : pin.feedback ? 'End this review link?' : 'End this saved copy?', shows + 'Its link will stop opening. ' + MAY_STILL('it') + ' This cannot be undone.', 'End it', true))) return;
  const r = await api('DELETE', url);
  return r.ok ? after(Called + ' has ended.') : toast('Could not end it. The link still works. Press again.', { error: true });
}
// Only the answers on screen are named, so one that arrived meanwhile is not deleted unread.
async function deleteNotes(a, ids) {
  const one = ids.length === 1 && FILE.notes.find((n) => n.id === ids[0]);
  const quote = one && one.note ? '“' + ([...one.note].length > 120 ? [...one.note].slice(0, 120).join('') + '…' : one.note) + '” ' : '';
  if (!(await confirmDlg(ids.length === 1 ? 'Delete this answer?' : 'Delete these ' + ids.length + ' answers?', quote + 'You cannot undo this.', 'Delete', true))) return;
  const r = await api('DELETE', fileApi(a, '/feedback'), { ids });
  if (!r.ok) return toast(errText(r, 'Nothing was deleted. Try again'), { error: true });
  await loadFile(a);
  repaint();
  focusPart(qs('#notesHead') ? 'notesHead' : 'dTitle');
  toast(ids.length === 1 ? 'Answer deleted.' : 'Answers deleted.');
}

// ---------------------------------------------------------------------------------------------
// Older versions
// ---------------------------------------------------------------------------------------------
const versionOf = (id) => FILE.versions && FILE.versions.versions.find((v) => v.id === id);
// The current text with the revision it was read at, or null.
async function liveSource(a) {
  return fetch(fileApi(a, '/source'), { headers: csrfHeader() })
    .then(async (res) => {
      const text = await readSome(res);
      return text === null ? null : { text, revision: res.headers.get('X-Artifact-Revision') };
    }).catch(() => null);
}
async function seeVersion(a, id, button) {
  const version = versionOf(id);
  const done = busy(button, 'Loading…');
  const r = await api('GET', fileApi(a, '/versions/' + encodeURIComponent(id)));
  let text = null;
  if (r.ok && r.data.excerpt !== null) {
    // The server hands out the first 4 KB. A longer version is put back together from what changed.
    if (version.size <= 4096) text = r.data.excerpt;
    else if (version.type === a.type) {
      // A version over the drawing limit can only be rebuilt from a live file under it. Ask the
      // comparison first so a live file that is too big, or a cut comparison, is never downloaded.
      const comparison = api('GET', fileApi(a, '/versions/' + encodeURIComponent(id) + '/compare'));
      const source = version.size <= LIVE_BYTES ? liveSource(a) : comparison.then((c) =>
        (!c.ok || c.data.cut || !c.data.hunks || c.data.live?.size > LIVE_BYTES ? null : liveSource(a)));
      const [c, live] = await Promise.all([comparison, source]);
      text = rebuiltVersion(version.size, c, live);
    }
  }
  done();
  if (S.route.slug !== a.slug || qs('dialog[open]')) return;
  if (!r.ok) return toast(errText(r, 'Could not read this version'), { error: true });
  const node = document.createElement('div');
  const hint = (words) => { const p = document.createElement('p'); p.className = 'hint'; p.textContent = words; node.append(p); };
  if (r.data.excerpt === null) hint((TYPES[version.type] || version.type) + ', ' + bytesText(version.size) + '. It cannot be shown here. ' + (PINNABLE.has(version.type) ? 'Save a copy of it to open it.' : 'Bring it back to get it.'));
  else if (text !== null && version.type === 'html') {
    const shot = document.createElement('div');
    shot.className = 'live lit whole';
    shot.setAttribute('inert', '');
    shot.append(safeFrame(text));
    node.append(shot);
    if (liveSizer) liveSizer.observe(shot);
  } else {
    if (text === null) hint('Only the start of this version can be shown here.' + (PINNABLE.has(version.type) ? ' Save a copy of it to open the whole thing.' : ''));
    const pre = document.createElement('pre');
    pre.className = 'version-source';
    pre.textContent = text ?? r.data.excerpt;
    node.append(pre);
  }
  if (version.releaseNotes) hint('Notes: ' + version.releaseNotes);
  ask({ title: 'Version from ' + fmtFull(version.updatedAt), node, noOk: true, cancelText: 'Close', focus: $('dAskCancel') });
}
// Compare and Bring back are one dialog: you see what would change before anything does.
async function bringBack(a, id, button, looking) {
  const version = versionOf(id);
  const url = fileApi(a, '/versions/' + encodeURIComponent(id));
  let revision = currentRevision(), node = null, live = null;
  const plain = (words) => { const p = document.createElement('p'); p.className = 'hint'; p.textContent = words; return p; };
  if (revision === null) node = plain('The stored file is missing. Bringing this version back repairs it.');
  else {
    const done = busy(button, 'Comparing…');
    const c = await api('GET', url + '/compare');
    done();
    // Something else opened while this loaded. Leave it alone.
    if (S.route.slug !== a.slug || qs('dialog[open]')) return;
    if (c.ok) { node = versionDiffNode(c.data, looking); revision = c.data.revision; live = c.data.live; }
    else return toast(errText(c, 'Could not compare the versions'), { error: true });
  }
  const kept = FILE.versions.limit > 1 ? 'The version there now is kept under Versions.' : 'Only 1 version is kept, so the current one is deleted.';
  let done = null;
  await ask({ title: (looking ? 'What changed since ' : 'Bring back the version from ') + fmtFull(version.updatedAt) + (looking ? '' : '?'),
    body: 'Bringing it back keeps the same link and the same people. ' + kept, node, okText: 'Bring back', focus: looking ? $('dAskCancel') : $('dAskOk'),
    validate: async () => {
      const body = { visibility: a.visibility || 'public' };
      if (APP_TYPES.has(version.type)) body.updatedAt = (live || a).updatedAt;
      else if (revision !== undefined) body.expectedRevision = revision;
      const r = await api('POST', url + '/restore', body);
      if (r.ok) { done = r.data; return ''; }
      if (r.data.code === 'content_changed' || r.data.code === 'changed_elsewhere') {
        await reloadFile();
        return 'Not brought back. The file was changed somewhere else after you opened this. Close this and compare again.';
      }
      return errText(r, 'Could not bring it back');
    } });
  if (done) await published(a.slug, 'The version from ' + fmtFull(version.updatedAt) + ' is back, at the same link.', '', done);
}
async function keepVersions(a, select) {
  const limit = FILE.versions.limit, next = Number(select.value);
  if (next < limit && !(await confirmDlg('Keep only ' + plural(next, 'version') + ' of ' + nameOf(a) + '?', 'Older copies are deleted now. The current version stays.', 'Delete older copies', true))) {
    select.value = String(limit);
    return;
  }
  const r = await api('PATCH', fileApi(a, '/versions'), { limit: next });
  if (!r.ok) { select.value = String(limit); return toast(errText(r, 'The number of versions kept was not changed. Try again'), { error: true }); }
  say('versions', 'Saved');
  await loadFile(a);
  repaint();
}

// ---------------------------------------------------------------------------------------------
// The page's events, once
// ---------------------------------------------------------------------------------------------
$('vFile').addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  const a = current();
  if (!b || !a || b.getAttribute('aria-disabled') === 'true') return;
  const act = b.dataset.act, id = b.dataset.id;
  if (act === 'copy') copyLink(a);
  else if (act === 'ask') askForAnswer(a, b, false, FILE.after);
  else if (act === 'open') openFile(a);
  else if (act === 'share') shareFile(a);
  else if (act === 'qr') openQr(a);
  else if (act === 'embed') openEmbed(a);
  else if (act === 'download') downloadFile(a, b);
  else if (act === 'dup') openDuplicate(a);
  else if (act === 'replace' || act === 'rebuild') newVersion(a);
  else if (act === 'check-version') newVersion(a, undefined, undefined, undefined, undefined, true);
  else if (act === 'revise') { const asked = FILE.notes.find((n) => n.id === id); if (asked) newVersion(a, null, null, asked); }
  else if (act === 'send-review') sendRevision(a, b, 'review');
  else if (act === 'send-live') sendRevision(a, b, 'live');
  else if (act === 'send-message') copyRevisionMessage(a);
  else if (act === 'retarget') retarget(a);
  else if (act === 'title') {
    FILE.titling = true;
    repaint();
    const input = qs('#vFile [data-f=title]');
    input.focus();
    input.select();
  } else if (act === 'title-cancel') {
    FILE.titling = false;
    qs('#vFile [data-f=title]')?.remove();
    repaint();
    qs('#vFile [data-act=title]').focus();
  } else if (act === 'notes') focusPart('notesHead');
  else if (act === 'see-pins') focusPart('pinsHead');
  else if (act === 'copy-both') copyText(linkAndPassword(canonicalLink(a), FILE.password)).then((ok) => ok ? toast('Link and password copied, on two lines.') : copyByHand(linkAndPassword(canonicalLink(a), FILE.password), 'Link and password'));
  else if (act === 'title-full') { FILE.fullTitle = !FILE.fullTitle; repaint(); qs('#vFile [data-act=title-full]')?.focus(); }
  else if (act === 'message') copyMessageFor(a);
  else if (act === 'alt') focusAlt();
  else if (act === 'fresh-close') { FILE.fresh = ''; FILE.revised = null; repaint(); qs('#dTitle')?.focus(); }
  else if (act === 'reload') reloadFile();
  else if (act === 'set-password') setPassword(a);
  else if (act === 'end') setEnd(a, Number(b.dataset.ed));
  else if (act === 'rotate') changeLink(a);
  else if (act === 'rename') renameSlug(a);
  else if (act === 'toggle') { await (a.disabled ? turnOn([a]) : turnOff([a])); qs('#vFile [data-act=toggle]')?.focus(); }
  else if (act === 'trash') trashFiles([a]);
  else if (act === 'delete') deleteFile(a);
  else if (act === 'pv-up') pickPreview(a);
  else if (act === 'pv-rm') removePreview(a);
  else if (act === 'pv-regen') regenPreview(a, b);
  else if (act === 'newproj-here') {
    // Make it, stay here, and move the file into it.
    const made = await newProject(a.project || '', { stay: true });
    if (made) change(current(), 'details', { project: made });
  } else if (act === 'pin-new') pinNew(a, id);
  else if (act === 'pin-again') linkAgain(a, b, id);
  else if (act.startsWith('pin-')) pinChange(a, id, act.slice(4));
  else if (act === 'note-del') deleteNotes(a, [id]);
  else if (act === 'note-del-all') deleteNotes(a, FILE.notes.map((n) => n.id));
  else if (act === 'v-see') seeVersion(a, id, b);
  else if (act === 'v-compare') bringBack(a, id, b, true);
  else if (act === 'v-restore') bringBack(a, id, b, false);
});
$('vFile').addEventListener('change', (e) => {
  const a = current(), el = e.target;
  if (!a) return;
  if (el.name === 'dVis') setAccess(a, el.value);
  else if (el.name === 'dFrame') change(a, 'details', { frame: el.value === 'auto' ? null : el.value === 'on' });
  else if (el.dataset.f === 'project') setProject(a, el.value);
  else if (el.dataset.f === 'pdfMode' || el.dataset.f === 'pdfDl') change(a, 'details', { pdf: { mode: qs('#vFile [data-f=pdfMode]').value, download: qs('#vFile [data-f=pdfDl]').value === 'on' } });
  else if (el.id === 'keepVersions') keepVersions(a, el);
});
$('vFile').addEventListener('input', (e) => {
  if (!e.target.dataset.f) return;
  // A mistake goes away while it is being fixed, and so does the last "Saved".
  if (e.target.dataset.f === 'expires' || e.target.dataset.f === 'expTime') say('access', '');
  const field = e.target.closest('.field, form');
  const err = field && qs('.err', field);
  if (err) err.textContent = '';
  syncSaves();
});
$('vFile').addEventListener('pointerdown', (e) => {
  arrowing = false;
  // A press on a preset takes the place of a date half way typed.
  if (e.target.closest('[data-act=end]')) for (const f of qsa('#vFile [data-f=expires], #vFile [data-f=expTime]')) f.value = f.defaultValue;
});
$('vFile').addEventListener('focusout', (e) => {
  const f = e.target.dataset?.f;
  if ((f !== 'expires' && f !== 'expTime') || e.target.closest('.colorrow').contains(e.relatedTarget)) return;
  // After the focus has landed, so the redraw keeps it where the person put it.
  setTimeout(() => { if (e.target.isConnected && !qs('dialog[open]')) endLeft(); });
});
$('vFile').addEventListener('keydown', (e) => {
  arrowing = e.target.name === 'dVis' && e.key.startsWith('Arrow');
  const f = e.target.dataset && e.target.dataset.f, a = current();
  if (!a) return;
  if (e.key === 'Escape' && f === 'title') { e.preventDefault(); e.stopPropagation(); qs('#vFile [data-act=title-cancel]').click(); }
  else if (e.key === 'Enter' && f === 'password') { e.preventDefault(); setPassword(a); }
  else if (e.key === 'Enter' && (f === 'expires' || f === 'expTime')) { e.preventDefault(); endLeft(); }
});
$('vFile').addEventListener('submit', async (e) => {
  e.preventDefault();
  const a = current(), form = e.target;
  if (!a || form.dataset.busy) return;
  form.dataset.busy = '1';
  const stop = busy(qs('button[type=submit]', form));
  try {
    if (form.dataset.title !== undefined) return await saveTitle(a, form);
    const body = {}, ferr = qs('[data-ferr]', form);
    for (const field of typedFields(form)) {
      const k = field.dataset.f;
      if (k === 'releaseNotes') body[k] = field.value.trim();
      else if (k === 'description' || k === 'alt') body[k] = field.value.replace(/\s+/g, ' ').trim();
      else if (k === 'ogImage') {
        const why = badCardImage(field.value.trim());
        if (why) { ferr.textContent = why; field.focus(); return; }
        body[k] = field.value.trim();
      }
    }
    if (!Object.keys(body).length) return;
    const r = await change(a, 'details', body, true);
    if (!r.ok) return;
    for (const field of typedFields(qs('#detailForm') || form)) field.value = field.defaultValue;
    syncSaves();
    toast('Changes saved.');
    qs(`#vFile [data-f=${'alt' in body ? 'alt' : 'description'}], #vFile [data-f=releaseNotes]`)?.focus();
  } finally {
    delete form.dataset.busy;
    stop();
  }
});

// ---------------------------------------------------------------------------------------------
// QR, embed and duplicate
// ---------------------------------------------------------------------------------------------
function openQr(a) {
  const canonical = canonicalLink(a);
  const box = document.createElement('div');
  box.className = 'qr-box';
  const here = onlyHere(canonical);
  box.innerHTML = `<img src="/api/artifacts/${encodeURIComponent(a.slug)}/qr?scale=8" alt="QR code for ${esc(canonical)}">
      <code>${esc(canonical)}</code>
      ${here ? reachNote(here) : ''}
      <div class="acts-row"><a class="btn sm" href="/api/artifacts/${encodeURIComponent(a.slug)}/qr?format=png&scale=12" download="${esc(a.slug)}.png">${ic('download')}PNG</a><a class="btn sm" href="/api/artifacts/${encodeURIComponent(a.slug)}/qr" download="${esc(a.slug)}.svg">${ic('download')}SVG</a></div>`;
  qs('img', box).addEventListener('error', () => { box.innerHTML = '<p class="hint">The QR code could not be loaded. The file may have been deleted; reload the page.</p>'; });
  const warn = a.visibility === 'password' ? ' Whoever scans it is asked for the password.' : '';
  ask({ title: 'QR code for ' + nameOf(a), body: 'It points at the address, so it keeps working after a new version.' + warn, node: box, noOk: true, cancelText: 'Close' });
}
function openEmbed(a) {
  // ?raw=1 rather than the bare link: a browser that sends no Sec-Fetch-Dest would otherwise
  // get the toolbar page, which refuses to be framed.
  const src = canonicalLink(a) + '?raw=1';
  const label = String(titleOf(a)).replace(/["'<>&]/g, ' ').replace(/\s+/g, ' ').trim() || a.slug;
  const snippet = '<iframe src="' + src + '" title="' + label + '" width="100%" height="600" style="border:0" loading="lazy"></iframe>';
  const box = document.createElement('div');
  const here = onlyHere(src);
  box.innerHTML = `<label class="field"><span>Embed code</span><textarea rows="6" readonly spellcheck="false"></textarea></label>${here ? reachNote(here) : ''}<div class="acts-row"><button class="btn sm" type="button" data-c>${ic('copy')}Copy code</button><a class="btn btn-ghost sm" target="_blank" rel="noopener" data-o>${ic('open')}Open what it loads</a></div><p class="cstate" role="status"></p>`;
  const ta = qs('textarea', box);
  ta.value = snippet;
  ta.addEventListener('focus', () => ta.select());
  qs('[data-o]', box).href = src;
  openWithKey(qs('[data-o]', box), a, true);
  qs('[data-c]', box).addEventListener('click', () => copyText(snippet).then((ok) => {
    const st = qs('.cstate', box);
    st.className = 'cstate ' + (ok ? 'ok' : 'bad');
    st.textContent = ok ? 'Code copied.' : 'Could not copy. The code is selected: copy it by hand.';
    if (!ok) ta.focus();
  }));
  ask({ title: 'Embed ' + nameOf(a), body: 'Paste this where the page should appear. It loads without the toolbar and keeps working after a new version.', node: box, noOk: true, cancelText: 'Close' });
}

// A copy keeps its type and content (copied on the server); the rest can be changed here.
function duplicateName(a) {
  const raw = titleOf(a);
  const base = raw.replace(/\s*\(\d+\)\s*$/, '').trim() || a.slug;
  const slugBase = base.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  const titles = new Set(S.items.map(titleOf)), slugs = new Set(S.items.map((x) => x.slug));
  for (let n = 1; ; n++) {
    const title = base + ' (' + n + ')', slug = slugBase.length >= 3 ? slugBase + '-' + n : '';
    if (!titles.has(title) && (!slug || !slugs.has(slug))) return { title, slug };
  }
}
async function openDuplicate(a) {
  const made = duplicateName(a);
  // A title the server made from the file name stays one it keeps up to date, unless changed here.
  const auto = a.app && a.app.autoTitle && a.app.autoTitle === a.title;
  const title = auto ? titleOf(a) : made.title;
  const box = document.createElement('div');
  box.innerHTML = `<div class="row2"><label class="field"><span>Title</span><input type="text" data-k="title" maxlength="200"></label><label class="field"><span>End of the link</span><input type="text" data-k="slug" data-address autocapitalize="none" spellcheck="false"></label></div>
      <label class="field"><span>Project</span><select data-k="project"></select></label>
      <p class="shared-note" role="status" hidden></p>
      <fieldset><legend>Who can open it</legend><div class="seg" role="radiogroup" aria-label="Who can open it">${Object.entries(VIS).map(([k, l]) => `<label><input type="radio" name="dupVis" value="${k}"${(a.visibility || 'public') === k ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <label class="field" data-pw${a.visibility === 'password' ? '' : ' hidden'}><span>Password</span><input type="password" data-k="password" autocomplete="new-password"><span class="hint">Passwords are never copied. Set one for the copy.</span></label></fieldset>
      <div class="field"><span id="dupTagsLbl">Tags</span><div class="tagbox" data-k="tags"></div></div>
      ${a.type !== 'redirect' && !APP_TYPES.has(a.type) ? `<label class="field"><span>Toolbar over the page</span><select data-k="frame"><option value="keep">Same as the original</option><option value="default">Usual</option><option value="on">On</option><option value="off">Off</option></select></label>` : ''}`;
  const dupTags = makeTagInput(qs('[data-k=tags]', box), a.tags || [], 'dupTagsLbl');
  qs('[data-k=title]', box).value = title;
  qs('[data-k=slug]', box).value = made.slug;
  projectOptions(qs('[data-k=project]', box), a.project || '');
  qsa('input[name=dupVis]', box).forEach((r) => r.addEventListener('change', () => { qs('[data-pw]', box).hidden = r.value !== 'password' || !r.checked; }));
  const tell = () => sharedNote(qs('.shared-note', box), widens([{ visibility: qs('input[name=dupVis]:checked', box).value }], qs('[data-k=project]', box).value));
  box.addEventListener('change', tell);
  tell();
  let result = null;
  const ok = await ask({ title: 'Duplicate ' + nameOf(a), body: 'The copy gets its own link. Its content and settings come with it.', node: box, okText: 'Create copy', focus: qs('[data-k=title]', box),
    validate: async () => {
      const vis = qs('input[name=dupVis]:checked', box).value;
      const typed = qs('[data-k=title]', box).value.trim();
      const body = { project: qs('[data-k=project]', box).value, visibility: vis, tags: dupTags.get() };
      if (!auto || typed !== title) body.title = typed;
      const fr = qs('[data-k=frame]', box);
      if (fr && fr.value !== 'keep') body.frame = fr.value === 'default' ? null : fr.value === 'on';
      const s = qs('[data-k=slug]', box).value.trim();
      if (s) { if (!SLUG_RE.test(s)) return 'End the link with 3 to 64 lowercase letters, numbers and dashes.'; body.slug = s; }
      if (vis === 'password') { const pw = qs('[data-k=password]', box).value; if (!pw) return 'Set a password for the copy.'; body.password = pw; }
      const r = await api('POST', '/api/artifacts/' + encodeURIComponent(a.slug) + '/duplicate', body);
      if (!r.ok) return r.data.code === 'name_taken' ? 'Another file’s link already ends like that.' : errText(r, 'Could not copy');
      result = r.data;
      return '';
    } });
  if (!ok || !result) return;
  await loadData();
  S.rank.set(result.slug, -(++S.rankSeq));
  S.landed.add(result.slug);
  renderAll();
  $('dDoneT').textContent = 'Copied';
  $('tickets').innerHTML = '';
  $('doneNext').innerHTML = '';
  const t = document.createElement('div');
  t.className = 'ticket';
  $('tickets').appendChild(t);
  const copy = bySlug(result.slug);
  if (copy) fillTicket(t, copy, result.url);
  $('doneFoot').innerHTML = `<a class="btn" href="#a/${encodeURIComponent(result.slug)}" data-close>Open the copy</a><button class="btn" type="button" data-close>Done</button>`;
  openDlg($('dDone'), $('dDoneT'));
}

// ---------------------------------------------------------------------------------------------
// The quick look from the library: the page first, its source second.
// ---------------------------------------------------------------------------------------------
const inspector = $('inspect');
let sourceRequest;
async function inspectFile(slug) {
  const a = bySlug(slug), index = S.shown.indexOf(slug);
  if (!a || index < 0) return;
  remember(slug);
  sourceRequest?.abort();
  inspector.dataset.slug = slug;
  $('inspectTitle').textContent = titleOf(a);
  const which = whichOf(a);
  $('inspectTitle').dir = 'auto';
  $('inspectIndex').textContent = (index + 1) + ' / ' + S.shown.length;
  // One file has nothing to step to.
  $('inspectPrev').hidden = $('inspectNext').hidden = $('inspectIndex').hidden = S.shown.length < 2;
  $('inspectDetails').href = '#a/' + encodeURIComponent(slug);
  $('inspectLinks').innerHTML = `<button class="btn" type="button" data-open="${esc(a.slug)}" aria-label="Open ${esc(labelOf(a))} in a new tab"${shut(a) ? ' disabled' : ''}>${ic('open')}Open</button><button class="btn btn-blue" type="button" data-copy="${esc(a.slug)}" aria-label="${liveWords(a)} to ${esc(labelOf(a))}"${shut(a) ? ' disabled' : ''}>${ic('copy')}${liveWords(a)}</button>`;
  const body = $('inspectBody');
  const readable = ['html', 'md', 'jsx', 'tsx', 'bpmn'].includes(a.type) && !a.disabled && !expired(a);
  body.innerHTML = `${which ? `<p class="which" dir="auto">${esc(which)}</p>` : ''}<p>${esc(pathLabel(a.project))} ·&nbsp;${esc(subLine(a))}</p><p class="hint pv-line">${accessHtml(a)}<span aria-hidden="true">·</span>${timeHtml(shownAt(a))}</p>
    ${readable ? `<div class="seg" role="radiogroup" aria-label="Show"><label><input type="radio" name="inspectShow" value="page" checked><span>Page</span></label><label><input type="radio" name="inspectShow" value="source"><span>Source</span></label></div>` : ''}
    <div data-show="page" class="shot">${pagePicture(a, titleOf(a))}</div><pre data-show="source" hidden></pre>`;
  wirePreviews(body);
  openDlg(inspector, $('inspectTitle'));
}
$('inspectBody').addEventListener('change', async (e) => {
  if (e.target.name !== 'inspectShow') return;
  const body = $('inspectBody'), source = e.target.value === 'source', pre = qs('pre[data-show=source]', body);
  qs('[data-show=page]', body).hidden = source;
  pre.hidden = !source;
  if (!source || pre.textContent) return;
  pre.textContent = 'Loading…';
  const request = sourceRequest = new AbortController();
  try {
    const res = await fetch('/api/artifacts/' + encodeURIComponent(inspector.dataset.slug) + '/source', { headers: csrfHeader(), signal: request.signal });
    if (!res.ok) throw new Error();
    const reader = res.body.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    pre.textContent = new TextDecoder().decode(value?.subarray(0, 4096));
  } catch { pre.textContent = 'The source could not be read. Close this and try again.'; }
});
function stepPreview(by) {
  const n = S.shown.length;
  if (n) inspectFile(S.shown[(S.shown.indexOf(inspector.dataset.slug) + by + n) % n]);
}
$('inspectPrev').onclick = () => stepPreview(-1);
$('inspectNext').onclick = () => stepPreview(1);
inspector.addEventListener('closed', () => { sourceRequest?.abort(); $('inspectBody').replaceChildren(); $('inspectLinks').replaceChildren(); });
inspector.addEventListener('keydown', (e) => {
  if (e.altKey || e.ctrlKey || e.metaKey || e.target.matches('input')) return;
  if (e.key === ' ' && e.target === $('inspectTitle')) inspector.close();
  else if (['ArrowLeft', 'ArrowUp'].includes(e.key)) stepPreview(-1);
  else if (['ArrowRight', 'ArrowDown'].includes(e.key)) stepPreview(1);
  else return;
  e.preventDefault();
});
$('items').addEventListener('keydown', (e) => {
  if (e.key !== ' ' || !e.target.matches('.ttl, tr[data-s] .t a')) return;
  e.preventDefault();
  inspectFile(e.target.closest('[data-s]').dataset.s);
});
$('items').addEventListener('click', (e) => {
  const button = e.target.closest('[data-inspect]');
  if (button) inspectFile(button.dataset.inspect);
});
