// Sign in, first run and startup. Loads last.
'use strict';

// ---------------------------------------------------------------------------------------------
// Sign in, first run, boot
// ---------------------------------------------------------------------------------------------
let SETUP = false;
let ELSEWHERE = null; // { url } when another service signs people in
// What was said or shown to one person is not left for the next: good news, messages, a new key.
function forgetSaid() {
  endCheer();
  clearTimeout(announcing);
  $('live').textContent = '';
  for (const row of qsa('.toast:not(#toast), .sender-line', $('toasts'))) {
    clearTimeout(row._timer);
    row._finished = true;
    row.remove();
  }
  // A delete that waited on its Undo was never sent, and cannot be now.
  S.pendingDeletes.clear();
  hideToast();
  $('toastMsg').textContent = '';
  globalThis.forgetShownKeys?.(); // no key was shown before connect.js came
  hideTip();
}
function showLock(msg) {
  globalThis.EARLY?.drop(); // read for a session that is over
  document.documentElement.classList.remove('fonts-later');
  qsa('dialog[open]').forEach((d) => d.close());
  closeMenu(true);
  document.body.dataset.state = 'lock';
  forgetSaid();
  hideDrafts();
  $('lockRetry').hidden = true;
  $('lockForm').hidden = $('lockFoot').hidden = false;
  document.title = (SETUP ? 'Set up' : 'Sign in') + ' · ' + PRODUCT;
  $('lockTitle').textContent = SETUP ? 'Set up ' + PRODUCT : 'Sign in';
  $('lockSub').textContent = SETUP ? 'Create the admin account for this server.' : 'Your files, links and keys live on this server.';
  $('lockOwn').hidden = !SETUP;
  $('lockUserHint').hidden = !SETUP;
  $('lockPassHint').hidden = !SETUP;
  // Typed once, on the day it is made, so it can be looked at.
  $('lockShowRow').hidden = !SETUP;
  $('lockShow').checked = false;
  $('lockPass').type = 'password';
  // Typed once, on the day it is made, so it can be looked at.
  $('lockShowRow').hidden = !SETUP;
  $('lockShow').checked = false;
  $('lockPass').type = 'password';
  $('lockSubmit').textContent = SETUP ? 'Create account' : 'Sign in';
  $('lockSubmit').dataset.busy = SETUP ? 'Creating…' : 'Signing in…';
  $('lockPass').setAttribute('autocomplete', SETUP ? 'new-password' : 'current-password');
  $('lockPass').value = '';
  $('lockError').textContent = msg || '';
  // Another service signs people in here, so there is no password to ask for.
  $('lockArt').hidden = !ELSEWHERE;
  if (ELSEWHERE) {
    // The kiln is cold until somebody is in. The one button says where it goes.
    if (!$('lockArt').firstChild) $('lockArt').innerHTML = kilnSvg('cold');
    const host = ELSEWHERE.url ? new URL(ELSEWHERE.url, location.href).host : '';
    $('lockForm').hidden = $('lockFoot').hidden = true;
    $('lockLink').hidden = !host;
    if (host) {
      $('lockLink').href = ELSEWHERE.url;
      $('lockLink').textContent = 'Go to ' + host;
    }
    $('lockSub').textContent = (msg ? 'Your sign-in ended. ' : '') + (host ? 'Your account at ' + host + ' opens this dashboard' : 'Your account opens this dashboard') + (msg ? ' again.' : '.');
    setTimeout(() => (ELSEWHERE.url ? $('lockLink') : $('lockTitle')).focus(), 30);
    return;
  }
  setTimeout(() => ($('lockUser').value ? $('lockPass') : $('lockUser')).focus(), 30);
}
function sessionLost() {
  if (document.body.dataset.state !== 'app') return;
  SETUP = false;
  showLock('Your session ended. Sign in again to carry on.');
}
$('lockShow').addEventListener('change', () => { $('lockPass').type = $('lockShow').checked ? 'text' : 'password'; });
$('lockShow').addEventListener('change', () => { $('lockPass').type = $('lockShow').checked ? 'text' : 'password'; });
function shakeLock() { const c = $('lockCard'); c.classList.remove('shake'); void c.offsetWidth; c.classList.add('shake'); }
guardSubmit($('lockForm'), async () => {
  const username = $('lockUser').value.trim(), password = $('lockPass').value;
  $('lockError').textContent = '';
  if (!username || !password) { $('lockError').textContent = 'Enter your username and password.'; shakeLock(); return (username ? $('lockPass') : $('lockUser')).focus(); }
  if (SETUP && !/^[a-zA-Z0-9._-]{3,32}$/.test(username)) { $('lockError').textContent = 'Usernames are 3 to 32 letters, numbers, dots, dashes or underscores.'; return $('lockUser').focus(); }
  if (SETUP && password.length < 8) { $('lockError').textContent = 'The password needs at least 8 characters.'; return $('lockPass').focus(); }
  let res = null, d = {};
  try {
    res = await fetch(SETUP ? '/api/auth/setup' : '/api/auth/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ username, password }), signal: AbortSignal.timeout(30000) });
    d = await res.json();
  } catch {}
  // No answer, or one that was cut off: the token in it never arrived.
  if (!res || (res.ok && !d.csrf)) { $('lockError').textContent = NO_CONNECTION; return shakeLock(); }
  if (!res.ok) {
    $('lockError').textContent = res.status === 401 ? 'That username and password do not match.' : res.status === 429 ? 'Too many tries. Wait a few minutes, then try again.' : res.status >= 500 ? 'The server could not sign you in. Try again in a moment.' : (d.error || 'Sign in failed.');
    shakeLock();
    return $('lockPass').focus();
  }
  CSRF = d.csrf || '';
  // Someone else than before: what was waiting in this page is not theirs.
  if (S.user !== (d.username || username)) forgetUploads();
  S.user = d.username || username;
  store.set('dk-user', S.user);
  SETUP = false;
  showApp();
});

async function showApp() {
  document.body.dataset.state = 'app';
  $('whoName').textContent = S.user;
  $('whoAv').textContent = $('whoAv2').textContent = (S.user || 'a').slice(0, 1);
  $('whoBtn').setAttribute('aria-label', 'Account menu, ' + S.user);
  $('whoBtn2').setAttribute('aria-label', 'Account menu, ' + S.user);
  $('whoHost').textContent = hostOf();
  S.loaded = false;
  S.loadError = '';
  shownSection = null;
  // After a session ended and someone signed in again, the key list is that of the new session.
  renderConnect.loaded = false;
  $('keyReveal').innerHTML = '';
  route(true);
  // "Search or run" was pressed before the scripts were here: the box is open, with its letters.
  if (globalThis.EARLY?.handOver()) { holdBack(); commands(); }
  await Promise.all([loadConfig(), loadData(), loadStart()]);
  if (S.route.name === 'file' && bySlug(S.route.slug)) remember(S.route.slug);
  renderAll();
  laterFonts();
  arrive();
  openOnlyAnswer();
  resumeRun();
  offerDrafts();
}
// The cards are drawn: the fonts that waited for them may come (index.html, base.css).
function laterFonts() {
  if (!document.documentElement.classList.contains('fonts-later')) return;
  requestAnimationFrame(() => setTimeout(() => { document.documentElement.classList.remove('fonts-later'); store.set('dk-fonts', '2'); }));
}
// Only an answer from the server says whether someone is signed in. Without one the person is told
// that, never shown the sign-in form.
function showUnreachable(answered) {
  showLock();
  document.title = PRODUCT;
  $('lockTitle').textContent = 'Could not reach your dashboard';
  $('lockSub').textContent = answered ? 'The server answered with an error. Nothing was changed.' : NO_CONNECTION;
  $('lockArt').hidden = $('lockOwn').hidden = $('lockForm').hidden = $('lockLink').hidden = $('lockFoot').hidden = true;
  $('lockRetry').hidden = false;
  tryByItself();
}
// The server may be back: look every 5 seconds while somebody can see the page, for 5 minutes.
let unreachableTimer, unreachableTries = 0;
function tryByItself() {
  clearTimeout(unreachableTimer);
  if (unreachableTries >= 60) return;
  unreachableTimer = setTimeout(async () => {
    if ($('lockRetry').hidden || document.body.dataset.state !== 'lock' || document.hidden) return;
    unreachableTries++;
    const up = await fetch('/api/auth/session', { cache: 'no-store', signal: AbortSignal.timeout(4000) }).then((r) => r.ok, () => false);
    if (up) return checkSession();
    tryByItself();
  }, 5000);
}
document.addEventListener('visibilitychange', () => { if (!document.hidden && !$('lockRetry').hidden && document.body.dataset.state === 'lock') { unreachableTries = 0; tryByItself(); } });
let checking = false;
async function checkSession() {
  if (checking) return;
  checking = true;
  let res = null, s = null;
  try {
    const ask = () => fetch('/api/auth/session', { cache: 'no-store', signal: AbortSignal.timeout(20000) });
    const early = globalThis.EARLY?.take('/api/auth/session'); // asked by the first lines of the page
    res = await (early ? early.catch(ask) : ask());
    if (res.ok) s = await res.json();
  } catch {}
  checking = false;
  if (typeof s?.authenticated !== 'boolean') return showUnreachable(!!res && !res.ok);
  ELSEWHERE = s.signInElsewhere || null;
  if (ELSEWHERE) {
    S.user = 'Owner';
    $('pwForm').hidden = true;
  }
  // Signed in but holding no token (the page came from a cache or a frame) counts as signed
  // out: signing in hands one back.
  if (s.authenticated && CSRF) return showApp();
  SETUP = !!s.needsSetup;
  let note = '';
  try { note = sessionStorage.getItem('dk-lock-note') || ''; sessionStorage.removeItem('dk-lock-note'); } catch {}
  showLock(note);
}
async function tryAgain() {
  const done = busy($('lockRetry'), 'Trying…');
  await checkSession();
  done();
}
$('lockRetry').addEventListener('click', tryAgain);
addEventListener('online', () => { if (!$('lockRetry').hidden && document.body.dataset.state === 'lock') tryAgain(); });
// The name is on screen before the session check, as it will be after it.
if (document.body.dataset.frame === 'app') {
  $('whoName').textContent = S.user;
  $('whoAv').textContent = $('whoAv2').textContent = S.user.slice(0, 1);
}
checkSession();
