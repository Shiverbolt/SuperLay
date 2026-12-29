'use strict';
(async () => {
  const api = window.superlay;
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  let { settings: S, presets, version, glass, platform: OSI } = await api.getSettings();
  let diag = null;
  let games = [];
  $('#version').textContent = `v${version}`;
  document.body.classList.toggle('glass', !!glass);
  document.body.classList.add(`os-${OSI.os}`);
  // data-os="win linux": only on those systems. data-needs="limiter": only where that feature exists.
  $$('[data-os]').forEach((el) => { if (!el.dataset.os.split(' ').includes(OSI.os)) el.remove(); });
  $$('[data-needs]').forEach((el) => { if (!OSI[el.dataset.needs]) el.remove(); });
  if (OSI.launcher) $('#runnerCmd').textContent = `"${OSI.runner}" %command%`;

  const get = (o, p) => p.split('.').reduce((a, k) => (a == null ? a : a[k]), o);
  const patchFor = (p, v) => p.split('.').reduceRight((acc, k) => ({ [k]: acc }), v);
  const set = (p, v) => api.setSettings(patchFor(p, v)).then((s) => { S = s; refreshAll(); });

  // ---------------------------------------------------------------- nav
  const navButtons = $$('#nav > button').filter((b) => b.isConnected);
  const pill = $('#navPill');
  function placePill(animate = true) {
    const b = $('#nav > button.active');
    if (!b) return;
    if (!animate) pill.style.transition = 'none';
    pill.style.transform = `translateY(${b.offsetTop}px)`;
    if (!animate) { void pill.offsetWidth; pill.style.transition = ''; }
  }
  function stagger(page) { [...page.children].forEach((el, i) => el.style.setProperty('--i', Math.min(i, 12))); }
  function showPage(b) {
    const from = navButtons.findIndex((x) => x.classList.contains('active'));
    const to = navButtons.indexOf(b);
    if (from === to) return;
    const swap = () => {
      navButtons.forEach((x) => x.classList.toggle('active', x === b));
      $$('.page').forEach((p) => p.classList.toggle('active', p.dataset.page === b.dataset.page));
      $('.pages').scrollTop = 0;
      stagger($(`.page[data-page="${b.dataset.page}"]`));
      $$('.seg, .layout-pick, .pos-pick').forEach(placeThumb);
      syncRanges();
      placePill();
    };
    document.documentElement.classList.toggle('nav-up', to < from);
    if (document.startViewTransition && !S.theme.reduceMotion) document.startViewTransition(swap); else swap();
    const page = b.dataset.page;
    if (page === 'games') loadGames();
    if (page === 'limiter') { limiterDirty = false; loadLimiter(); }
    if (page === 'components') loadComps(true);
    if (page === 'optiscaler') loadOpti(true);
    if (page === 'hotkeys') api.mediaState().then(renderMedia);
    if (page === 'overlay' || page === 'home') requestAnimationFrame(pushPreview);
  }
  navButtons.forEach((b) => b.addEventListener('click', () => showPage(b)));
  window.addEventListener('resize', () => placePill(false));

  // collapsible sidebar: icons only, names as tooltips
  function applyNav(animate) {
    document.body.classList.toggle('nav-collapsed', !!S.ui?.navCollapsed);
    $('#navCollapse').title = S.ui?.navCollapsed ? 'Expand sidebar' : 'Collapse sidebar';
    if (!animate) placePill(false);
  }
  $('#navCollapse').addEventListener('click', () => {
    S = { ...S, ui: { ...(S.ui || {}), navCollapsed: !S.ui?.navCollapsed } };
    applyNav(true);
    api.setSettings({ ui: { navCollapsed: S.ui.navCollapsed } });
  });
  const tip = $('#navTip');
  navButtons.forEach((b) => {
    b.addEventListener('mouseenter', () => {
      if (!document.body.classList.contains('nav-collapsed')) return;
      const r = b.getBoundingClientRect();
      tip.textContent = b.dataset.tip;
      tip.style.left = `${r.right + 10}px`;
      tip.style.top = `${r.top + r.height / 2 - 14}px`;
      tip.classList.add('on');
    });
    b.addEventListener('mouseleave', () => tip.classList.remove('on'));
  });
  applyNav(false);
  stagger($('.page.active'));
  requestAnimationFrame(() => placePill(false));

  // range inputs paint their filled part
  function syncRange(el) {
    const min = +el.min || 0, max = +el.max || 100;
    el.style.setProperty('--p', `${((+el.value - min) / (max - min)) * 100}%`);
  }
  function syncRanges() { $$('input[type=range]').forEach(syncRange); }
  document.addEventListener('input', (e) => { if (e.target.type === 'range') syncRange(e.target); });

  // ---------------------------------------------------------------- generic bindings
  const FMT = {
    x: (v) => `${(+v).toFixed(2)}×`, pct: (v) => `${Math.round(v * 100)}%`, px: (v) => `${v}px`,
    ms: (v) => `${v} ms`, s: (v) => `${v} s`,
  };
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  $$('[data-bind]').forEach((el) => {
    const p = el.dataset.bind;
    const out = el.parentElement.querySelector('output');
    const commit = debounce((v) => set(p, v), el.type === 'range' || el.type === 'text' ? 120 : 0);
    el.addEventListener('input', () => {
      let v = el.type === 'checkbox' ? el.checked : el.type === 'range' ? +el.value : el.value;
      if (out) out.textContent = FMT[out.dataset.fmt]?.(v) ?? v;
      if (el.type !== 'text') S = { ...S, ...mergeLocal(S, p, v) };
      if (el.type === 'range' || el.type === 'color') pushPreview();
      commit(v);
    });
  });
  function mergeLocal(obj, p, v) {
    const [a, b] = p.split('.');
    return b ? { [a]: { ...obj[a], [b]: v } } : { [a]: v };
  }

  function syncBindings() {
    $$('[data-bind]').forEach((el) => {
      const v = get(S, el.dataset.bind);
      if (document.activeElement === el && el.type === 'text') return;
      if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? '';
      const out = el.parentElement.querySelector('output');
      if (out) out.textContent = FMT[out.dataset.fmt]?.(v) ?? v;
    });
    $$('[data-seg]').forEach((g) => {
      const v = String(get(S, g.dataset.seg));
      $$('button', g).forEach((b) => b.classList.toggle('on', b.dataset.v === v));
      placeThumb(g);
    });
    $('#customHex').textContent = S.theme.customAccent;
    $('#presetField').style.display = S.theme.mode === 'custom' ? 'none' : '';
    $('#customField').style.display = S.theme.mode === 'custom' ? '' : 'none';
  }

  // segmented controls with a sliding thumb
  $$('[data-seg]').forEach((g) => {
    if (g.classList.contains('seg')) { const t = document.createElement('span'); t.className = 'thumb'; g.prepend(t); }
    $$('button', g).forEach((b) => b.addEventListener('click', () => set(g.dataset.seg, b.dataset.v)));
  });
  function placeThumb(g) {
    const t = $('.thumb', g); const on = $('button.on', g);
    if (!t || !on || !on.offsetWidth) return;
    t.style.left = `${on.offsetLeft}px`; t.style.width = `${on.offsetWidth}px`;
  }

  // ---------------------------------------------------------------- metrics: what the FPS part shows
  const METRICS = [
    ['FPS', [
      ['renderedFps', 'Rendered FPS', 'Under the FPS while frame generation is active'],
      ['framegen', 'Frame-gen badge', 'The multiplier next to the FPS'],
    ]],
  ];
  $('#metricToggles').innerHTML = METRICS.map(([tile, items]) => `
    <div class="mgroup"><div class="mg-title">${tile}</div>${items.map(([k, n, d]) => `
      <label class="toggle-row"><span>${n}${d ? `<small>${d}</small>` : ''}</span><input type="checkbox" data-metric="${k}"><i class="sw"></i></label>`).join('')}</div>`).join('')
    + '<p class="muted small mg-note">Choose the rest (frame time, GPU, clock, music…) under <b>Overlay &amp; tiles</b>.</p>';
  $$('[data-metric]').forEach((el) => el.addEventListener('change', () => set(`metrics.${el.dataset.metric}`, el.checked)));
  function syncMetrics() { $$('[data-metric]').forEach((el) => { el.checked = get(S, `metrics.${el.dataset.metric}`) !== false; }); }

  // ---------------------------------------------------------------- overlay functions and panels
  const P = window.Panels;
  const GROUPS = [...new Set(P.FNS.map((f) => f.group))];
  $('#fnPick').innerHTML = GROUPS.map((g) => `
    <div class="fn-group"><div class="mg-title">${g}</div><div class="fn-grid">${P.FNS.filter((f) => f.group === g).map((f) => `
      <label class="fn" data-fnc="${f.id}" title="${esc(f.desc)}">
        <span class="fn-txt"><b>${esc(f.label)}</b>${f.desc ? `<small>${esc(f.desc)}</small>` : ''}
          <span class="fn-size" data-size="${f.id}"><button type="button" data-d="-1" aria-label="Smaller">−</button><output title="Click for normal size">100%</output><button type="button" data-d="1" aria-label="Larger">+</button></span></span>
        <input type="checkbox" data-fn-toggle="${f.id}"><i class="sw"></i>
      </label>`).join('')}</div></div>`).join('');
  const panelsOf = () => P.normalize(S.overlay.panels);
  function setPanels(panels, extra = {}) {
    S = { ...S, overlay: { ...S.overlay, ...extra, panels } };
    api.setSettings({ overlay: { ...extra, panels } });
    pushPreview();
    syncFns();
  }
  document.addEventListener('change', (e) => {
    const id = e.target.dataset?.fnToggle;
    if (!id) return;
    setPanels(P.setFn(panelsOf(), id, e.target.checked, S.overlay.style));
  });
  // preset thumbnails: glass boxes [x, y, w, h] on a 96x56 screen, with the FPS and a few lines in them
  const box = (x, y, w, h) => `<rect class="lp-ov" x="${x}" y="${y}" width="${w}" height="${h}" rx="4"/>`;
  const acc = (x, y) => `<rect class="lp-acc" x="${x}" y="${y}" width="10" height="5" rx="1.5"/>`;
  const dim = (x, y, w) => `<rect class="lp-dim" x="${x}" y="${y}" width="${w}" height="3" rx="1.5"/>`;
  const THUMB = {
    bar: box(6, 6, 84, 12) + acc(10, 9.5) + [24, 36, 48, 60, 72].map((x) => dim(x, 10.5, 8)).join(''),
    card: box(6, 6, 28, 42) + acc(10, 10) + [20, 27, 34, 41].map((y) => dim(10, y, 20)).join(''),
    pill: box(6, 6, 32, 12) + acc(10, 9.5) + dim(24, 10.5, 10),
    corners: box(6, 6, 36, 12) + acc(10, 9.5) + dim(24, 10.5, 14) + box(68, 6, 22, 26) + [11, 18, 25].map((y) => dim(72, y, 14)).join('') + box(6, 38, 22, 12) + dim(10, 42.5, 14) + box(66, 38, 24, 12) + dim(70, 42.5, 16),
    separate: box(6, 6, 17, 12) + acc(9, 9.5) + [26, 44, 62].map((x) => box(x, 6, 15, 12) + dim(x + 3.5, 10.5, 8)).join(''),
  };
  $('#stylePick').innerHTML = P.PRESETS.map((p) => `<button data-layout="${p.id}" title="${esc(p.desc)}"><svg class="lp" viewBox="0 0 96 56" aria-hidden="true">${THUMB[p.id]}</svg>${esc(p.label)}</button>`).join('');
  $$('#stylePick [data-layout]').forEach((b) => b.addEventListener('click', () => {
    const { panels, ...extra } = P.applyPreset(b.dataset.layout, panelsOf(), S.overlay.lastFns);
    setPanels(panels, extra);
  }));
  // size of one function; the row is a label, so keep the click from also toggling it
  $('#fnPick').addEventListener('click', (e) => {
    const row = e.target.closest('.fn-size');
    if (!row) return;
    e.preventDefault();
    const btn = e.target.closest('button');
    if (!btn && !e.target.closest('output')) return;
    const id = row.dataset.size;
    const v = btn ? P.clampSize(P.sizeOf(S.overlay.sizes, id) + btn.dataset.d * 0.1) : 1;
    setPanels(panelsOf(), { sizes: { ...S.overlay.sizes, [id]: v } });
  });
  function syncFns() {
    const panels = panelsOf();
    $$('[data-fn-toggle]').forEach((el) => { el.checked = P.isOn(panels, el.dataset.fnToggle); });
    $$('[data-fnc]').forEach((el) => el.classList.toggle('on', P.isOn(panels, el.dataset.fnc)));
    $$('[data-size]').forEach((el) => {
      const v = P.sizeOf(S.overlay.sizes, el.dataset.size);
      el.querySelector('output').textContent = `${Math.round(v * 100)}%`;
      el.querySelector('[data-d="-1"]').disabled = v <= P.SIZE_MIN;
      el.querySelector('[data-d="1"]').disabled = v >= P.SIZE_MAX;
    });
    // highlight a preset only while the layout still is one
    const now = P.presetOf(panels);
    $$('#stylePick [data-layout]').forEach((b) => b.classList.toggle('on', b.dataset.layout === now));
  }
  $('#tilesReset').addEventListener('click', () => setPanels(panelsOf().map((p) => ({ ...p, pos: null }))));
  $('#tilesOnScreen').addEventListener('click', () => api.editTiles(true));
  api.on('tiles:editing', (on) => { $('#tilesOnScreen').textContent = on ? 'Arranging on screen…' : 'Arrange on screen'; $('#tilesOnScreen').disabled = on; });
  // Drags in the editor come back as the new panel list.
  window.addEventListener('message', (e) => {
    if (e.source !== $('#tilePreview').contentWindow || e.data?.type !== 'panels') return;
    const { panels, sizes, style, lastFns } = e.data;
    S = { ...S, overlay: { ...S.overlay, panels, sizes, style, lastFns } };
    api.setSettings({ overlay: { panels, sizes, style, lastFns } });
    syncFns();
  });


  // ---------------------------------------------------------------- presets
  $('#presets').innerHTML = Object.entries(presets).map(([k, p]) => `
    <button class="preset" data-preset="${k}">
      <div class="sw3"><i style="background:${p.bg}"></i><i style="background:${p.surface}"></i><i style="background:${p.accent2}"></i><i style="background:${p.accent}"></i></div>
      <span>${esc(p.name)}</span></button>`).join('');
  $$('[data-preset]').forEach((b) => b.addEventListener('click', () => api.setSettings({ theme: { preset: b.dataset.preset, mode: 'preset' } }).then((s) => { S = s; refreshAll(); })));
  function syncPresets() { $$('[data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === S.theme.preset)); }

  // ---------------------------------------------------------------- theme tokens for this window + preview
  let palette = null;
  async function refreshPalette() {
    palette = await api.previewTheme({ mode: S.theme.mode, preset: S.theme.preset, customAccent: S.theme.customAccent });
    const rs = document.documentElement.style;
    rs.setProperty('--accent', palette.accent);
    rs.setProperty('--accent2', palette.accent2);
    rs.setProperty('--tint', palette.bg);
    pushPreview();
  }

  const preview = $('#preview');
  const tilePreview = $('#tilePreview');
  function currentGame() { return diag?.target?.key ? games.find((g) => g.key === diag.target.key) : null; }
  // Both previews draw the whole screen scaled down. The overview zooms in (a screen ~1.7x its frame) so the
  // tiles are readable; the tile editor shows the real screen so placement matches the game.
  function pushPreview() {
    if (!palette) return;
    const g = currentGame();
    const config = {
      overlay: S.overlay, metrics: S.metrics, stats: S.stats, theme: S.theme, framegen: S.framegen, limiter: S.limiter,
      palette, cover: g?.thumb || null, gameName: g?.name || diag?.target?.name || 'Preview', demo: true,
    };
    const st = $('#stage');
    if (preview.contentWindow && st.offsetWidth) {
      preview.contentWindow.postMessage({ type: 'config', config: { ...config, screen: { w: Math.round(st.offsetWidth * 1.7), h: Math.round(st.offsetHeight * 1.7) } } }, '*');
    }
    if (tilePreview.contentWindow) {
      tilePreview.contentWindow.postMessage({ type: 'config', config: { ...config, screen: { w: screen.width, h: screen.height } } }, '*');
      tilePreview.contentWindow.postMessage({ type: 'edit', on: true }, '*');
    }
    for (const el of [$('#stageBg'), $('#tileStageBg')]) {
      if (g?.thumb) { el.style.backgroundImage = `url("${g.thumb}")`; el.classList.remove('empty'); } else { el.style.backgroundImage = ''; el.classList.add('empty'); }
    }
  }
  preview.addEventListener('load', pushPreview);
  tilePreview.addEventListener('load', pushPreview);
  $('#tileStage').style.aspectRatio = `${screen.width} / ${screen.height}`;
  new ResizeObserver(() => pushPreview()).observe($('#stage'));

  $('#demoToggle').addEventListener('change', (e) => api.setDemo(e.target.checked));

  // ---------------------------------------------------------------- games
  async function loadGames() {
    games = await api.listGames();
    const opts = (sel) => [`<option value="">Cover art</option>`]
      .concat(Object.entries(presets).map(([k, p]) => `<option value="${k}" ${sel === k ? 'selected' : ''}>${esc(p.name)}</option>`)).join('');
    $('#games').innerHTML = games.length ? games.map((g, i) => `
      <div class="game ${g.disabled ? 'disabled' : ''}" data-key="${g.key}" style="animation-delay:${i * 40}ms">
        ${g.thumb ? `<img src="${g.thumb}" alt="">` : '<div class="noimg"></div>'}
        <div class="gm">
          <h4 title="${esc(g.exe)}">${esc(g.name)}</h4>
          <div class="src">${esc({ steam: 'Steam library', 'steam-search': 'Steam store match', icon: 'App icon (no art found)' }[g.source] || g.source || '')}${g.appId ? ` · ${g.appId}` : ''}</div>
          <div class="pal">${(g.theme?.palette || [g.theme?.accent, g.theme?.accent2, g.theme?.bg]).filter(Boolean).map((c) => `<i style="background:${c}"></i>`).join('')}</div>
          <div class="acts">
            <select data-act="theme">${opts(g.themeOverride)}</select>
            <button class="btn ghost" data-act="refetch">Refetch art</button>
            <label><input type="checkbox" data-act="disable" ${g.disabled ? 'checked' : ''}> Overlay off</label>
            <button class="btn ghost danger" data-act="forget">Forget</button>
          </div>
        </div>
      </div>`).join('') : '<p class="muted">No games yet. They appear here after their first launch.</p>';
  }
  $('#games').addEventListener('click', async (e) => {
    const b = e.target.closest('button[data-act]'); if (!b) return;
    const key = b.closest('.game').dataset.key;
    if (b.dataset.act === 'refetch') { b.disabled = true; b.textContent = 'Fetching…'; await api.refetchGame(key); }
    if (b.dataset.act === 'forget') await api.forgetGame(key);
    loadGames(); refreshPalette();
  });
  $('#games').addEventListener('change', async (e) => {
    const el = e.target; const key = el.closest('.game')?.dataset.key; if (!key) return;
    if (el.dataset.act === 'theme') await api.updateGame(key, { themeOverride: el.value || null });
    if (el.dataset.act === 'disable') await api.updateGame(key, { disabled: el.checked });
    loadGames(); refreshPalette();
  });
  api.on('games:changed', () => { loadGames().then(pushPreview); refreshPalette(); });

  // ---------------------------------------------------------------- hotkeys
  const pretty = (a) => (a || 'Not set').replace(/\+/g, ' + ');
  function syncHotkeys() { $$('[data-hk]').forEach((b) => { if (!b.classList.contains('rec')) b.textContent = pretty(S.hotkeys[b.dataset.hk]); }); }
  let recording = null;
  $$('[data-hk]').forEach((b) => b.addEventListener('click', () => {
    if (recording) return;
    recording = b; b.classList.add('rec'); b.textContent = 'Press keys…';
    api.pauseHotkeys(true);
  }));
  const KEYMAP = { ' ': 'Space', ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', '+': 'Plus' };
  window.addEventListener('keydown', async (e) => {
    if (!recording) return;
    e.preventDefault();
    const b = recording;
    const stop = async (val) => {
      recording = null; b.classList.remove('rec');
      if (val !== undefined) { S = await api.setSettings({ hotkeys: { [b.dataset.hk]: val } }); }
      const fails = await api.pauseHotkeys(false);
      $('#hkWarn').textContent = fails.length ? `Couldn't register: ${fails.join(', ')}. Another app may already use that shortcut.` : '';
      syncHotkeys();
    };
    if (e.key === 'Escape') return stop();
    if (e.key === 'Backspace') return stop('');
    if (['Control', 'Alt', 'Shift', 'Meta'].includes(e.key)) return;
    const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
    const key = KEYMAP[e.key] || (e.key.length === 1 ? e.key.toUpperCase() : e.key);
    if (!mods.length && !/^F\d+$/.test(key)) { b.textContent = 'Add Ctrl, Alt or Shift…'; return; }
    stop([...mods, key].join('+'));
  });

  // ---------------------------------------------------------------- frame limiter (RTSS)
  const MODE_NAMES = { async: 'async', 'front-edge': 'front edge sync', 'back-edge': 'back edge sync' };
  const MODE_HELP = {
    async: 'RTSS\'s default: limits independently of the frame\'s timing.',
    'front-edge': 'Waits at the start of the frame, so each frame begins on a fixed beat. Usually the steadiest frame times.',
    'back-edge': 'Waits right before the frame is presented. An alternative if front edge sync misbehaves in a game.',
  };
  let limiterDirty = false;     // user has edited the cap/mode; don't overwrite with live values
  let limiterMode = 'front-edge';
  let limiterExe = null;
  let lastRtss = null;

  function setMode(m) {
    limiterMode = m;
    $$('#capMode button').forEach((b) => b.classList.toggle('on', b.dataset.v === m));
    placeThumb($('#capMode'));
    $('#modeHelp').textContent = MODE_HELP[m] || '';
  }
  { const t = document.createElement('span'); t.className = 'thumb'; $('#capMode').prepend(t); }
  $$('#capMode button').forEach((b) => b.addEventListener('click', () => { limiterDirty = true; setMode(b.dataset.v); }));
  $('#capVal').addEventListener('input', () => { limiterDirty = true; });
  $('#limGame').addEventListener('change', (e) => { limiterExe = e.target.value; limiterDirty = false; loadLimiter(); });
  $('#copyRunner')?.addEventListener('click', async (e) => { if (await api.copyRunner()) { e.target.textContent = 'Copied'; setTimeout(() => { e.target.textContent = 'Copy launch option'; }, 1600); } });
  $('#recUse').addEventListener('click', () => { if (lastRtss?.recommendation?.cap) { $('#capVal').value = lastRtss.recommendation.cap; limiterDirty = true; } });

  const LIM = OSI.os === 'linux' ? 'MangoHud' : 'RTSS';
  async function loadLimiter() {
    if (!OSI.limiter) return;
    const r = await api.rtssStatus(limiterExe);
    lastRtss = r;
    $('#rtssPip').className = `pip ${r.installed && r.running ? 'ok' : r.installed ? 'warn' : 'bad'}`;
    if (OSI.os === 'linux') $('#rtssText').textContent = r.installed ? 'Caps are applied inside the game by MangoHud, for games started with the SuperLay launch option (see Overview). Changes apply while the game runs.' : 'MangoHud isn\'t installed. SuperLay uses it to cap frame rates inside the game.';
    else $('#rtssText').textContent = !r.installed
      ? 'RTSS isn\'t installed. It\'s free; SuperLay uses it to cap frame rates inside the game.'
      : `Version ${r.version}${r.running ? ', running.' : ' — installed but not running. Start RTSS for caps to take effect.'}`
        + (r.elevated || r.brokerReady ? ' Caps apply instantly.' : ' The first cap you apply this session asks for administrator permission once; after that they apply instantly.');
    const btns = r.installed ? '' : `<button class="btn" data-goto="components">Install ${LIM} in Components</button>`;
    if ($('#rtssBtns').dataset.h !== btns) { $('#rtssBtns').innerHTML = btns; $('#rtssBtns').dataset.h = btns; }
    $('#limiterBody').style.display = r.installed ? '' : 'none';
    if (!r.installed) return;

    // game list: current game first, then known games
    const games = [];
    if (diag?.target && r.isCurrentGame !== undefined) {
      const cur = diag.target.exe ? diag.target.exe.split(/[\\/]/).pop() : null;
      if (cur) games.push({ exe: cur, name: `${diag.target.name || cur} (running)` });
    }
    for (const g of r.games) if (!games.some((x) => x.exe.toLowerCase() === g.exe.toLowerCase())) games.push(g);
    if (!limiterExe) limiterExe = r.exe || games[0]?.exe || null;
    const opts = games.map((g) => `<option value="${esc(g.exe)}" ${g.exe === limiterExe ? 'selected' : ''}>${esc(g.name)} — ${esc(g.exe)}</option>`).join('')
      || '<option value="">No games yet</option>';
    if ($('#limGame').dataset.h !== opts) { $('#limGame').innerHTML = opts; $('#limGame').dataset.h = opts; }

    const p = r.profile;
    $('#capNow').innerHTML = !p ? '' : p.limit > 0
      ? `Current cap: <b>${+p.limit.toFixed(2)} fps</b> · ${MODE_NAMES[p.mode] || p.mode}${p.source === 'global' ? ' <span class="muted">(from RTSS global profile)</span>' : ''}`
      : `No cap set${p.source === 'global' ? ' (uses RTSS global profile)' : ''}.`;

    const rec = r.recommendation || {};
    $('#recCap').textContent = rec.cap ? rec.cap : '–';
    $('#recWhy').innerHTML = (rec.reasons || []).map((x) => `<li>${esc(x)}</li>`).join('')
      + (r.isCurrentGame ? '' : '<li>Run the game for a live recommendation based on its performance.</li>');

    if (!limiterDirty) {
      $('#capVal').value = p && p.limit > 0 ? +p.limit.toFixed(2) : (rec.cap || '');
      setMode(p && p.limit > 0 && MODE_HELP[p.mode] ? p.mode : S.limiter.defaultMode);
    }
  }

  async function applyCap(limit) {
    if (!limiterExe) return;
    const btn = limit === 0 ? $('#capRemove') : $('#capApply');
    const msg = $('#capMsg');
    msg.className = 'note'; msg.textContent = lastRtss?.elevated || lastRtss?.brokerReady ? 'Applying…' : 'Approve the Windows permission prompt (once per session)…';
    btn.disabled = true;
    try {
      const res = await api.rtssApply({ exe: limiterExe, limit, mode: limiterMode });
      msg.className = `note ${res.ok ? 'ok' : 'err'}`;
      msg.textContent = res.ok ? (limit === 0 ? `Cap removed for ${limiterExe}.` : `Capped ${limiterExe} at ${limit} fps (${MODE_NAMES[limiterMode]}).`) : res.message;
      if (res.ok) { limiterDirty = false; await loadLimiter(); }
    } finally { btn.disabled = false; }
  }
  $('#capApply').addEventListener('click', () => {
    const v = +$('#capVal').value;
    if (!(v >= 0) || v > 1000) { $('#capMsg').className = 'note err'; $('#capMsg').textContent = 'Enter a cap between 0 and 1000 fps.'; return; }
    applyCap(Math.round(v * 100) / 100);
  });
  $('#capRemove').addEventListener('click', () => applyCap(0));
  setInterval(() => { if (!document.hidden && $('.page[data-page="limiter"]')?.classList.contains('active')) loadLimiter(); }, 2000);

  // ---------------------------------------------------------------- OptiScaler
  let opti = null;
  const optiMsg = {};          // key -> { ok, text }
  const STORE_NAMES = { steam: 'Steam', epic: 'Epic', gog: 'GOG', ubisoft: 'Ubisoft', xbox: 'Xbox' };
  $('#libRescan').addEventListener('click', async () => {
    $('#libRescan').disabled = true; $('#libInfo').textContent = 'Scanning your game libraries…';
    await api.rescanLibrary();
    loadOpti(false);
  });
  const tail = (p) => p.split('\\').slice(-3).join('\\');
  const VENDOR_NOTE = {
    amd: 'Radeon detected: DLSS spoofing and Fakenvapi are included, so DLSS-only games can use FSR 4.',
    intel: 'Intel GPU detected: DLSS spoofing and Fakenvapi are included.',
    nvidia: 'NVIDIA GPU detected: Fakenvapi is left out, as OptiScaler recommends.',
  };

  function optiTags(g) {
    const t = [];
    if (g.busy) t.push(['busy', g.busy === 'remove' ? 'Removing' : 'Installing']);
    else if (g.state === 'installed') t.push(['ok', `OptiScaler v${g.version} · ${g.proxy}`]);
    else if (g.state === 'damaged') t.push(['bad', 'Damaged']);
    else if (g.state === 'manual') t.push(['', `Installed manually as ${g.proxy || 'OptiScaler.dll'}`]);
    else t.push(['', 'Not installed']);
    if (g.state === 'installed' && opti.package.version && g.version !== opti.package.version) t.push(['warn', `Update · v${opti.package.version}`]);
    if (g.optiNote?.kind === 'fg-hang') t.push(['warn', 'Frame gen turned off']);
    for (const r of g.risks || []) t.push([r.level === 'block' ? 'bad' : 'warn', r.text]);
    if (g.running) t.push(['warn', 'Running']);
    return t.map(([c, s]) => `<span class="tagc ${c}">${esc(s)}</span>`).join('');
  }

  // ------------------------------------------------ per-game OptiScaler options (written to OptiScaler.ini)
  const optiOpen = new Set();
  const cfgMsg = {};           // key -> text shown under the options
  const isRdna4 = () => /RX\s*9\d{3}/i.test(opti?.gpuName || '');
  function cfgOptions(g) {
    const c = g.opti, v = opti.vendor;
    const ups = [['default', 'Game / OptiScaler default']];
    if (v === 'nvidia') ups.push(['dlss', 'DLSS']);
    if (v !== 'nvidia' && (isRdna4() || c.upscaler === 'fsr4')) ups.push(['fsr4', 'FSR 4']);
    ups.push(['fsr31', 'FSR 3.1'], ['xess', 'XeSS'], ['fsr22', 'FSR 2.2']);
    const fields = [
      ['upscaler', 'Upscaler', ups, 'Replaces whatever upscaler the game uses (DLSS, FSR or XeSS) with this one.'],
    ];
    if (c.upscaler === 'fsr4' || (c.upscaler === 'default' && isRdna4())) {
      fields.push(['fsr4Model', 'FSR 4 model', [['default', 'Match the quality mode'], ['0', 'Native AA'], ['1', 'Quality'], ['2', 'Balanced'], ['3', 'Performance'], ['5', 'Ultra Performance']], 'Which FSR 4 network runs. Higher quality is sharper and slightly slower.']);
    }
    if (v === 'nvidia' && (c.upscaler === 'dlss' || c.upscaler === 'default')) {
      fields.push(['dlssPreset', 'DLSS model', [['default', 'Game default'], ['K', 'Preset K (DLSS 4)'], ['M', 'Preset M (DLSS 4.5, Performance)'], ['L', 'Preset L (DLSS 4.5, Ultra Performance)']], 'Presets L and M need the game\'s DLSS DLL to be 310.5 or newer (the NVIDIA app\'s DLSS Override updates it).']);
    }
    fields.push(
      ['renderScale', 'Render resolution', [['0', 'Game\'s quality mode'], ['1', 'Native (AA only)'], ['1.3', 'Ultra Quality · 77%'], ['1.5', 'Quality · 67%'], ['1.7', 'Balanced · 59%'], ['2', 'Performance · 50%'], ['3', 'Ultra Performance · 33%']], 'Overrides the game\'s quality mode.'],
      ['sharpen', 'Sharpening', [['-1', 'Game\'s setting'], ['0', 'Off'], ['0.2', 'Light'], ['0.4', 'Medium'], ['0.7', 'Strong'], ['1', 'Max']], 'RCAS sharpening after upscaling.'],
      ['fg', 'Frame generation', [['default', 'OptiScaler default (off)'], ['off', 'Off'], ['dlssg', 'Game\'s DLSS Frame Gen'], ['fsrfg', 'Game\'s FSR 3 Frame Gen'], ['optifg', 'OptiFG (any game)']],
        'Best built on the game\'s own frame gen (turn it on in game too). OptiFG adds it to any game, but the HUD can smear. Some games show no picture with it on: SuperLay switches it back off if that happens.'],
    );
    if (c.fg !== 'default' && c.fg !== 'off') {
      fields.push(['fgEngine', 'Generated by', [['fsrfg', isRdna4() ? 'FSR Frame Gen (FSR 4)' : 'FSR Frame Gen'], ['xefg', 'XeSS Frame Gen']], '']);
      if (c.fgEngine === 'xefg') fields.push(['xefgMultiplier', 'Multiplier', [['2', '2×'], ['3', '3×'], ['4', '4×']], 'Generated frames per real frame.']);
    }
    if (v !== 'nvidia') fields.push(['spoof', 'Show DLSS in game menus', [['default', 'Yes (OptiScaler default)'], ['on', 'Yes'], ['off', 'No']], 'Reports an NVIDIA GPU so DLSS-only games offer DLSS; OptiScaler then runs your upscaler. Turn off if a game misbehaves.']);
    return fields;
  }
  function cfgPanel(g) {
    if (!optiOpen.has(g.key)) return '';
    const rows = cfgOptions(g).map(([k, label, opts, hint]) => `
      <label class="cfg-row"><span>${esc(label)}${hint ? `<small>${esc(hint)}</small>` : ''}</span>
        <select data-cfg="${g.key}" data-k="${k}">${opts.map(([val, t]) => `<option value="${val}" ${String(g.opti[k]) === val ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select>
      </label>`).join('');
    const FG_NAMES = { dlssg: 'Game\'s DLSS Frame Gen', fsrfg: 'Game\'s FSR 3 Frame Gen', optifg: 'OptiFG' };
    const hang = g.optiNote?.kind === 'fg-hang'
      ? `<div class="cfg-alert">Frame generation was turned off on ${esc(new Date(g.optiNote.at).toLocaleString())}: with “${esc(FG_NAMES[g.optiNote.was] || g.optiNote.was)}” the game showed no picture. If it's still stuck, close it and start it again.</div>` : '';
    const note = cfgMsg[g.key] || (g.running ? 'The game is running: changes apply the next time it starts.' : 'Saved to the game\'s OptiScaler.ini. Applies the next time the game starts.');
    return `<div class="og-cfg">${hang}${rows}<div class="cfg-foot"><span class="muted">${esc(note)}</span><button class="btn ghost" data-cfgreset="${g.key}">Reset to defaults</button></div></div>`;
  }
  const MENU_KEYS = [[0x2d, 'Insert'], [0x24, 'Home'], [0x2e, 'Delete'], [0x77, 'F8'], [0x79, 'F10'], [-1, 'No hotkey']];
  function renderMenuCard() {
    const m = opti.menu || {};
    const sel = (k, list) => `<select data-menu="${k}">${list.map(([v, t]) => `<option value="${v}" ${String(m[k]) === String(v) ? 'selected' : ''}>${t}</option>`).join('')}</select>`;
    const html = `
      <div class="om-head"><h3>OptiScaler's in-game menu</h3><span class="muted">Applies to every game with OptiScaler.</span></div>
      <div class="om-grid">
        <label><small>Look</small>${sel('style', [['superlay', 'Match SuperLay'], ['game', 'Match each game\'s theme'], ['optiscaler', 'OptiScaler\'s own']])}</label>
        <label><small>Open with</small>${sel('key', MENU_KEYS)}</label>
        <label><small>Size</small>${sel('scale', [[0.85, 'Small'], [1, 'Normal'], [1.2, 'Large'], [1.4, 'Larger']])}</label>
        <label><small>Startup message</small>${sel('splash', [[false, 'Hidden'], [true, 'Shown']])}</label>
      </div>
      <small class="muted">${m.style === 'optiscaler' ? 'Stock OptiScaler colours and font.' : 'Dark panel, your accent colour and Segoe UI instead of the stock blue and monospace font. OptiScaler draws the menu itself, so its layout and controls stay as they are.'}</small>`;
    if ($('#optiMenu').dataset.h !== html) { $('#optiMenu').innerHTML = html; $('#optiMenu').dataset.h = html; }
  }

  function optiActs(g) {
    if (g.busy) return '';
    const dis = g.running ? 'disabled title="Close the game first"' : '';
    const b = (act, label, cls = '') => `<button class="btn ${cls}" data-ok="${g.key}" data-act="${act}" ${dis}>${label}</button>`;
    const out = [];
    if (g.state === 'none') {
      if (g.risks?.some((r) => r.level === 'block')) out.push(b('install-anyway', 'Install anyway…', 'ghost danger'));
      else {
        out.push(`<select data-proxy="${g.key}" title="Filename OptiScaler loads as">${['auto', ...g.freeProxies].map((p) => `<option value="${p}">${p === 'auto' ? 'dxgi.dll (auto)' : p}</option>`).join('')}</select>`);
        out.push(b('install', 'Install'));
      }
    } else if (g.state === 'installed' || g.state === 'damaged') {
      if (g.state === 'damaged') out.push(b('update', 'Repair'));
      else if (opti.package.version && g.version !== opti.package.version) out.push(b('update', 'Update'));
      out.push(b('remove', 'Remove', 'ghost'));
    } else if (g.state === 'manual') {
      out.push(b('remove', 'Remove', 'ghost'));
    }
    if (g.state !== 'none') out.unshift(`<button class="btn ${optiOpen.has(g.key) ? '' : 'ghost'}" data-cfgopen="${g.key}">Configure</button>`);
    out.push(`<button class="btn ghost" data-ok="${g.key}" data-act="folder">Open folder</button>`);
    return out.join('');
  }

  function renderOpti() {
    if (!opti) return;
    const p = opti.package;
    const pkgHtml = `
      <small>Package</small>
      <div class="v">${p.version ? `v${esc(p.version)}` : 'Not downloaded'}</div>
      <small>${p.busy ? 'Downloading…' : p.latest ? (p.updateAvailable ? `v${esc(p.latest)} available` : p.version ? 'Latest release' : `Latest: v${esc(p.latest)}`) : 'Latest version unknown'}</small>
      ${p.busy ? '' : (!p.version || p.updateAvailable) ? `<button class="btn" data-ok="" data-act="download">${p.version ? 'Download update' : 'Download (55 MB)'}</button>` : ''}
      <small>${esc(VENDOR_NOTE[opti.vendor] || '')}</small>`;
    if ($('#optiPkg').dataset.h !== pkgHtml) { $('#optiPkg').innerHTML = pkgHtml; $('#optiPkg').dataset.h = pkgHtml; }
    $('#optiRtss').hidden = !opti.rtssInstalled;
    renderMenuCard();
    const L = opti.library || {};
    $('#libInfo').textContent = L.scanning ? 'Scanning your game libraries…'
      : `${opti.games.length} game${opti.games.length === 1 ? '' : 's'}${L.stores?.length ? ` · found in ${L.stores.map((s) => STORE_NAMES[s] || s).join(', ')}` : ''}`;
    $('#libRescan').disabled = !!L.scanning;

    const html = opti.games.length ? opti.games.map((g, i) => {
      const m = optiMsg[g.key];
      const note = g.state === 'damaged' ? `${g.missing} file${g.missing === 1 ? '' : 's'} missing. A game update or Steam's file check probably removed them.`
        : g.state === 'manual' ? 'SuperLay has no install record for this one. Remove moves OptiScaler\'s own files to a backup folder.'
          : g.risks?.some((r) => r.level === 'block') && g.state === 'none' ? 'Blocked: online or anti-cheat protected. Only continue if you play it offline.' : '';
      return `
      <div class="og" style="animation-delay:${i * 40}ms">
        ${g.thumb ? `<img src="${g.thumb}" alt="">` : '<div class="noimg"></div>'}
        <div>
          <h4>${esc(g.name)} ${g.store ? `<span class="store">${esc(STORE_NAMES[g.store] || g.store)}</span>` : ''} ${optiTags(g)}</h4>
          <div class="meta" title="${esc(g.dir || '')}">${esc(g.dir ? `…\\${tail(g.dir)}` : '')}${g.takenProxies?.length ? ` · already using: ${esc(g.takenProxies.map((x) => x.name).join(', '))}` : ''}</div>
          ${note ? `<div class="meta">${esc(note)}</div>` : ''}
          ${m ? `<div class="${m.ok ? 'ok-msg' : 'err'}">${esc(m.text)}</div>` : ''}
        </div>
        <div class="acts">${optiActs(g)}</div>
        ${cfgPanel(g)}
      </div>`;
    }).join('') : '<p class="muted">No games found. SuperLay reads Steam, Epic, GOG, Ubisoft and Xbox installs; games from other launchers appear here after you run them once.</p>';
    if ($('#optiGames').dataset.h !== html) { $('#optiGames').innerHTML = html; $('#optiGames').dataset.h = html; }
  }

  function removeMessage(res) {
    if (res.managed !== false) {
      return `Removed${res.kept?.length ? `; kept ${res.kept.join(', ')} because the game has changed ${res.kept.length > 1 ? 'them' : 'it'} since` : ''}.`;
    }
    return `Removed ${res.moved.length} OptiScaler item${res.moved.length === 1 ? '' : 's'} (moved to a backup folder).`
      + (res.kept?.length ? ` Kept ${res.kept.join(', ')}; Steam's "Verify integrity" restores the game's own copies if needed.` : '');
  }

  async function loadOpti(checkUpdates = false) {
    try { opti = await api.optiStatus({ checkUpdates }); renderOpti(); } catch { /* main busy */ }
  }

  $('.page[data-page="optiscaler"]').addEventListener('change', async (e) => {
    const s = e.target;
    if (s.dataset.cfg) {
      const key = s.dataset.cfg, k = s.dataset.k;
      const g = opti.games.find((x) => x.key === key);
      const val = ['renderScale', 'sharpen', 'xefgMultiplier'].includes(k) ? Number(s.value) : s.value;
      if (g) g.opti[k] = val;
      renderOpti();                // dependent rows (FSR 4 model, multiplier) appear right away
      const res = await api.optiConfigure(key, { [k]: val });
      if (!res.ok) cfgMsg[key] = res.message;
      else if (!res.applied) cfgMsg[key] = 'Saved. There\'s no OptiScaler.ini in the game folder yet; it\'s written on install.';
      else delete cfgMsg[key];
      renderOpti();
      return;
    }
    if (s.dataset.menu) {
      const k = s.dataset.menu;
      const val = k === 'style' ? s.value : k === 'splash' ? s.value === 'true' : Number(s.value);
      opti.menu = { ...opti.menu, [k]: val };
      renderOpti();
      await api.optiMenu({ [k]: val });
    }
  });

  $('.page[data-page="optiscaler"]').addEventListener('click', async (e) => {
    const u = e.target.closest('[data-url]');
    if (u) { api.openUrl(u.dataset.url); return; }
    const co = e.target.closest('[data-cfgopen]');
    if (co) { const k = co.dataset.cfgopen; if (optiOpen.has(k)) optiOpen.delete(k); else optiOpen.add(k); renderOpti(); return; }
    const cr = e.target.closest('[data-cfgreset]');
    if (cr) {
      const k = cr.dataset.cfgreset;
      const res = await api.optiConfigure(k, null);
      if (!res.ok) cfgMsg[k] = res.message; else delete cfgMsg[k];
      loadOpti(false);
      return;
    }
    const b = e.target.closest('button[data-act]');
    if (!b || b.dataset.ok === undefined) return;
    const key = b.dataset.ok, act = b.dataset.act;
    const g = opti?.games.find((x) => x.key === key);
    let action = act, opts = {};
    if (act === 'install') opts.proxy = $(`select[data-proxy="${key}"]`)?.value || 'auto';
    if (act === 'install-anyway') {
      const why = g.risks.filter((r) => r.level === 'block').map((r) => `• ${r.text}`).join('\n');
      const ok = confirm(`${g.name}:\n${why}\n\nUsing OptiScaler in an online game can get your account banned. Only continue if you play this game offline.\n\nInstall OptiScaler anyway?`);
      if (!ok) return;
      action = 'install'; opts = { allowRisk: true, proxy: 'auto' };
    }
    if (act === 'remove') {
      const msg = g.state === 'manual'
        ? `Remove OptiScaler from ${g.name}?\n\nSuperLay has no record of this install, so it removes only OptiScaler's own files (the ${g.proxy || 'OptiScaler'} DLL, its settings and log, Fakenvapi, the D3D12_Optiscaler folder) and moves them to a backup folder.\n\nUpscaler libraries such as libxess.dll and amd_fidelityfx_*.dll stay, in case the game shipped them. Steam's "Verify integrity of game files" restores any originals.`
        : `Remove OptiScaler from ${g.name}? Game files it replaced will be restored.`;
      if (!confirm(msg)) return;
    }
    b.disabled = true;
    if (g) { g.busy = action; delete optiMsg[key]; renderOpti(); }
    const res = await api.optiAct(key || null, action, opts);
    if (key && act !== 'folder') {
      optiMsg[key] = res.ok
        ? { ok: true, text: action === 'remove' ? removeMessage(res) : `Installed v${res.version} as ${res.proxy}${res.replaced?.length ? `; backed up ${res.replaced.length} game file${res.replaced.length > 1 ? 's' : ''}` : ''}. Use Configure to pick the upscaler and frame generation.` }
        : { ok: false, text: res.message };
    } else if (!res.ok) alert(res.message);
    loadOpti(false);
  });
  api.on('opti:changed', () => loadOpti(false));
  setInterval(() => { if (OSI.optiscaler && !document.hidden && $('.page[data-page="optiscaler"]').classList.contains('active')) loadOpti(false); }, 4000);

  // ---------------------------------------------------------------- music
  function renderMedia(m) {
    if (!m) return;
    $('#npIcon').textContent = m.active ? (m.playing ? '▶' : '⏸') : '♪';
    $('#npTitle').textContent = m.active && m.title ? m.title : 'Nothing playing';
    $('#npSub').textContent = m.active ? [m.artist, m.app].filter(Boolean).join(' · ') : 'Start music in any player and it shows up here';
  }
  $$('[data-media]').forEach((b) => b.addEventListener('click', async () => renderMedia(await api.mediaAct(b.dataset.media))));
  setInterval(async () => {
    if (!document.hidden && $('.page[data-page="hotkeys"]').classList.contains('active')) renderMedia(await api.mediaState());
  }, 2000);

  // ---------------------------------------------------------------- general
  const bl = $('#blocklist');
  bl.addEventListener('input', debounce(() => set('blocklist', bl.value.split(/\r?\n/).map((s) => s.trim().toLowerCase()).filter(Boolean)), 400));
  $('#openData').addEventListener('click', () => api.openData());
  $('#resetAll').addEventListener('click', async () => { if (confirm('Reset every SuperLay setting to its default?')) { S = await api.resetSettings(); refreshAll(); } });

  // ---------------------------------------------------------------- diagnostics + live status
  $('#pmBrowse')?.addEventListener('click', () => api.browsePresentMon());
  $('#pmRestart').addEventListener('click', () => api.restartPresentMon());
  $('#relaunch')?.addEventListener('click', () => api.relaunchAdmin());
  $('#pmBtns').addEventListener('click', (e) => {
    const a = e.target.closest('button')?.dataset.a;
    if (a === 'install') runComponent('presentmon', 'install');
    if (a === 'admin') api.relaunchAdmin();
    if (a === 'restart') api.restartPresentMon();
    if (a === 'goto') $('#nav [data-page="components"]').click();
  });

  // any [data-goto] button jumps to that page
  document.addEventListener('click', (e) => {
    const g = e.target.closest('[data-goto]');
    if (g) $(`#nav [data-page="${g.dataset.goto}"]`).click();
  });

  // ---------------------------------------------------------------- components
  const COMP_GLYPH = { mangohud: 'MH', presentmon: 'PM', rtss: 'RT', optiscaler: 'OS' };
  const ACTION_LABEL = { install: 'Install', update: 'Update', start: 'Start RTSS', page: 'Open download page' };
  let comps = [];
  let compChecking = false;

  function compTags(c) {
    const t = [];
    if (c.busy) t.push(['busy', c.busy === 'updating' ? 'Updating' : c.busy === 'installing' ? 'Installing' : 'Working']);
    else if (!c.installed) t.push([c.required ? 'bad' : '', c.required ? 'Required · not installed' : 'Not installed']);
    else {
      t.push(['ok', `${c.id === 'optiscaler' ? 'Downloaded' : 'Installed'}${c.version ? ` · v${c.version}` : ''}`]);
      if (c.id === 'optiscaler') t.push([c.inUse ? 'ok' : '', c.inUse ? `In ${c.inUse} game${c.inUse > 1 ? 's' : ''}` : 'Not in any game yet']);
      if (c.id === 'presentmon') t.push(c.running ? ['ok', 'Capturing'] : c.state === 'denied' ? ['bad', 'Needs permission'] : ['warn', c.state]);
      if (c.id === 'rtss') t.push(c.running ? ['ok', 'Running'] : ['warn', 'Not running']);
      if (c.updateAvailable) t.push(['warn', `Update · v${c.latest}`]);
      else if (c.latest) t.push(['', 'Up to date']);
    }
    return t.map(([cls, txt]) => `<span class="tagc ${cls}">${esc(txt)}</span>`).join('');
  }

  function compActions(c) {
    const a = [];
    if (!c.installed) a.push(c.canInstall ? ['install', ''] : ['page', '']);
    if (c.installed && c.updateAvailable && c.canInstall) a.push(['update', '']);
    if (c.id === 'rtss' && c.installed && !c.running) a.push(['start', c.updateAvailable ? 'ghost' : '']);
    if (c.id === 'rtss' && !c.installed && c.canInstall) a.push(['page', 'ghost']);
    const btns = a.map(([act, cls]) => `<button class="btn ${cls}" data-comp="${c.id}" data-act="${act}" ${c.busy ? 'disabled' : ''}>${ACTION_LABEL[act]}</button>`).join('');
    return btns + (c.manage ? '<button class="btn ghost" data-goto="optiscaler">Manage per game</button>' : '');
  }

  function renderComps() {
    const html = comps.map((c, i) => `
      <div class="comp ${c.installed ? '' : 'missing'}" style="animation-delay:${i * 50}ms">
        <div class="glyph">${COMP_GLYPH[c.id] || '•'}</div>
        <div>
          <h3>${esc(c.name)} ${compTags(c)}</h3>
          <div class="by">${esc(c.by)}${c.required ? ' · required' : ' · optional'}</div>
          <p class="role">${esc(c.role)}</p>
          <p class="src" ${c.path ? `title="${esc(c.path)}"` : ''}>${esc(c.source)}</p>
          ${c.error ? `<p class="err">${esc(c.error)}</p>` : ''}
          ${c.id === 'presentmon' && c.state === 'denied' ? '<p class="err">Capture needs administrator rights or the Performance Log Users group. Diagnostics → Relaunch as administrator.</p>' : ''}
        </div>
        <div class="acts">${compActions(c)}</div>
      </div>`).join('');
    // keep running animations: only touch the DOM when something changed
    if ($('#comps').dataset.h !== html) { $('#comps').innerHTML = html; $('#comps').dataset.h = html; }
    const missingRequired = comps.some((c) => c.required && !c.installed);
    const attention = missingRequired || comps.some((c) => c.updateAvailable);
    $('#compBadge').hidden = !attention;
    $('#compBadge').classList.toggle('bad', missingRequired);
  }

  async function loadComps(checkUpdates = false) {
    if (OSI.os === 'mac') return;      // no Components page there
    if (OSI.os !== 'win') checkUpdates = false;     // nothing SuperLay updates itself
    if (checkUpdates) { compChecking = true; $('#compCheck').disabled = true; $('#compCheck').textContent = 'Checking…'; }
    try { comps = await api.componentsStatus({ checkUpdates }); renderComps(); } finally {
      if (checkUpdates) { compChecking = false; $('#compCheck').disabled = false; $('#compCheck').textContent = 'Check for updates'; }
    }
  }

  async function runComponent(id, act) {
    const c = comps.find((x) => x.id === id);
    if (c) { c.busy = act === 'update' ? 'updating' : act === 'install' ? 'installing' : 'working'; c.error = null; renderComps(); }
    const res = await api.componentAct(id, act);
    await loadComps(false);
    if (!res.ok && c) { const cur = comps.find((x) => x.id === id); if (cur) { cur.error = res.message; renderComps(); } }
    refreshDiag();
  }

  $('#comps').addEventListener('click', (e) => {
    const b = e.target.closest('button[data-comp]');
    if (b) runComponent(b.dataset.comp, b.dataset.act);
  });
  $('#compCheck')?.addEventListener('click', () => loadComps(true));
  api.on('components:changed', () => loadComps(false));
  setInterval(() => { if (!document.hidden && !compChecking && $('.page[data-page="components"]')?.classList.contains('active')) loadComps(false); }, 3000);

  const fmt = {
    n: (v, d = 0) => (Number.isFinite(v) ? v.toFixed(d) : '–'),
    gb: (b) => (b ? `${(b / 1073741824).toFixed(1)} GB` : '–'),
  };
  const SRC = { 'frame-type': 'measured (frame type)', pcl: 'Reflex/PCL timing', cadence: 'estimated (GPU cadence)', manual: 'manual multiplier', lossless: 'Lossless Scaling', none: '—' };
  const CAPTURE_TEXT = {
    linux: { running: ['ok', 'Ready. Start games with the launch option below and their frames show up here.'], missing: ['bad', 'MangoHud isn\'t installed. SuperLay reads every frame time from it.'] },
    mac: { running: ['ok', 'Ready. Start games with the launch option below and their frames show up here.'], denied: ['bad', 'macOS lets only administrator accounts read the frame log.'] },
  }[OSI.os];
  const PM_TEXT = {
    running: ['ok', 'Capturing displayed frames with PresentMon.'],
    starting: ['warn', 'Starting PresentMon…'],
    missing: ['bad', 'PresentMon isn\'t installed. SuperLay uses Intel\'s open-source PresentMon to see every displayed frame, including generated ones. It\'s a one-click install.'],
    denied: ['bad', 'PresentMon needs administrator rights, or membership in Performance Log Users (sign out and back in after joining).'],
    error: ['bad', ''],
    stopped: ['warn', 'Capture stopped.'],
    ...CAPTURE_TEXT,
  };

  let lastTargetKey = null;
  async function refreshDiag() {
    try { diag = await api.diagnostics(); } catch { return; }
    const pmS = diag.presentmon || {};
    const [cls, txt] = PM_TEXT[pmS.state] || ['warn', ''];
    $('#pmPip').className = `pip ${cls}`;
    $('#pmText').textContent = (pmS.state === 'error' ? pmS.message : txt) + (pmS.state === 'running' && !pmS.frameTypeTracking ? ' Older build: per-frame type tracking unavailable, update for exact AFMF/XeSS FG detection.' : '');
    const btns = pmS.state === 'missing' && OSI.os === 'linux' ? [['goto', 'How to install MangoHud', '']]
      : pmS.state === 'missing' ? [['install', 'Install PresentMon', '']]
      : pmS.state === 'denied' && OSI.os === 'win' ? [['admin', 'Relaunch as admin', '']]
        : pmS.state === 'error' ? [['restart', 'Retry', 'ghost']] : [];
    const html = btns.map(([a, l, c]) => `<button class="btn ${c}" data-a="${a}">${l}</button>`).join('');
    if ($('#pmBtns').dataset.h !== html) { $('#pmBtns').innerHTML = html; $('#pmBtns').dataset.h = html; }

    const g = diag.gpu;
    $('#senPip').className = `pip ${diag.helper?.state === 'running' ? 'ok' : diag.helper?.state === 'error' ? 'bad' : 'warn'}`;
    $('#senText').textContent = g ? `${g.name || 'GPU'} · ${fmt.n(g.load)}% · ${g.temp ? `${fmt.n(g.temp)} °C` : 'temp n/a'} · CPU ${fmt.n(diag.cpu)}%` : (diag.helper?.message || 'Starting…');

    const t = diag.target;
    $('#nowPlaying').innerHTML = t ? `<span class="dot"></span>${esc(t.name || t.app)}${t.stats ? ` · ${Math.round(t.stats.displayedFps)} fps` : ''}` : '';
    if ((t?.key || null) !== lastTargetKey) {
      lastTargetKey = t?.key || null;
      await loadGames();
      refreshPalette();
    }
    renderGameNow(t);

    $('#dPm').textContent = `${pmS.state || '–'}${pmS.message ? ` — ${pmS.message}` : ''}`;
    $('#dPmPath').textContent = pmS.exe || S.presentmon.path || 'not found';
    if (OSI.os === 'win') {
      $('#dAdmin').textContent = diag.admin ? 'Yes' : 'No';
      $('#dPlu').textContent = diag.perfLogUser ? 'Yes' : 'No';
    }
    const st = t?.stats;
    const live = [
      ['Target', t ? `${t.app || ''} (${t.pid})` : '—'],
      ['Displayed FPS', st ? fmt.n(st.displayedFps, 1) : '–'],
      ['Rendered FPS', st ? fmt.n(st.renderedFps, 1) : '–'],
      ['Present FPS', st ? fmt.n(st.presentFps, 1) : '–'],
      ['FG source', st ? SRC[st.fg.source] : '–'],
      ['1% / 0.1% low', st ? `${fmt.n(st.low1Fps)} / ${fmt.n(st.low01Fps)}` : '–'],
      ['Present mode', st?.presentMode || '–'],
      ['Runtime', st?.runtime || '–'],
      ['Frame-type column', st ? (st.frameTypeColumn ? 'present' : 'absent') : '–'],
      ['Display tracking', st ? (st.displayTracked ? 'yes' : 'no') : '–'],
      ['Detection method', t?.detection?.method || '–'],
      ['VRAM', g ? `${fmt.gb(g.vramUsed)} / ${fmt.gb(g.vramTotal)}` : '–'],
    ];
    $('#dLive').innerHTML = live.map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('');
    $('#dProcs').innerHTML = (diag.processes || []).map((p) => `<div class="${t && p.pid === t.pid ? 'target' : ''}"><span>${esc(p.app)} (${p.pid})</span><span>${p.rate.toFixed(0)} presents/s</span></div>`).join('') || '<div>No processes presenting.</div>';
    if (diag.hotkeyFailures?.length) $('#hkWarn').textContent = `Couldn't register: ${diag.hotkeyFailures.join(', ')}.`;
  }

  const NO_GAME = OSI.os === 'win' ? 'No game detected. Start a game in borderless or windowed mode and it shows up here.' : 'No game detected. Start a game with the launch option above and it shows up here.';
  function renderGameNow(t) {
    const box = $('#gameNow');
    if (!t) { box.innerHTML = `<p class="muted">${NO_GAME}</p>`; return; }
    const g = currentGame();
    const d = t.detection || {};
    const st = t.stats;
    const up = d.upscaler;
    const fgd = d.fg;
    const facts = [
      ['Displayed', st ? `${fmt.n(st.displayedFps)} fps` : '–'],
      ['Rendered', st ? `${fmt.n(st.renderedFps)} fps` : '–'],
      ['Frame gen', st?.fg?.active ? `${st.fg.name || 'Active'} ${st.fg.multiplier}× · ${SRC[st.fg.source]}` : fgd ? `${fgd.label} available, not active` : 'None detected'],
      ['Upscaler', up ? `${up.label}${up.version ? ` (${up.version})` : ''} · ${up.confidence}` : 'None detected'],
      ['Model', up?.model || '–'],
      ['Present mode', st?.presentMode || '–'],
    ];
    const html = `
      ${g?.thumb ? `<img class="cover" src="${g.thumb}" alt="">` : ''}
      <div class="meta">
        <h3>${esc(t.name || t.app)}</h3>
        <div class="muted" style="font-size:12px">${esc(t.exe || '')}</div>
        ${g?.theme?.palette ? `<div class="pal">${g.theme.palette.map((c) => `<i style="background:${c}"></i>`).join('')}</div>` : ''}
        <div class="facts">${facts.map(([k, v]) => `<div><span>${k}</span><b>${esc(v)}</b></div>`).join('')}</div>
        ${(d.notes || []).map((n) => `<p class="note" style="margin:10px 0 0">${esc(n)}</p>`).join('')}
        ${up?.alternatives?.length ? `<p class="note" style="margin:6px 0 0">Also shipped: ${esc(up.alternatives.join(', '))}</p>` : ''}
      </div>`;
    if (box.dataset.h !== html) { box.innerHTML = html; box.dataset.h = html; }
  }

  // ---------------------------------------------------------------- wiring
  function refreshAll() {
    syncBindings(); syncMetrics(); syncPresets(); syncHotkeys(); syncRanges(); syncFns();
    document.documentElement.classList.toggle('reduce-motion', !!S.theme.reduceMotion);
    if (document.activeElement !== bl) bl.value = (S.blocklist || []).join('\n');
    refreshPalette();
  }
  api.on('settings:changed', (s) => { S = s; refreshAll(); });
  refreshAll();
  await loadGames();
  refreshDiag();
  loadComps(false);
  setInterval(() => { if (!document.hidden) refreshDiag(); }, 1000);
  window.addEventListener('resize', () => $$('.seg').forEach(placeThumb));
})();
