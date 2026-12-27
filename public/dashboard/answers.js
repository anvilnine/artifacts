// What an owner must not miss: answers from clients, and sent links that are about to end.
// The server gives both only to a signed-in dashboard, with the file list.

const unreadOf = (a) => a.answers?.unread || 0;
const unreadTotal = () => S.items.reduce((n, a) => n + unreadOf(a), 0);
// Files with unread answers, the newest answer first.
const unreadFirst = (a, b) => ts(b.answers?.at) - ts(a.answers?.at);
const deskOrder = (r) => (r.name === 'answers' || (r.name === 'library' && S.sort === 'updated')
  ? (a, b) => unreadFirst(a, b) || byRank(a, b) : byRank);

// A sent link is worth a word in its last week, or its last half when links are shorter than that.
const linkWarnMs = () => Math.min(7, (S.cfg?.linkDays || 30) / 2) * DAY;
// A file that ends first takes its links with it, and says so itself.
function linkEnding(a) {
  const left = ts(a.linkEndsAt) - Date.now();
  return a.visibility === 'private' && !a.disabled && !expired(a) && left > 0 && left < linkWarnMs()
    && !(a.expiresAt && Date.parse(a.expiresAt) <= ts(a.linkEndsAt));
}
const fileEndsThisWeek = (a) => !a.disabled && !expired(a) && !!a.expiresAt && Date.parse(a.expiresAt) - Date.now() < 7 * DAY;
const endsThisWeek = (a) => linkEnding(a) || fileEndsThisWeek(a);
const endsSoon = (a) => expiring(a) || linkEnding(a);
function dayWords(at) {
  const midnight = (t) => new Date(t).setHours(0, 0, 0, 0);
  const days = Math.round((midnight(at) - midnight(Date.now())) / DAY);
  return days <= 0 ? 'today' : days === 1 ? 'tomorrow'
    : 'on ' + (days < 7 ? new Intl.DateTimeFormat('en', { weekday: 'long' }).format(at) : fmtDate(at));
}

// Short, for the mark on a card: "Link ends Fri".
const shortDay = (at) => (dayWords(at) === 'today' ? 'today' : new Intl.DateTimeFormat('en', { weekday: 'short' }).format(at));

// Arriving at Answers from outside, such as from an email: when one answer waits, its file opens, as the
// link in the greeting does. Back then shows the answers.
function openOnlyAnswer() {
  if (S.route.name !== 'answers' || unreadTotal() !== 1) return;
  const { slug } = S.items.find(unreadOf);
  S.showFeedback = slug;
  location.hash = '#a/' + encodeURIComponent(slug);
}

// ---------------------------------------------------------------------------------------------
// The sidebar, the phone's bar and the tab's title.
// ---------------------------------------------------------------------------------------------
function syncAnswers() {
  if (document.body.dataset.state !== 'app') return;
  const n = S.loaded ? unreadTotal() : 0;
  const nav = $('navAnswers');
  nav.hidden = !n && S.route.name !== 'answers';
  $('nAnswers').textContent = n || '';
  nav.setAttribute('aria-label', n ? 'Answers, ' + n + ' new' : 'Answers');
  // On a phone "Answers" is in the sheet behind Projects, so that button carries the mark.
  const more = qs('.bnav [data-projects]');
  more.classList.toggle('has-answers', !!n);
  if (n) more.setAttribute('aria-label', 'Projects, ' + plural(n, 'new answer'));
  else more.removeAttribute('aria-label');
  document.title = (n ? '(' + n + ') ' : '') + document.title.replace(/^\(\d+\) /, '');
  cheer();
}

