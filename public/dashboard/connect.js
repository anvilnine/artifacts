// The Connect page: CLI, MCP and API keys.
'use strict';

// ---------------------------------------------------------------------------------------------
// Connect: CLI, MCP and API keys
// ---------------------------------------------------------------------------------------------
const spanC = (cls, t) => `<span class="${cls}">${esc(t)}</span>`;
function renderConnect() {
  const base = S.baseUrl;
  $('cliSnip').innerHTML = [
    spanC('c', '# install once'),
    spanC('p', '$') + ' npm install -g github:anvilnine/artifacts',
    spanC('c', '# point it at this server'),
    spanC('p', '$') + ' export ARTIFACTS_URL=' + esc(base),
    spanC('p', '$') + ' export ARTIFACTS_API_KEY=' + spanC('s', '<a key from this page>'),
    spanC('c', '# publish'),
    spanC('p', '$') + ' artifacts publish report.html',
  ].join('\n');
  renderMcp();
  if (!renderConnect.loaded) { renderConnect.loaded = true; loadKeys(); resetConnectKey(); }
}
function renderMcp() {
  const kind = (qs('input[name=mcpKind]:checked') || {}).value || 'claude';
  const url = S.baseUrl + '/mcp';
  const env = '$' + '{ARTIFACTS_API_KEY}';
  $('t3Hint').hidden = kind !== 't3';
  $('mcpHint').hidden = kind === 't3';
  if (kind === 't3') $('mcpSnip').textContent = url;
  else if (kind === 'claude') $('mcpSnip').innerHTML = spanC('p', '$') + ' claude mcp add --transport http artifacts ' + esc(url) + ' \\\n    --header "Authorization: Bearer ' + esc(env) + '" --scope user';
  else if (kind === 'codex') $('mcpSnip').innerHTML = spanC('c', '# ~/.codex/config.toml') + '\n' + spanC('s', '[mcp_servers.artifacts]') + '\nurl = "' + esc(url) + '"\nbearer_token_env_var = "ARTIFACTS_API_KEY"';
  else $('mcpSnip').textContent = JSON.stringify({ mcpServers: { artifacts: { type: 'http', url, headers: { Authorization: 'Bearer ' + env } } } }, null, 2);
}
qsa('input[name=mcpKind]').forEach((r) => r.addEventListener('change', renderMcp));
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-copy-el]');
  if (!b) return;
  const text = $(b.dataset.copyEl).textContent;
  copyText(text).then((ok) => ok ? toast('Copied.') : copyByHand(text, 'Snippet'));
});

