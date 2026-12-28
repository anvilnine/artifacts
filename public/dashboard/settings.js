// Settings, the notices on every screen, and the owner's own downloads.
'use strict';

// ---------------------------------------------------------------------------------------------
// Sections: #settings/<name>. A phone shows the list first; wider screens open on the first one.
// ---------------------------------------------------------------------------------------------
const SECTIONS = { you: 'You', room: 'Room left', sharing: 'What people see', brand: 'Your name and logo', files: 'Your files', about: 'About' };
// Addresses older dashboards used.
const OLD_SECTIONS = { account: 'you', usage: 'room', frame: 'sharing', markdown: 'sharing', branding: 'brand' };
const phoneSettings = matchMedia('(max-width: 760px)');
let shownSection = null; // null while another screen is open

function showSettings(section) {
  const asked = OLD_SECTIONS[section] || section;
  const known = SECTIONS[asked] ? asked : '';
  const shown = known || (phoneSettings.matches ? '' : 'you');
  const view = $('vSettings');
  view.dataset.sec = shown;
  qsa('.set-sec', view).forEach((el) => { el.hidden = el.dataset.sec !== shown; });
  qsa('a', $('setNav')).forEach((a) => a.dataset.sec === shown ? a.setAttribute('aria-current', 'page') : a.removeAttribute('aria-current'));
  $('setTitle').textContent = phoneSettings.matches && shown ? SECTIONS[shown] : 'Settings';
  $('setBack').hidden = !(phoneSettings.matches && shown);
  renderYou();
  renderNow();
  if (shown === shownSection) return;
  const moved = shownSection !== null;
  shownSection = shown;
  if (shown === 'you') $('pwUser').value = S.user;
  if (shown === 'room' || shown === 'files' || shown === 'about' || !shown) loadUsage();
  if (shown === 'room') renderRoom();
  if (shown === 'brand') { renderContrast(); renderPreview(); }
  if (shown === 'about') renderAbout();
  if (shown === 'files') renderExportLead();
  if (moved && phoneSettings.matches) {
    window.scrollTo(0, 0);
    $('setTitle').tabIndex = -1;
    $('setTitle').focus({ preventScroll: true });
  }
}
phoneSettings.addEventListener('change', () => { if (S.route.name === 'settings') showSettings(S.route.section); });

// The line under each name in the phone's list: what it is set to now.
function renderNow() {
  const branding = (S.cfg && S.cfg.branding) || {};
  const room = usageData && usageData.limits;
  const now = {
    you: S.user,
    room: room ? roomLine(room) : usageData && usageData.report ? plural(usageData.report.artifacts, 'file') : '',
    sharing: S.cfg ? (!S.frame.enabled ? 'No toolbar' : S.frame.default ? 'Toolbar on every file' : 'Toolbar where you turn it on') : '',
    brand: branding.productName || (branding.logoUrl ? 'Your logo' : 'Not set'),
    files: 'Download everything',
    about: S.cfg && S.cfg.version ? 'Version ' + S.cfg.version : 'Help',
  };
  qsa('[data-now]', $('setNav')).forEach((el) => { el.textContent = now[el.dataset.now]; });
}

// ---------------------------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------------------------
let configError = '';
async function loadConfig() {
  // Until the answer is here, the forms would show defaults as if they were the owner's choices.
  if (!S.cfg) { configError = ''; renderConfigError(); }
  const r = await api('GET', '/api/config');
  if (!r.ok) {
    configError = errText(r);
    renderConfigError();
    return;
  }
  configError = '';
  const cfg = r.data;
  S.cfg = cfg;
  adoptAccount(cfg.account);
  keepNew();
  if (cfg.baseUrl) S.baseUrl = cfg.baseUrl;
  S.artifactUrl = cfg.artifactUrl;
  if (cfg.frame) S.frame = { enabled: !!cfg.frame.enabled, default: !!cfg.frame.default };
  S.previewsAuto = !!(cfg.previews && cfg.previews.auto);
  S.limits = cfg.limits || {};
  offerTypes();
  $('whoHost').textContent = hostOf();
  // A hosted owner has no server to put a file on.
  $('brandPaths').hidden = Boolean(cfg.hosted);
  renderConfigError();
  writeSharing(cfg);
  if (!brandDirty()) writeBrand(cfg.branding);
  renderYou();
  renderNow();
  // The keys can arrive first, and what is said about one depends on where this copy runs.
  if (S.route.name === 'connect') globalThis.renderKeys?.(); // connect.js may still be on its way
  renderBanners();
  syncBlocked();
  if (S.limits.limited) loadUsage();
  if (shownSection === 'about') renderAbout();
  if (shownSection === 'room') renderRoom();
}

// Nothing here can be changed until the settings are read, so say that instead of showing defaults.
function renderConfigError() {
  for (const id of ['sharingBody', 'brandBody']) {
    const body = $(id);
    const old = body.previousElementSibling;
    if (old && old.classList.contains('set-fail')) old.remove();
    body.hidden = !S.cfg;
    if (S.cfg) continue;
    body.before(failPanel(configError ? 'Your settings did not load. ' + configError : 'Loading your settings…', configError && loadConfig));
  }
}
function failPanel(message, retry) {
  const box = document.createElement('div');
  box.className = 'panel set-fail';
  const p = document.createElement('p');
  p.textContent = message;
  p.setAttribute('role', retry ? 'alert' : 'status');
  box.append(p);
  if (retry) {
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'btn';
    again.textContent = 'Try again';
    again.onclick = () => { busy(again, 'Loading…'); retry(); };
    box.append(again);
  }
  return box;
}

