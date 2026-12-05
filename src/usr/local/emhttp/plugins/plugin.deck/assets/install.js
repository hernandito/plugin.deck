/* Plugin Deck - the Install Plugin tab, drawn inside a Shadow DOM like the main page.
 * Installs exactly like Unraid's own tab (alert message first, then Unraid's task window),
 * and also lists plugins removed earlier so they can be reinstalled in one click. */
(function () {
  'use strict';

  window.PluginDeckInstall = function (host) {
    if (!host || host.shadowRoot) return;
    const API = host.dataset.api;
    const SHOWPLUGINS = '/plugins/dynamix.plugin.manager/include/ShowPlugins.php';
    const ALERTS = '/tmp/plugins/my_alerts.txt';
    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `<link rel="stylesheet" href="${host.dataset.css}"><div class="app inst"></div>`;   // .inst: Install-tab-only styles
    const app = shadow.querySelector('.app');
    // Same custom CSS (Plugin Deck settings) as the main tab.
    if (window.PluginDeck && window.PluginDeck.registerShadow) window.PluginDeck.registerShadow(shadow);
    if (document.body.classList.contains('pdk-dark')) host.dataset.theme = 'dark';
    if (document.body.classList.contains('pdk-themed')) host.dataset.follow = '';   // custom theme: see deck.js applyTheme

    const S = { files: null, q: '', url: '', force: false, error: null, confirmDel: null };
    const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const ago = (t) => { const d = Math.round((Date.now() / 1000 - t) / 86400); return d < 1 ? 'today' : d < 2 ? 'yesterday' : d < 60 ? d + ' days ago' : d < 730 ? Math.round(d / 30) + ' months ago' : Math.round(d / 365) + ' years ago'; };
    const SVG_PUZZLE = '<i class="g fa" aria-hidden="true">&#xf12e;</i>';

    function toast(msg) {
      let t = shadow.querySelector('.toast');
      if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); shadow.appendChild(t); }
      t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), 2800);
    }

    // Same steps as Unraid's Install Plugin tab: show the alert message (if any), then run "plugin install".
    let pending = null;
    window.pdkInstallGo = function () { if (pending) { window.openPlugin(pending.cmd, pending.title, pending.plg, 'pdkInstallDone'); pending = null; } };
    window.pdkInstallDone = function () { S.url = ''; load(); if (window.PluginDeck && window.PluginDeck.reload) window.PluginDeck.reload(); };
    function install(file, force) {
      file = String(file || '').trim();
      if (!file) { toast('Enter a plugin address or pick a file.'); return; }
      if (typeof window.openPlugin !== 'function') { toast("Unraid's plugin window is not available on this page."); return; }
      pending = { cmd: 'plugin install ' + file + (force ? ' force' : ''), title: 'Install Plugin', plg: file.replace(/^.*[\\/:]/, '').replace(/\.plg$/, '') + ':install' };
      $.get(SHOWPLUGINS, { cmd: 'alert' }, (data) => {
        if (String(data) === '0') window.pdkInstallGo();
        else window.openAlert('showchanges ' + ALERTS, 'Alert Message', 'pdkInstallGo');
      });
    }

    function card(f) {
      const icon = f.icon ? `<span class="ico s"><img src="${esc(f.icon)}" alt="" loading="lazy" referrerpolicy="no-referrer"></span>` : `<span class="ico s">${SVG_PUZZLE}</span>`;
      const src = f.url ? 'latest version from its update address' : 'this file';
      const tags = (f.deprecated ? '<span class="tag moved" title="Community Applications marks this plugin as deprecated">Deprecated</span>' : '')
        + (!f.inCA ? '<span class="tag none" title="Not listed in Community Applications">Not in CA</span>' : '');
      return `<div class="irow">${icon}<div class="itxt"><div class="it">${esc(f.title)} ${tags}</div>
          <div class="im">${esc(f.author || 'unknown')} · <span class="ver">${esc(f.version)}</span> · ${f.group === 'removed' ? 'removed ' + ago(f.when) : `<span class="ver">${esc(f.path)}</span>`}</div>
          ${f.overview ? `<div class="io">${esc(f.overview)}</div>` : ''}</div>
        ${f.group === 'removed' ? delButton(f) : ''}
        <button class="btn sm" data-install="${esc(f.url || f.path)}" title="Installs the ${src}">${f.group === 'removed' ? 'Reinstall' : 'Install'}</button></div>`;
    }

    // Delete a removed plugin's .plg: two clicks (Delete, then Confirm delete), like Remove on the main tab.
    function delButton(f) {
      const file = f.path.replace(/^.*\//, '');
      return S.confirmDel === file
        ? `<button class="btn sm danger solid" data-delrm="${esc(file)}" data-confirmed="1" title="Deletes ${esc(f.path)}. The plugin can still be reinstalled from Apps.">Confirm delete</button>`
        : `<button class="btn sm danger" data-delrm="${esc(file)}" title="Delete Unraid's saved copy of this plugin (${esc(f.path)}). It also disappears from Apps › Previous Apps. Its settings folder, if any, is not touched.">Delete</button>`;
    }
    let delTimer = null;
    function deleteRemoved(file) {
      const body = new URLSearchParams({ csrf_token: window.csrf_token || '', file });
      fetch(`${API}?action=deleteremoved`, { method: 'POST', credentials: 'same-origin', body })
        .then((r) => r.json())
        .then((j) => {
          if (j.error) { toast('Not deleted: ' + j.error); return; }
          S.files = (S.files || []).filter((f) => f.path.replace(/^.*\//, '') !== file);
          toast('Deleted ' + file); render();
        })
        .catch(() => toast('Not deleted: the server did not answer.'));
    }

    function render() {
      const q = S.q.trim().toLowerCase();
      const files = (S.files || []).filter((f) => !q || (f.title + ' ' + f.name + ' ' + f.author).toLowerCase().includes(q));
      const removed = files.filter((f) => f.group === 'removed'), flash = files.filter((f) => f.group !== 'removed');
      const focus = shadow.activeElement && shadow.activeElement.id;
      app.innerHTML = `
        <div class="top"><h1>Install Plugin</h1><span class="grow"></span>
          <button class="btn" data-act="classic" title="Unraid's original Install Plugin form and file browser">Classic page</button></div>
        <div class="ibox">
          <label class="k" for="pdk-url">Plugin address or file</label>
          <div class="irowin">
            <input id="pdk-url" class="inp grow" type="text" maxlength="1024" placeholder="https://raw.githubusercontent.com/…/plugin.plg  or  /boot/…/plugin.plg" autocomplete="off" spellcheck="false" value="${esc(S.url)}">
            <label class="newtab" title="Installs even when the same or a newer version is already installed"><input type="checkbox" id="pdk-force" ${S.force ? 'checked' : ''}>Force install</label>
            <button class="btn upd" data-act="install">Install</button>
          </div>
          <p class="help">Paste the address of a .plg file (a plugin's GitHub page usually lists it), or the path of one on the flash drive. Unraid shows the plugin's alert message first, if it has one, then installs it in its usual window.</p>
        </div>
        ${S.error ? `<div class="fail">${esc(S.error)}</div>` : S.files === null ? '<div class="loading">Looking for plugins on the flash drive…</div>' : `
        <div class="bar"><div class="hd" style="margin:0"><span class="k">Removed plugins</span><span class="m">${removed.length} · newest first · Unraid keeps their .plg in /boot/config/plugins-removed; Delete removes that copy</span></div>
          <label class="search">${'<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>'}<input id="pdk-q" type="search" placeholder="Search" autocomplete="off" value="${esc(S.q)}"></label></div>
        <div class="ilist">${removed.length ? removed.map(card).join('') : '<div class="empty">No removed plugins match.</div>'}</div>
        ${flash.length ? `<div class="hd" style="margin-top:16px"><span class="k">Other .plg files on the flash drive</span><span class="m">${flash.length}</span></div><div class="ilist">${flash.map(card).join('')}</div>` : ''}`}`;
      if (focus) { const n = shadow.getElementById(focus); if (n) { n.focus(); if (n.setSelectionRange && n.type !== 'checkbox') n.setSelectionRange(n.value.length, n.value.length); } }
    }

    function load() {
      fetch(`${API}?action=plgfiles`, { credentials: 'same-origin' })
        .then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
        .then((j) => { S.files = j.files || []; S.error = null; render(); })
        .catch((e) => { S.error = 'Could not list plugin files (' + e.message + ').'; render(); });
    }

    shadow.addEventListener('click', (e) => {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.delrm) {
        clearTimeout(delTimer);
        if (b.dataset.confirmed) { S.confirmDel = null; deleteRemoved(b.dataset.delrm); return; }
        S.confirmDel = b.dataset.delrm; render();
        delTimer = setTimeout(() => { S.confirmDel = null; render(); }, 5000);   // not confirmed: back to Delete
        return;
      }
      if (b.dataset.install) { install(b.dataset.install, false); return; }
      if (b.dataset.act === 'install') { install(shadow.getElementById('pdk-url').value, S.force); return; }
      if (b.dataset.act === 'classic') window.location.href = '/Plugins?classic=install';
    });
    shadow.addEventListener('keydown', (e) => { if (e.target.id === 'pdk-url' && e.key === 'Enter') { e.preventDefault(); install(e.target.value, S.force); } });
    shadow.addEventListener('input', (e) => {
      if (e.target.id === 'pdk-url') S.url = e.target.value;
      if (e.target.id === 'pdk-q') { S.q = e.target.value; render(); }
    });
    shadow.addEventListener('change', (e) => { if (e.target.id === 'pdk-force') S.force = e.target.checked; });

    render();
    load();
  };
})();