async function loadKeys() {
  const r = await api('GET', '/api/keys');
  $('keyListErr').textContent = r.ok ? '' : 'Could not load keys: ' + errText(r);
  if (r.ok) renderKeys(Array.isArray(r.data) ? r.data : []);
}
function renderKeys(keys) {
  $('keyCount').textContent = keys.length ? plural(keys.length, 'key') : '';
  if (!keys.length) { $('keyList').innerHTML = `<tr><td colspan="4" class="hint" style="padding:16px 6px">No keys yet. Create one below for the CLI or an agent.</td></tr>`; return; }
  $('keyList').innerHTML = keys.map((k) => {
    const exp = k.expiresAt && Date.parse(k.expiresAt) < Date.now();
    const bits = [k.prefix ? k.prefix + '…' : '', k.lastUsedAt ? 'used ' + ago(k.lastUsedAt) : 'never used', k.redirects ? plural(k.redirects, 'redirect') : ''].filter(Boolean).join(' · ');
    const scope = k.broken ? '<span class="badge bad">Broken</span>' : esc((k.scopes || []).map((s) => s[0].toUpperCase() + s.slice(1)).join(', '));
    const state = k.broken ? '' : k.disabled ? ' <span class="badge">Disabled</span>' : exp ? ' <span class="badge bad">Expired</span>' : '';
    return `<tr class="${k.disabled || k.broken || exp ? 'off' : ''}"><td class="kname"><b>${esc(k.name)}${state}</b><small>${esc(k.broken ? 'Always answers 401. Revoke it and make a new one.' : bits)}</small></td><td data-l="Scope">${scope}</td><td class="mono" style="font-size:12px" data-l="Expires">${k.expiresAt ? `<span title="${esc(fmtFull(k.expiresAt))}">${esc(fmtDate(k.expiresAt, true))}</span>` : 'Never'}</td>
        <td class="kacts">${k.broken ? '' : `<button class="btn btn-ghost sm" type="button" data-ktoggle="${esc(k.id)}" data-off="${k.disabled ? '1' : ''}" aria-label="${k.disabled ? 'Enable' : 'Disable'} key ${esc(k.name)}">${k.disabled ? 'Enable' : 'Disable'}</button>`}<button class="btn btn-danger sm" type="button" data-krevoke="${esc(k.id)}" data-name="${esc(k.name)}" data-broken="${k.broken ? '1' : ''}" aria-label="Revoke key ${esc(k.name)}">Revoke</button></td></tr>`;
  }).join('');
}
$('keyList').addEventListener('click', async (e) => {
  const t = e.target.closest('[data-ktoggle]');
  if (t) {
    const done = busy(t, t.dataset.off ? 'Enabling…' : 'Disabling…');
    const r = await api('PATCH', '/api/keys/' + encodeURIComponent(t.dataset.ktoggle), { disabled: !t.dataset.off });
    if (!r.ok) { done(); return toast(errText(r, 'Could not change the key'), { error: true }); }
    toast(t.dataset.off ? 'Key enabled.' : 'Key disabled. Anything using it gets 401 until you enable it.');
    return loadKeys();
  }
  const d = e.target.closest('[data-krevoke]');
  if (d) {
    const ok = await confirmDlg('Revoke “' + d.dataset.name + '”?', d.dataset.broken ? 'It already answers 401 for everything. Revoking removes the record.' : 'Any CLI, agent or script using this key stops working at once.', 'Revoke key', true);
    if (!ok) return;
    const r = await api('DELETE', '/api/keys/' + encodeURIComponent(d.dataset.krevoke));
    if (!r.ok) return toast(errText(r, 'Could not revoke the key'), { error: true });
    toast('Key revoked.');
    loadKeys();
    $('keyName').focus();
  }
});
const quickKeyForm = $('keyForm').cloneNode(true);
quickKeyForm.id = 'quickKeyForm';
quickKeyForm.style.marginTop = '';
qs('h3', quickKeyForm).remove();
qsa('[id]', quickKeyForm).forEach(el => el.id = 'quick-' + el.id);
qs('label[for]', quickKeyForm).htmlFor = 'quick-keyExpiry';
qs('input[type=date]', quickKeyForm).setAttribute('aria-describedby', 'quick-keyExpHint');
$('commandReveal').before(quickKeyForm);

function openCommandKey() {
  $('commandSearch').hidden = true;
  $('commandKey').hidden = false;
  $('dCommands').setAttribute('aria-label', 'New API key');
  resetQuickKey();
  qs('input[type=text]', quickKeyForm).focus();
}
function backToCommands() {
  $('commandKey').hidden = true;
  $('commandSearch').hidden = false;
  $('dCommands').setAttribute('aria-label', 'Search or run');
  $('commandQuery').focus();
}
$('commandBack').onclick = backToCommands;
$('dCommands').addEventListener('cancel', e => {
  if (quickKeyForm.dataset.busy) e.preventDefault();
  else if (!$('commandKey').hidden && !quickKeyForm.hidden) {
    e.preventDefault();
    backToCommands();
  }
});
$('dCommands').addEventListener('click', e => {
  if (e.target === $('dCommands') && (quickKeyForm.dataset.busy || quickKeyForm.hidden)) e.stopPropagation();
  if (quickKeyForm.dataset.busy && e.target.closest('button')) e.stopPropagation();
}, true);
$('dCommands').addEventListener('closed', () => {
  $('commandReveal').replaceChildren();
  $('commandList').replaceChildren();
  $('commandQuery').value = '';
  $('commandQuery').removeAttribute('aria-activedescendant');
  $('commandQuery').oninput = $('commandQuery').onkeydown = null;
});