// ---------------------------------------------------------------------------------------------
// Save by itself: a sign beside the setting, and "Try again" when the server says no.
// ---------------------------------------------------------------------------------------------
let saveQueue = Promise.resolve();
const signTimers = new Map();
function sign(el, kind, text, retry) {
  clearTimeout(signTimers.get(el));
  el.className = 'set-state ' + kind;
  el.innerHTML = (kind === 'ok' && text ? ic('check') : '') + '<span></span>';
  qs('span', el).textContent = text;
  if (retry) {
    const again = document.createElement('button');
    again.type = 'button';
    again.className = 'linkbtn';
    again.textContent = 'Try again';
    again.onclick = retry;
    el.append(again);
  }
  if (kind === 'ok') signTimers.set(el, setTimeout(() => { el.textContent = ''; }, 4000));
}
// One write at a time, so a quick second choice can never land before the first.
function saveSetting(el, patch) {
  sign(el, '', 'Saving…');
  saveQueue = saveQueue.then(async () => {
    const r = await api('PUT', '/api/config', patch);
    if (!r.ok) return sign(el, 'bad', 'Not saved. ' + errText(r), () => saveSetting(el, patch));
    adoptConfig(r.data);
    sign(el, 'ok', 'Saved');
  });
  return saveQueue;
}
function adoptConfig(data) {
  S.cfg = { ...S.cfg, frame: data.frame, md: data.md, branding: data.branding };
  S.frame = { enabled: !!data.frame.enabled, default: !!data.frame.default };
  renderNow();
}

function writeSharing(cfg) {
  const mode = !cfg.frame.enabled ? 'never' : cfg.frame.default ? 'all' : 'chosen';
  qsa('input[name=frameMode]').forEach((r) => { r.checked = r.value === mode; });
  qsa('[data-md]').forEach((el) => { el.value = cfg.md[el.dataset.md]; });
  const days = cfg.linkDays;
  const lasts = !days ? 'for a limited time' : days >= 1 ? 'for ' + plural(Math.round(days), 'day') : 'for ' + plural(Math.max(1, Math.round(days * 24)), 'hour');
  $('linkWords').textContent = 'Works ' + lasts + ' after you copy it. The file stays, and you can copy a new link.'
    + (cfg.hosted ? '' : ' Set CAP_TOKEN_TTL_DAYS on the server to change how long.');
}
qsa('input[name=frameMode]').forEach((r) => r.addEventListener('change', () => {
  const frame = r.value === 'never' ? { enabled: false } : { enabled: true, default: r.value === 'all' };
  saveSetting($('frameState'), { frame });
}));
qsa('[data-md]').forEach((el) => el.addEventListener('change', () => saveSetting($('mdState'), { md: { [el.dataset.md]: el.value } })));

// ---------------------------------------------------------------------------------------------
// You
// ---------------------------------------------------------------------------------------------
function renderYou() {
  $('youName').textContent = S.user;
  $('youAv').textContent = (S.user || 'a').slice(0, 1);
  $('youHost').textContent = 'Signed in on ' + hostOf();
  const theme = chosenTheme() || 'auto';
  qsa('input[name=theme]').forEach((r) => { r.checked = r.value === theme; });
}
qsa('input[name=theme]').forEach((r) => r.addEventListener('change', () => {
  if (r.value !== 'auto') return setTheme(r.value);
  store.set('dk-theme', 'auto');
  document.documentElement.dataset.theme = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  syncTheme();
}));
document.addEventListener('themechange', () => { if (S.route.name === 'settings') renderYou(); });
$('signOutHere').addEventListener('click', () => signOutHere($('signOutHere')));

