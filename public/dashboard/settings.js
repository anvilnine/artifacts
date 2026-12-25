// The Settings page: viewer, branding, usage and account.
'use strict';

// ---------------------------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------------------------
const BRAND_INPUTS = { brandName: 'productName', brandLogo: 'logoUrl', brandFavicon: 'faviconUrl', brandAccent: 'accentColor', brandFooter: 'footerText' };
const brandErrEl = (field) => $('brandErr' + field[0].toUpperCase() + field.slice(1));
const brandInputEl = (field) => $(Object.keys(BRAND_INPUTS).find((id) => BRAND_INPUTS[id] === field));
let savedSettings = null;
function readSettings() {
  const branding = {};
  for (const [id, field] of Object.entries(BRAND_INPUTS)) branding[field] = $(id).value.trim();
  return {
    frame: { enabled: $('frameEnabled').checked, default: $('frameDefault').checked },
    md: { font: $('mdFont').value, width: $('mdWidth').value, size: $('mdSize').value, theme: $('mdTheme').value },
    branding,
  };
}
function writeSettings(cfg) {
  $('frameEnabled').checked = !!(cfg.frame && cfg.frame.enabled);
  $('frameDefault').checked = !!(cfg.frame && cfg.frame.default);
  if (cfg.md) { $('mdFont').value = cfg.md.font; $('mdWidth').value = cfg.md.width; $('mdSize').value = cfg.md.size; $('mdTheme').value = cfg.md.theme; }
  for (const [id, field] of Object.entries(BRAND_INPUTS)) $(id).value = (cfg.branding && cfg.branding[field]) || '';
  syncAccentPicker();
  syncFrameCouple();
}
async function loadConfig() {
  const r = await api('GET', '/api/config');
  if (!r.ok) return;
  const cfg = r.data;
  S.cfg = cfg;
  if (cfg.baseUrl) S.baseUrl = cfg.baseUrl;
  S.artifactUrl = cfg.artifactUrl;
  if (cfg.frame) S.frame = { enabled: !!cfg.frame.enabled, default: !!cfg.frame.default };
  S.previewsAuto = !!(cfg.previews && cfg.previews.auto);
  S.limits = cfg.limits || {};
  offerTypes();
  $('whoHost').textContent = hostOf();
  writeSettings(cfg);
  savedSettings = JSON.stringify(readSettings());
  setDirty();
}
function setDirty(bad) {
  const dirty = savedSettings !== null && JSON.stringify(readSettings()) !== savedSettings;
  $('savebar').classList.toggle('dirty', dirty && !bad);
  $('savebar').classList.toggle('bad', !!bad);
  if (!bad) $('saveState').textContent = dirty ? 'Unsaved changes' : 'All changes saved';
  $('discardSettings').disabled = !dirty;
}
const syncFrameCouple = () => { $('frameCouple').hidden = $('frameEnabled').checked; };
$('setForm').addEventListener('input', () => { setDirty(); syncFrameCouple(); });
$('setForm').addEventListener('change', () => { setDirty(); syncFrameCouple(); });
$('discardSettings').addEventListener('click', () => { if (savedSettings) { writeSettings(JSON.parse(savedSettings)); clearBrandErrors(); setDirty(); renderContrast(); } });
function showSettings(section) {
  qsa('#setNav a').forEach((a) => a.setAttribute('aria-current', a.dataset.sec === (section || 'frame') ? 'true' : 'false'));
  renderContrast();
  $('pwUser').value = S.user;
  loadUsage();
  if (section) {
    const el = $('sec-' + section);
    if (el) setTimeout(() => { el.scrollIntoView({ block: 'start' }); const h = qs('h2', el); if (h) { h.tabIndex = -1; h.focus({ preventScroll: true }); } }, 0);
  }
}