function bindKeyForm(form, box) {
  const nameInput = qs('input[type=text]', form), expiry = qs('input[type=date]', form);
  const error = qs('.err', form), hint = qs('.hint', form);
  function syncExpiry() {
    hint.textContent = expiry.value ? 'Stops working at the end of ' + fmtDate(expiry.value + 'T12:00:00', true) + '.' : 'Never expires. Revoke it when you are done with it.';
  }
  function setExpiry(days) { expiry.value = days ? isoDay(days) : ''; syncExpiry(); }
  function reset() {
    form.reset();
    error.textContent = '';
    expiry.min = isoDay(0);
    setExpiry(90);
  }
  qs('.presets', form).onclick = e => { const b = e.target.closest('[data-d]'); if (b) setExpiry(+b.dataset.d); };
  expiry.oninput = syncExpiry;
  guardSubmit(form, async () => {
    error.textContent = '';
    const name = nameInput.value.trim();
    if (!name) { error.textContent = 'Name the key after where it will live, such as “Laptop CLI”.'; return nameInput.focus(); }
    const day = expiry.value;
    if (day && day < isoDay(0)) { error.textContent = 'That date has passed. Pick a future date, or Never.'; return expiry.focus(); }
    const scope = qs('input[name=scope]:checked', form).value;
    const r = await api('POST', '/api/keys', { name, scopes: [scope], expiresAt: day ? endOfDay(day) : undefined });
    if (!r.ok || !r.data.key) { error.textContent = errText(r, 'Could not create the key'); return; }
    reset();
    if (form === quickKeyForm) {
      if (!$('dCommands').open) return;
      $('commandBack').hidden = form.hidden = true;
    }
    revealKey(box, r.data.key, () => {
      box.replaceChildren();
      if (form === quickKeyForm) $('dCommands').close();
      else nameInput.focus();
    });
    if (renderConnect.loaded) loadKeys();
  });
  return reset;
}
const resetConnectKey = bindKeyForm($('keyForm'), $('keyReveal'));
const resetQuickKey = bindKeyForm(quickKeyForm, $('commandReveal'));

function revealKey(box, key, done) {
  const env = 'export ARTIFACTS_URL=' + S.baseUrl + '\nexport ARTIFACTS_API_KEY=' + key;
  box.innerHTML = `<div class="reveal"><p><b>Copy this key now.</b> It is shown once; the server keeps only a hash of it.</p>
      <div class="linkchip"><code>${esc(key)}</code><button class="btn sm" type="button" data-kc="key">${ic('copy')}Copy</button></div>
      <p class="cstate" role="status"></p>
      <div class="acts-row" style="margin-top:6px"><button class="btn sm" type="button" data-kc="env">${ic('copy')}Copy as environment variables</button><button class="btn btn-ghost sm" type="button" data-kdone>I saved it</button></div></div>`;
  qsa('[data-kc]', box).forEach((b) => b.addEventListener('click', () => {
    const text = b.dataset.kc === 'env' ? env : key;
    const st = qs('.cstate', box);
    copyText(text).then((ok) => { st.className = 'cstate ' + (ok ? 'ok' : 'bad'); st.textContent = ok ? (b.dataset.kc === 'env' ? 'Both lines copied. Paste them into your shell.' : 'Key copied.') : 'Could not copy. Select the key and copy it by hand.'; });
  }));
  qs('[data-kdone]', box).addEventListener('click', done);
  qs('[data-kc=key]', box).focus();
}