// Password: the button appears once something is typed, and each field answers when it is left.
const PW_RULES = {
  pwCurrent: (v) => v ? '' : 'Enter your current password.',
  pwNew: (v) => v.length >= 8 ? '' : 'At least 8 characters.',
};
function pwCheck(id, show) {
  const input = $(id);
  const problem = PW_RULES[id](input.value);
  if (show || !problem) {
    $(id + 'Err').textContent = problem;
    if (problem) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  return !problem;
}
for (const id of Object.keys(PW_RULES)) {
  $(id).addEventListener('blur', () => { if ($(id).value) pwCheck(id, true); });
  $(id).addEventListener('input', () => {
    if ($(id).hasAttribute('aria-invalid')) pwCheck(id);
    $('pwFoot').hidden = !($('pwCurrent').value || $('pwNew').value);
    $('pwState').textContent = '';
    $('pwErr').textContent = '';
  });
}
$('pwShow').addEventListener('change', () => { for (const id of Object.keys(PW_RULES)) $(id).type = $('pwShow').checked ? 'text' : 'password'; });
guardSubmit($('pwForm'), async () => {
  $('pwErr').textContent = '';
  const bad = Object.keys(PW_RULES).filter((id) => !pwCheck(id, true));
  if (bad.length) return $(bad[0]).focus();
  const r = await api('POST', '/api/auth/password', { currentPassword: $('pwCurrent').value, newPassword: $('pwNew').value });
  if (r.status === 401) {
    $('pwCurrentErr').textContent = 'That is not your current password.';
    $('pwCurrent').setAttribute('aria-invalid', 'true');
    return $('pwCurrent').focus();
  }
  if (!r.ok) { $('pwErr').textContent = 'Not changed. ' + errText(r); return; }
  if (r.data.csrf) CSRF = r.data.csrf;
  $('pwForm').reset();
  for (const id of Object.keys(PW_RULES)) $(id).type = 'password';
  $('pwFoot').hidden = true;
  sign($('pwState'), 'ok', 'Password changed. Other devices were signed out.');
});

// ---------------------------------------------------------------------------------------------
// Room left
// ---------------------------------------------------------------------------------------------
let usageData = null, usageError = '', usageAsked = null;
// The report switch is kept apart from the counts: it has an answer even when the files could not
// be counted. `reportChange` moves on with every press, so a count asked for before it is not used.
let reporting = null, reportChange = 0;
// The counts this screen needs: the limits where there are any, else the report's totals.
const counted = (data) => Boolean(S.limits.limited ? data.limits : data.report);
function loadUsage() {
  if (usageAsked) return usageAsked;
  usageAsked = (async () => {
    const asked = reportChange;
    const r = await api('GET', '/api/usage');
    usageAsked = null;
    if (r.ok && asked === reportChange) reporting = r.data.reporting;
    if (r.ok && counted(r.data)) { usageData = r.data; usageError = ''; }
    else usageError = r.ok ? 'Try again in a moment.' : errText(r);
    renderRoom();
    renderReport();
    renderExportLead();
    renderNow();
    renderBanners();
    syncBlocked();
    if (S.route.name === 'room') renderHead();
  })();
  return usageAsked;
}

// Limits are set in units of 1,048,576 bytes, so sizes are shown in the same ones.
const roomSize = (n) => (n < 1048576 ? Math.ceil(n / 1024) + ' KB' : n < 1073741824 ? +(n / 1048576).toFixed(1) + ' MB' : +(n / 1073741824).toFixed(2) + ' GB');
const NEARLY = 0.9;
const share = (used, limit) => (limit ? used / limit : 0);
// What one more small file needs at least. With less than this free, nothing new fits.
const SMALLEST_UPLOAD = 8192;
function roomState(room) {
  if (!room) return { files: '', storage: '' };
  const files = !room.limitFiles ? '' : room.files >= room.limitFiles ? 'full' : share(room.files, room.limitFiles) >= NEARLY ? 'near' : '';
  const storage = !room.limitBytes ? '' : room.limitBytes - room.bytes < SMALLEST_UPLOAD ? 'full' : share(room.bytes, room.limitBytes) >= NEARLY ? 'near' : '';
  return { files, storage };
}
const roomLine = (room) => [
  room.limitFiles ? room.files.toLocaleString() + ' of ' + room.limitFiles.toLocaleString() + ' files' : plural(room.files, 'file'),
  room.limitBytes ? roomSize(room.bytes) + ' of ' + roomSize(room.limitBytes) : '',
].filter(Boolean).join(', ');

function meterHtml(label, used, limit, usedText, limitText, state) {
  const pct = Math.min(100, Math.max(used ? 1 : 0, (used / limit) * 100));
  return `<div class="meter ${state}">
    <div class="meter-h"><b>${label}</b><span>${usedText} of ${limitText}</span></div>
    <div class="meter-bar" role="meter" aria-label="${label}" aria-valuemin="0" aria-valuemax="${limit}" aria-valuenow="${Math.min(used, limit)}" aria-valuetext="${usedText} of ${limitText}"><i style="width:${pct.toFixed(1)}%"></i></div>
  </div>`;
}

const PARTS = [
  ['current', 'Current files', 'The files as they are now.'],
  ['versions', 'Earlier versions', 'Older copies kept after you replace a file.'],
  ['pins', 'Saved copies and answers', 'Versions kept for your links, and the answers sent to them.'],
  ['previews', 'Preview pictures', 'The small pictures on your cards.'],
  ['trash', 'Trash', 'Kept for 30 days, then removed.'],
];
const fileHref = (own) => own.trashed ? '#trash' : '#a/' + encodeURIComponent(own.slug);
function partAction(key, room) {
  if (!room.parts[key]) return '';
  if (key === 'current') return '<button class="btn sm" type="button" data-largest>See the largest</button>';
  if (key === 'trash') return '<a class="btn sm" href="#trash">Open Trash</a>';
  const own = key === 'versions' ? room.history : room.picture;
  if (!own) return '';
  const label = key === 'versions' ? 'Keep fewer' : 'Remove one';
  return `<a class="btn sm" href="${esc(fileHref(own))}" title="${esc(own.title)}" aria-label="${label}, on ${esc(own.title)}">${label}</a>`;
}

function planHtml(cfg, low) {
  if (!cfg.hosted || !cfg.accountUrl) return '';
  return `<div class="panel"><div class="set-row"><div><h3 class="set-h">Your plan</h3><p class="hint">${low ? 'More room comes with another plan.' : 'Billing is in your account.'}</p></div>
    <a class="btn${low ? ' btn-blue' : ''}" href="${esc(cfg.accountUrl)}" target="_blank" rel="noopener">${low ? 'See plans' : 'Your account'}${ic('open')}</a></div></div>`;
}

function renderRoom() {
  const body = $('roomBody');
  if (!usageData) {
    body.replaceChildren(failPanel(usageError ? 'The room used could not be worked out. ' + usageError : 'Working out the room used…', usageError && (() => { usageError = ''; renderRoom(); loadUsage(); })));
    return;
  }
  const cfg = S.cfg || {};
  const room = usageData.limits;
  const report = usageData.report;
  const upload = S.limits.uploadBytes ? ` One upload can be up to ${roomSize(S.limits.uploadBytes)}.` : '';
  if (!room) {
    body.innerHTML = `<div class="panel"><h3 class="set-h">What you use</h3>
      <p class="big">${esc(plural(report.artifacts, 'file'))}, ${esc(roomSize(report.bytes))}</p>
      <p class="hint">${cfg.hosted ? 'There is no limit on files or storage.' : 'This server has no limit on files or storage.'} Earlier versions, saved copies and Trash are not counted here.${esc(upload)}</p>
      <div class="set-foot"><a class="btn" href="#library">Open the library</a></div></div>` + planHtml(cfg, false);
    return;
  }
  const state = roomState(room);
  const low = Boolean(state.files || state.storage);
  const free = Math.max(0, room.limitBytes - room.bytes);
  const bars = [
    room.limitFiles
      ? meterHtml('Files', room.files, room.limitFiles, room.files.toLocaleString(), room.limitFiles.toLocaleString() + ' files', state.files)
      : `<div class="meter"><div class="meter-h"><b>Files</b><span>${esc(plural(room.files, 'file'))}, no limit</span></div></div>`,
    room.limitBytes
      ? meterHtml('Storage', room.bytes, room.limitBytes, roomSize(room.bytes), roomSize(room.limitBytes), state.storage)
      : `<div class="meter"><div class="meter-h"><b>Storage</b><span>${esc(roomSize(room.bytes))}, no limit</span></div></div>`,
  ].join('');
  // A damaged record takes a place under the file limit while the library cannot show it.
  const damaged = room.damaged
    ? `<p class="hint">${room.damaged === 1 ? '1 of these files has a damaged record and is not in the library.' : room.damaged.toLocaleString() + ' of these files have a damaged record and are not in the library.'}${cfg.hosted ? '' : ' Repair or remove its meta.json in storage.'}</p>` : '';
  const parts = PARTS.map(([key, name, hint]) => `<li>
      <i class="dot part-${key}" aria-hidden="true"></i>
      <div><b>${name}</b><span class="hint">${hint}</span></div>
      <span class="num">${room.parts[key] ? esc(roomSize(room.parts[key])) : 'None'}</span>
      <span class="act">${partAction(key, room)}</span></li>`).join('');
  const stack = PARTS.map(([key]) => room.parts[key] ? `<i class="part-${key}" style="flex-grow:${room.parts[key]}"></i>` : '').join('');
  const largest = (room.largest || []).map((own) => {
    const more = [own.trashed ? 'In Trash' : '', own.versions ? roomSize(own.versions) + ' in earlier versions' : ''].filter(Boolean).join(' ·\u00a0');
    return `<li><a href="${esc(fileHref(own))}"><span><b>${esc(own.title)}</b>${more ? `<small>${esc(more)}</small>` : ''}</span><span class="num">${esc(roomSize(own.bytes))}</span>${ic('chev')}</a></li>`;
  }).join('');
  const env = !cfg.hosted && low
    ? '<p class="hint">These limits are yours to raise: set STORAGE_LIMIT_MB or MAX_LIVE_FILES on the server and restart it.</p>' : '';
  body.innerHTML = `<div class="panel">${bars}${damaged}
      <p class="hint">${room.limitBytes ? esc(roomSize(free)) + ' of storage left.' : ''}${esc(upload)}</p>${env}${state.files ? '<div class="set-foot"><a class="btn" href="#room">Choose files to move to Trash</a></div>' : ''}</div>
    ${planHtml(cfg, low)}
    <div class="panel"><h3 class="set-h">What uses the storage</h3>
      <div class="stack" aria-hidden="true">${stack}</div>
      <ul class="parts">${parts}</ul>
      <p class="hint">Each stored item counts as 4 KB more than its size.</p></div>
    ${largest ? `<div class="panel" id="largest"><h3 class="set-h" tabindex="-1">Largest files</h3><ul class="biggest">${largest}</ul></div>` : ''}
    <div class="panel"><h3 class="set-h">At the limit</h3>
      <p class="hint">${room.limitFiles ? 'With no room for another file, you cannot publish a new one. You can still replace a file. Files in Trash do not count. Turned off and ended files do. ' : ''}${room.limitBytes ? 'With storage full, uploads that need more room are refused. Trash, earlier versions and saved copies count until they are removed. ' : ''}Links you already shared keep working.</p></div>`;
}
$('roomBody').addEventListener('click', (e) => {
  if (!e.target.closest('[data-largest]')) return;
  const h = qs('#largest h3', $('roomBody'));
  if (!h) return;
  h.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  h.focus({ preventScroll: true });
});

// ---------------------------------------------------------------------------------------------
// Notices on every screen, and what cannot work right now
// ---------------------------------------------------------------------------------------------
// Why a new file cannot be published now, in the owner's words, or '' when it can.
function publishBlock({ checkFiles = true } = {}) {
  const { mode } = S.limits;
  const hosted = S.cfg && S.cfg.hosted;
  if (mode === 'closed') return (hosted ? 'Your Dropkiln is closed' : 'This server is closed') + ', so nothing new can be published.';
  if (mode === 'no_uploads') return 'Uploads are paused, so nothing new can be published.';
  const room = usageData && usageData.limits;
  const state = roomState(room);
  if (checkFiles && state.files === 'full') return 'You have reached your limit of ' + plural(room.limitFiles, 'file') + '. Move one to Trash first.';
  if (state.storage === 'full') return 'Your storage is full. Make room in Settings first.';
  return '';
}
function notice() {
  const cfg = S.cfg;
  if (!cfg) return null;
  const hosted = cfg.hosted;
  const account = hosted && cfg.accountUrl ? [{ href: cfg.accountUrl, label: 'Go to your account', out: true }] : [];
  if (S.limits.mode === 'closed') {
    return {
      kind: 'bad',
      title: hosted ? 'Your Dropkiln is closed. Links you shared do not open.' : 'This server is closed. Shared links do not open.',
      body: hosted
        ? 'You can still sign in and download your files. Nothing new can be published.'
        : 'You can still sign in and download your files. To open it again, set SERVICE_MODE=active and restart the server.',
      acts: [{ href: '#settings/files', label: 'Download my files' }, ...account],
    };
  }
  if (S.limits.mode === 'no_uploads') {
    return {
      kind: 'warn',
      title: 'Uploads are paused. Links you shared still work.',
      body: hosted
        ? 'You cannot publish or replace files for now. You can still download them.'
        : 'SERVICE_MODE is no_uploads. Set it to active and restart the server to publish again.',
      acts: account,
    };
  }
  const room = usageData && usageData.limits;
  const state = roomState(room);
  if (!state.files && !state.storage) return null;
  const full = state.files === 'full' || state.storage === 'full';
  const titles = [];
  if (state.storage) titles.push((state.storage === 'full' ? 'Your storage is full: ' : 'Your storage is nearly full: ') + roomSize(room.bytes) + ' of ' + roomSize(room.limitBytes) + ' used.');
  if (state.files) titles.push((state.files === 'full' ? 'You have reached your file limit: ' : 'You are close to your file limit: ') + room.files + ' of ' + room.limitFiles + ' files.');
  // Only Trash frees a place under the file limit; the Room left page is about storage.
  const way = state.files && state.storage !== 'full' ? '#room' : '#settings/room';
  const onIt = S.route.name === 'room' || (way === '#settings/room' && S.route.name === 'settings' && S.route.section === 'room');
  return {
    kind: 'warn',
    title: titles.join(' '),
    body: hosted
      ? (full ? 'Links you shared still work. Make room, or move to a plan with more.' : 'Make room now, or move to a plan with more.')
      : 'Make room, or raise STORAGE_LIMIT_MB or MAX_LIVE_FILES on the server and restart it.',
    acts: onIt ? [] : [{ href: way, label: 'Make room' }, ...(hosted && cfg.accountUrl ? [{ href: cfg.accountUrl, label: 'See plans', out: true }] : [])],
  };
}
let noticeShown = '';
function renderBanners() {
  const n = notice();
  const html = !n ? '' : `<div class="banner ${n.kind}">${ic(n.kind === 'bad' ? 'off' : 'clock')}
    <div><b>${esc(n.title)}</b><p>${esc(n.body)}</p></div>
    ${n.acts.length ? `<div class="acts-row">${n.acts.map((a) => `<a class="btn sm" href="${esc(a.href)}"${a.out ? ' target="_blank" rel="noopener"' : ''}>${esc(a.label)}${a.out ? ic('open') : ''}</a>`).join('')}</div>` : ''}
  </div>`;
  // Redrawn only on a change, so a screen reader is not told the same thing again.
  if (html === noticeShown) return;
  noticeShown = html;
  $('banners').innerHTML = html;
}

// Buttons that cannot work look off and say why. They stay focusable, so the reason can be found.
const NEW_ACTIONS = '[data-new], [data-publishes], #vFile [data-act=dup]';
const REPLACE_ACTIONS = '#vFile [data-act=replace], #vFile [data-act=rebuild], #vFile [data-act=pv-up], #vFile [data-act=pv-regen], [data-version-restore]';
const offReason = (el) => {
  if (el.matches(NEW_ACTIONS)) return publishBlock();
  return S.limits.mode && S.limits.mode !== 'active' ? publishBlock() : '';
};
function syncBlocked() {
  for (const el of qsa(NEW_ACTIONS + ', ' + REPLACE_ACTIONS)) {
    const why = offReason(el);
    if (why) {
      if (!el.dataset.off) el.dataset.off = el.getAttribute('title') || ' ';
      el.setAttribute('aria-disabled', 'true');
      el.title = why;
    } else if (el.dataset.off) {
      el.removeAttribute('aria-disabled');
      if (el.dataset.off === ' ') el.removeAttribute('title'); else el.title = el.dataset.off;
      delete el.dataset.off;
    }
  }
  document.body.toggleAttribute('data-nopublish', Boolean(publishBlock()));
}
document.addEventListener('click', (e) => {
  const el = e.target.closest(NEW_ACTIONS + ', ' + REPLACE_ACTIONS);
  const why = el && offReason(el);
  if (!why) return;
  e.preventDefault();
  e.stopPropagation();
  toast(why, { error: true });
}, true);

// The file page and the cards are drawn again and again, and the version list arrives later.
new MutationObserver(() => syncBlocked()).observe($('vFile'), { childList: true, subtree: true });

// Called after every redraw. The room used is asked again only when the files changed.
let roomSeen = '';
function afterRender() {
  if (S.route.name !== 'settings') shownSection = null;
  const stamp = S.items.length + ':' + S.items.reduce((max, a) => (a.updatedAt > max ? a.updatedAt : max), '');
  if (S.loaded && stamp !== roomSeen) {
    roomSeen = stamp;
    if (S.limits.limited) loadUsage();
  }
  renderBanners();
  syncBlocked();
}

// ---------------------------------------------------------------------------------------------
// The owner's downloads. The browser does the download itself, from a one-time address.
// ---------------------------------------------------------------------------------------------
async function ownerDownload(what, name, slug) {
  const r = await api('POST', '/api/downloads', { what, slug });
  if (!r.ok) {
    if (r.data.code === 'export_running') return 'A download of everything is already running. Try again when it has finished.';
    if (r.status === 0) return NO_CONNECTION;
    return r.status >= 500 ? 'The server could not prepare it. Your files are as they were. Try again.' : errText(r);
  }
  const link = document.createElement('a');
  link.href = r.data.url;
  link.download = name;
  document.body.append(link);
  link.click();
  link.remove();
  return '';
}
function renderExportLead() {
  const report = usageData && usageData.report;
  $('exportLead').textContent = !report || !report.artifacts
    ? 'One zip file with the original of every file.'
    : 'One zip file with the original of every file: ' + plural(report.artifacts, 'file') + ', ' + roomSize(report.bytes) + '.';
}
$('exportBtn').addEventListener('click', async () => {
  const button = $('exportBtn');
  if (button.classList.contains('busy')) return;
  const done = busy(button, 'Preparing…');
  sign($('exportState'), '', 'Preparing your download…');
  const problem = await ownerDownload('everything', 'library-' + isoDay(0) + '.zip');
  done();
  if (problem) return sign($('exportState'), 'bad', 'Not started. ' + problem, () => button.click());
  sign($('exportState'), 'ok', 'Download started. Your browser shows how far it is.');
  clearTimeout(signTimers.get($('exportState')));
});

// ---------------------------------------------------------------------------------------------
// About
// ---------------------------------------------------------------------------------------------
const PROJECT_URL = 'https://github.com/anvilnine/artifacts';
// The help dialog where there is one, else the help page, else the section that lists what there is.
function helpAction() {
  if (typeof openHelp === 'function') return () => openHelp();
  const url = S.cfg && S.cfg.helpUrl;
  if (url) return () => window.open(url, '_blank', 'noopener');
  return () => { location.hash = '#settings/about'; };
}
function renderAbout() {
  const cfg = S.cfg || {};
  const out = (href, label) => `<a class="btn" href="${esc(href)}" target="_blank" rel="noopener">${label}${ic('open')}</a>`;
  const acts = [
    typeof openHelp === 'function' ? `<button class="btn" type="button" data-help>${ic('help')}Help and feedback</button>` : '',
    cfg.helpUrl ? out(cfg.helpUrl, helpPageWords()) : '',
    cfg.hosted ? '' : out(PROJECT_URL + '#readme', 'Documentation'),
    !cfg.hosted && typeof openHelp !== 'function' ? out(PROJECT_URL + '/issues/new/choose', 'Report a problem') : '',
  ].join('');
  $('helpActs').innerHTML = acts;
  // The software has its own name here, also where the owner's name stands elsewhere.
  if (!$('aboutArt').firstChild) $('aboutArt').innerHTML = kilnSvg();
  $('versionLine').textContent = cfg.version ? 'Dropkiln, version ' + cfg.version : 'Dropkiln';
  renderReport();
}
$('helpActs').addEventListener('click', (e) => { if (e.target.closest('[data-help]')) openHelp(); });

// Only for someone who runs the server. Where it has no address to send to, the switch says so.
function renderReport() {
  const r = reporting;
  const show = Boolean(r && S.cfg && !S.cfg.hosted);
  $('reportPanel').hidden = !show;
  if (!show) return;
  const box = $('useReport');
  box.checked = r.enabled;
  box.disabled = !r.available && !r.enabled;
  const report = usageData && usageData.report;
  $('usePayloadBox').hidden = !report;
  if (report) $('usePayload').textContent = JSON.stringify(report, null, 2);
  if ($('useReportState').classList.contains('bad')) return;
  $('useReportState').textContent = !r.available ? 'This server has no report address. Set USAGE_REPORT_URL and restart it to use this.'
    : !r.enabled ? 'Off. Reports would go to ' + r.url
      : r.lastError ? 'The last report was not sent: ' + r.lastError + '. It is tried again within a day.'
        : r.lastSentAt ? 'Last sent ' + fmtFull(r.lastSentAt) + ' to ' + r.url : 'The next report goes to ' + r.url;
}
$('useReport').addEventListener('change', async () => {
  const box = $('useReport');
  box.disabled = true;
  sign($('useReportState'), '', box.checked ? 'Sending the first report…' : 'Turning reports off…');
  reportChange += 1;
  const r = await api('PUT', '/api/usage', { enabled: box.checked });
  box.disabled = false;
  if (!r.ok) {
    box.checked = !box.checked;
    return sign($('useReportState'), 'bad', 'Not saved. ' + errText(r));
  }
  reporting = r.data.reporting;
  // Saved, but the files could not be counted just now: keep the counts already shown.
  if (counted(r.data)) usageData = r.data;
  $('useReportState').className = 'set-state';
  renderRoom();
  renderReport();
});

// ---------------------------------------------------------------------------------------------
// Your name and logo
// ---------------------------------------------------------------------------------------------
const BRAND_TEXT = { brandName: 'productName', brandAccent: 'accentColor', brandFooter: 'footerText' };
const BRAND_ERR = { productName: 'brandErrProductName', logoUrl: 'brandErrLogoUrl', faviconUrl: 'brandErrFaviconUrl', accentColor: 'brandErrAccentColor', footerText: 'brandErrFooterText' };
const BRAND_INPUT = { productName: 'brandName', logoUrl: 'logoFile', faviconUrl: 'faviconFile', accentColor: 'brandAccent', footerText: 'brandFooter' };
const PICKERS = { logoUrl: { key: 'logo', path: 'brandLogo', side: 384 }, faviconUrl: { key: 'favicon', path: 'brandFavicon', side: 128 } };
// The server's limit for an image kept in the settings (MAX_BRAND_URL_LEN in lib/branding.js).
const BRAND_IMAGE_MAX = 49152;
const images = { logoUrl: '', faviconUrl: '' };
let brandSaved = null;

function readBrand() {
  const branding = { ...images };
  for (const [id, field] of Object.entries(BRAND_TEXT)) branding[field] = $(id).value.trim();
  return branding;
}
const brandDirty = () => brandSaved !== null && JSON.stringify(readBrand()) !== JSON.stringify(brandSaved);
function writeBrand(branding) {
  for (const [id, field] of Object.entries(BRAND_TEXT)) $(id).value = branding[field] || '';
  for (const field of Object.keys(PICKERS)) setImage(field, branding[field] || '', true);
  brandSaved = readBrand();
  for (const field of Object.keys(BRAND_ERR)) brandError(field, '');
  syncAccentPicker();
  renderContrast();
  syncBrand();
}
function syncBrand() {
  const dirty = brandDirty();
  $('brandBar').hidden = !dirty;
  if (dirty) $('brandDone').textContent = '';
  else { $('brandBar').classList.remove('bad'); $('brandState').textContent = 'Not saved yet'; }
  renderPreview();
}
function setImage(field, value, quiet) {
  const { key, path } = PICKERS[field];
  images[field] = value;
  if (document.activeElement !== $(path)) $(path).value = value.startsWith('data:') ? '' : value;
  const box = $(key + 'Box');
  box.replaceChildren();
  if (value) {
    const img = document.createElement('img');
    img.alt = '';
    img.src = value;
    img.onerror = () => { box.replaceChildren(); box.insertAdjacentHTML('beforeend', ic('image')); brandError(field, 'No picture loads from that path.'); };
    box.append(img);
  } else box.innerHTML = ic('image');
  qs('span', $(key + 'Choose')).textContent = value ? 'Replace' : 'Choose image';
  $(key + 'Remove').hidden = !value;
  if (!quiet) { brandError(field, ''); syncBrand(); }
}
function brandError(field, message) {
  $(BRAND_ERR[field]).textContent = message ? message.charAt(0).toUpperCase() + message.slice(1) : '';
  const input = $(BRAND_INPUT[field]);
  if (message) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
}

// The picture is drawn again at a smaller size until it fits. That also leaves behind the camera
// details and the place a photo may carry.
async function shrinkImage(file, side) {
  const bitmap = await createImageBitmap(file);
  const longest = Math.max(bitmap.width, bitmap.height);
  // A small GIF is kept as it is, so it goes on moving.
  if (file.type === 'image/gif' && longest <= side && file.size * 4 / 3 + 30 <= BRAND_IMAGE_MAX) return readDataUrl(file);
  const canvas = document.createElement('canvas');
  for (let target = Math.min(side, longest); target >= 16; target = Math.floor(target * 0.8)) {
    const k = target / longest;
    canvas.width = Math.max(1, Math.round(bitmap.width * k));
    canvas.height = Math.max(1, Math.round(bitmap.height * k));
    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const png = canvas.toDataURL('image/png');
    if (png.length <= BRAND_IMAGE_MAX) return png;
    // Safari answers PNG here; the next size down is tried then.
    const webp = canvas.toDataURL('image/webp', 0.9);
    if (webp.startsWith('data:image/webp') && webp.length <= BRAND_IMAGE_MAX) return webp;
  }
  throw new Error('too big');
}
async function pickImage(field, file) {
  if (!file) return;
  brandError(field, '');
  if (file.type === 'image/svg+xml') return brandError(field, 'SVG pictures are not accepted. Save it as a PNG first.');
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type)) return brandError(field, '“' + file.name + '” is not a PNG, JPEG, WebP or GIF picture.');
  if (file.size > 10 * 1048576) return brandError(field, 'That picture is ' + roomSize(file.size) + '. Choose one under 10 MB.');
  const button = $(PICKERS[field].key + 'Choose');
  button.classList.add('busy');
  try {
    setImage(field, await shrinkImage(file, PICKERS[field].side));
  } catch {
    brandError(field, 'This file could not be read as a picture. Try another one.');
  }
  button.classList.remove('busy');
}
for (const [field, { key, path }] of Object.entries(PICKERS)) {
  const input = $(key + 'File');
  input.addEventListener('change', () => { pickImage(field, input.files[0]); input.value = ''; });
  $(key + 'Remove').addEventListener('click', () => { setImage(field, ''); $(key + 'File').focus(); });
  $(path).addEventListener('input', () => setImage(field, $(path).value.trim()));
  $(path).addEventListener('blur', () => brandError(field, localAssetError(images[field])));
  // A picture dropped here is for this field. It is not a file to publish.
  const zone = qs(`[data-pick="${field}"]`, $('brandForm'));
  zone.addEventListener('dragover', (e) => { if (!hasFiles(e)) return; e.preventDefault(); e.stopPropagation(); zone.classList.add('over'); });
  zone.addEventListener('dragenter', (e) => { if (hasFiles(e)) e.stopPropagation(); });
  zone.addEventListener('dragleave', (e) => { e.stopPropagation(); if (!zone.contains(e.relatedTarget)) zone.classList.remove('over'); });
  zone.addEventListener('drop', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    e.stopPropagation();
    zone.classList.remove('over');
    pickImage(field, e.dataTransfer.files[0]);
  });
}