// Usage. The switch saves by itself: it is outside the settings form and its save bar.
const USE_TYPES = { html: 'HTML', jsx: 'React (JSX)', tsx: 'React (TSX)', md: 'Markdown', zip: 'Zipped site', redirect: 'Redirect', pdf: 'PDF', bpmn: 'BPMN', other: 'Unknown' };
const USE_SIZES = { under100KB: 'Under 100 KB', under1MB: '100 KB to 1 MB', under10MB: '1 to 10 MB', under50MB: '10 to 50 MB', over50MB: 'Over 50 MB' };
function useRows(id, rows) {
  $(id).replaceChildren(...rows.map(([label, n]) => {
    const tr = document.createElement('tr');
    for (const text of [label, n.toLocaleString()]) { const td = document.createElement('td'); td.textContent = text; tr.append(td); }
    return tr;
  }));
}
function showUsage({ report: u, reporting: r, limits: room }) {
  const size = (n) => (n < 1e6 ? Math.ceil(n / 1e3).toLocaleString() + ' KB' : n < 1e9 ? (n / 1e6).toFixed(1) + ' MB' : (n / 1e9).toFixed(1) + ' GB');
  const files = (n) => n.toLocaleString() + (n === 1 ? ' file' : ' files');
  $('useState').textContent = files(u.artifacts) + ', ' + size(u.bytes) + ' of content. ' + files(u.publishedLast24h) + ' added in the last 24 hours.'
    + (u.unmeasured ? ' The size leaves out ' + files(u.unmeasured) + ' this server could not measure.' : '');
  $('useRoom').hidden = !room;
  if (room) {
    // Limits are set in units of 1,048,576 bytes, so they are shown in the same ones.
    const mb = (n) => (n < 1048576 ? Math.ceil(n / 1024) + ' KB' : n < 1024 * 1048576 ? +(n / 1048576).toFixed(1) + ' MB' : +(n / 1073741824).toFixed(2) + ' GB');
    const rows = [
      ['Files', room.files.toLocaleString() + (room.limitFiles ? ' of ' + room.limitFiles.toLocaleString() : '')],
      ['Storage', mb(room.bytes) + (room.limitBytes ? ' of ' + mb(room.limitBytes) : '') + '. Old versions and Trash count too.'],
    ];
    $('useRoom').innerHTML = rows.map(([k, v]) => `<dt>${k}</dt><dd>${esc(v)}</dd>`).join('');
  }
  useRows('useTypes', Object.entries(u.types).sort((a, b) => b[1] - a[1]).map(([k, n]) => [USE_TYPES[k] || k.toUpperCase(), n]));
  useRows('useSizes', Object.keys(USE_SIZES).filter((k) => u.sizes[k]).map((k) => [USE_SIZES[k], u.sizes[k]]));
  $('useTables').hidden = !u.artifacts;
  $('useReport').checked = r.enabled && r.available;
  $('useReport').disabled = !r.available;
  $('useReportState').textContent = !r.available ? 'This server has no report address. Set USAGE_REPORT_URL and restart it to use this.'
    : !r.enabled ? '' : r.lastError ? 'The last report was not sent: ' + r.lastError + '. The server tries again within a day.'
    : r.lastSentAt ? 'Last report sent ' + new Date(r.lastSentAt).toLocaleString() + ' to ' + r.url : 'On. The next report goes to ' + r.url;
  $('usePayload').textContent = JSON.stringify(u, null, 2);
  $('usePayloadBox').hidden = false;
}
async function loadUsage() {
  const r = await api('GET', '/api/usage');
  if (r.ok) showUsage(r.data);
  else $('useState').textContent = 'Could not count the files: ' + errText(r);
}
$('useReport').addEventListener('change', async (e) => {
  const box = e.target;
  box.disabled = true;
  $('useReportState').textContent = box.checked ? 'Sending the first report…' : 'Turning reports off…';
  const r = await api('PUT', '/api/usage', { enabled: box.checked });
  if (r.ok) return showUsage(r.data);
  box.checked = !box.checked;
  box.disabled = false;
  $('useReportState').textContent = 'Not saved: ' + errText(r);
});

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
function renderContrast() {
  const raw = $('brandAccent').value.trim();
  const c = parseColor(raw || '#2E16DF');
  const box = $('contrast');
  if (!c) { box.innerHTML = `<span class="fail">Not a colour this browser can read</span>`; return; }
  if (c.alpha) { box.innerHTML = `<span class="fail">Must be opaque: no transparency</span>`; return; }
  const L = ratio(c, LIGHT_PAPER);
  // The built-in accent ships its own dark tint; a configured one gets the derived variant.
  const dv = raw ? darkVariant(c) : { r: 0xAD, g: 0xA3, b: 0xFF };
  const D = ratio(dv, DARK_PAPER);
  const okL = L >= 4.5;
  // The server keeps a stored accent that predates the rule: the viewer pages may still paint it
  // (when it passed the old 3:1 rule), but this dashboard uses its built-in accent instead.
  const legacy = !okL && legacyAccent(raw);
  box.innerHTML = `<span class="${okL ? '' : 'fail'}"><i style="background:#FAF9FA;color:${hex(c)}">Aa</i>Light paper ${L.toFixed(2)}:1 ${okL ? 'passes' : 'fails, needs 4.5'}</span>`
    + (legacy ? `<span class="fail">Saved before the 4.5:1 rule. Viewer pages keep it if it read 3:1; this dashboard uses the built-in accent. Saving other fields keeps it; a new accent has to pass.</span>` : '')
    + `<span><i style="background:#201F37;color:${hex(dv)}">Aa</i>Dark paper ${D.toFixed(2)}:1${hex(dv) !== hex(c) ? ' as ' + hex(dv).toUpperCase() : ''}</span>`
    + (raw ? '' : `<span>Built-in ink blue</span>`);
}
$('brandAccent').addEventListener('input', () => { syncAccentPicker(); renderContrast(); });
$('brandAccentPick').addEventListener('input', () => { $('brandAccent').value = $('brandAccentPick').value.toUpperCase(); renderContrast(); setDirty(); });
function clearBrandErrors() {
  for (const field of Object.values(BRAND_INPUTS)) { brandErrEl(field).textContent = ''; brandInputEl(field).removeAttribute('aria-invalid'); }
}
function showBrandError(field, message) {
  brandErrEl(field).textContent = message.charAt(0).toUpperCase() + message.slice(1);
  const input = brandInputEl(field);
  input.setAttribute('aria-invalid', 'true');
  input.focus();
}
// Brand assets are same-origin or inline, never hotlinked. The server refuses a remote URL too;
// saying so here is quicker.
function localAssetError(value) {
  const raw = value.trim();
  if (!raw || (raw.startsWith('/') && !raw.startsWith('//'))) return '';
  if (/^data:image\/svg/i.test(raw)) return 'cannot be an SVG: an SVG runs script and nothing here sanitizes one. Use PNG, JPEG, WebP or GIF.';
  if (/^data:/i.test(raw)) return '';
  return 'must be a path on this server starting with a single /, or a data: image. Remote URLs are refused.';
}
guardSubmit($('setForm'), async () => {
  const body = readSettings();
  clearBrandErrors();
  for (const field of ['logoUrl', 'faviconUrl']) {
    const problem = localAssetError(body.branding[field]);
    if (problem) { $('saveState').textContent = 'Not saved: fix the field marked below.'; setDirty(true); return showBrandError(field, problem); }
  }
  const c = body.branding.accentColor ? parseColor(body.branding.accentColor) : null;
  // A saved accent from before the 4.5:1 rule may stay as it is; only a new one has to pass.
  if (c && !c.alpha && ratio(c, LIGHT_PAPER) < 4.5 && !legacyAccent(body.branding.accentColor)) { $('saveState').textContent = 'Not saved: the accent is too light.'; setDirty(true); return showBrandError('accentColor', 'reads ' + ratio(c, LIGHT_PAPER).toFixed(2) + ':1 on the light paper (#FAF9FA) and needs 4.5:1. Try a darker shade.'); }
  const r = await api('PUT', '/api/config', body);
  if (r.ok) {
    S.frame = { enabled: body.frame.enabled, default: body.frame.default };
    savedSettings = JSON.stringify(body);
    setDirty();
    $('saveState').textContent = 'Saved. Visitors see the change on their next page load.';
    toast('Settings saved.' + (JSON.stringify(body.branding) !== JSON.stringify((S.cfg && S.cfg.branding) || {}) ? ' Reload to see the new branding here.' : ''));
    S.cfg = { ...(S.cfg || {}), ...body };
    return;
  }
  // Every branding refusal starts with `branding.<field>`, so it lands under that field.
  const named = /^branding\.([A-Za-z]+)\s+(.*)$/s.exec(r.data.error || '');
  setDirty(true);
  if (named && Object.values(BRAND_INPUTS).includes(named[1])) { $('saveState').textContent = 'Not saved: fix the field marked below.'; showBrandError(named[1], named[2]); }
  else $('saveState').textContent = 'Not saved: ' + errText(r);
});

// Account
guardSubmit($('sec-account'), async () => {
  $('pwErr').textContent = '';
  $('pwState').textContent = '';
  const cur = $('pwCurrent').value, next = $('pwNew').value;
  if (!cur) { $('pwErr').textContent = 'Enter your current password.'; return $('pwCurrent').focus(); }
  if (next.length < 8) { $('pwErr').textContent = 'The new password needs at least 8 characters.'; return $('pwNew').focus(); }
  const r = await api('POST', '/api/auth/password', { currentPassword: cur, newPassword: next });
  if (!r.ok) { $('pwErr').textContent = r.status === 401 ? 'The current password is not right.' : errText(r); return; }
  if (r.data.csrf) CSRF = r.data.csrf;
  $('sec-account').reset();
  $('pwState').textContent = 'Password changed. Other devices were signed out.';
  toast('Password changed.');
});
