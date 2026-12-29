/* Plugin Deck - draws the page inside a Shadow DOM from include/api.php.
 * Update checks, upgrades and removals all go through Unraid's own endpoints and task windows. */
(function () {
  'use strict';
  const host = document.getElementById('pdk-host');
  if (!host || host.shadowRoot) return;
  const API = host.dataset.api;
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `<link rel="stylesheet" href="${host.dataset.css}"><div class="app"><div class="loading">Loading plugins…</div></div>`;
  const app = shadow.querySelector('.app');

  /* ---------- colours: Deck style on Unraid's stock themes, the theme's own colours on a custom theme ----------
   * Stock themes (white, black, gray, azure) keep Plugin Deck's own palette. A custom theme is one that changes
   * Unraid's colour variables (--background-color, --text-color, ...): then Plugin Deck takes its surfaces, text
   * and lines from those variables (deck.css, :host([data-follow])) and leaves Unraid's tabs to the theme.
   * Setting "colours": auto (default) | deck (always Deck style) | theme (always follow the theme). */
  const THEME_VARS = ['--background-color', '--text-color', '--border-color', '--mild-background-color', '--title-header-background-color', '--alt-text-color'];
  const lum = (rgb) => { const m = String(rgb).match(/\d+(\.\d+)?/g); if (!m || m.length < 3) return null; const [r, g, b] = m.map(Number); return 0.299 * r + 0.587 * g + 0.114 * b; };
  // True when the page's colour variables differ from the stock theme stylesheet Unraid loaded.
  function customTheme() {
    try {
      const sheet = [...document.styleSheets].find((s) => /\/webGui\/styles\/themes\/[\w-]+\.css/.test(s.href || ''));
      if (!sheet) return false;
      const root = [...sheet.cssRules].find((r) => r.selectorText === ':root');
      if (!root) return false;
      const probe = document.createElement('span');
      probe.style.display = 'none';
      document.body.appendChild(probe);
      const asColor = (v) => { probe.style.color = ''; probe.style.color = v; return probe.style.color ? getComputedStyle(probe).color : String(v).trim().toLowerCase(); };
      const live = getComputedStyle(document.body);
      let differs = false;
      for (const name of THEME_VARS) {
        const stock = root.style.getPropertyValue(name).trim();
        if (!stock) continue;
        probe.style.setProperty('--pdk-probe', stock);   // resolves var(--gray-100) etc. to the stock value
        const want = asColor(getComputedStyle(probe).getPropertyValue('--pdk-probe').trim());
        const haveRaw = live.getPropertyValue(name).trim();
        if (!want || !haveRaw) continue;                  // unknown either way: not evidence of a custom theme
        if (want !== asColor(haveRaw)) { differs = true; break; }
      }
      probe.remove();
      return differs;
    } catch (e) { return false; }   // cannot tell: keep Deck style
  }
  const IS_CUSTOM = customTheme();
  function applyTheme(mode) {
    const follow = mode === 'theme' || (mode !== 'deck' && IS_CUSTOM);
    let dark;
    if (follow) {
      // A custom theme's page may be an image or glass, so judge light/dark by its text colour instead.
      const p = document.createElement('span'); p.style.display = 'none'; p.style.color = 'var(--text-color)'; document.body.appendChild(p);
      const l = lum(getComputedStyle(p).color); p.remove();
      dark = l !== null && l > 140;
    } else {
      const l = lum(getComputedStyle(document.body).backgroundColor);
      dark = l !== null && l < 110;
    }
    document.body.classList.toggle('pdk-dark', dark);
    document.body.classList.toggle('pdk-themed', follow);
    document.querySelectorAll('#pdk-host,#pdk-install-host').forEach((h) => {
      if (dark) h.dataset.theme = 'dark'; else delete h.dataset.theme;
      if (follow) h.dataset.follow = ''; else delete h.dataset.follow;
    });
  }
  applyTheme('auto');

  /* ---------- state ---------- */
  const store = {
    get(k, d) { try { const v = localStorage.getItem('pdk-' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem('pdk-' + k, JSON.stringify(v)); } catch (e) {} },
  };
  const S = {
    data: null, filter: 'all', q: '', sel: store.get('sel', null), newTab: false, names: [], customCss: '', colours: 'auto',
    showAll: {}, showRm: {}, confirmRm: null, changes: {},
    checking: new Set(), failed: new Set(), checkingAll: false, busy: {},
    caLoad: '',   // '' | 'loading' | 'failed': reloading Community Applications' list (see caReload)
  };
  const P = () => (S.data ? S.data.plugins : []);

  /* ---------- custom CSS: the user's overrides, added after deck.css in every Plugin Deck shadow root ---------- */
  const shadows = [shadow];
  function applyCustomCss(css, only) {
    (only ? [only] : shadows).forEach((root) => {
      let st = root.querySelector('style.pdk-custom');
      if (!st) {
        st = document.createElement('style'); st.className = 'pdk-custom';
        const link = root.querySelector('link[rel="stylesheet"]');
        if (link) link.after(st); else root.prepend(st);
      }
      st.textContent = css || '';
    });
  }
  // The Install Plugin tab registers its shadow root so it gets the same custom CSS.
  window.PluginDeck = Object.assign(window.PluginDeck || {}, {
    registerShadow(root) { if (!shadows.includes(root)) shadows.push(root); applyCustomCss(S.customCss, root); applyTheme(S.colours); },
  });

  /* ---------- settings: kept on the flash drive (api.php?action=settings) ---------- */
  function saveSettings() {
    const body = new URLSearchParams({ csrf_token: window.csrf_token || '', settings: JSON.stringify({ names: S.names, newTab: S.newTab, customCss: S.customCss, colours: S.colours }) });
    fetch(`${API}?action=settings`, { method: 'POST', credentials: 'same-origin', body })
      .then((r) => r.json()).then((j) => { if (j.error) toast('Settings not saved: ' + j.error); })
      .catch(() => toast('Settings not saved: the server did not answer.'));
  }

  /* ---------- Unraid's task queue: which plugins are being upgraded or removed right now ---------- */
  function readTasks() {
    const busy = {};
    (window.taskList || []).forEach((t) => {
      if (!t || t.type !== 'plugins' || !['running', 'queued', 'aborting'].includes(t.status)) return;
      const m = String(t.cmd || '').match(/^(multiplugin|plugin)\s+(update|remove|install)\s+(.+)$/);
      if (!m) return;
      m[3].split(/[*\s]+/).forEach((f) => { if (f) busy[f.replace(/\.plg$/, '') + '.plg'] = m[2]; });
    });
    const changed = JSON.stringify(busy) !== JSON.stringify(S.busy);
    S.busy = busy;
    return changed;
  }
  const busyOf = (p) => S.busy[p.file] || null;   // 'update' | 'remove' | null
  window.onTaskListChanged = function () {
    // (The stock list's own hook, which reloads the hidden stock table, is deliberately not called.)
    if (readTasks()) render();
  };

  /* ---------- helpers ---------- */
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Links built from plugin or Community Applications data: http(s) only. esc() keeps a value inside its attribute,
  // but a javascript: address would still run in the webGUI page when clicked. (api.php checks too; thanks luuvasara.)
  const webUrl = (u) => (typeof u === 'string' && /^https?:\/\//i.test(u.trim()) ? u.trim() : null);
  const fmtBytes = (b) => b < 1024 ? b + ' B' : b < 1048576 ? Math.round(b / 1024) + ' KB' : b < 1073741824 ? (b / 1048576).toFixed(1) + ' MB' : (b / 1073741824).toFixed(2) + ' GB';
  const ago = (t) => { if (!t) return ''; const s = Date.now() / 1000 - t; return s < 90 ? 'just now' : s < 5400 ? Math.round(s / 60) + ' min ago' : s < 129600 ? Math.round(s / 3600) + ' h ago' : Math.round(s / 86400) + ' days ago'; };
  const ghOwner = (u) => ((u || '').match(/^https:\/\/github\.com\/([^/]+)/) || [])[1] || null;
  const isUpg = (p) => p.status === 'upgrade';

  function mineWhy(p) {
    const ns = S.names.map((n) => n.toLowerCase()), w = [];
    if (ns.includes((p.author || '').toLowerCase())) w.push('author');
    const o = ghOwner(p.links.repo); if (o && ns.includes(o.toLowerCase())) w.push('GitHub owner');
    return w;
  }
  const isMine = (p) => mineWhy(p).length > 0;

  // Problems worth flagging in the list (the card explains each one). Informational CA notes and
  // "beta" stay on the card only, so the list doesn't cry wolf.
  function issues(p) {
    const out = [];
    (p.warnings || []).forEach(([lvl, title]) => { if (lvl === 'bad') out.push(['bad', title]); });
    if (p.ca && p.ca.state === 'moved') out.push(p.ca.newDeprecated ? ['bad', 'Has a new home, deprecated there too'] : ['warn', 'Has a new home: switch to the new source']);
    if (p.status === 'incompatible') out.push(['warn', 'The upgrade needs another Unraid version']);
    return out;
  }
  const issueLevel = (p) => { const i = issues(p); return !i.length ? null : i.some((x) => x[0] === 'bad') ? 'bad' : 'warn'; };
  const alertIcon = (p) => {
    const lvl = issueLevel(p); if (!lvl) return '';
    const text = issues(p).map((x) => x[1]).join(' · ');
    return `<i class="alert g fa ${lvl}" title="${esc(text)}" aria-label="${esc(text)}">&#xf071;</i>`;
  };
  const notChecked = (p) => ['unchecked', 'stale', 'nourl'].includes(p.status);

  function icon(p, size) {
    const i = p.icon || {};
    if (i.img) return `<span class="ico ${size}"><img src="${esc(i.img)}" alt="" loading="lazy"></span>`;
    return `<span class="ico ${size}" aria-hidden="true"><i class="g ${i.font === 'unraid' ? 'unraid' : 'fa'}">${String.fromCodePoint(parseInt(i.code, 16))}</i></span>`;
  }
  const STATUS = {
    ok: ['ok', 'Up to date'], upgrade: ['upd', 'Upgrade available'], local: ['info', 'Local build'], incompatible: ['bad', 'Upgrade needs another Unraid version'],
    stale: ['na', 'Needs check'], unchecked: ['na', 'Not checked'], nourl: ['na', 'No update address'],
  };
  const pill = (p) => {
    const b = busyOf(p);
    if (b) return `<span class="pill info"><span class="spin"></span>${b === 'remove' ? 'Removing' : 'Upgrading'}</span>`;
    if (S.checking.has(p.link)) return '<span class="pill info"><span class="spin"></span>Checking</span>';
    if (S.failed.has(p.link)) return '<span class="pill bad" title="The plugin\'s update address did not answer">Check failed</span>';
    const [c, t] = STATUS[p.status] || ['na', p.status]; return `<span class="pill ${c}">${t}</span>`;
  };
  const mineTag = (p) => isMine(p) ? `<span class="mine" title="Matches your name as ${mineWhy(p).join(' and ')}">mine</span>` : '';
  const caTag = (p, long) => !S.data.caAvailable || p.ca.state === 'unknown' ? ''
    : p.ca.state === 'none' ? `<span class="tag none" title="Not listed in Community Applications">${long ? 'Not in Community Applications' : 'Not in CA'}</span>`
    : p.ca.state === 'moved' ? `<span class="tag moved" title="Community Applications lists this plugin from a different address">${long ? 'CA lists a newer source' : 'New source'}</span>`
    : p.ca.state === 'fork' ? `<span class="tag fork" title="A copy of a plugin that Community Applications lists from someone else">${long ? `Fork, installed from ${esc(p.ca.owner || 'another source')}` : 'Fork'}</span>`
    : (long && S.data.caAvailable ? '<span class="tag plain">In Community Applications</span>' : '');

  const SVG_GH = '<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z"/></svg>';
  const SVG_ISSUE = '<svg width="15" height="15" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><path d="M8 9.5a1.5 1.5 0 100-3 1.5 1.5 0 000 3z"/><path d="M8 0a8 8 0 110 16A8 8 0 018 0zM1.5 8a6.5 6.5 0 1013 0 6.5 6.5 0 00-13 0z"/></svg>';
  // The Unraid forum's own mark (its Safari mask icon), white on the favicon's orange tile.
  const SVG_FORUM = '<svg class="forum" width="18" height="18" viewBox="0 0 80.07 80.07" aria-hidden="true"><defs><linearGradient id="pdkfg" x1="0" x2="1"><stop offset="0" stop-color="#f7932f"/><stop offset="1" stop-color="#e2412b"/></linearGradient></defs><rect width="80.07" height="80.07" rx="16" fill="url(#pdkfg)"/><path d="M38.51,31.08h3.05V49H38.51ZM12,49H9V31.08h3Zm11.74,2.11h3V58h-3Zm-7.39-7.65h3V54.53h-3Zm14.77,0h3.05V54.53H31.12ZM68.07,31.08h3V49h-3ZM56.34,29H53.29V22.12h3.05Zm7.39,7.65h-3V25.54h3ZM49,36.61H45.9V25.54H49Z" fill="#fff"/></svg>';
  const SVG_SEARCH = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>';
  const SVG_REFRESH = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M21 12a9 9 0 1 1-2.6-6.4"/><path d="M21 3v6h-6"/></svg>';

  /* ---------- list ---------- */
  function visible() {
    const q = S.q.trim().toLowerCase();
    return P().filter((p) => {
      if (S.filter === 'upd' && !isUpg(p)) return false;
      if (S.filter === 'mine' && !isMine(p)) return false;
      if (S.filter === 'issues' && !issueLevel(p)) return false;
      if (S.filter === 'noca' && p.ca.state === 'ca') return false;
      if (S.filter === 'unchecked' && !notChecked(p)) return false;
      if (q && !(p.title + ' ' + p.name + ' ' + p.author + ' ' + (p.about ? p.about.text : '')).toLowerCase().includes(q)) return false;
      return true;
    });
  }

  function topBar() {
    const nU = P().filter(isUpg).length, d = S.data;
    const latestCheck = Math.max(0, ...P().map((p) => p.checked || 0));
    return `<div class="top"><h1>Plugins</h1><span class="chip">${P().length} installed</span>
      ${nU ? `<span class="chip upd"><span class="dot"></span>${nU} upgrade${nU > 1 ? 's' : ''}</span>` : '<span class="chip ok">All plugins up to date</span>'}
      <span class="chip">Unraid OS ${esc(d.unraid)}</span>
      ${(() => { const k = P().filter(issueLevel).length; return k ? `<button class="chip bad" data-filter="issues" title="Show only these">${k} need${k > 1 ? '' : 's'} attention</button>` : ''; })()}
      ${d.errors.length ? `<button class="chip bad" data-act="errors" title="${esc(d.errors.join(', '))}">${d.errors.length} install error${d.errors.length > 1 ? 's' : ''}</button>` : ''}
      <span class="grow"></span>
      ${latestCheck ? `<span class="muted">Checked ${ago(latestCheck)}</span>` : ''}
      <button class="btn" data-act="checkall" ${S.checkingAll ? 'disabled' : ''}>${S.checkingAll ? '<span class="spin"></span>Checking…' : SVG_REFRESH + 'Check all'}</button>
      <button class="btn upd" data-act="upgradeall" ${nU && !P().some(busyOf) ? '' : 'disabled'}>Upgrade all${nU ? ` (${nU})` : ''}</button>
      <button class="btn" data-act="classic" title="Unraid's original Installed Plugins list">Classic page</button>
      <button class="btn icon" data-act="settings" aria-label="Plugin Deck settings" title="Plugin Deck settings"><i class="g fa" style="font-size:15px">&#xf013;</i></button>
    </div>`;
  }

  function filterBar() {
    const n = { all: P().length, upd: P().filter(isUpg).length, issues: P().filter(issueLevel).length, mine: P().filter(isMine).length, noca: P().filter((p) => p.ca.state !== 'ca').length, unchecked: P().filter(notChecked).length };
    const F = [['all', 'All', 'Every installed plugin'], ['upd', 'Upgrades', 'Plugins with a newer version'],
      ...(n.issues || S.filter === 'issues' ? [['issues', 'Needs attention', 'Deprecated, flagged by a moderator, moved to a new source, or an upgrade that needs another Unraid version']] : []),
      ...(S.names.length ? [['mine', 'Mine', 'Author or GitHub owner matches one of your names']] : []),
      ...(S.data.caAvailable ? [['noca', 'Not in CA', 'Not listed in Community Applications, or listed from a different address']] : []),
      ['unchecked', 'Not checked', 'No recent update check for this plugin']];
    return `<div class="bar"><div class="seg" role="group" aria-label="Filter">${F.map(([k, l, t]) => `<button class="${S.filter === k ? 'on' : ''}" data-filter="${k}" title="${esc(t)}">${l}<span class="c">${n[k]}</span></button>`).join('')}</div>
      <label class="search">${SVG_SEARCH}<input id="q" type="search" placeholder="Search plugins" autocomplete="off" value="${esc(S.q)}"></label></div>` +
      caNote();
  }

  // CA empties its app list every time CA itself is updated, and normally rebuilds it only when its Apps page is
  // opened. Until then Plugin Deck can't say which plugins CA lists (or which are yours by CA's author name).
  function caNote() {
    if (S.data.caAvailable || !S.data.caInstalled) return '';
    if (S.caLoad === 'loading') return '<div class="note info canote"><b><span class="spin"></span> Community Applications was updated: reloading its list…</b><span>This takes a few seconds. Then Plugin Deck shows again which plugins CA lists.</span></div>';
    return `<div class="note info canote"><b>Community Applications' list isn't loaded${S.caLoad === 'failed' ? ': reloading it didn\'t work' : ''}.</b>`
      + '<span>CA empties it every time CA itself is updated. <button class="btn sm" data-act="caload">Load it now</button> or open the <a href="/Apps">Apps</a> tab once.</span></div>';
  }
  // Ask CA to rebuild its list: the same request CA's own Apps page sends when it opens (action force_update).
  // A plain form post (Unraid's login check hangs on multipart posts); give up after 2 minutes.
  function caReload() {
    if (S.caLoad === 'loading') return;
    S.caLoad = 'loading'; render();
    const ac = new AbortController(), t = setTimeout(() => ac.abort(), 120000);
    fetch('/plugins/community.applications/include/exec.php', { method: 'POST', credentials: 'same-origin', signal: ac.signal,
      body: new URLSearchParams({ action: 'force_update', csrf_token: window.csrf_token || '' }) })
      .then((r) => r.text()).catch(() => null)
      .then(() => { clearTimeout(t); return reloadAll(); })
      .then(() => { S.caLoad = S.data.caAvailable ? '' : 'failed'; render(); if (!S.caLoad) toast('Community Applications\' list is loaded again'); })
      .catch(() => { S.caLoad = 'failed'; render(); });
  }

  function row(p) {
    const b = busyOf(p);
    const right = b ? `<span class="pill info"><span class="spin"></span>${b === 'remove' ? 'Removing' : 'Upgrading'}</span>`
      : isUpg(p) ? `<button class="up" data-up="${esc(p.id)}" aria-label="Upgrade ${esc(p.title)} to ${esc(p.latest)}">Upgrade</button>`
      : S.checking.has(p.link) ? '<span class="spin dim"></span>'
      : S.failed.has(p.link) ? '<span class="pill bad">Failed</span>'
      : p.status === 'local' ? '<span class="pill info">Local</span>' : `<span class="ver">${esc(p.version)}</span>`;
    return `<div class="row ${p.id === S.sel ? 'on' : ''}" data-sel="${esc(p.id)}" role="button" tabindex="0">${icon(p, 's')}<span class="n">${esc(p.title)}</span>${alertIcon(p)}${caTag(p, false)}${right}</div>`;
  }

  /* ---------- details ---------- */
  function linksHTML(p, tgt) {
    const L = p.links || {}, a = [];
    const forum = webUrl(L.forum), repo = webUrl(L.repo), issues = webUrl(L.issues), other = webUrl(L.other);
    if (forum) a.push(`<a class="btn" href="${esc(forum)}"${tgt} title="${L.forumFromCA ? 'Forum thread, from the Community Applications listing' : 'Unraid forum support thread'}">${SVG_FORUM}Support</a>`);
    if (repo) a.push(`<a class="btn" href="${esc(repo)}"${tgt} title="${esc(repo.replace('https://', ''))}">${SVG_GH}Repo</a>`);
    if (issues) a.push(`<a class="btn" href="${esc(issues)}"${tgt}>${SVG_ISSUE}Issues</a>`);
    if (other) a.push(`<a class="btn" href="${esc(other)}"${tgt}>Website</a>`);
    return a;
  }

  function aboutHTML(p) {
    const f = p.facts || {}, facts = [];
    if (f.downloads) facts.push(['Downloads', Number(f.downloads).toLocaleString()]);
    if (f.firstSeen) facts.push(['In CA since', new Date(f.firstSeen * 1000).toLocaleDateString(undefined, { year: 'numeric', month: 'short' })]);
    if (f.minVer) facts.push(['Needs Unraid', esc(f.minVer) + (f.maxVer && !/^\d+\.999/.test(f.maxVer) ? ' to ' + esc(f.maxVer) : ' or newer')]);
    if (f.requires) {
      const have = P().some((x) => x.title && f.requires.toLowerCase().includes(x.title.toLowerCase()) && x.id !== p.id);
      facts.push(['Requires', esc(f.requires) + (have ? ' <span class="okmark">✓ installed</span>' : '')]);
    }
    if (f.license) facts.push(['License', esc(f.license)]);
    if (f.official) facts.push(['Made by', 'Lime Technology (official)']);
    const ex = [], tgt = ' target="_blank" rel="noopener"';
    const donate = webUrl(f.donate), video = webUrl(f.video);
    if (donate) ex.push(`<a class="btn sm" href="${esc(donate)}"${tgt}>♥ Donate</a>`);
    if (video) ex.push(`<a class="btn sm" href="${esc(video)}"${tgt}>▶ Video</a>`);
    const shots = (f.screenshots || []).filter((s) => /^https?:\/\//i.test(s));
    const shotsHTML = shots.length ? `<div class="shots">${shots.map((s, i) => `<button class="shot" data-shot="${i}" title="Screenshot ${i + 1} of ${shots.length}: click to enlarge"><img src="${esc(s)}" alt="Screenshot ${i + 1}" loading="lazy" referrerpolicy="no-referrer"></button>`).join('')}</div>` : '';
    if (!p.about && !facts.length && !ex.length && !f.recReason && !shots.length) return '';
    return `<div class="about">
      ${p.about ? `<div><div class="hd"><span class="k">About</span><span class="m">from ${p.about.from === 'readme' ? "the plugin's README" : 'Community Applications'}</span></div><p class="desc"><span>${esc(p.about.text)}</span></p></div>` : ''}
      ${f.recReason ? `<blockquote class="rec">“${esc(f.recReason)}”<cite>Recommended${f.recWho ? ' by ' + esc(f.recWho) : ' in Community Applications'}</cite></blockquote>` : ''}
      ${facts.length ? `<dl class="kv">${facts.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join('')}</dl>` : ''}
      ${shotsHTML}
      ${ex.length ? `<div class="extras">${ex.join('')}</div>` : ''}</div>`;
  }

  // The page sits Plugin Deck one layer above the webGUI (z-index 1, for the tab join), which would trap the
  // dialogs and screenshot viewer below a theme's floating menu bar. While one is open, lift the whole area.
  function lift() { host.style.zIndex = (lb || dlg) ? '10150' : ''; }

  // Full-size screenshot viewer. Lives outside .app so re-rendering the page doesn't close it.
  let lb = null;
  function openShot(list, i) {
    closeShot();
    lb = { list, i };
    const el = document.createElement('div');
    el.className = 'lb'; el.setAttribute('role', 'dialog'); el.setAttribute('aria-label', 'Screenshot');
    shadow.appendChild(el); lb.el = el; lift(); drawShot();
  }
  function drawShot() {
    if (!lb) return;
    const n = lb.list.length, multi = n > 1;
    lb.el.innerHTML = `<img src="${esc(lb.list[lb.i])}" alt="Screenshot ${lb.i + 1}" referrerpolicy="no-referrer">
      <button class="x" data-lb="close" aria-label="Close">×</button>
      ${multi ? '<button class="nav prev" data-lb="prev" aria-label="Previous">‹</button><button class="nav next" data-lb="next" aria-label="Next">›</button>' : ''}
      <div class="cap">${multi ? `${lb.i + 1} of ${n} · ` : ''}<a href="${esc(lb.list[lb.i])}" target="_blank" rel="noopener" style="color:inherit">open original</a></div>`;
    lb.el.querySelector('.x').focus();
  }
  function closeShot() { if (lb) { lb.el.remove(); lb = null; lift(); } }
  function stepShot(d) { if (lb) { lb.i = (lb.i + d + lb.list.length) % lb.list.length; drawShot(); } }
  document.addEventListener('keydown', (e) => {
    if (dlg && e.key === 'Escape') { e.preventDefault(); closeSettings(false); return; }
    if (!lb) return;
    if (e.key === 'Escape') { e.preventDefault(); closeShot(); }
    else if (e.key === 'ArrowLeft') { e.preventDefault(); stepShot(-1); }
    else if (e.key === 'ArrowRight') { e.preventDefault(); stepShot(1); }
  });

  // A .plg CHANGES block: heading lines that look like a version ("###2026.10.12", "## v1.2",
  // "**2024.01.01**") start a version. Other headings ("### Plugin Advisory: …") are bold text in it.
  function parseChanges(txt) {
    const out = []; let cur = null;
    for (const raw of String(txt || '').split('\n')) {
      const line = raw.replace(/\s+$/, '');
      const h = line.match(/^\s*#{1,4}\s*(.+?)\s*#*\s*$/) || line.match(/^\s*\*\*(.+?)\*\*\s*$/);
      if (h && /^v?\d/i.test(h[1])) { cur = { v: h[1].replace(/^v(?=\d)/i, ''), items: [] }; out.push(cur); continue; }
      if (h) { if (!cur) { cur = { v: '', items: [] }; out.push(cur); } cur.items.push({ h: h[1] }); continue; }
      if (!line.trim()) continue;
      if (!cur) { cur = { v: '', items: [] }; out.push(cur); }
      const b = line.match(/^\s*[-*•]\s+(.*)$/);
      cur.items.push(b ? { li: b[1] } : { p: line.trim() });
    }
    return out;
  }
  function changelogHTML(p) {
    const txt = S.changes[p.file];
    if (txt === undefined) return '<div class="cl"><div class="cv"><p>Loading changelog…</p></div></div>';
    const vers = parseChanges(txt);
    if (!vers.length) return '<div class="cl"><div class="cv"><p>This plugin has no changelog in its .plg file.</p></div></div>';
    const LIMIT = 8, all = !!S.showAll[p.id], shown = all ? vers : vers.slice(0, LIMIT);
    const curIdx = vers.findIndex((v) => v.v === p.version);
    const body = shown.map((v, i) => {
      const isNew = isUpg(p) && curIdx > 0 && i < curIdx, isCur = i === curIdx;
      // In the author's order; runs of bullet lines become one list.
      let items = '', ul = '';
      const flush = () => { if (ul) { items += `<ul>${ul}</ul>`; ul = ''; } };
      v.items.forEach((x) => {
        if (x.li !== undefined) { ul += `<li>${esc(x.li)}</li>`; return; }
        flush();
        items += x.h !== undefined ? `<p class="ch">${esc(x.h)}</p>` : `<p>${esc(x.p)}</p>`;
      });
      flush();
      return `<div class="cv ${isNew ? 'new' : isCur ? 'cur' : i > 0 ? 'older' : ''}">${v.v ? `<h4>${esc(v.v)}${isNew ? '<span class="t">new in this upgrade</span>' : isCur ? '<span class="t">installed</span>' : ''}</h4>` : ''}${items}</div>`;
    }).join('');
    const more = !all && vers.length > LIMIT ? `<div class="more"><button class="link" data-showall="${esc(p.id)}">Show older versions (${vers.length - LIMIT} more)</button></div>` : '';
    return `<div class="cl">${body}${more}</div>`;
  }

  function removeHTML(p) {
    const r = p.remove, items = [];
    items.push(r.hasScript ? `Runs ${esc(p.title)}'s own uninstall step (you can read it below).` : `${esc(p.title)} has no uninstall step of its own. Only Unraid's standard steps run.`);
    if (!r.flashDir) items.push('It has no folder of its own on the flash drive.');
    else if (r.deletesFlash) items.push(`Deletes its flash folder <span class="ver">${esc(r.flashDir)}</span> (${r.files} files, ${fmtBytes(r.bytes)}). Its settings are gone if you reinstall.`);
    else if (r.deletesSome) items.push(`Deletes some files in <span class="ver">${esc(r.flashDir)}</span>, such as downloaded packages, and keeps the rest (${r.files} files, ${fmtBytes(r.bytes)} now). Your settings come back if you reinstall.`);
    else items.push(`Keeps its flash folder <span class="ver">${esc(r.flashDir)}</span> (${r.files} files, ${fmtBytes(r.bytes)}). Your settings come back if you reinstall.`);
    if (r.appdata) items.push('Its uninstall step mentions an appdata folder, which it leaves in place.');
    items.push('Unraid moves the .plg to <span class="ver">/boot/config/plugins-removed/</span> rather than deleting it. That is where Community Applications\' <em>Previous Apps</em> finds it to reinstall.');
    const code = S.showRm[p.id] ? `<pre class="code">${esc(r.code || '(none)')}</pre>` : '';
    const confirm = busyOf(p) === 'remove' ? '<span class="pill info"><span class="spin"></span>Removing</span>'
      : S.confirmRm === p.id
      ? `<div class="confirm"><span>Remove ${esc(p.title)}?</span><button class="btn danger solid" data-act="remove">Yes, remove</button><button class="btn" data-act="cancelrm">Cancel</button></div>`
      : `<button class="btn danger" data-rm="${esc(p.id)}" ${busyOf(p) ? 'disabled' : ''}>Remove</button>`;
    return `<div class="danger"><div><b>Remove plugin</b><ul>${items.map((i) => `<li>${i}</li>`).join('')}</ul>
      ${r.hasScript ? `<button class="link" data-showrm="${esc(p.id)}">${S.showRm[p.id] ? 'Hide' : 'Show'} its uninstall step</button>` : ''}${code}</div>${confirm}</div>`;
  }

  // A plugin installed from an address Community Applications no longer lists, while CA lists a
  // plugin of the same file name from somewhere else: say so plainly, and offer the switch.
  const shortUrl = (u) => String(u || '').replace(/^https?:\/\/(raw\.githubusercontent\.com\/)?/, '');
  const repoOf = (u) => { const m = String(u || '').match(/raw\.githubusercontent\.com\/([^/]+\/[^/]+)\//) || String(u || '').match(/github\.com\/([^/]+\/[^/]+)/); return m ? m[1] : shortUrl(u); };
  function movedNote(p) {
    const c = p.ca, newer = !c.newVersion || String(c.newVersion) > String(p.version);
    const who = [c.newName ? `<b>${esc(c.newName)}</b>` : 'this plugin', c.newAuthor ? `by ${esc(c.newAuthor)}` : ''].filter(Boolean).join(' ');
    return `<div class="note ${c.newDeprecated ? 'bad' : 'warn'}"><b>This plugin has a new home${c.newDeprecated ? ', and is deprecated there' : ''}.</b>
      <span>You installed it from <span class="ver">${esc(repoOf(c.installedFrom))}</span>, which Community Applications no longer lists${p.status === 'unchecked' || S.failed.has(p.link) ? ' (that is why its update check fails)' : ''}.
        CA now offers ${who} from <span class="ver">${esc(repoOf(c.url))}</span>${c.newVersion ? `, version <span class="ver">${esc(c.newVersion)}</span>` : ''}.</span>
      ${c.newDeprecated ? '<span>That listing is <b>marked deprecated</b> too, so CA no longer recommends this plugin at all. If you no longer need it, remove it below. If you still use it, switching keeps it receiving updates.</span>' : ''}
      <span><b>To switch:</b> click the button. Unraid installs the new version over this one, from the new address, without running this one's uninstall step${newer ? '' : ' (a forced install, because the new version is not newer than yours)'}. From then on it updates from the new source.</span>
      <span style="margin-top:6px"><button class="btn sm ${c.newDeprecated ? '' : 'upd'}" data-act="switchsrc" ${busyOf(p) ? 'disabled' : ''}>Switch to the new source</button></span></div>`;
  }

  // A fork: installed from someone else's copy of a plugin that CA lists from its original author.
  // Nothing is wrong, so no warning and no switch button: just where it comes from, and what the
  // CA listing is, in case the user ever wants to go back to the original deliberately.
  function forkNote(p) {
    const c = p.ca;
    const who = [c.newName ? `<b>${esc(c.newName)}</b>` : 'the original', c.newAuthor ? `by ${esc(c.newAuthor)}` : ''].filter(Boolean).join(' ');
    return `<div class="note info"><b>A fork of a Community Applications plugin.</b>
      <span>This copy is installed from <span class="ver">${esc(repoOf(c.installedFrom))}</span> and updates from there. CA lists ${who} from <span class="ver">${esc(repoOf(c.url))}</span>${c.newVersion ? `, version <span class="ver">${esc(c.newVersion)}</span>` : ''}.</span>
      <span>Installing or updating it from Apps would replace this fork with the original.</span></div>`;
  }

  function detail(p) {
    const href = p.launch ? '/' + p.launch : null, tgt = S.newTab ? ' target="_blank" rel="noopener"' : '';
    const acts = [];
    const b = busyOf(p);
    if (isUpg(p)) acts.push(`<button class="btn upd" data-act="upgrade" ${b ? 'disabled' : ''}>${b === 'update' ? '<span class="spin"></span>Upgrading…' : `Upgrade to ${esc(p.latest)}`}</button>`);
    if (href) acts.push(`<a class="btn" href="${esc(href)}"${tgt}>Open settings</a>`);
    if (!isUpg(p) && p.status !== 'nourl') acts.push(`<button class="btn" data-act="check" ${S.checking.has(p.link) || b ? 'disabled' : ''}>${S.checking.has(p.link) ? '<span class="spin"></span>Checking…' : 'Check for updates'}</button>`);
    const la = linksHTML(p, tgt);
    if (la.length) acts.push('<span class="vsep"></span>' + la.join(''));
    if (href || la.length) acts.push(`<label class="newtab"><input type="checkbox" id="newtab" ${S.newTab ? 'checked' : ''}>Open in new tab</label>`);
    const why = mineWhy(p);
    const latestSub = p.status === 'local' ? '<span class="sub">Installed is newer</span>' : p.checked ? `<span class="sub">Checked ${ago(p.checked)}</span>` : '<span class="sub">Not checked yet</span>';
    const moved = p.ca.state === 'moved' ? movedNote(p) : p.ca.state === 'fork' ? forkNote(p) : '';
    const warns = (p.warnings || []).map(([k, t, m]) => `<div class="note ${k === 'bad' ? 'bad' : 'warn'}"><b>${esc(t)}</b><span>${esc(m)}</span></div>`).join('');
    const cats = ((p.facts || {}).categories || []).map((c) => `<span class="tag plain">${esc(String(c).replace('-', ' › '))}</span>`).join('');
    return `<div class="detail"><div class="dh">${icon(p, 'l')}<div style="min-width:0"><h2>${esc(p.title)}${mineTag(p)}</h2>
        <div class="by">by ${esc(p.author || 'unknown')}${why.length ? ` · yours by ${why.join(' and ')}` : ''}</div><div class="tags">${caTag(p, true)}${cats}</div></div><span class="st">${pill(p)}</span></div>
      ${moved}${warns}
      <div class="acts">${acts.join('')}</div>
      <div class="body">
        ${aboutHTML(p)}
        <div class="stats"><div><span class="k">Installed</span><strong>${esc(p.version)}</strong></div>
          <div><span class="k">Latest</span><strong class="${isUpg(p) ? 'u' : ''}">${esc(p.latest || 'unknown')}</strong>${latestSub}</div>
          <div><span class="k">Settings page</span><strong class="plain">${href ? esc(p.launch.replace('/', ' › ')) : 'None'}</strong></div></div>
        <div><div class="hd"><span class="k">Changelog</span><span class="m">${p.changeCount ? p.changeCount + ' versions' : ''}</span></div>${changelogHTML(p)}</div>
        <dl class="kv"><dt>Plugin file</dt><dd class="ver">/boot/config/plugins/${esc(p.file)}</dd><dt>Installs to</dt><dd class="ver">/usr/local/emhttp/plugins/${esc(p.name)}</dd></dl>
        ${removeHTML(p)}
      </div></div>`;
  }

  /* ---------- settings: a modal dialog; it lives outside .app, so list re-renders never touch it ---------- */
  let dlg = null;
  const parseNames = (v) => v.split(',').map((s) => s.trim()).filter(Boolean);
  function openSettings() {
    closeSettings(false);
    const authors = [...new Set(P().map((p) => p.author).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    const el = document.createElement('div');
    el.className = 'mdl';
    el.innerHTML = `<div class="dlg" role="dialog" aria-modal="true" aria-labelledby="pdk-set-t">
      <div class="dlh"><h2 id="pdk-set-t">Plugin Deck settings</h2><button class="x2" data-dlg="cancel" aria-label="Close">×</button></div>
      <div class="dlb">
        <section>
          <label class="k" for="pdk-names">My names</label>
          <input id="pdk-names" class="inp" value="${esc(S.names.join(', '))}" placeholder="Your author or GitHub name" autocomplete="off" spellcheck="false">
          <p class="help">A plugin counts as <strong>Mine</strong> when its author, or the owner of its GitHub repo, matches one of these names. Separate several with commas; click an author below to add or remove it. Leave it empty to hide the Mine filter.</p>
          <div class="authors">${authors.map((a) => `<button class="achip" data-author="${esc(a)}">${esc(a)}</button>`).join('')}</div>
        </section>
        <section>
          <label class="newtab"><input type="checkbox" id="pdk-nt" ${S.newTab ? 'checked' : ''}>Open settings pages and links in a new tab</label>
        </section>
        <section>
          <span class="k">Colours</span>
          <label class="newtab"><input type="radio" name="pdk-col" value="auto" ${S.colours === 'auto' ? 'checked' : ''}>Automatic: Deck style on Unraid's own themes, your theme's colours on a custom theme${IS_CUSTOM ? ' <em>(custom theme found)</em>' : ''}</label>
          <label class="newtab"><input type="radio" name="pdk-col" value="deck" ${S.colours === 'deck' ? 'checked' : ''}>Always Deck style</label>
          <label class="newtab"><input type="radio" name="pdk-col" value="theme" ${S.colours === 'theme' ? 'checked' : ''}>Always follow the Unraid theme</label>
        </section>
        <section>
          <label class="k" for="pdk-css">Custom CSS</label>
          <textarea id="pdk-css" class="code" spellcheck="false" placeholder=":host { --upd: #d45e0b; }   /* colours */&#10;.row .n { font-weight: 600; }  /* any Plugin Deck element */">${esc(S.customCss)}</textarea>
          <p class="help">Your own style overrides for Plugin Deck, previewed as you type. They apply only inside Plugin Deck's two tabs, after its own styles, so they win; the rest of the webGUI is never affected. Change colours with <code>:host { --name: value; }</code> (for example <code>--upd</code>, <code>--band</code>, <code>--line</code>, <code>--bad</code>), or restyle any element by its class (<code>.row</code>, <code>.detail</code>, <code>.btn.upd</code>, <code>.cl</code>…). Use your browser's inspector to find a class. Saved on the flash drive.</p>
        </section>
      </div>
      <div class="dlf"><button class="btn" data-dlg="reset" title="Empty the Custom CSS box">Clear CSS</button><span class="grow"></span><button class="btn" data-dlg="cancel">Cancel</button><button class="btn upd" data-dlg="save">Save</button></div>
    </div>`;
    shadow.appendChild(el);
    dlg = { el }; lift();
    const names = el.querySelector('#pdk-names'), css = el.querySelector('#pdk-css');
    const paintChips = () => { const on = parseNames(names.value).map((n) => n.toLowerCase()); el.querySelectorAll('.achip').forEach((c) => c.classList.toggle('on', on.includes(c.dataset.author.toLowerCase()))); };
    paintChips();
    names.addEventListener('input', paintChips);
    css.addEventListener('input', () => applyCustomCss(css.value));
    el.querySelectorAll('input[name="pdk-col"]').forEach((r) => r.addEventListener('change', () => applyTheme(r.value)));   // preview
    css.addEventListener('keydown', (e) => {   // Tab indents inside the CSS box instead of leaving it
      if (e.key !== 'Tab' || e.shiftKey) return;
      e.preventDefault();
      const s = css.selectionStart; css.setRangeText('  ', s, css.selectionEnd, 'end'); applyCustomCss(css.value);
    });
    el.addEventListener('click', (e) => {
      if (e.target === el) { closeSettings(false); return; }      // click on the dimmed background
      const chip = e.target.closest('[data-author]');
      if (chip) {
        const list = parseNames(names.value), i = list.findIndex((n) => n.toLowerCase() === chip.dataset.author.toLowerCase());
        if (i >= 0) list.splice(i, 1); else list.push(chip.dataset.author);
        names.value = list.join(', '); paintChips(); return;
      }
      const b = e.target.closest('[data-dlg]'); if (!b) return;
      if (b.dataset.dlg === 'reset') { css.value = ''; applyCustomCss(''); css.focus(); return; }
      if (b.dataset.dlg === 'save') {
        S.names = parseNames(names.value); S.newTab = el.querySelector('#pdk-nt').checked; S.customCss = css.value;
        S.colours = (el.querySelector('input[name="pdk-col"]:checked') || {}).value || 'auto'; applyTheme(S.colours);
        saveSettings(); closeSettings(true); render(); toast('Settings saved'); return;
      }
      closeSettings(false);
    });
    names.focus();
  }
  // saved=false puts back the CSS that was in effect before the dialog opened.
  function closeSettings(saved) {
    if (!dlg) return;
    if (!saved) { applyCustomCss(S.customCss); applyTheme(S.colours); }
    dlg.el.remove(); dlg = null; lift();
  }

  /* ---------- render ----------
   * The page is described as HTML, but applied by patching the existing elements in place (morph), so a
   * redraw only touches what changed. Rebuilding everything on each update made the icons and rows
   * flicker during update checks, which redraw once per plugin. Rows are matched by their plugin
   * (data-sel), so a row that moves (e.g. into Upgrades) keeps its own icon. */
  const keyOf = (n) => (n.nodeType === 1 ? n.getAttribute('data-sel') : null);
  function morph(from, to) {
    if (from.nodeType !== to.nodeType || from.nodeName !== to.nodeName) { from.replaceWith(to); return; }
    if (from.nodeType !== 1) { if (from.nodeValue !== to.nodeValue) from.nodeValue = to.nodeValue; return; }
    for (const a of [...from.attributes]) if (!to.hasAttribute(a.name)) from.removeAttribute(a.name);
    for (const a of [...to.attributes]) if (from.getAttribute(a.name) !== a.value) from.setAttribute(a.name, a.value);
    if (from.nodeName === 'INPUT') {
      if (from.type === 'checkbox' || from.type === 'radio') from.checked = to.hasAttribute('checked');
      else if (from.value !== (to.getAttribute('value') || '')) from.value = to.getAttribute('value') || '';
    }
    morphChildren(from, to);
  }
  function morphChildren(from, to) {
    const keyed = new Map();
    for (const c of from.childNodes) { const k = keyOf(c); if (k) keyed.set(k, c); }
    let cur = from.firstChild;
    for (const next of [...to.childNodes]) {
      const k = keyOf(next);
      let match = k ? keyed.get(k) : (cur && !keyOf(cur) ? cur : null);
      if (k && match) keyed.delete(k);
      if (match) {
        if (match !== cur) from.insertBefore(match, cur);    // a keyed row that moved
        const after = match.nextSibling;                    // taken first: morph may replace match itself
        morph(match, next);
        cur = after;
      } else {
        from.insertBefore(next, cur);                       // new node
      }
    }
    while (cur) { const n = cur.nextSibling; cur.remove(); cur = n; }   // leftovers
  }
  function setApp(html) {
    const t = document.createElement('template');
    t.innerHTML = html;
    if (!app.firstChild) { app.appendChild(t.content); return; }
    const wrap = document.createElement('div');
    wrap.appendChild(t.content);
    morphChildren(app, wrap);
  }
  function render() {
    if (!S.data) return;
    const list = visible();
    if (list.length && !list.some((p) => p.id === S.sel)) S.sel = (list.find(isUpg) || list[0]).id;
    const p = P().find((x) => x.id === S.sel);
    const u = list.filter(isUpg), o = list.filter((x) => !isUpg(x));
    const side = list.length ? `${u.length ? `<div class="grp u">Upgrades · ${u.length}</div>${u.map(row).join('')}` : ''}<div class="grp">Installed · ${o.length}</div>${o.map(row).join('')}` : '<div class="empty">No plugins match.</div>';

    const q = shadow.getElementById('q'), focus = q && shadow.activeElement === q, pos = q ? q.selectionStart : 0;
    const sTop = (shadow.querySelector('.side .scroll') || {}).scrollTop || 0;
    setApp(topBar() + filterBar() + `<div class="split"><div class="side"><div class="scroll">${side}</div></div>${list.length && p ? detail(p) : '<div class="detail"><div class="empty">Nothing selected.</div></div>'}</div>`);
    const s2 = shadow.querySelector('.side .scroll'); if (s2) s2.scrollTop = sTop;
    if (focus) { const n = shadow.getElementById('q'); n.focus(); n.setSelectionRange(pos, pos); }
    if (p && S.changes[p.file] === undefined) loadChanges(p);
  }

  const loadingChanges = new Set();
  function loadChanges(p) {
    if (loadingChanges.has(p.file)) return;
    loadingChanges.add(p.file);
    fetch(`${API}?action=changes&plg=${encodeURIComponent(p.file)}`, { credentials: 'same-origin' })
      .then((r) => r.json()).then((j) => { S.changes[p.file] = j.changes || ''; })
      .catch(() => { S.changes[p.file] = ''; })
      .finally(() => { loadingChanges.delete(p.file); if (S.sel === p.id) render(); });
  }

  function toast(msg) {
    let t = shadow.querySelector('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; t.setAttribute('role', 'status'); shadow.appendChild(t); }
    t.textContent = msg; t.hidden = false; clearTimeout(t._h); t._h = setTimeout(() => (t.hidden = true), 2800);
  }

  /* ---------- actions: all through Unraid's own machinery ---------- */
  const SHOWPLUGINS = '/plugins/dynamix.plugin.manager/include/ShowPlugins.php';

  // Replace one plugin's data (after a check, upgrade or removal). Returns a promise.
  function refreshOne(link) {
    return fetch(`${API}?action=one&link=${encodeURIComponent(link)}`, { credentials: 'same-origin' })
      .then((r) => r.json()).then((j) => {
        const i = P().findIndex((x) => x.link === link);
        if (!j.plugin) { if (i >= 0) P().splice(i, 1); }
        else if (i >= 0) { const old = P()[i]; P()[i] = j.plugin; if (old.version !== j.plugin.version) delete S.changes[old.file]; }
        else P().push(j.plugin);
      });
  }
  function reloadAll() {
    return fetch(`${API}?action=list`, { credentials: 'same-origin' }).then((r) => r.json()).then((j) => { S.data = j; readTasks(); render(); });
  }

  // Update check for one plugin: Unraid's own per-plugin check (the same request the stock page sends).
  // Unraid before 7.4.0 has no per-plugin request (api.php reports oneCheck: false); there api.php runs
  // the same "plugin check" step that Unraid's page runs for each plugin.
  // One check per plugin at a time: when Check all reaches a plugin whose own check still runs, it waits for that
  // check instead of sending a second one (before 7.4.0 the second would wait for the first and could be refused as busy).
  const pendingChecks = new Map();
  function checkOne(p) {
    if (pendingChecks.has(p.link)) return pendingChecks.get(p.link);
    S.checking.add(p.link); S.failed.delete(p.link); render();
    // The fallback check may first wait up to 10 s for the one before it (api.php), then take up to 35 s.
    const fallback = !!(S.data && S.data.oneCheck === false);
    let ctl, timer;
    const arm = () => { clearTimeout(timer); ctl = new AbortController(); timer = setTimeout(() => ctl.abort(), fallback ? 50000 : 20000); return ctl.signal; };
    // Fallback: a refused, timed-out or failed check (HTTP error, "plugin check" exit code not 0) shows "Check failed",
    // even when the plugin's last known status was fine. Busy (another check still runs) is asked again, up to 3 times.
    let bad = false;
    const ask = (again) => fetch(`${API}?action=check`, { method: 'POST', credentials: 'same-origin', signal: arm(), body: new URLSearchParams({ csrf_token: window.csrf_token || '', link: p.link }) })
      .then((r) => r.json().catch(() => ({})).then((j) => { if (j.busy && again > 0) return ask(again - 1); if (!r.ok || j.rc !== 0) bad = true; }));
    const req = fallback
      ? ask(3).catch(() => { bad = true; })
      : fetch(`${SHOWPLUGINS}?one=${encodeURIComponent(p.link)}`, { credentials: 'same-origin', signal: arm() })
          .then((r) => r.text()).catch(() => null);
    const run = req
      .then(() => refreshOne(p.link)).catch(() => {})
      .finally(() => {
        pendingChecks.delete(p.link); clearTimeout(timer); S.checking.delete(p.link);
        const now = P().find((x) => x.link === p.link);
        if (now && (bad || now.status === 'unchecked' || now.status === 'stale')) S.failed.add(p.link);
        render();
      });
    pendingChecks.set(p.link, run);
    return run;
  }
  // Check everything, six at a time, so one slow plugin never holds up the rest.
  // quiet: the automatic check when the page opens (no "all up to date" message; only news is announced).
  function checkAll(quiet) {
    if (S.checkingAll) return;
    S.checkingAll = true;
    const before = new Set(P().filter(isUpg).map((p) => p.id));
    const queue = P().filter((p) => p.status !== 'nourl').slice();
    let active = 0;
    return new Promise((done) => {
      const pump = () => {
        if (!queue.length && !active) {
          S.checkingAll = false; render();
          const n = P().filter(isUpg).length, fresh = P().filter((p) => isUpg(p) && !before.has(p.id)).length;
          if (!quiet) toast(n ? `${n} upgrade${n > 1 ? 's' : ''} available` : 'All plugins are up to date');
          else if (fresh) toast(`${fresh} new upgrade${fresh > 1 ? 's' : ''} available`);
          return done();
        }
        // Before 7.4.0 (no single-plugin check of Unraid's own) checks run one after another, as api.php runs them.
        const max = S.data && S.data.oneCheck === false ? 1 : 6;
        while (active < max && queue.length) { active++; checkOne(queue.shift()).finally(() => { active--; pump(); }); }
      };
      pump();
    });
  }

  // Upgrade / remove: Unraid's openInstall (shows the plugin's alert message first, if it has one),
  // which runs the command in Unraid's task window. pdkTaskDone below is called when it finishes.
  function runTask(cmd, title, plg) {
    if (typeof window.openInstall === 'function') window.openInstall(cmd, title, plg, 'pdkTaskDone');
    else if (typeof window.openPlugin === 'function') window.openPlugin(cmd, title, plg, 'pdkTaskDone', 1);
    else { toast("Unraid's plugin window is not available on this page."); return; }
    setTimeout(() => { readTasks(); render(); }, 600);
  }
  function upgrade(p) { if (p && isUpg(p) && !busyOf(p)) runTask(`plugin update ${p.file}`, 'Update Plugin', `${p.link}:update`); }
  function removePlugin(p) { if (p && !busyOf(p)) { S.confirmRm = null; runTask(`plugin remove ${p.file}`, 'Remove Plugin', `${p.link}:remove`); } }
  function upgradeAll() {
    const list = P().filter((p) => isUpg(p) && !busyOf(p));
    if (!list.length) return;
    if (list.length === 1) return upgrade(list[0]);
    const files = list.map((p) => p.file).join('*');
    // Same steps as the stock "Update All Plugins": mark them pending, then one multi-plugin task.
    $.get(SHOWPLUGINS, { cmd: 'pending', plugin: files }, () => {
      window.openPlugin(`multiplugin update ${files}`, 'Update All Plugins', '', 'pdkTaskDone', 1);
      setTimeout(() => { readTasks(); render(); }, 600);
    });
  }
  // Called by Unraid when a task this page started has finished: plg is "link:update", "link:remove" or "".
  window.pdkTaskDone = function (plg) {
    const link = String(plg || '').split(':')[0];
    (link ? refreshOne(link).then(() => { readTasks(); render(); }) : reloadAll()).catch(() => reloadAll());
  };
  // The Install Plugin tab reloads this list after an install.
  window.PluginDeck = Object.assign(window.PluginDeck || {}, { reload: () => reloadAll().catch(() => {}) });

  /* ---------- events ---------- */
  shadow.addEventListener('click', (e) => {
    if (e.target.closest('.mdl')) return;   // the settings dialog handles its own clicks
    if (lb && e.target.closest('.lb')) {
      const a = e.target.closest('[data-lb]');
      if (a) { if (a.dataset.lb === 'prev') stepShot(-1); else if (a.dataset.lb === 'next') stepShot(1); else closeShot(); }
      else if (e.target === lb.el) closeShot();   // click on the dark background
      return;
    }
    const b = e.target.closest('button,.row,a'); if (!b) return;
    if (b.dataset.shot !== undefined) {
      const p = P().find((x) => x.id === S.sel);
      const list = ((p && p.facts && p.facts.screenshots) || []).filter((s) => /^https?:\/\//i.test(s));
      if (list.length) openShot(list, Number(b.dataset.shot) || 0);
      return;
    }
    const d = b.dataset;
    const sel = () => P().find((x) => x.id === S.sel);
    if (d.filter) { S.filter = d.filter; render(); return; }
    if (d.up) { S.sel = d.up; store.set('sel', S.sel); render(); upgrade(P().find((x) => x.id === d.up)); return; }
    if (d.sel) { S.sel = d.sel; S.confirmRm = null; store.set('sel', S.sel); render(); return; }
    if (d.showall) { S.showAll[d.showall] = true; render(); return; }
    if (d.showrm) { S.showRm[d.showrm] = !S.showRm[d.showrm]; render(); return; }
    if (d.rm) { S.confirmRm = d.rm; render(); return; }
    switch (d.act) {
      case 'checkall': checkAll(false); return;
      case 'upgradeall': upgradeAll(); return;
      case 'upgrade': upgrade(sel()); return;
      case 'check': { const p = sel(); if (p) checkOne(p).then(() => { const n = P().find((x) => x.link === p.link); if (n && !S.failed.has(n.link)) toast(isUpg(n) ? `${n.title} ${n.latest} is available` : `${n.title} is up to date`); }); return; }
      case 'remove': removePlugin(sel()); return;
      case 'switchsrc': {
        const p = sel(); if (!p || !p.ca.url || busyOf(p)) return;
        const force = p.ca.newVersion && !(String(p.ca.newVersion) > String(p.version));
        runTask(`plugin install ${p.ca.url}${force ? ' force' : ''}`, 'Install Plugin', `${p.link}:install`);
        return;
      }
      case 'settings': openSettings(); return;
      case 'cancelrm': S.confirmRm = null; render(); return;
      case 'classic': window.location.href = '/Plugins?classic=1'; return;
      case 'caload': caReload(); return;
      case 'errors': { const t = [...document.querySelectorAll('.tabs [role="tab"]')].find((x) => /error/i.test(x.textContent)); if (t) t.click(); return; }
    }
  });
  shadow.addEventListener('keydown', (e) => {
    const r = e.target.closest && e.target.closest('.row');
    if (r && e.target === r && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); S.sel = r.dataset.sel; store.set('sel', S.sel); render(); }
  });
  shadow.addEventListener('input', (e) => { if (e.target.id === 'q') { S.q = e.target.value; render(); } });
  shadow.addEventListener('change', (e) => {
    if (e.target.id === 'newtab') { S.newTab = e.target.checked; saveSettings(); render(); }
  });

  /* ---------- load: plugin list + settings ---------- */
  const getJSON = (q) => fetch(`${API}?${q}`, { credentials: 'same-origin' }).then((r) => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
  Promise.all([getJSON('action=list'), getJSON('action=settings').catch(() => ({}))])
    .then(([list, set]) => {
      S.data = list; S.names = set.names || []; S.newTab = !!set.newTab; S.customCss = set.customCss || ''; applyCustomCss(S.customCss);
      S.colours = ['deck', 'theme'].includes(set.colours) ? set.colours : 'auto'; applyTheme(S.colours);
      readTasks(); render();
      // From the Plugin Deck tile in Settings > User Utilities (?pdksettings=1): open the settings dialog,
      // and drop the flag from the address so a reload doesn't open it again.
      const qs = new URLSearchParams(location.search);
      if (qs.get('pdksettings') === '1') {
        qs.delete('pdksettings');
        history.replaceState(null, '', location.pathname + (qs.toString() ? '?' + qs : '') + location.hash);
        openSettings();
      }
      // Like Unraid's own page: check every plugin for updates each time the page opens.
      checkAll(true);
      // CA's list was emptied (CA was just updated): reload it by itself, once per browser session, so this
      // never loops; after that the note's "Load it now" button does it.
      if (!S.data.caAvailable && S.data.caInstalled) {
        let tried = false; try { tried = sessionStorage.getItem('pdk-ca-reload') === '1'; sessionStorage.setItem('pdk-ca-reload', '1'); } catch (e) {}
        if (!tried) caReload();
      }
    })
    .catch((err) => { app.innerHTML = `<div class="fail">Plugin Deck could not load the plugin list (${esc(err.message)}). <button class="btn sm" data-act="classic">Open Classic page</button></div>`; });
})();