// Pictures are same-origin or inline, never taken from another site. The server says so too.
function localAssetError(value) {
  const raw = value.trim();
  if (!raw || raw.startsWith('data:image/') || (raw.startsWith('/') && !raw.startsWith('//'))) return '';
  return 'A path has to start with a single /. Addresses on other sites are not accepted.';
}

// Live contrast against the papers the viewer pages use. The rule mirrors lib/branding.js:
// 4.5:1 on #FAF9FA, and the dark theme lightens the accent toward white until it reads 4.5:1 on
// #201F37.
const accentProbe = document.createElement('span');
function parseColor(value) {
  if (!value) return null;
  accentProbe.style.color = '';
  accentProbe.style.color = value;
  if (!accentProbe.style.color) return null;
  document.body.appendChild(accentProbe);
  const m = getComputedStyle(accentProbe).color.match(/[\d.]+/g);
  accentProbe.remove();
  if (!m || m.length < 3) return null;
  if (m.length >= 4 && Number(m[3]) < 1) return { alpha: true };
  return { r: Math.round(+m[0]), g: Math.round(+m[1]), b: Math.round(+m[2]) };
}
const hex = (c) => '#' + [c.r, c.g, c.b].map((n) => n.toString(16).padStart(2, '0')).join('');
function lum(c) { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); }
const ratio = (x, y) => { const a = lum(x), b = lum(y); return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05); };
const LIGHT_PAPER = { r: 0xFA, g: 0xF9, b: 0xFA }, DARK_PAPER = { r: 0x20, g: 0x1F, b: 0x37 };
function darkVariant(c) {
  for (let w = 0; w <= 100; w++) {
    const k = (100 - w) / 100;
    const o = { r: Math.round(c.r * k + 255 * (1 - k)), g: Math.round(c.g * k + 255 * (1 - k)), b: Math.round(c.b * k + 255 * (1 - k)) };
    if (ratio(o, DARK_PAPER) >= 4.5) return o;
  }
  return { r: 255, g: 255, b: 255 };
}
// The accent the server has stored, unchanged in the field.
const legacyAccent = (raw) => !!raw && !!S.cfg && !!S.cfg.branding && String(S.cfg.branding.accentColor || '').trim().toLowerCase() === String(raw).trim().toLowerCase();
function syncAccentPicker() {
  const c = parseColor($('brandAccent').value.trim());
  $('brandAccentPick').value = c && !c.alpha ? hex(c) : '#2e16df';
}
function accentProblem(raw) {
  if (!raw || legacyAccent(raw)) return '';
  const c = parseColor(raw);
  if (!c) return 'That is not a colour. Try a value such as #2E16DF.';
  if (c.alpha) return 'The colour cannot be see-through.';
  return ratio(c, LIGHT_PAPER) >= 4.5 ? '' : 'Too light to read on white. Try a darker shade.';
}
function renderContrast() {
  const raw = $('brandAccent').value.trim();
  const c = parseColor(raw || '#2E16DF');
  const box = $('contrast');
  if (!c || c.alpha) { box.innerHTML = ''; return; }
  const L = ratio(c, LIGHT_PAPER);
  // The built-in accent ships its own dark tint; a configured one gets the derived variant.
  const dv = raw ? darkVariant(c) : { r: 0xAD, g: 0xA3, b: 0xFF };
  const okL = L >= 4.5;
  // The server keeps a stored accent that predates the rule: the viewer pages may still paint it
  // (when it passed the old 3:1 rule), but this dashboard uses its built-in accent instead.
  const legacy = !okL && legacyAccent(raw);
  box.innerHTML = `<span class="${okL ? '' : 'fail'}"><i style="background:var(--page-paper);color:${hex(c)}">Aa</i>Light pages ${L.toFixed(1)}:1 ${okL ? 'readable' : 'needs 4.5'}</span>`
    + `<span><i style="background:var(--page-paper-dark);color:${hex(dv)}">Aa</i>Dark pages ${ratio(dv, DARK_PAPER).toFixed(1)}:1</span>`
    + (legacy ? '<span class="fail">Saved before the 4.5:1 rule. A new colour has to pass it.</span>' : '');
}

