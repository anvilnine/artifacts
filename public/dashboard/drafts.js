// What was typed and not published yet, kept for this tab only, and offered again after a sign-in.
'use strict';

// ---------------------------------------------------------------------------------------------
// One record in sessionStorage for each draft. A record names the account that wrote it: no other
// account is shown it, and it is removed when another one signs in or the person signs out.
// ---------------------------------------------------------------------------------------------
const DRAFT_PREFIX = 'dk-draft:';
const SIGNED_OUT = 'dk-signed-out';
// ACCOUNT is the last one the server named, so that a session that ends can still be written for.
// Nothing is read until the server has named the account of the sign-in that is on the screen.
const DRAFTS = { account: '', known: false, off: false, offered: [] };
// Text the tab would not hold, by draft: in memory only, to be copied before the page is left.
const UNKEPT = new Map();
const newDraftId = () => 'n-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
const versionDraftId = (a) => 'v-' + a.slug + '-' + (a.createdAt || '');

function draftIds() {
  try { return Object.keys(sessionStorage).filter((k) => k.startsWith(DRAFT_PREFIX)).map((k) => k.slice(DRAFT_PREFIX.length)); } catch { return []; }
}
// A record that is still good: written after the last sign-out in this browser.
function rawDraft(id) {
  try {
    const d = JSON.parse(sessionStorage.getItem(DRAFT_PREFIX + id));
    return d && d.at > +store.get(SIGNED_OUT, 0) ? d : null;
  } catch {
    return null;
  }
}
function readDraft(id) {
  const d = DRAFTS.known ? rawDraft(id) : null;
  return d && d.account === DRAFTS.account ? d : null;
}
// Answers false when the tab would not hold it. Then no older, shorter copy is left to be taken
// for the whole.
function keepDraft(id, draft) {
  if (DRAFTS.off || !DRAFTS.account) return true;
  let kept = true;
  try {
    sessionStorage.setItem(DRAFT_PREFIX + id, JSON.stringify({ ...draft, account: DRAFTS.account, at: Date.now() }));
    UNKEPT.delete(id);
  } catch {
    kept = false;
    try { sessionStorage.removeItem(DRAFT_PREFIX + id); } catch {}
    const text = draft.content || draft.text || draft.notes || '';
    if (text) UNKEPT.set(id, text); else UNKEPT.delete(id);
  }
  guardLeaving();
  renderDraftBar();
  sayDraftOnLock();
  return kept;
}
function dropDraft(id) {
  try { sessionStorage.removeItem(DRAFT_PREFIX + id); } catch {}
  UNKEPT.delete(id);
  guardLeaving();
  renderDraftBar();
}
const changeDraft = (id, more) => { const d = rawDraft(id); if (d) keepDraft(id, { ...d, ...more }); };
const unkeptSays = (text) => (text.length > 500000 ? 'This text is too large to keep in this tab.' : 'Your browser would not keep a copy of this text.')
  + ' Copy it before you leave this page.';

// The browser asks before the page is left, only while there is text that nothing else holds.
let guarding = false;
const askFirstToLeave = (e) => { e.preventDefault(); e.returnValue = ''; };
function guardLeaving() {
  const want = UNKEPT.size > 0 && !DRAFTS.off;
  if (want === guarding) return;
  guarding = want;
  (want ? addEventListener : removeEventListener)('beforeunload', askFirstToLeave);
}

// The server has said who is signed in. What another account wrote goes, unseen.
function adoptAccount(account) {
  if (!account) return;
  if (DRAFTS.account && DRAFTS.account !== account) {
    UNKEPT.clear();
    forgetUploads();
  }
  Object.assign(DRAFTS, { account, known: true });
  for (const id of draftIds()) if (rawDraft(id)?.account !== account) dropDraft(id);
  // Kept by earlier releases without saying whose.
  try { for (const k of Object.keys(sessionStorage)) if (k.startsWith('dk-newtext:')) sessionStorage.removeItem(k); } catch {}
  guardLeaving();
}
// A sign-out the person asked for leaves nothing behind.
function forgetDrafts() {
  UNKEPT.clear();
  DRAFTS.offered = [];
  try {
    for (const id of draftIds()) sessionStorage.removeItem(DRAFT_PREFIX + id);
    sessionStorage.removeItem('dk-feedback');
  } catch {}
  guardLeaving();
  renderDraftBar();
}
function signedOutHere() {
  DRAFTS.off = true;
  // Other tabs of this browser lose their session too, and their drafts with it.
  store.set(SIGNED_OUT, String(Date.now()));
  forgetDrafts();
}
addEventListener('storage', (e) => {
  if (e.key !== SIGNED_OUT) return;
  forgetDrafts();
  forgetUploads();
  if (!$('dNew').open) resetNew();
});

// A lock takes the offer down with it: whoever signs in next is offered their own.
function hideDrafts() {
  Object.assign(DRAFTS, { known: false, offered: [] });
  draftShown = '';
  $('draftBar').innerHTML = '';
  sayDraftOnLock();
}

