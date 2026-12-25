// The file page and preview images.
'use strict';

// ---------------------------------------------------------------------------------------------
// Preview images
// ---------------------------------------------------------------------------------------------
// Automatic previews are drawn after the publish answers, so look again a few times and swap
// the miniature for the picture when it lands. Only the desk is redrawn: a form on the file
// page is never reset under someone typing.
function pollPreviews(slugs, tries) {
  setTimeout(async () => {
    const r = await api('GET', '/api/artifacts');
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
    if (!r.ok) return toast(r.status === 404 ? 'This server does not take preview images yet.' : errText(r, 'Could not set the preview'), { error: true });
    const live = bySlug(a.slug);
    if (live) live.preview = r.data.preview;
    toast('Preview image set.');
    renderAll();
    if (after) after();
  });
  input.click();
}
async function removePreview(a) {
  const r = await api('DELETE', '/api/artifacts/' + encodeURIComponent(a.slug) + '/preview');
  if (!r.ok) return toast(errText(r, 'Could not remove the preview'), { error: true });
  delete a.preview;
  toast('Preview removed. The desk shows the drawn miniature again.');
  renderAll();
}
async function regenPreview(a, btn) {
  btn.classList.add('busy');
  const label = btn.lastChild.textContent;
  btn.lastChild.textContent = 'Drawing…';
  const r = await api('POST', '/api/artifacts/' + encodeURIComponent(a.slug) + '/preview/refresh');
  btn.classList.remove('busy');
  btn.lastChild.textContent = label;
  if (!r.ok) return toast(errText(r, 'Could not draw a preview'), { error: true });
  a.preview = r.data.preview;
  toast('Preview redrawn.');
  renderAll();
}

// ---------------------------------------------------------------------------------------------
// The file page
// ---------------------------------------------------------------------------------------------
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
// A redraw of the file page (after Disable, a new preview, Repoint, a refresh) keeps whatever is
// typed into the Details form and not saved yet.
function snapForm(form) {
  const active = document.activeElement;
  return {
    fields: qsa('input[data-f], select[data-f], textarea[data-f]', form).map((el) => [el.dataset.f, el.value]),
    radios: qsa('input[type=radio]:checked', form).map((r) => [r.name, r.value]),
    tags: form._tagEd ? form._tagEd.get() : null,
    open: qsa('details', form).map((d) => d.open),
    focus: active && form.contains(active) && active.dataset.f ? active.dataset.f : '',
  };
}
function restoreForm(form, snap) {
  for (const [k, val] of snap.fields) {
    const el = qs(`[data-f="${k}"]`, form);
    if (!el) continue;
    if (k === 'project' && val && !qs(`option[value="${CSS.escape(val)}"]`, el)) projectOptions(el, val);
    el.value = val;
  }
  for (const [name, val] of snap.radios) { const r = qs(`input[name="${name}"][value="${CSS.escape(val)}"]`, form); if (r) r.checked = true; }
  if (snap.tags && form._tagEd) form._tagEd.set(snap.tags);
  qsa('details', form).forEach((d, i) => { if (snap.open[i] !== undefined) d.open = snap.open[i]; });
  if (form._sync) form._sync();
  if (form._dirty) form._dirty();
  if (snap.focus) { const el = qs(`[data-f="${snap.focus}"]`, form); if (el) el.focus({ preventScroll: true }); }
}
async function loadVersions(a, box) {
  const base = '/api/artifacts/' + encodeURIComponent(a.slug) + '/versions';
  const result = await api('GET', base);
  if (!box.isConnected) return;
  if (!result.ok) { box.textContent = errText(result); return; }
  const { limit, versions } = result.data;
  box.innerHTML = `<div class="retention">
      <label for="keepVersions">Versions to keep</label>
      <select id="keepVersions">${Array.from({length: 10}, (_, i) => `<option${limit === i + 1 ? ' selected' : ''}>${i + 1}</option>`).join('')}</select>
      <button type="button" class="btn sm" disabled data-save-limit>Save</button>
    </div>
    <p class="hint">Includes the current version. Older copies are deleted automatically.</p>
    <div class="version-row"><b>Current · ${esc(a.type)}</b><span class="hint">${esc(fmtFull(a.updatedAt))}</span></div>`;
  const select = qs('select', box), save = qs('[data-save-limit]', box);
  select.onchange = () => { save.disabled = Number(select.value) === limit; };
  save.onclick = async () => {
    const next = Number(select.value);
    if (next < limit && !await confirmDlg('Keep ' + plural(next, 'version') + '?', 'This permanently deletes older copies now. The current version stays.', 'Reduce limit', true)) {
      select.value = String(limit);
      save.disabled = true;
      return;
    }
    select.disabled = save.disabled = true;
    const r = await api('PATCH', base, { limit: next });
    if (!r.ok) { select.disabled = save.disabled = false; return toast(errText(r), { error: true }); }
    await loadVersions(a, box);
    qs('select', box)?.focus();
  };
  for (const version of versions) {
    const row = document.createElement('div');
    const summary = version.type + ' · ' + Number(version.size).toLocaleString() + ' bytes';
    const when = fmtFull(version.updatedAt);
    const url = base + '/' + encodeURIComponent(version.id);
    row.className = 'version-row';
    row.innerHTML = `<div><b>${esc(when)}</b><div class="hint">${esc(summary)}</div></div>
        <button type="button" class="btn sm" data-version-preview${expired(a) || a.disabled ? ' disabled' : ''}>Preview</button>
        <button type="button" class="btn sm" data-version-restore>Restore</button>`;
    qs('[data-version-preview]', row).onclick = async () => {
      const r = await api('GET', url);
      if (!row.isConnected || S.route.slug !== a.slug) return;
      if (!r.ok) return toast(errText(r), { error: true });
      const node = document.createElement('pre');
      node.className = 'version-source';
      node.textContent = r.data.excerpt ?? summary;
      ask({ title: 'Preview · ' + when, body: r.data.excerpt == null ? 'File summary' : 'Source excerpt · ' + summary, node, noOk: true, cancelText: 'Close', focus: $('dAskCancel') });
    };
    qs('[data-version-restore]', row).onclick = async () => {
      if (S.detailDirty) return toast('Save or discard your changes before restoring a version.', { error: true });
      const visibility = a.visibility || 'public';
      const reach = visibility === 'public' ? 'Anyone with the link can read public content.' : visibility === 'password' ? 'The current password still applies.' : 'The file stays private.';
      const message = 'This replaces the content at /a/' + a.slug + ' with the ' + version.type + ' version. ' + reach + ' Expiry and disabled settings stay the same. Revoked keys stay revoked.';
      if (!await confirmDlg('Restore ' + when + '?', message, 'Confirm restore', true)) return;
      if (!row.isConnected || S.route.slug !== a.slug) return;
      const r = await api('POST', url + '/restore', { visibility });
      if (!r.ok) return toast(errText(r), { error: true });
      await refresh();
      qs('#versionHeading', $('vFile'))?.focus({ preventScroll: true });
      toast('Restored at the same address.');
    };
    box.append(row);
  }
}