// What each field has to say. Shown once the field is left, and cleared while it is being fixed.
function textProblem(id) {
  const value = $(id).value;
  if (id === 'brandAccent') return accentProblem(value.trim());
  return /[<>]/.test(value) ? 'Remove the < and > signs.' : '';
}
for (const [id, field] of Object.entries(BRAND_TEXT)) {
  $(id).addEventListener('input', () => {
    if ($(id).hasAttribute('aria-invalid') && !textProblem(id)) brandError(field, '');
    if (id === 'brandAccent') { syncAccentPicker(); renderContrast(); }
    syncBrand();
  });
  $(id).addEventListener('blur', () => brandError(field, textProblem(id)));
}
$('brandAccentPick').addEventListener('input', () => {
  $('brandAccent').value = $('brandAccentPick').value.toUpperCase();
  brandError('accentColor', textProblem('brandAccent'));
  renderContrast();
  syncBrand();
});
$('brandDiscard').addEventListener('click', () => { writeBrand(brandSaved); $('brandName').focus(); });

guardSubmit($('brandForm'), async () => {
  const body = readBrand();
  const problems = [
    ...Object.entries(BRAND_TEXT).map(([id, field]) => [field, textProblem(id)]),
    ...Object.keys(PICKERS).map((field) => [field, localAssetError(body[field])]),
  ].filter(([, problem]) => problem);
  const refuse = (words) => { $('brandBar').classList.add('bad'); $('brandState').textContent = words; };
  if (problems.length) {
    for (const [field, problem] of problems) brandError(field, problem);
    refuse('Not saved. Fix the field marked above.');
    return $(BRAND_INPUT[problems[0][0]]).focus();
  }
  $('brandBar').classList.remove('bad');
  $('brandState').textContent = 'Saving…';
  const r = await api('PUT', '/api/config', { branding: body });
  if (!r.ok) {
    // Every branding refusal starts with `branding.<field>`, so it lands under that field.
    const named = /^branding\.([A-Za-z]+)\s+(.*)$/s.exec(r.data.error || '');
    if (named && BRAND_ERR[named[1]]) {
      brandError(named[1], named[2]);
      refuse('Not saved. Fix the field marked above.');
      return $(BRAND_INPUT[named[1]]).focus();
    }
    return refuse('Not saved. ' + errText(r));
  }
  adoptConfig(r.data);
  writeBrand(r.data.branding);
  $('brandDone').innerHTML = ic('check') + '<span>Saved. Clients see it the next time they open a link.</span><button class="linkbtn" type="button">Reload to see it here</button>';
  qs('button', $('brandDone')).onclick = () => location.reload();
});