// ---- the locked page ----
// Says that a draft is kept, and shows none of it. One that could not be kept can be copied.
function sayDraftOnLock() {
  const locked = document.body.dataset.state === 'lock';
  const unkept = [...UNKEPT.values()].join('\n\n');
  const kept = draftIds().some((id) => rawDraft(id));
  $('lockDraft').hidden = !locked || !(unkept || kept);
  if ($('lockDraft').hidden) return;
  $('lockDraftSays').textContent = unkept ? (unkept.length > 500000 ? 'Your draft is too large to keep.' : 'Your browser would not keep your draft.') + ' Copy it before you leave this page.'
    : 'Your draft is kept in this tab.';
  $('lockCopy').hidden = !unkept;
}
$('lockCopy').addEventListener('click', () => copyInto($('lockCopy'), [...UNKEPT.values()].join('\n\n'), 'Copy draft'));

// ---- the offer after a sign-in ----
// Held by a publish that is on the screen with its own "Try again".
const inRun = (id) => RUN.jobs.some((j) => j.spec.draft === id);
const draftFile = (d) => S.items.find((a) => a.createdAt === d.createdAt && a.slug === d.slug) || (d.createdAt ? S.items.find((a) => a.createdAt === d.createdAt) : undefined);
function offerDrafts() {
  DRAFTS.offered = draftIds().map((id) => [id, readDraft(id)]).filter(([id, d]) => d && !inRun(id))
    .sort((a, b) => b[1].at - a[1].at).map(([id]) => id);
  renderDraftBar();
}
function draftWords(d) {
  if (d.kind === 'version') {
    const gone = !draftFile(d) && S.loaded;
    const what = 'your new version of “' + d.name + '”';
    if (d.sent) return 'We could not confirm that ' + what + ' was published. Look at the file first.';
    return what.replace(/^y/, 'Y') + ' wasn’t published.' + (gone ? ' That file is no longer in your library.' : d.fileName && !d.text ? ' Choose ' + d.fileName + ' again.' : '');
  }
  const files = d.src === 'file' ? d.files || [] : [];
  const what = d.src === 'link' ? 'your short link' : d.src === 'paste' ? 'your page' + (d.title ? ' “' + d.title + '”' : '')
    : files.length === 1 ? 'your file ' + files[0] : files.length ? 'your ' + files.length + ' files' : 'your draft';
  if (d.sent) return 'We could not confirm that ' + what + ' was published. Check your library first.';
  return what.replace(/^y/, 'Y') + (files.length > 1 ? ' weren’t published. Choose them again.' : ' wasn’t published.' + (files.length ? ' Choose it again.' : ''));
}
let draftShown = '';
function renderDraftBar() {
  if (document.body.dataset.state !== 'app') return;
  const id = DRAFTS.offered.find((x) => readDraft(x));
  const d = id && readDraft(id);
  const gone = d && d.kind === 'version' && !draftFile(d);
  const typed = d && (d.content || d.text || d.notes || d.target || d.title || d.tags?.length);
  const second = !d ? '' : gone && !d.text ? 'Nothing typed was kept.'
    : typed ? 'It is kept in this tab until you publish or discard it.' : 'Only the name is kept in this tab.';
  const html = !d ? '' : `<div class="banner" data-draft="${esc(id)}">${ic('edit')}
    <div><b>${esc(draftWords(d))}</b><p>${second}</p></div>
    <div class="acts-row">${gone ? (d.text ? '<button class="btn sm" type="button" data-draft-copy>Copy text</button>' : '') : '<button class="btn sm" type="button" data-draft-resume>Resume draft</button>'}<button class="btn sm" type="button" data-draft-discard>Discard</button></div>
  </div>`;
  // Redrawn only on a change, so a screen reader is not told the same thing again.
  if (html === draftShown) return;
  draftShown = html;
  $('draftBar').innerHTML = html;
}
$('draftBar').addEventListener('click', async (e) => {
  const id = e.target.closest('[data-draft]')?.dataset.draft;
  const d = id && readDraft(id);
  if (!d) return;
  if (e.target.closest('[data-draft-copy]')) return copyInto(e.target.closest('button'), d.text, 'Copy text');
  if (e.target.closest('[data-draft-discard]')) {
    if (!await confirmDlg('Discard this draft?', 'What you typed is removed from this tab.', 'Discard', true)) return;
    dropDraft(id);
    if (NEW.id === id) { NEW.draft = false; resetNew(); }
    ($('draftBar').querySelector('button') || $('main')).focus();
    return;
  }
  if (!e.target.closest('[data-draft-resume]')) return;
  if (d.kind === 'version') {
    const a = draftFile(d);
    if (!a) return;
    S.resumeDraft = id;
    go('#a/' + encodeURIComponent(a.slug));
    return void newVersion(a);
  }
  resumeNew(id);
});