function renderDetail(slug) {
  const v = $('vFile');
  const old = qs('#detailForm', v);
  const snap = old && old.dataset.slug === slug && S.detailDirty ? snapForm(old) : null;
  if (!snap) S.detailDirty = false;
  const a = bySlug(slug);
  if (!S.loaded) { v.innerHTML = crumbsHtml(null) + (S.loadError ? loadErrorHtml() : `<div class="skel" style="height:420px;max-width:640px"></div>`); return; }
  if (!a) {
    v.innerHTML = crumbsHtml(null) + `<div class="empty-desk"><h1>Nothing at this address</h1><p>No file is called “${esc(slug)}”. It may have been renamed or deleted.</p><a class="btn" href="#library">${ic('back')}Back to the library</a></div>`;
    return;
  }
  const url = canonicalLink(a);
  const pub = a.visibility !== 'private' && a.visibility !== 'password';
  const linkLabel = a.visibility === 'private' ? 'Private link' : a.visibility === 'password' ? 'Link, asks for the password' : 'Public link';
  const copyLabel = a.visibility === 'private' ? 'Copy private link' : a.visibility === 'password' ? 'Copy password link' : 'Copy public link';
  const linkHint = a.visibility === 'private'
    ? 'Anyone with a copied key link can open this file for up to 30 days. Rotate the link to revoke all copies.'
    : a.visibility === 'password' ? 'Send the password separately. The link alone shows a password page.' : 'Anyone with this address can open it. Search engines are told not to index it.';
  const pvSrc = a.preview ? (a.preview.source === 'auto' ? 'Drawn automatically from the page.' : 'Your uploaded image.') : 'No preview image yet. PNG, JPEG or WebP, up to 2 MB.';
  const canRegen = S.previewsAuto && AUTO_PREVIEW_TYPES.has(a.type) && !(a.preview && a.preview.source === 'upload') && !a.disabled;
  const unavailable = a.disabled || expired(a);
  const appLine = appLineOf(a);
  const fstate = a.frame === true ? 'on' : a.frame === false ? 'off' : 'auto';
  const frameable = a.type !== 'redirect' && !APP_TYPES.has(a.type);
  const pdfMode = (a.pdf && a.pdf.mode) || 'standard';
  const pdfDl = !(a.pdf && a.pdf.download === false);
  const exp = expiryParts(a.expiresAt);
  const showPreviewFields = a.type !== 'redirect' || a.description || a.ogImage;
  v.innerHTML = crumbsHtml(a.project) + `<div class="detail">
      <div class="lift"><div class="lift-in">
        <span class="fname">${stars.has(a.slug) ? "★ " : ""}${esc(fileName(a))}</span>
        <h1 id="dTitle" tabindex="-1">${esc(titleOf(a))}</h1>
        <div class="stamps">${stampsHtml(a, true)}<span class="hint">${esc(TYPES[a.type] || a.type)} · updated ${timeHtml(a.updatedAt)}</span></div>
        <div class="pvwrap">${a.preview ? pvImg(a, 'shot', 'Preview of ' + titleOf(a)) : `<div class="pv" aria-hidden="true">${miniature(a)}</div>`}${a.disabled ? '<span class="hatch"></span>' : ''}</div>
        <div class="pv-acts">
          <button class="btn sm" type="button" data-act="pv-up">${ic('image')}${a.preview ? 'Replace image' : 'Upload image'}</button>
          ${canRegen ? `<button class="btn sm" type="button" data-act="pv-regen">${ic('refresh')}<span>${a.preview ? 'Regenerate' : 'Generate'}</span></button>` : ''}
          ${a.preview ? `<button class="btn btn-ghost sm" type="button" data-act="pv-rm">${ic('trash')}Remove</button>` : ''}
          <span class="hint">${esc(pvSrc)}</span>
        </div>
        <div class="share"><div style="min-width:0">
          <p class="kick" style="margin:0">${esc(linkLabel)}</p>
          <div class="linkchip"><code title="${esc(url)}">${linkChipText(url)}${a.visibility === 'private' ? '<span class="k">?k=…</span>' : ''}</code><button class="btn sm" type="button" data-act="copy" title="${copyLabel}" aria-label="${copyLabel}"${unavailable ? ' disabled' : ''}>${ic('copy')}Copy</button>${navigator.share && !unavailable ? `<button class="btn sm ib" type="button" data-act="share" aria-label="Share">${ic('share')}</button>` : ''}<button class="btn btn-ghost sm ib" type="button" data-act="open" aria-label="Open in a new tab"${unavailable ? ' disabled' : ''}>${ic('open')}</button></div>
          <p class="hint">${esc(unavailable ? (a.disabled ? 'Disabled: the link answers “nothing here” until you enable it.' : 'Expired: the link answers 410 until you clear or extend the expiry.') : linkHint)}${!unavailable && a.expiresAt ? ' Expires in ' + timeLeft(a.expiresAt) + ', on ' + esc(fmtFull(a.expiresAt)) + '.' : ''}</p>
          <div class="acts-row" style="margin-top:10px"><button class="btn sm" type="button" data-act="qr">${ic('qr')}QR code</button>${a.type !== 'redirect' ? `<button class="btn sm" type="button" data-act="embed">${ic('code')}Embed</button>` : ''}</div>
        </div>
        ${pub || a.visibility === 'password' ? `<button class="qrbtn" type="button" data-act="qr" aria-label="Show the QR code larger"><img src="/api/artifacts/${encodeURIComponent(a.slug)}/qr?scale=4&margin=2" alt=""></button>` : `<p class="hint noqr">No QR for a private link: the key would be in the picture.</p>`}
        </div>
      </div></div>
      <div>
        <form class="panel" id="detailForm" data-slug="${esc(a.slug)}" novalidate>
          <div class="panel-h"><h2>Details</h2></div>
          <div class="field"><label for="dProject">Project</label><div style="display:flex;gap:8px"><select data-f="project" id="dProject" style="flex:1"></select><button class="btn ib" type="button" data-act="newproj-here" aria-label="New project" title="New project">${ic('folder-plus')}</button></div></div>
          <div class="field"><span id="dTagsLbl">Tags</span><div class="tagbox" data-f="tags"></div></div>
          <fieldset><legend>Who can open it</legend>
            <div class="seg" role="radiogroup" aria-label="Access" style="margin-top:6px">${Object.entries(VIS).map(([k, l]) => `<label><input type="radio" name="dVis" value="${k}"${(a.visibility || 'public') === k ? ' checked' : ''}><span>${ic(k === 'private' ? 'lock' : k === 'password' ? 'key' : 'globe')}${l}</span></label>`).join('')}</div>
            <label class="field" data-pw hidden style="margin:10px 0 0"><span>Password</span><input type="password" data-f="password" autocomplete="new-password"><span class="hint" data-pwhint></span></label>
          </fieldset>
          <div class="field"><label for="dExpires">Expires</label><span class="colorrow"><input type="date" id="dExpires" data-f="expires" value="${esc(exp.day === '?' ? '' : exp.day)}" min="${isoDay(0)}"><input type="time" data-f="expTime" value="${esc(exp.time)}" aria-label="Expiry time (optional)" title="Time of day, optional. Empty means the end of the day."></span><span class="presets" role="group" aria-label="Expiry presets"><button type="button" data-ed="7">1 week</button><button type="button" data-ed="30">30 days</button><button type="button" data-ed="90">90 days</button><button type="button" data-ed="0">Never</button></span></div>
          ${APP_TYPES.has(a.type) ? `<label class="field"><span>Release notes</span><textarea data-f="releaseNotes" rows="5" maxlength="4000" placeholder="What changed in this build">${esc(a.app && a.app.releaseNotes || '')}</textarea></label>` : ''}
          ${frameable ? `<fieldset><legend>Viewer frame</legend><div class="seg" role="radiogroup" aria-label="Viewer frame" style="margin-top:6px">${[['auto', 'Server default'], ['on', 'On'], ['off', 'Off']].map(([k, l]) => `<label><input type="radio" name="dFrame" value="${k}"${fstate === k ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div><p class="hint" style="margin-top:6px">The slim bar with the title, a theme switch and a download link. Server default is ${S.frame.enabled ? (S.frame.default ? 'on' : 'off') : 'off (frames are off for the server)'}.</p></fieldset>` : ''}
          ${a.type === 'pdf' ? `<div class="row2"><label class="field"><span>PDF view</span><select data-f="pdfMode"><option value="standard">Standard, with toolbar</option><option value="presentation">Presentation, a page at a time</option><option value="minimal">Minimal, document only</option></select></label>
            <label class="field"><span>Download</span><select data-f="pdfDl"><option value="on">Offer the file</option><option value="off">Hide the buttons</option></select></label></div><p class="hint" style="margin:-6px 0 14px">Hiding the buttons is not protection: the file's own URL still answers with the bytes.</p>` : ''}
          ${showPreviewFields ? `<details class="more-opts"${a.description || a.ogImage ? ' open' : ''}><summary>${ic('chev')}Link preview for chat apps</summary><div>
            <p class="hint" style="margin-bottom:10px" data-pnote>${esc(previewNote(a))}</p>
            <label class="field"><span>Description</span><input type="text" data-f="description" maxlength="300" value="${esc(a.description || '')}" placeholder="One line shown under the title"></label>
            <label class="field"><span>Image URL</span><input type="url" data-f="ogImage" value="${esc(a.ogImage || '')}" placeholder="https://example.com/card.png" autocapitalize="none" spellcheck="false"></label>
          </div></details>` : ''}
          <p class="err" data-ferr role="alert"></p>
          <div class="form-foot" style="margin-top:8px"><button class="btn btn-blue" type="submit">Save changes</button><span class="hint" data-fstate role="status">No changes</span></div>
        </form>
        <div class="panel"><div class="panel-h"><h2>Content</h2></div>
          <dl class="kv">
            <dt>Type</dt><dd>${esc(TYPES[a.type] || a.type)}</dd>
            ${a.type === 'redirect' ? `<dt>Goes to</dt><dd class="mono" style="font-size:12.5px">${esc(a.target || 'not recorded yet')}</dd>` : ''}
            ${appLine ? `<dt>Build</dt><dd>${esc(appLine)}</dd>` : ''}
            ${a.type === 'zip' && a.files ? `<dt>Files</dt><dd>${esc(String(Array.isArray(a.files) ? a.files.length : a.files))}</dd>` : ''}
            <dt>Created</dt><dd>${esc(fmtFull(a.createdAt))}</dd>
            <dt>Updated</dt><dd>${esc(fmtFull(a.updatedAt))} (${esc(ago(a.updatedAt))})</dd>
          </dl>
          <div class="acts-row">
            ${a.type === 'redirect' ? `<button class="btn" type="button" data-act="retarget">${ic('link')}Repoint</button>`
              : APP_TYPES.has(a.type) ? `<button class="btn" type="button" data-act="rebuild">${ic('upload')}Upload new build</button>`
              : a.type === 'zip' ? '' : `<button class="btn" type="button" data-act="replace">${ic('upload')}Replace content</button>`}
            <button class="btn" type="button" data-act="download"${unavailable ? ' disabled' : ''}>${ic('download')}Download</button>
            <button class="btn" type="button" data-act="dup">${ic('dup')}Duplicate</button>
          </div>
          ${a.type === 'zip' ? `<p class="hint" style="margin-top:10px">Keep existing links with <code>artifacts deploy ./dist --slug ${esc(a.slug)} --replace</code>.</p>` : `<p class="hint" style="margin-top:10px">Replacing keeps the link, the access and every setting above${APP_TYPES.has(a.type) ? ' except the release notes' : ''}.</p>`}
        </div>
        ${a.type === 'zip' ? '' : `<section class="panel" aria-labelledby="versionHeading">
          <h2 id="versionHeading" tabindex="-1">Version history</h2><div id="versions">Loading…</div>
        </section>`}
        <div class="panel danger"><h2>Danger zone</h2>
          <div class="dz"><p><b>Change the address</b>The slug is in the link. Every link already shared stops working.</p><button class="btn btn-danger" type="button" data-act="rename">${ic('edit')}Rename</button></div>
          ${gated(a) ? `<div class="dz"><p><b>Rotate the link</b>Every key link and unlock you already handed out stops working. The file stays.</p><button class="btn btn-danger" type="button" data-act="rotate">${ic('rotate')}Rotate</button></div>` : ''}
          <div class="dz"><p><b>${a.disabled ? 'Enable' : 'Disable'}</b>${a.disabled ? 'Bring the link back to life.' : 'The link answers “nothing here” until you enable it again.'}</p><button class="btn btn-danger" type="button" data-act="toggle">${ic('off')}${a.disabled ? 'Enable' : 'Disable'}</button></div>
          <div class="dz"><p><b>Trash</b>Restore within 30 days.</p><button class="btn" type="button" data-act="trash">${ic('trash')}Move to Trash</button></div>
          <div class="dz"><p><b>Delete permanently</b>Removes the file from this server. You get a few seconds to undo.</p><button class="btn btn-danger solid" type="button" data-act="delete">${ic('trash')}Delete</button></div>
        </div>
      </div>
    </div>`;
  const versions = qs('#versions', v);
  if (versions) loadVersions(a, versions);
  wireDetail(a, v);
  wirePreviews(v);
  if (snap) restoreForm(qs('#detailForm', v), snap);
}

function wireDetail(a, v) {
  const form = qs('#detailForm', v);
  const f = (name) => qs(`[data-f="${name}"]`, form);
  projectOptions(f('project'), a.project || '');
  const tagEd = makeTagInput(f('tags'), a.tags || [], 'dTagsLbl');
  form._tagEd = tagEd;
  if (f('pdfMode')) { f('pdfMode').value = (a.pdf && a.pdf.mode) || 'standard'; f('pdfDl').value = a.pdf && a.pdf.download === false ? 'off' : 'on'; }
  const pwWrap = qs('[data-pw]', form);
  const visNow = () => (qs('input[name=dVis]:checked', form) || {}).value;
  const syncPw = () => {
    const v2 = visNow();
    pwWrap.hidden = v2 !== 'password';
    qs('[data-pwhint]', form).textContent = a.visibility === 'password' ? 'Leave empty to keep the current password.' : 'Viewers need this to open the file.';
  };
  syncPw();
  form._sync = syncPw;
  const state = qs('[data-fstate]', form);
  const dirty = () => { S.detailDirty = true; state.textContent = 'Unsaved changes'; state.style.color = 'var(--warn)'; };
  form._dirty = dirty;
  form.addEventListener('input', dirty);
  form.addEventListener('change', (e) => {
    dirty();
    if (e.target.name === 'dVis') syncPw();
    if (e.target.name === 'dFrame') { const n = qs('[data-pnote]', form); if (n) { const fv = e.target.value; n.textContent = previewNote(a, fv === 'auto' ? undefined : fv === 'on'); } }
  });
  qsa('[data-ed]', form).forEach((b) => b.addEventListener('click', () => { const d = +b.dataset.ed; f('expires').value = d ? isoDay(d) : ''; if (!d) f('expTime').value = ''; dirty(); }));
  guardSubmit(form, async () => {
    const ferr = qs('[data-ferr]', form);
    ferr.textContent = '';
    const body = {}, local = {};
    const proj = f('project').value;
    if (proj !== (a.project || '')) { body.project = proj; local.project = proj || undefined; }
    const tags = tagEd.get();
    if (tags.join(',') !== (a.tags || []).join(',')) { body.tags = tags; local.tags = tags; }
    const vis = visNow();
    const pw = f('password').value;
    if (vis !== (a.visibility || 'public') || (vis === 'password' && pw)) {
      if (vis === 'password' && !pw && a.visibility !== 'password') { ferr.textContent = 'Set a password, or pick another option.'; f('password').focus(); return; }
      body.visibility = vis; local.visibility = vis;
      if (vis === 'password' && pw) body.password = pw;
      if (vis === 'public' && gated(a) && !(await confirmDlg('Make “' + titleOf(a) + '” public?', 'Anyone with the bare address can open it. Key links you already sent keep working.', 'Make public'))) return;
    }
    const day = f('expires').value, time = f('expTime').value;
    const was = expiryParts(a.expiresAt);
    if (day !== was.day || (day && time !== was.time)) {
      const iso = day ? endOfDay(day, time) : null;
      if (iso && Date.parse(iso) <= Date.now()) { ferr.textContent = 'That expiry has already passed. Pick a later day or time.'; f('expires').focus(); return; }
      body.expiresAt = iso; local.expiresAt = iso || undefined;
    }
    const fr = qs('input[name=dFrame]:checked', form);
    if (fr) {
      const cur = a.frame === true ? 'on' : a.frame === false ? 'off' : 'auto';
      if (fr.value !== cur) { body.frame = fr.value === 'auto' ? null : fr.value === 'on'; local.frame = fr.value === 'auto' ? undefined : fr.value === 'on'; }
    }
    if (f('pdfMode')) {
      const m = f('pdfMode').value, dl = f('pdfDl').value === 'on';
      const curM = (a.pdf && a.pdf.mode) || 'standard', curDl = !(a.pdf && a.pdf.download === false);
      if (m !== curM || dl !== curDl) { body.pdf = { mode: m, download: dl }; local.pdf = { mode: m, download: dl }; }
    }
    if (f('releaseNotes')) {
      const notes = f('releaseNotes').value.trim();
      if (notes !== (a.app && a.app.releaseNotes || '')) { body.releaseNotes = notes; local.app = { ...a.app, releaseNotes: notes || undefined }; }
    }
    if (f('description')) {
      const d = f('description').value.replace(/\s+/g, ' ').trim();
      if (d !== (a.description || '')) { body.description = d; local.description = d || undefined; }
      const og = f('ogImage').value.trim();
      if (og !== (a.ogImage || '')) {
        const why = badCardImage(og);
        if (why) { ferr.textContent = why; f('ogImage').focus(); return; }
        body.ogImage = og; local.ogImage = og || undefined;
      }
    }
    if (!Object.keys(body).length) { S.detailDirty = false; state.textContent = 'No changes'; state.style.color = ''; return; }
    const r = await api('PATCH', '/api/artifacts/' + encodeURIComponent(a.slug), body);
    if (!r.ok) { ferr.textContent = errText(r, 'Could not save'); return; }
    Object.assign(a, local, { updatedAt: new Date().toISOString() });
    if ('project' in body) { deriveProjects(); }
    S.detailDirty = false;
    renderAll();
    const again = qs('#detailForm [data-fstate]', $('vFile'));
    if (again) { again.textContent = 'Saved'; again.style.color = 'var(--ok)'; }
    const sb = qs('#detailForm button[type=submit]', $('vFile'));
    if (sb) sb.focus();
    toast('Changes saved.');
  });

  v.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'copy') copyLink(a);
    else if (act === 'open') openFile(a);
    else if (act === 'share') shareFile(a);
    else if (act === 'qr') openQr(a);
    else if (act === 'embed') openEmbed(a);
    else if (act === 'pv-up') pickPreview(a);
    else if (act === 'pv-rm') removePreview(a);
    else if (act === 'pv-regen') regenPreview(a, b);
    else if (act === 'newproj-here') {
      // Make it, stay here, and pick it in the Project menu; Save moves the file.
      const made = await newProject(a.project || '', { stay: true });
      const sel = made && qs('#detailForm [data-f=project]', $('vFile'));
      if (sel) { projectOptions(sel, made); sel.value = made; sel.dispatchEvent(new Event('change', { bubbles: true })); sel.focus(); }
    }
    else if (act === 'dup') openDuplicate(a);
    else if (act === 'download') downloadFile(a, b);
    else if (act === 'replace') replaceContent(a);
    else if (act === 'rebuild') replaceBuild(a);
    else if (act === 'retarget') retarget(a);
    else if (act === 'rename') renameSlug(a);
    else if (act === 'rotate') {
      if (!(await confirmDlg('Rotate the link for “' + titleOf(a) + '”?', 'Every key link you already sent, and every unlocked browser, stops working. The file stays where it is.', 'Rotate link', true))) return;
      const r = await api('PATCH', '/api/artifacts/' + encodeURIComponent(a.slug), { rotateToken: true });
      if (!r.ok) return toast(errText(r, 'Could not rotate the link'), { error: true });
      // The server answers with a key link. For a password file that link walks past the
      // password, so the owner gets the bare address, which still asks for it.
      const url = a.visibility === 'password' ? canonicalLink(a) : r.data.url;
      const box = document.createElement('div');
      box.innerHTML = `<div class="linkchip"><code title="${esc(url)}">${linkChipText(url)}</code><button class="btn sm" type="button">${ic('copy')}Copy</button></div><p class="cstate" role="status"></p>`;
      qs('button', box).addEventListener('click', () => copyText(url).then((ok) => { const st = qs('.cstate', box); st.className = 'cstate ' + (ok ? 'ok' : 'bad'); st.textContent = ok ? copyMessage(a, url) : 'Could not copy; select the link by hand.'; if (!ok) copyByHand(url); }));
      ask({ title: 'Link rotated', body: a.visibility === 'password' ? 'Old key links and unlocked browsers need the password again. The address stays the same and still asks for it.' : 'Every old link is dead. Here is a fresh one to share; nothing was copied yet.', node: box, noOk: true, cancelText: 'Done' });
    }
    else if (act === 'toggle') {
      const r = await api('PATCH', '/api/artifacts/' + encodeURIComponent(a.slug), { disabled: !a.disabled });
      if (!r.ok) return toast(errText(r), { error: true });
      a.disabled = !a.disabled || undefined;
      renderAll();
      const again = qs('[data-act=toggle]', $('vFile'));
      if (again) again.focus();
      toast(a.disabled ? 'Disabled. The link answers “nothing here” until you enable it.' : 'Enabled. The link works again.', { action: async () => {
        const back = await api('PATCH', '/api/artifacts/' + encodeURIComponent(a.slug), { disabled: !a.disabled });
        if (back.ok) { a.disabled = !a.disabled || undefined; renderAll(); }
      } });
    }
    else if (act === 'trash') await trashFiles([a]);
    else if (act === 'delete') {
      if (!(await confirmDlg('Delete “' + titleOf(a) + '”?', 'The link stops working for everyone and the file is removed from this server. You can undo for a few seconds.', 'Delete file', true))) return;
      const back = a.project ? projHash(a.project) : '#library';
      S.detailDirty = false;
      const row = deleteLater([a]);
      go(back);
      const u = row && qs('[data-u]', row);
      if (u) setTimeout(() => u.focus(), 60);
    }
  };
}

function openQr(a) {
  const canonical = canonicalLink(a);
  const box = document.createElement('div');
  box.style.cssText = 'display:grid;justify-items:center;gap:12px';
  box.innerHTML = `<img src="/api/artifacts/${encodeURIComponent(a.slug)}/qr?scale=8" alt="QR code for ${esc(canonical)}" style="width:232px;height:232px;background:#fff;border-radius:10px;padding:8px;box-shadow:inset 0 0 0 1.5px var(--hair)">
      <code class="mono" style="font-size:12px;color:var(--muted);overflow-wrap:anywhere;text-align:center">${esc(canonical)}</code>
      <div class="acts-row"><a class="btn sm" href="/api/artifacts/${encodeURIComponent(a.slug)}/qr?format=png&scale=12" download="${esc(a.slug)}.png">${ic('upload')}PNG</a><a class="btn sm" href="/api/artifacts/${encodeURIComponent(a.slug)}/qr" download="${esc(a.slug)}.svg">${ic('upload')}SVG</a></div>`;
  qs('img', box).addEventListener('error', () => { box.innerHTML = '<p class="hint">The QR code could not be loaded. The file may have been deleted; reload the page.</p>'; });
  // The code points at the permanent link, so the three kinds of access read differently.
  const warn = a.visibility === 'private' ? ' This file is private, so the permanent link answers 404 and the code cannot open it. Make it public or password-protected first.'
    : a.visibility === 'password' ? ' It is password-protected, so a scan lands on the password page.' : '';
  ask({ title: 'QR code for “' + titleOf(a) + '”', body: 'Points at the permanent link, so it keeps working after an update.' + warn, node: box, noOk: true, cancelText: 'Close' });
}
function openEmbed(a) {
  // ?raw=1 rather than the bare link: a browser that sends no Sec-Fetch-Dest would otherwise
  // get the toolbar page, which refuses to be framed.
  const src = canonicalLink(a) + '?raw=1';
  const label = String(titleOf(a)).replace(/["'<>&]/g, ' ').replace(/\s+/g, ' ').trim() || a.slug;
  const snippet = '<iframe src="' + src + '" title="' + label + '" width="100%" height="600" style="border:0" loading="lazy"></iframe>';
  const box = document.createElement('div');
  box.innerHTML = `<label class="field"><span>Embed code</span><textarea rows="4" readonly spellcheck="false"></textarea></label><div class="acts-row"><button class="btn sm" type="button" data-c>${ic('copy')}Copy snippet</button><a class="btn btn-ghost sm" target="_blank" rel="noopener" data-o>${ic('open')}Open what it loads</a></div><p class="cstate" role="status"></p>`;
  const ta = qs('textarea', box);
  ta.value = snippet;
  ta.addEventListener('focus', () => ta.select());
  qs('[data-o]', box).href = src;
  openWithKey(qs('[data-o]', box), a, true);
  qs('[data-c]', box).addEventListener('click', () => copyText(snippet).then((ok) => {
    const st = qs('.cstate', box);
    st.className = 'cstate ' + (ok ? 'ok' : 'bad');
    st.textContent = ok ? 'Snippet copied.' : 'Could not copy. The snippet is selected: press Ctrl+C.';
    if (!ok) ta.focus();
  }));
  const warn = a.visibility === 'private' ? ' This file is private, so another site’s frame gets a 404. A key link does not help: the unlock cookie is same-site and browsers drop it inside someone else’s page. Make it public to embed it.'
    : a.visibility === 'password' ? ' It is password-protected, so another site’s frame shows nothing: the password page refuses to be framed, on purpose.' : '';
  ask({ title: 'Embed “' + titleOf(a) + '”', body: 'Paste this where the page should appear. It loads without the viewer toolbar and keeps working after an update.' + warn, node: box, noOk: true, cancelText: 'Close' });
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
  const { title, slug } = duplicateName(a);
  const box = document.createElement('div');
  box.innerHTML = `<div class="row2"><label class="field"><span>Title</span><input type="text" data-k="title" maxlength="200"></label><label class="field"><span>Slug</span><input type="text" data-k="slug" autocapitalize="none" spellcheck="false"></label></div>
      <label class="field"><span>Project</span><select data-k="project"></select></label>
      <fieldset><legend>Who can open it</legend><div class="seg" role="radiogroup" aria-label="Access" style="margin-top:6px">${Object.entries(VIS).map(([k, l]) => `<label><input type="radio" name="dupVis" value="${k}"${(a.visibility || 'public') === k ? ' checked' : ''}><span>${l}</span></label>`).join('')}</div>
      <label class="field" data-pw style="margin-top:10px"${a.visibility === 'password' ? '' : ' hidden'}><span>Password</span><input type="password" data-k="password" autocomplete="new-password"><span class="hint">Passwords are never copied; set one for the copy.</span></label></fieldset>
      <div class="field"><span id="dupTagsLbl">Tags</span><div class="tagbox" data-k="tags"></div></div>
      ${a.type !== 'redirect' && !APP_TYPES.has(a.type) ? `<label class="field"><span>Viewer frame</span><select data-k="frame"><option value="keep">Same as the original</option><option value="default">Server default</option><option value="on">On</option><option value="off">Off</option></select></label>` : ''}`;
  const dupTags = makeTagInput(qs('[data-k=tags]', box), a.tags || [], 'dupTagsLbl');
  qs('[data-k=title]', box).value = title;
  qs('[data-k=slug]', box).value = slug;
  projectOptions(qs('[data-k=project]', box), a.project || '');
  qsa('input[name=dupVis]', box).forEach((r) => r.addEventListener('change', () => { qs('[data-pw]', box).hidden = r.value !== 'password' || !r.checked; }));
  let result = null;
  const ok = await ask({ title: 'Duplicate “' + titleOf(a) + '”', body: 'The copy gets its own link. Its content and settings come with it.', node: box, okText: 'Create copy', focus: qs('[data-k=title]', box),
    validate: async () => {
      const vis = qs('input[name=dupVis]:checked', box).value;
      const body = { title: qs('[data-k=title]', box).value.trim(), project: qs('[data-k=project]', box).value, visibility: vis, tags: dupTags.get() };
      const fr = qs('[data-k=frame]', box);
      if (fr && fr.value !== 'keep') body.frame = fr.value === 'default' ? null : fr.value === 'on';
      const s = qs('[data-k=slug]', box).value.trim();
      if (s) { if (!SLUG_RE.test(s)) return 'Slugs are 3 to 64 lowercase letters, digits and dashes.'; body.slug = s; }
      if (vis === 'password') { const pw = qs('[data-k=password]', box).value; if (!pw) return 'Set a password for the copy.'; body.password = pw; }
      const r = await api('POST', '/api/artifacts/' + encodeURIComponent(a.slug) + '/duplicate', body);
      if (!r.ok) return errText(r, 'Could not copy');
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
  $('doneFoot').innerHTML = `<a class="btn" href="#a/${encodeURIComponent(result.slug)}" data-close>Open the copy</a><button class="btn btn-blue" type="button" data-close>Done</button>`;
  openDlg($('dDone'), $('dDoneT'));
}

async function replaceContent(a) {
  const box = document.createElement('div');
  const name = 'rc' + Math.random().toString(36).slice(2, 6);
  const isPdf = a.type === 'pdf';
  box.innerHTML = `${isPdf ? '' : `<div class="seg" role="radiogroup" aria-label="Source" style="margin-bottom:12px"><label><input type="radio" name="${name}" value="file" checked><span>Upload</span></label><label><input type="radio" name="${name}" value="paste"><span>Paste</span></label></div>`}
      <div data-src="file"><label class="field"><span>New file</span><input type="file" accept="${isPdf ? '.pdf,application/pdf' : '.html,.htm,.jsx,.tsx,.md,.markdown,.bpmn'}"></label></div>
      <div data-src="paste" hidden><label class="field"><span>New ${esc(TYPES[a.type])} source</span><textarea rows="7" spellcheck="false"></textarea></label></div>
      <p class="hint">${isPdf ? 'Up to 7 MB.' : 'A file of another text type converts this one: its old source is removed.'} The link, access, project and tags stay.</p>`;
  qsa(`input[name=${name}]`, box).forEach((r) => r.addEventListener('change', () => qsa('[data-src]', box).forEach((d) => { d.hidden = d.dataset.src !== r.value; })));
  const ok = await ask({ title: 'Replace “' + titleOf(a) + '”', node: box, okText: 'Replace',
    validate: async () => {
      const src = (qs(`input[name=${name}]:checked`, box) || { value: 'file' }).value;
      let content, type = a.type;
      if (src === 'file') {
        const file = qs('input[type=file]', box).files[0];
        if (!file) return 'Choose a file.';
        const t = TYPE_BY_EXT[extOf(file.name)];
        if (isPdf) { if (t !== 'pdf') return 'Choose a .pdf file.'; if (file.size > PDF_MAX_BYTES) return 'Over the 7 MB PDF limit.'; content = await readDataUrl(file); }
        else { if (!TEXT_TYPES.has(t)) return 'Choose an HTML, Markdown, JSX, TSX or BPMN file.'; type = t; content = await file.text(); }
      } else {
        content = qs('textarea', box).value;
        if (!content.trim()) return 'Paste the new source.';
      }
      const r = await api('PUT', '/api/artifacts/' + encodeURIComponent(a.slug), { content, type });
      return r.ok ? '' : errText(r, 'Could not replace it');
    } });
  if (ok === null) return;
  await refresh();
  toast('Replaced. Same link, new content.');
}
function replaceBuild(a) {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = [...APP_TYPES].map((t) => '.' + t).join(',');
  input.addEventListener('change', async () => {
    const file = input.files[0];
    if (!file) return;
    const type = extOf(file.name);
    if (!APP_TYPES.has(type)) return toast('Choose an app build.', { error: true });
    const box = document.createElement('div');
    box.innerHTML = '<label class="field"><span>Release notes (optional)</span><textarea rows="5" maxlength="4000" placeholder="What changed in this build"></textarea></label>';
    const notes = qs('textarea', box);
    const releaseNotes = await ask({ title: 'Upload ' + file.name + '?', body: 'The link stays the same. The notes replace the ones on the current build.', node: box, read: () => notes.value.trim(), okText: 'Upload', focus: notes });
    if (releaseNotes === null) return;
    toast('Uploading ' + file.name + '…');
    let last = 0;
    const r = await upload('PUT', '/api/artifacts/' + encodeURIComponent(a.slug) + '/app?type=' + type, file, 'application/octet-stream', (f) => {
      const pct = Math.floor(f * 100);
      if (pct - last >= 10) { last = pct; $('toastMsg').textContent = pct < 100 ? 'Uploading ' + file.name + ' · ' + pct + '%' : 'Reading the build…'; }
    });
    if (!r.ok) return toast(errText(r, 'Upload failed'), { error: true });
    await sendNotes(r, a.slug, releaseNotes);
    await refresh();
    if (r.warn) return toast('The new build is live. ' + r.warn, { error: true });
    toast('New build' + (r.data.app && r.data.app.version ? ' ' + r.data.app.version : '') + ' is live at the same link.');
  });
  input.click();
}
async function retarget(a) {
  const url = await ask({ title: 'Repoint “' + titleOf(a) + '”', body: 'Where this slug sends visitors. The slug stays, so shared, printed and QR links keep working.', input: { label: 'Goes to', value: a.target || '', url: true, type: 'url', placeholder: 'https://example.com/where-it-goes' }, okText: 'Repoint',
    validate: async (v) => {
      const u = v.trim();
      const why = badTarget(u);
      if (why) return why;
      // A PUT, not a PATCH: the target is the content, validated like a publish.
      const r = await api('PUT', '/api/artifacts/' + encodeURIComponent(a.slug), { content: u, type: 'redirect' });
      if (!r.ok) return errText(r).replace(/^content /, 'target ');
      a.target = r.data.target || u;
      return '';
    } });
  if (url === null) return;
  renderAll();
  toast('Repointed to ' + a.target + '.');
}
async function renameSlug(a) {
  const v = await ask({ title: 'Change the address of “' + titleOf(a) + '”', body: 'Every link already shared, printed or turned into a QR code stops working.', input: { label: 'New slug', value: a.slug, mono: true, hint: S.baseUrl.replace(/^https?:\/\//, '') + '/a/<slug>' }, okText: 'Change address', danger: true,
    validate: async (x) => {
      const s = x.trim();
      if (s === a.slug) return 'That is the current slug.';
      if (!SLUG_RE.test(s)) return 'Slugs are 3 to 64 lowercase letters, digits and dashes, starting with a letter or digit.';
      const r = await api('PATCH', '/api/artifacts/' + encodeURIComponent(a.slug), { slug: s });
      return r.ok ? '' : errText(r, 'Could not rename');
    } });
  if (v === null) return;
  const s = v.trim();
  const rank = S.rank.get(a.slug);
  forget(a.slug, s);
  S.rank.set(s, rank);
  a.slug = s;
  // Unsaved edits in Details follow the file to its new address.
  const form = qs('#detailForm', $('vFile'));
  if (form) form.dataset.slug = s;
  await loadData();
  go('#a/' + encodeURIComponent(s));
  toast('The address is now /a/' + s + '.');
}