// ---------------------------------------------------------------------------------------------
// "Looks good": the flame, once. The server remembers it was said, so no other device says it again.
// ---------------------------------------------------------------------------------------------
const CHEER = { said: new Set(), files: new Map() };
// Where there is little height, as at 400% zoom or on a phone on its side, the card is part of the
// page: laid over it, it would be most of the screen.
const SHORT = matchMedia('(max-height: 500px)');
const placeCheer = (box) => (SHORT.matches ? $('main').prepend(box) : document.body.append(box));
SHORT.addEventListener('change', () => { const box = qs('.cheer'); if (box) placeCheer(box); });
function cheer() {
  if (document.hidden || document.body.dataset.state !== 'app') return;
  // A file that is just opening says its own yes, at the top of its page (file.js).
  const opening = (a) => S.route.name === 'file' && S.route.slug === a.slug && !Array.isArray(FILE.notes);
  const news = S.items.filter((a) => a.answers?.fresh && !CHEER.said.has(a.slug + ' ' + a.answers.at) && !opening(a));
  if (!news.length) return;
  for (const a of news) {
    CHEER.said.add(a.slug + ' ' + a.answers.at);
    // The file as its card names it, and the client by the name they typed.
    CHEER.files.set(a.slug, { file: labelOf(a), by: a.answers.by });
    api('POST', fileApi(a, '/feedback/seen'), { cheered: a.answers.at });
  }
  const one = CHEER.files.size === 1 ? [...CHEER.files][0] : null;
  const who = one && one[1].by ? '\u2068' + one[1].by + '\u2069' : 'Your client';
  const words = one ? who + ' said yes to ' + one[1].file + '.' : 'Your clients said yes to ' + CHEER.files.size + ' files.';
  let box = qs('.cheer');
  if (!box) {
    box = document.createElement('aside');
    box.className = 'cheer';
    box.setAttribute('aria-label', 'Good news');
    box.addEventListener('click', (e) => { if (e.target.closest('a, button')) endCheer(); });
    box.addEventListener('keydown', (e) => { if (e.key === 'Escape') endCheer(); });
    placeCheer(box);
  }
  box.innerHTML = `${flameSvg}<p dir="auto">${esc(words)}<span class="hint">Get a signature if you need one.</span></p>
    <button class="btn btn-ghost sm ib" type="button" aria-label="Dismiss">${ic('x')}</button>
    <a class="btn sm" href="${one ? '#a/' + encodeURIComponent(one[0]) : '#answers'}">${one ? 'See the answer' : 'See the answers'}</a>`;
  // Arrived while its file is open: the answer is on this page already.
  qs('a.btn', box).hidden = !!one && S.route.name === 'file' && S.route.slug === one[0];
  announce(words + ' Get a signature if you need one.');
}
function endCheer() {
  const box = qs('.cheer');
  if (!box) return;
  const held = box.contains(document.activeElement);
  box.remove();
  CHEER.files.clear();
  if (held) $('main').focus({ preventScroll: true });
}
document.addEventListener('visibilitychange', () => cheer());

// ---------------------------------------------------------------------------------------------
// Links that were handed out, and the message that goes with a new version.
// ---------------------------------------------------------------------------------------------
function linkHandedOut(a, end) {
  if (a.visibility !== 'private' || !(end > ts(a.linkEndsAt))) return;
  a.linkEndsAt = new Date(Math.min(end, Date.parse('9999-12-31'))).toISOString();
  if (isDesk(S.route)) redraw(a);
  renderStart();
}
// The dashboard shows links that came with a publish or a change. The server hears about the ones
// that were copied, to say when they end. A pinned copy's link is not one of these.
function noteCopied(url) {
  let path;
  try { path = new URL(url).pathname; } catch { return; }
  const slug = /\/a\/([a-z0-9-]+)\/?$/.exec(path)?.[1];
  const end = keyExpiry(url);
  if (!slug || !end) return;
  api('POST', '/api/artifacts/' + slug + '/link/copied', { until: new Date(Math.min(end, Date.parse('9999-12-31'))).toISOString() });
  const a = bySlug(slug);
  if (a) linkHandedOut(a, end);
}
// A private file needs a link with a key, or the reader could not open it. Somebody with a pinned
// link does not have "the same link", so with pinned copies the message does not say it.
function copyMessageFor(a) {
  const pinned = PINNABLE.has(a.type) ? api('GET', '/api/artifacts/' + encodeURIComponent(a.slug) + '/pins').then((r) => !r.ok || r.data.pins.length > 0) : Promise.resolve(false);
  const message = pinned.then(async (other) => 'Here is the new version' + (other ? '' : ', same link') + ': ' + (a.visibility === 'private' ? await mintLink(a) : canonicalLink(a)));
  let text = '';
  message.then((t) => { text = t; }, () => {});
  copyText(message).then((ok) => {
    if (ok && text) {
      const here = onlyHere(text);
      if (here) return toast('Message copied for testing. ' + reachText(here));
      offerSender();
      return toast('Message copied.' + (a.visibility === 'password' ? ' Send the password separately.' : ' Paste it to your client.'));
    }
    if (text) return copyByHand(text, 'Message');
    message.catch((err) => toast(err.message.replace(/\.?$/, '.') + ' Try again.', { error: true }));
  });
}

// ---------------------------------------------------------------------------------------------
// "Ends soon": this week, or the next 30 days.
// ---------------------------------------------------------------------------------------------
const SOON = { week: false };
function renderSoonPick() {
  const box = $('soonPick');
  box.hidden = S.route.name !== 'expiring';
  qsa('input', box).forEach((x) => { x.checked = (x.value === 'week') === SOON.week; });
}
$('soonPick').addEventListener('change', (e) => {
  SOON.week = e.target.value === 'week';
  renderLibrary();
  announce(SOON.week ? 'Showing what ends this week' : 'Showing what ends within 30 days');
});
$('startTop').addEventListener('click', (e) => {
  if (e.target.closest('[data-soon]')) SOON.week = true;
  const renew = e.target.closest('[data-renew]');
  if (!renew) return;
  const a = bySlug(renew.dataset.renew);
  if (a) copyLink(a);
});