// What a client sees, drawn here because this page may not frame another one. It follows
// shells/frame.html, shells/password.html and shells/not-found.html in their light colours.
function renderPreview() {
  const box = $('pvw');
  if (!box.offsetParent) return;
  const { productName: name, logoUrl: logo, accentColor, footerText: footer } = readBrand();
  const c = accentColor ? parseColor(accentColor) : null;
  const fill = c && !c.alpha && (ratio(c, LIGHT_PAPER) >= 4.5 || legacyAccent(accentColor)) ? c : parseColor('#2E16DF');
  const onFill = ratio(fill, { r: 11, g: 13, b: 15 }) >= ratio(fill, { r: 255, g: 255, b: 255 }) ? '#0b0d0f' : '#ffffff';
  const kind = (qs('input[name=pvw]:checked') || {}).value || 'desktop';
  const mark = (cls) => logo ? `<img class="${cls}" data-logo alt="">` : '';
  const quiet = '<img class="pvw-quiet" src="/dropkiln.svg" alt="">';
  const sender = `<div class="pvw-sender">${logo ? mark('pvw-logo') : name ? '' : quiet}${name || !logo ? `<b>${esc(name || 'Dropkiln')}</b>` : ''}</div>`;
  const foot = footer ? `<p class="pvw-foot">${esc(footer)}</p>` : '';
  const lines = '<div class="pvw-doc"><i></i><i></i><i></i><i></i></div>';
  const toolbar = !S.frame.enabled ? '' : `<div class="pvw-bar">${logo ? mark('pvw-logo') : name ? '' : quiet}
      <div class="pvw-title">${name ? `<small>${esc(name)}</small>` : ''}<b>Project proposal</b></div>
      <span class="pvw-icon pvw-up">${ic('chev')}</span><span class="pvw-icon">${ic('dots')}</span></div>`;
  const pages = {
    desktop: `<div class="pvw-screen wide">${toolbar}${lines}</div>`,
    phone: `<div class="pvw-screen tall">${toolbar}${lines}</div>`,
    password: `<div class="pvw-screen wide pvw-wall"><div class="pvw-sheet">${sender}<b class="pvw-h">Enter the password</b><p>Ask the person who sent this link if you do not have it.</p><span class="pvw-input"></span><span class="pvw-btn wide">Open</span>${foot}</div></div>`,
    dead: `<div class="pvw-screen wide pvw-wall"><div class="pvw-sheet">${sender}<b class="pvw-h">This link does not work</b><p>Open it again from the message you got, or ask the person who sent it for a new one.</p>${foot}</div></div>`,
  };
  box.style.setProperty('--pvw-fill', hex(fill));
  box.style.setProperty('--pvw-on', onFill);
  box.setAttribute('role', 'img');
  box.setAttribute('aria-label', { desktop: 'A shared page on a computer', phone: 'A shared page on a phone', password: 'The password page', dead: 'The page of a link that does not work' }[kind] + (name ? ', from ' + name : ''));
  box.innerHTML = pages[kind];
  for (const img of qsa('[data-logo]', box)) { img.onerror = () => img.remove(); img.src = logo; }
  const barless = !S.frame.enabled && (kind === 'desktop' || kind === 'phone');
  $('pvwNote').hidden = !barless;
  $('pvwNote').textContent = barless ? 'The toolbar is off, so a shared page shows only the file.' : '';
}
qsa('input[name=pvw]').forEach((r) => r.addEventListener('change', renderPreview));
