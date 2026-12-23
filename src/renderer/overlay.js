'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const screenEl = $('screen');
  const panelsEl = $('panels');
  const pool = $('pool');
  const api = window.superlay;           // absent when embedded as the settings preview
  const embedded = !api;
  if (embedded) document.body.classList.add('embedded');
  const P = window.Panels;

  let cfg = null;
  let reduceMotion = false;

  const LABEL = Object.fromEntries(P.FNS.map((f) => [f.id, f.label]));
  const cells = new Map([...pool.querySelectorAll('.cell')].map((el) => [el.dataset.fn, el]));
  const cellEl = (fn) => cells.get(fn);
  for (const el of cells.values()) {
    const h = document.createElement('span');
    h.className = 'rsz'; h.title = 'Drag to resize this part (double-click: normal size)';
    el.appendChild(h);
  }
  // Edited together with the panels: each part's size, where new parts go, and what the Pill preset hid.
  let sizes = {}, style = 'connected', lastFns = null;

  // ------------------------------------------------------------ smooth numbers
  // Numbers show the latest value as is, like RTSS: no easing (counting up and down through in-between values
  // read as wrong numbers). Text changes on a steady 500 ms tick, so a 250 ms data rate doesn't make it flicker.
  const NUM_MS = 500;
  const tweens = new Map();
  let numAt = 0;
  function tween(id, target, { digits = 0, fmt } = {}) {
    let tw = tweens.get(id);
    if (!tw) { tw = { el: $(id), target, digits, fmt, shown: null }; tweens.set(id, tw); }
    tw.target = target; tw.digits = digits; tw.fmt = fmt;
  }
  function stepTweens() {
    const now = performance.now();
    const due = now - numAt >= NUM_MS;
    if (due) numAt = now;
    for (const tw of tweens.values()) {
      // first value, and appearing/disappearing, show at once; changes wait for the tick
      if (!due && tw.shown !== null && (tw.shown === '–') === !Number.isFinite(tw.target)) continue;
      const s = !Number.isFinite(tw.target) ? '–' : tw.fmt ? tw.fmt(tw.target) : tw.target.toFixed(tw.digits);
      if (s !== tw.shown) { tw.el.textContent = s; tw.shown = s; }
    }
  }

  // ------------------------------------------------------------ frame-time graph
  // Samples are grouped into one-pixel time buckets fixed to the clock (not to the canvas), so the line scrolls
  // smoothly instead of shimmering as hundreds of frames per second are squeezed into each pixel. The vertical
  // scale steps between familiar frame times and only shrinks after a while, so it doesn't pump.
  const canvas = $('graph');
  const ctx = canvas.getContext('2d');
  const samples = [];                    // [t(ms, PresentMon clock), frametime]
  let clockOffset = null;                // PresentMon time - performance.now()
  let targetOffset = null;
  let yMax = 0, yTarget = 0, yLowSince = 0;
  let capLimit = 0;
  let colors = {};
  let colorAge = 1e9;
  const STEPS = [4, 6, 8.3, 11.1, 16.7, 20, 25, 33.3, 41.7, 50, 66.7, 100, 150, 200, 300];

  function readColors() {
    const cs = getComputedStyle(document.documentElement);
    const g = (n) => cs.getPropertyValue(n).trim();
    colors = { accent: g('--accent'), accent2: g('--accent2'), warn: g('--warn'), bad: g('--bad'), muted: g('--muted') };
  }

  function pushFrames(frames, now) {
    if (!frames || !frames.length) return;
    for (const f of frames) samples.push(f);
    const latest = now ?? frames[frames.length - 1][0];
    targetOffset = latest - performance.now();
    if (clockOffset === null || Math.abs(targetOffset - clockOffset) > 1500) clockOffset = targetOffset;
    const keep = latest - ((cfg?.stats?.graphSeconds || 5) * 1000 + 2000);
    let i = 0;
    while (i < samples.length && samples[i][0] < keep) i++;
    if (i) samples.splice(0, i);
  }

  function drawGraph(dt) {
    if (!fnOn('graph') || !document.body.classList.contains('shown')) return;
    const dpr = (window.devicePixelRatio || 1) * scale() * P.sizeOf(sizes, 'graph');   // sharp at any size
    const w = canvas.clientWidth, h = canvas.clientHeight;
    if (!w || !h) return;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    if (colorAge > 120) { readColors(); colorAge = 0; }
    colorAge += dt;
    if (clockOffset === null || samples.length < 2) return;

    // The clock drifts toward the newest data, so scrolling stays continuous between deliveries.
    clockOffset += (targetOffset - clockOffset) * (1 - Math.exp(-dt / 800));
    const span = (cfg?.stats?.graphSeconds || 5) * 1000;
    const tNow = performance.now() + clockOffset - FRAME_PUSH_MS * 1.8;
    const t0 = tNow - span;
    const bms = span / w;                                   // one bucket per CSS pixel
    const b0 = Math.floor(t0 / bms), b1 = Math.floor(tNow / bms);

    // bucket: avg and max per pixel column
    const n = b1 - b0 + 2;
    const sum = new Float64Array(n), cnt = new Uint16Array(n), mx = new Float32Array(n);
    let tot = 0, totN = 0;
    for (const [t, v] of samples) {
      if (t < t0 - bms || t > tNow) continue;
      const i = Math.floor(t / bms) - b0;
      if (i < 0 || i >= n) continue;
      sum[i] += v; cnt[i]++; if (v > mx[i]) mx[i] = v;
      tot += v; totN++;
    }
    if (!totN) return;
    const avg = tot / totN;

    // vertical scale: next familiar step above the busiest frames; grows at once, shrinks after 2.5 s
    const sorted = [];
    for (let i = 0; i < n; i++) if (cnt[i]) sorted.push(mx[i]);
    sorted.sort((a, b) => a - b);
    const p90 = sorted[Math.floor(sorted.length * 0.9)] || avg;   // spikes above the scale clip at the top
    const capMs = capLimit > 0 && cfg?.limiter?.showTargetLine !== false ? 1000 / capLimit : 0;
    const need = Math.max(p90 * 1.2, avg * 2, capMs * 1.4, 4);
    const step = STEPS.find((s) => s >= need) || STEPS[STEPS.length - 1];
    const now = performance.now();
    if (!yTarget) { yTarget = yMax = step; }
    if (step > yTarget) { yTarget = step; yLowSince = 0; } else if (step < yTarget) {
      if (!yLowSince) yLowSince = now; else if (now - yLowSince > 2500) { yTarget = step; yLowSince = 0; }
    } else yLowSince = 0;
    yMax += (yTarget - yMax) * (1 - Math.exp(-dt / 260));
    const sc = $('gScale');
    const lbl = `${+yTarget.toFixed(1)} ms`;
    if (sc.textContent !== lbl) sc.textContent = lbl;

    const X = (b) => (b * bms - t0) / span * w;
    const Y = (v) => h - 1.5 - (Math.min(v, yMax) / yMax) * (h - 4);

    // guides: average (dotted) and the frame-rate cap target (dashed)
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,.16)';
    ctx.setLineDash([2, 3]);
    ctx.beginPath(); ctx.moveTo(0, Math.round(Y(avg)) + 0.5); ctx.lineTo(w, Math.round(Y(avg)) + 0.5); ctx.stroke();
    if (capMs) {
      ctx.strokeStyle = colors.accent2; ctx.globalAlpha = 0.6; ctx.setLineDash([5, 3]);
      ctx.beginPath(); ctx.moveTo(0, Math.round(Y(capMs)) + 0.5); ctx.lineTo(w, Math.round(Y(capMs)) + 0.5); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.setLineDash([]);

    // points: bucket averages, smoothed with midpoint curves
    const pts = [];
    for (let i = 0; i < n; i++) if (cnt[i]) pts.push([X(b0 + i + 0.5), Y(sum[i] / cnt[i]), mx[i], sum[i] / cnt[i]]);
    if (pts.length < 2) return;
    const path = new Path2D();
    path.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mxp = (pts[i][0] + pts[i + 1][0]) / 2, myp = (pts[i][1] + pts[i + 1][1]) / 2;
      path.quadraticCurveTo(pts[i][0], pts[i][1], mxp, myp);
    }
    path.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);

    const area = new Path2D(path);
    area.lineTo(pts[pts.length - 1][0], h); area.lineTo(pts[0][0], h); area.closePath();
    const grad = ctx.createLinearGradient(0, 0, 0, h);
    grad.addColorStop(0, colors.accent); grad.addColorStop(1, 'transparent');
    ctx.globalAlpha = 0.3; ctx.fillStyle = grad; ctx.fill(area);

    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.6; ctx.lineJoin = 'round'; ctx.lineCap = 'round';
    const lg = ctx.createLinearGradient(0, 0, w, 0);
    lg.addColorStop(0, colors.accent2); lg.addColorStop(1, colors.accent);
    ctx.strokeStyle = lg;
    ctx.shadowColor = colors.accent; ctx.shadowBlur = 6;
    ctx.stroke(path);
    ctx.shadowBlur = 0;

    // stutters: a single frame far over the average shows as a spike from the line to its height
    for (const [x, y, peak, a] of pts) {
      if (peak < avg * 2 || peak < 8 || peak < a * 1.6) continue;
      const bad = peak > avg * 3.5;
      ctx.strokeStyle = bad ? colors.bad : colors.warn; ctx.fillStyle = ctx.strokeStyle; ctx.lineWidth = 1.2;
      ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(x, Y(peak)); ctx.stroke();
      ctx.beginPath(); ctx.arc(x, Y(peak), 1.8, 0, Math.PI * 2); ctx.fill();
    }

    // soft edges so samples slide in/out instead of popping
    ctx.globalCompositeOperation = 'destination-out';
    const fade = ctx.createLinearGradient(0, 0, 22, 0);
    fade.addColorStop(0, 'rgba(0,0,0,1)'); fade.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = fade; ctx.fillRect(0, 0, 22, h);
    ctx.globalCompositeOperation = 'source-over';
    tween('ftAvg', avg, { digits: 1, tau: 400 });
  }
  const FRAME_PUSH_MS = 100;

  // ------------------------------------------------------------ panels: model
  let panels = [];         // see panels.js
  let editing = false, editSnapshot = null, selected = null;
  const fnOn = (fn) => panels.some((p) => p.fns.includes(fn));

  // ------------------------------------------------------------ panels: DOM
  const panelEls = new Map();            // id -> element
  function panelEl(id) {
    let el = panelEls.get(id);
    if (!el) {
      el = document.createElement('section');
      el.className = 'panel fresh';
      el.dataset.panel = id;
      el.innerHTML = '<div class="glass"><i class="cover"></i></div><span class="tab"></span>';
      panelsEl.appendChild(el);
      panelEls.set(id, el);
      ro.observe(el);
      requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('fresh')));
    }
    return el;
  }
  const panelOf = (fn) => panels.find((p) => p.fns.includes(fn));

  function renderPanels() {
    const live = new Set(panels.map((p) => p.id));
    // cells first go home, then into their panels in order
    for (const [fn, el] of cells) if (!fnOn(fn) && el.parentElement !== pool) pool.appendChild(el);
    panels.forEach((p, n) => {
      const el = panelEl(p.id);
      el.classList.toggle('column', p.dir === 'column');
      el.classList.toggle('solo', p.fns.length === 1);
      el.style.setProperty('--n', n);
      el.style.transform = `scale(${scale()})`;
      for (const fn of p.fns) { el.appendChild(cellEl(fn)); applySize(fn); }
      el.querySelector('.tab').textContent = p.fns.length === 1 ? LABEL[p.fns[0]] : `${LABEL[p.fns[0]]} +${p.fns.length - 1}`;
    });
    for (const [id, el] of panelEls) if (!live.has(id)) { ro.unobserve(el); el.remove(); panelEls.delete(id); }
    refreshEmpty();
    syncEditBar();
    queueLayout();
  }

  function applySize(fn) {
    const z = P.sizeOf(sizes, fn), el = cellEl(fn);
    el.style.zoom = z === 1 ? '' : z;
    el.style.setProperty('--z', z);
  }

  // A cell with nothing to show (no music playing, no cap…) hides outside arrange mode; so does a panel of them.
  const emptyFns = new Set();
  function setEmpty(fn, empty) {
    if (emptyFns.has(fn) === empty) return;
    if (empty) emptyFns.add(fn); else emptyFns.delete(fn);
    refreshEmpty();
  }
  function refreshEmpty() {
    for (const [fn, el] of cells) el.classList.toggle('empty', emptyFns.has(fn));
    for (const p of panels) {
      const el = panelEls.get(p.id);
      if (!el) continue;
      el.classList.toggle('empty', p.fns.every((f) => emptyFns.has(f)));
      // hairline before every visible cell except the first
      let first = true;
      for (const fn of p.fns) {
        const vis = editing || !emptyFns.has(fn);
        cellEl(fn).classList.toggle('sep', vis && !first);
        if (vis) first = false;
      }
    }
    queueLayout();
  }

  // ------------------------------------------------------------ panels: layout
  const MARGIN = 12;
  const screenW = () => (embedded ? (cfg?.screen?.w || 1920) : window.innerWidth);
  const screenH = () => (embedded ? (cfg?.screen?.h || 1080) : window.innerHeight);
  const scale = () => +(cfg?.overlay?.scale || 1);
  const rects = new Map();               // panel id -> { left, top, w, h } (screen px, scaled size)
  function fromPos(p, w, h, W, H) {
    const left = p.ax === 'r' ? W - p.x - w : p.ax === 'c' ? W / 2 + p.x - w / 2 : p.x;
    const top = p.ay === 'b' ? H - p.y - h : p.y;
    return { left, top };
  }
  function toPos(left, top, w, h, W, H) {
    const cx = left + w / 2, cy = top + h / 2;
    const ax = cx < W / 3 ? 'l' : cx > (W * 2) / 3 ? 'r' : 'c';
    const ay = cy < H / 2 ? 't' : 'b';
    return {
      ax, ay,
      x: Math.round(ax === 'l' ? left : ax === 'r' ? W - left - w : cx - W / 2),
      y: Math.round(ay === 't' ? top : H - top - h),
    };
  }
  const visiblePanel = (p) => editing || !panelEls.get(p.id)?.classList.contains('empty');

  function layout() {
    if (!cfg) return;
    const W = screenW(), H = screenH(), s = scale();
    const O = cfg.overlay;
    const [vy, hx] = (O.position || 'top-left').split('-');
    const col = O.flow === 'column';
    const gap = 8 * s;
    const mx = O.offsetX ?? MARGIN, my = O.offsetY ?? MARGIN;
    const flow = [];
    for (const p of panels) {
      const el = panelEls.get(p.id);
      if (!el || !visiblePanel(p)) continue;
      const w = el.offsetWidth * s, h = el.offsetHeight * s;
      if (p.pos) place(p, el, { ...fromPos(p.pos, w, h, W, H), w, h });
      else flow.push({ p, el, w, h });
    }
    // Panels not placed by hand line up from the chosen corner, in a row or a column, and wrap at the screen edge.
    const lines = [];
    const room = col ? H - 2 * my : W - 2 * mx;
    for (const f of flow) {
      const len = col ? f.h : f.w, thick = col ? f.w : f.h;
      let line = lines[lines.length - 1];
      if (!line || line.len + gap + len > room) { line = { items: [], len: -gap, thick: 0 }; lines.push(line); }
      line.items.push(f); line.len += gap + len; line.thick = Math.max(line.thick, thick);
    }
    const thickAll = lines.reduce((t, l) => t + l.thick, 0) + gap * Math.max(0, lines.length - 1);
    let off = 0;
    for (const l of lines) {
      let run = 0;
      for (const f of l.items) {
        let left, top;
        if (col) {
          left = hx === 'left' ? mx + off : hx === 'right' ? W - mx - off - f.w : (W - thickAll) / 2 + off + (l.thick - f.w) / 2;
          top = vy === 'top' ? my + run : H - my - run - f.h;
          run += f.h + gap;
        } else {
          left = hx === 'left' ? mx + run : hx === 'right' ? W - mx - run - f.w : (W - l.len) / 2 + run;
          top = vy === 'top' ? my + off : H - my - off - f.h;
          run += f.w + gap;
        }
        place(f.p, f.el, { left, top, w: f.w, h: f.h });
      }
      off += l.thick + gap;
    }
  }
  function place(p, el, r) {
    const W = screenW(), H = screenH();
    const left = Math.round(Math.max(0, Math.min(W - r.w, r.left)));
    const top = Math.round(Math.max(0, Math.min(H - r.h, r.top)));
    rects.set(p.id, { left, top, w: r.w, h: r.h });
    if (el.classList.contains('dragging')) return;
    el.style.left = `${left}px`; el.style.top = `${top}px`;
  }
  let layoutQueued = false;
  function queueLayout() {
    if (layoutQueued) return;
    layoutQueued = true;
    requestAnimationFrame(() => { layoutQueued = false; layout(); });
  }
  const ro = new ResizeObserver(queueLayout);
  window.addEventListener('resize', () => { fitEmbedded(); queueLayout(); });

  // ------------------------------------------------------------ config
  let lastCover = null;
  function applyConfig(c) {
    cfg = c;
    const O = c.overlay, M = c.metrics, T = c.theme;
    reduceMotion = !!T.reduceMotion;
    const b = document.body.classList;
    b.toggle('no-backdrop', !O.coverBackdrop);
    b.toggle('flat', O.glass === false);
    b.toggle('reduce-motion', reduceMotion);
    const rs = document.documentElement.style;
    rs.setProperty('--theme-ms', `${T.transitionMs}ms`);
    rs.setProperty('--panel-alpha', String(O.opacity));
    rs.setProperty('--radius', `${O.radius}px`);
    for (const [k, v] of Object.entries(c.palette || {})) {
      if (typeof v === 'string' && v.startsWith('#')) rs.setProperty(`--${k}`, v);
    }
    colorAge = 1e9;

    document.querySelectorAll('[data-m]').forEach((el) => el.classList.toggle('m-off', M[el.dataset.m] === false));
    if (c.cover !== lastCover) {
      lastCover = c.cover;
      rs.setProperty('--cover', c.cover ? `url("${c.cover}")` : 'none');
      b.toggle('has-cover', !!c.cover);
      $('gCover').src = c.cover || '';
    }
    const name = c.gameName || (embedded ? 'Preview' : '');
    if ($('gameName').textContent !== name) {
      $('gameName').textContent = name;
      $('gameName').animate?.([{ opacity: 0, transform: 'translateY(5px)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: 'cubic-bezier(.22,1.2,.36,1)' });
    }
    setEmpty('game', !name);
    // The settings preview saves every change, so it takes the echo; arrange mode keeps its unsaved layout.
    if (!editing || (embedded && !drag)) {
      panels = P.normalize(O.panels);
      sizes = { ...(O.sizes || {}) }; style = O.style; lastFns = O.lastFns || null;
    }
    fitEmbedded();
    renderPanels();
    if (c.demo || embedded) startDemo(); else stopDemo();
    setNowPlaying(lastMedia);
  }

  // Embedded (settings preview): the whole screen, scaled to fit the frame.
  let stageK = 1;
  function fitEmbedded() {
    if (!embedded || !cfg) return;
    const W = screenW(), H = screenH();
    document.body.style.setProperty('--sw', `${W}px`);
    document.body.style.setProperty('--sh', `${H}px`);
    stageK = Math.min(window.innerWidth / W, window.innerHeight / H);
    const ox = (window.innerWidth - W * stageK) / 2, oy = (window.innerHeight - H * stageK) / 2;
    document.body.style.setProperty('--ik', Math.min(2.2, 1 / stageK));   // keeps the resize handle grabbable
    screenEl.style.transform = `translate(${ox}px, ${oy}px) scale(${stageK})`;
  }

  // ------------------------------------------------------------ frame data
  const state = { visible: embedded };
  const fmtGB = (b) => (b / 1073741824);
  function setLevel(el, level) { el.classList.toggle('warn', level === 1); el.classList.toggle('bad', level === 2); }
  const SRC = { 'frame-type': 'measured', pcl: 'reflex timing', cadence: 'estimated', manual: 'manual', lossless: 'lossless scaling', driver: 'driver' };
  let session = null;

  function applyFrame(f) {
    const fps = f.fps;
    const S = cfg?.framegen || {};
    if (fps) {
      tween('fps', fps.displayedFps, { tau: 220 });
      tween('ft', fps.frametimeMs, { digits: 1, tau: 220 });
      tween('low1', fps.low1Fps, { tau: 400 });
      tween('lat', fps.latencyMs ?? NaN, { digits: 1, tau: 300 });
      tween('pacing', fps.pacingMs ?? NaN, { digits: 2, tau: 500 });
      setLevel(cellEl('pacing'), fps.pacingMs > 4 ? 2 : fps.pacingMs > 1.5 ? 1 : 0);
      setLevel(cellEl('low1'), fps.low1Fps && fps.displayedFps && fps.low1Fps < fps.displayedFps * 0.5 ? 1 : 0);

      const fg = fps.fg || {};
      $('fgChip').hidden = !fg.active;
      $('fpsSub').hidden = !fg.active;
      if (fg.active) {
        $('fgMult').textContent = `${Number.isInteger(fg.multiplier) ? fg.multiplier : fg.multiplier.toFixed(1)}×`;
        tween('rendered', fps.renderedFps, { tau: 260 });
        $('fgSrc').textContent = S.showSource === false ? '' : (SRC[fg.source] || '');
      }
      const fgName = fg.active ? fg.name : (fg.available ? `${fg.available} · off` : null);
      chip('fgNameChip', 'fgname', fgName, 'Frame gen');
      if (fps.frames) pushFrames(fps.frames, fps.now);
      $('live').classList.remove('off');
    } else {
      tween('fps', NaN); tween('ft', NaN); tween('low1', NaN); tween('lat', NaN); tween('pacing', NaN);
      $('fgChip').hidden = true; $('fpsSub').hidden = true;
      chip('fgNameChip', 'fgname', null, 'Frame gen');
      $('live').classList.add('off');
    }

    const g = f.gpu || {};
    tween('gpu', g.load ?? NaN, { tau: 300 });
    $('gpuBar').style.width = `${g.load || 0}%`;
    tween('gpuTemp', g.temp ?? NaN, { tau: 600 });
    setLevel(cellEl('gpuTemp'), g.temp >= 90 ? 2 : g.temp >= 80 ? 1 : 0);
    tween('gpuClock', g.clock ?? NaN, { tau: 300 });
    if (g.vramTotal) {
      const used = fmtGB(g.vramUsed), total = fmtGB(g.vramTotal);
      tween('vram', used, { digits: 1, tau: 500 });
      $('vramUnit').textContent = `/ ${Math.round(total)} GB`;
      $('vramBar').style.width = `${(used / total) * 100}%`;
      setLevel(cellEl('vram'), used / total > 0.95 ? 2 : used / total > 0.88 ? 1 : 0);
    } else tween('vram', NaN);
    tween('cpu', f.cpu ?? NaN, { tau: 300 });
    $('cpuBar').style.width = `${f.cpu || 0}%`;
    if (f.ram) {
      tween('ram', fmtGB(f.ram.used), { digits: 1, tau: 500 });
      $('ramBar').style.width = `${(f.ram.used / f.ram.total) * 100}%`;
    }

    const lim = f.limiter;
    // Driver FG (AFMF) multiplies frames after RTSS's cap; the graph shows displayed frames.
    const driverFg = fps?.fg?.active && fps.fg.source === 'frame-type';
    capLimit = lim ? lim.limit * (driverFg ? fps.fg.multiplier : 1) : 0;
    // FG output pinned at the cap: say so, or "90 rendered" looks wrong next to a game that does 120 without FG.
    const pinned = !!(fps?.fg?.active && capLimit && fps.displayedFps >= capLimit * 0.97);
    $('fgCapped').hidden = !pinned;
    if (pinned) $('fgCapped').textContent = `capped at ${Math.round(capLimit)}`;
    chip('capChip', 'cap', lim ? `CAP ${+lim.limit.toFixed(2)}${{ 'front-edge': ' · FES', 'back-edge': ' · BES' }[lim.mode] || ''}` : null, 'No cap');

    const up = f.upscaler;
    setEmpty('upscaler', !up);
    $('upChip').classList.toggle('idle', !up);
    // With OptiScaler the game's upscaler is only the input; the real output is chosen in Opti's menu.
    $('upLabel').textContent = up ? (up.opti ? `${up.label} → Opti` : up.label) : 'Upscaler';
    $('upModel').textContent = up?.model ? `· ${up.model.split(' (')[0]}` : '';
    $('upChip').classList.toggle('installed', !!up && up.confidence !== 'active');
    session = f.session || session;
  }
  // A chip cell: its text, or a dim placeholder (seen only while arranging) when there is nothing to show.
  function chip(id, fn, text, placeholder) {
    const el = $(id);
    el.textContent = text || placeholder;
    el.classList.toggle('idle', !text);
    setEmpty(fn, !text);
  }

  // ------------------------------------------------------------ clock + session (once a second)
  let lastClock = '';
  function tickClock() {
    const d = new Date();
    const t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    if (t !== lastClock) {
      lastClock = t;
      $('clock').textContent = t;
      $('date').textContent = d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
    }
    if (session?.since) {
      const m = Math.floor((Date.now() - session.since) / 60000);
      $('session').textContent = m < 1 ? 'Just started' : m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
    }
  }
  setInterval(tickClock, 1000);
  tickClock();

  // ------------------------------------------------------------ music: cell + toast
  const ICONS = { next: '⏭', prev: '⏮', play: '▶', pause: '⏸', none: '♪' };
  let toastTimer = null, unmountTimer = null;
  function actionIcon(m) { return m.toast === 'next' ? ICONS.next : m.toast === 'prev' ? ICONS.prev : m.playing ? ICONS.play : m.active ? ICONS.pause : ICONS.none; }
  function showToast(m) {
    if (fnOn('music') && m.active && m.title) {
      // The music cell itself reacts: the art flashes the action and its panel bumps.
      const act = $('npAct');
      act.textContent = actionIcon(m);
      act.classList.remove('show'); void act.offsetWidth; act.classList.add('show');
      const el = panelEls.get(panelOf('music')?.id);
      if (el) { el.classList.remove('bump'); void el.offsetWidth; el.classList.add('bump'); }
      return;
    }
    const t = $('toast');
    $('tIcon').textContent = actionIcon(m);
    if (m.active && m.title) {
      $('tTitle').textContent = m.title;
      $('tSub').textContent = [m.artist, m.app].filter(Boolean).join(' · ');
    } else {
      $('tTitle').textContent = m.fallback ? 'Media key sent' : 'Nothing playing';
      $('tSub').textContent = m.fallback ? 'No player reported a track' : 'Start music in any player';
    }
    clearTimeout(toastTimer); clearTimeout(unmountTimer);
    t.classList.add('mounted');
    void t.offsetWidth;
    t.classList.add('show');
    toastTimer = setTimeout(() => {
      t.classList.remove('show');
      unmountTimer = setTimeout(() => t.classList.remove('mounted'), 320);
    }, 2600);
  }

  function setNowPlaying(m) {
    const on = !!(m?.active && m.title);
    $('npTitle').textContent = on ? m.title : 'Nothing playing';
    $('npSub').textContent = on ? [m.artist, m.app].filter(Boolean).join(' · ') : 'Start music in any player';
    const el = cellEl('music');
    el.classList.toggle('playing', on && !!m.playing);
    el.classList.toggle('paused', on && !m.playing);
    setEmpty('music', !on);
  }

  let lastMedia = null;
  function onMedia(m) {
    if (!m) return;
    if (demoTimer && !m.demo && !m.active && !m.toast) return; // keep the sample song in the preview
    lastMedia = m;
    setNowPlaying(m);
    if (m.toast) showToast(m);
  }

  function setVisible(v) {
    state.visible = v;
    document.body.classList.toggle('shown', v);
  }

  // ------------------------------------------------------------ arrange mode
  $('ebStyle').innerHTML = P.PRESETS.map((p) => `<button data-preset="${p.id}" title="${p.desc}">${p.label}</button>`).join('');
  function syncEditBar() {
    const now = P.presetOf(panels);
    document.querySelectorAll('#ebStyle [data-preset]').forEach((b) => b.classList.toggle('on', b.dataset.preset === now));
  }
  $('ebStyle').addEventListener('click', (e) => {
    const b = e.target.closest('[data-preset]');
    if (!b) return;
    ({ panels, lastFns, style } = P.applyPreset(b.dataset.preset, panels, lastFns));
    select(null);
    renderPanels();
    changed();
  });
  function setSize(fn, v) {
    const z = P.clampSize(v);
    if (z === P.sizeOf(sizes, fn)) return;
    sizes = { ...sizes, [fn]: z };
    applySize(fn);
    queueLayout();
  }
  function rotate(id) {
    const p = panels.find((x) => x.id === id);
    if (!p) return;
    p.dir = p.dir === 'column' ? 'row' : 'column';
    renderPanels();
    changed();
  }
  $('ebRotate').addEventListener('click', () => rotate(selected || panels[0]?.id));
  $('ebDone').addEventListener('click', () => endEdit(true));
  $('ebCancel').addEventListener('click', () => endEdit(false));
  $('ebReset').addEventListener('click', resetPositions);
  function resetPositions() {
    for (const p of panels) p.pos = null;
    renderPanels();
    changed();
  }

  function setEditing(on) {
    if (on === editing) return;
    editing = on;
    document.body.classList.toggle('editing', on);
    if (on) editSnapshot = JSON.stringify({ panels, sizes, style, lastFns });
    select(null);
    $('guides').innerHTML = '';
    refreshEmpty();
  }
  let selectedFn = null;                 // the part the resize handle and the + / - keys act on
  function select(id, fn = null) {
    selected = id;
    selectedFn = fn;
    for (const [f, el] of cells) el.classList.toggle('selc', f === fn);
    for (const [pid, el] of panelEls) el.classList.toggle('sel', pid === id);
  }
  function endEdit(save) {
    if (!save && editSnapshot) { ({ panels, sizes, style, lastFns } = JSON.parse(editSnapshot)); renderPanels(); }
    const out = { panels, sizes, style, lastFns };
    setEditing(false);
    if (api) api.endEdit(save ? out : null);
  }
  // In the settings preview every change is saved as it happens.
  function changed() { if (embedded && editing) window.parent.postMessage({ type: 'panels', panels, sizes, style, lastFns }, '*'); }

  // Dragging moves the whole panel. To pull one part out, press and hold it until it lifts (or hold Ctrl) and
  // then drag: it becomes a panel of its own. Dropped on another panel, what you drag joins it there.
  const SNAP = 9, START = 5, HOLD_MS = 380;
  let drag = null;
  function toScreen(e) {
    if (!embedded) return { x: e.clientX, y: e.clientY };
    const r = screenEl.getBoundingClientRect();
    return { x: (e.clientX - r.left) / stageK, y: (e.clientY - r.top) / stageK };
  }
  screenEl.addEventListener('pointerdown', (e) => {
    if (!editing || e.button !== 0) return;
    if (e.target.closest('.editbar')) return;
    const pel = e.target.closest('.panel');
    const fn = e.target.closest('.cell')?.dataset.fn || null;
    select(pel ? pel.dataset.panel : null, fn);
    if (!pel) return;
    const p = toScreen(e);
    drag = { pid: pel.dataset.panel, fn, sx: p.x, sy: p.y, started: false, pointer: e.pointerId, pull: false };
    if (fn && e.target.closest('.rsz')) {
      const r = cellEl(fn).getBoundingClientRect(), k = embedded ? stageK : 1;
      drag.resize = { w: r.width / k, h: r.height / k, from: P.sizeOf(sizes, fn) };
      pel.classList.add('resizing');
    } else if (fn && panels.find((x) => x.id === drag.pid)?.fns.length > 1) {
      if (e.ctrlKey) lift(drag); else { const d = drag; d.hold = setTimeout(() => { if (drag === d && !d.started) lift(d); }, HOLD_MS); }
    }
    screenEl.setPointerCapture(e.pointerId);
    e.preventDefault();
  });
  function lift(d) { d.pull = true; cellEl(d.fn).classList.add('lifted'); }
  screenEl.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const p = toScreen(e);
    if (drag.resize) {
      // how far the pointer went along the part's diagonal, as a share of its size when the drag began
      const { w, h, from } = drag.resize;
      setSize(drag.fn, from * (1 + ((p.x - drag.sx) * w + (p.y - drag.sy) * h) / (w * w + h * h)));
      return;
    }
    if (!drag.started) {
      if (Math.hypot(p.x - drag.sx, p.y - drag.sy) < START / (embedded ? stageK : 1)) return;
      startDrag(p);
    }
    let left = drag.left + p.x - drag.sx, top = drag.top + p.y - drag.sy;
    // Alt: place freely (no snapping, no joining)
    const target = e.altKey ? null : dropTarget(p, { left, top, w: drag.w, h: drag.h });
    if (!target) ({ left, top } = snap(drag.pid, left, top, drag.w, drag.h, !e.altKey));
    else $('guides').innerHTML = '';
    showDrop(target);
    drag.target = target;
    drag.cur = { left, top };
    drag.el.style.left = `${left}px`; drag.el.style.top = `${top}px`;
  });
  function startDrag(p) {
    drag.started = true;
    clearTimeout(drag.hold);
    if (drag.pull) {
      // pull this part out: it becomes its own panel right where it sits now
      const cr = cellEl(drag.fn).getBoundingClientRect(), sr = screenEl.getBoundingClientRect();
      const k = embedded ? stageK : 1;
      const left = (cr.left - sr.left) / k, top = (cr.top - sr.top) / k;
      [panels, drag.pid] = P.detach(panels, drag.fn, toPos(left, top, cr.width / k, cr.height / k, screenW(), screenH()));
      renderPanels();
      const el = panelEls.get(drag.pid);
      el.classList.remove('fresh');
      el.style.left = `${left}px`; el.style.top = `${top}px`;
      drag.left = left; drag.top = top;
      drag.w = el.offsetWidth * scale(); drag.h = el.offsetHeight * scale();
    } else {
      const r = rects.get(drag.pid);
      drag.left = r?.left ?? 0; drag.top = r?.top ?? 0; drag.w = r?.w ?? 0; drag.h = r?.h ?? 0;
    }
    drag.el = panelEls.get(drag.pid);
    drag.el.classList.add('dragging');
    drag.single = panels.find((x) => x.id === drag.pid).fns.length === 1;
    select(drag.pid, drag.single ? drag.fn : null);
  }
  // The panel the dragged one would join, and where: the pointer is over it, or the dragged panel touches its
  // side (its end, along the panel's direction), so pushing a split-off part back against the bar rejoins it.
  const JOIN = 24;
  function dropTarget(p, box) {
    let best = null;
    for (const q of panels) {
      if (q.id === drag.pid || !visiblePanel(q)) continue;
      const r = rects.get(q.id);
      if (!r) continue;
      const col = q.dir === 'column';
      const over = p.x >= r.left && p.x <= r.left + r.w && p.y >= r.top && p.y <= r.top + r.h;
      let dist = 0;
      if (!over) {
        if (!drag.single) continue;   // a group only joins when dropped right on a panel, not by passing near one
        // gap along the panel's axis, overlap across it
        const gap = col ? Math.max(r.top - (box.top + box.h), box.top - (r.top + r.h)) : Math.max(r.left - (box.left + box.w), box.left - (r.left + r.w));
        const cross = col ? Math.min(r.left + r.w, box.left + box.w) - Math.max(r.left, box.left) : Math.min(r.top + r.h, box.top + box.h) - Math.max(r.top, box.top);
        if (gap > JOIN || cross < 0.4 * Math.min(col ? r.w : r.h, col ? box.w : box.h)) continue;
        dist = Math.max(0, gap) + 1;
      }
      if (best && best.dist <= dist) continue;
      best = { q, r, col, over, dist };
    }
    if (!best) return null;
    const { q, r, col, over } = best;
    {
      const el = panelEls.get(q.id);
      const sr = screenEl.getBoundingClientRect(), k = embedded ? stageK : 1;
      let index = q.fns.length, mark = null;
      // over it: between the parts nearest the pointer; beside it: at that end
      const probe = over ? (col ? p.y : p.x) : (col ? box.top + box.h / 2 : box.left + box.w / 2);
      q.fns.forEach((fn, i) => {
        const c = cellEl(fn).getBoundingClientRect();
        const mid = col ? (c.top + c.height / 2 - sr.top) / k : (c.left + c.width / 2 - sr.left) / k;
        if (index === q.fns.length && probe < mid) index = i;
      });
      if (!over) index = probe < (col ? r.top + r.h / 2 : r.left + r.w / 2) ? 0 : q.fns.length;
      const ref = cellEl(q.fns[Math.min(index, q.fns.length - 1)]).getBoundingClientRect();
      const at = index < q.fns.length;
      mark = col
        ? { left: r.left + 6, top: ((at ? ref.top : ref.bottom) - sr.top) / k - 1.5, width: r.w - 12, height: 3 }
        : { left: ((at ? ref.left : ref.right) - sr.left) / k - 1.5, top: r.top + 6, width: 3, height: r.h - 12 };
      return { id: q.id, index, mark, el };
    }
  }
  function showDrop(t) {
    for (const [, el] of panelEls) el.classList.toggle('target', !!t && el === t.el);
    const m = $('dropMark');
    m.classList.toggle('on', !!t);
    if (t) Object.assign(m.style, { left: `${t.mark.left}px`, top: `${t.mark.top}px`, width: `${t.mark.width}px`, height: `${t.mark.height}px` });
  }
  const finishDrag = () => {
    if (!drag) return;
    const d = drag;
    drag = null;
    clearTimeout(d.hold);
    if (d.fn) cellEl(d.fn).classList.remove('lifted');
    panelEls.get(d.pid)?.classList.remove('resizing');
    try { screenEl.releasePointerCapture(d.pointer); } catch {}
    $('guides').innerHTML = '';
    showDrop(null);
    if (d.resize) { if (P.sizeOf(sizes, d.fn) !== d.resize.from) changed(); return; }
    if (!d.started) return;
    d.el.classList.remove('dragging');
    if (d.target) {
      panels = P.merge(panels, d.pid, d.target.id, d.target.index);
      select(d.target.id);
    } else if (d.cur) {
      panels.find((x) => x.id === d.pid).pos = toPos(d.cur.left, d.cur.top, d.w, d.h, screenW(), screenH());
    }
    renderPanels();
    changed();
  };
  screenEl.addEventListener('pointerup', finishDrag);
  screenEl.addEventListener('pointercancel', finishDrag);
  screenEl.addEventListener('dblclick', (e) => {
    const pel = editing && e.target.closest('.panel');
    if (pel && e.target.closest('.rsz')) { setSize(e.target.closest('.cell').dataset.fn, 1); changed(); return; }
    if (pel) rotate(pel.dataset.panel);
  });

  function snap(id, left, top, w, h, enabled) {
    const W = screenW(), H = screenH();
    left = Math.max(0, Math.min(W - w, left)); top = Math.max(0, Math.min(H - h, top));
    const guides = [];
    if (enabled) {
      const gap = 8 * scale();
      const xs = [[MARGIN, MARGIN], [W - MARGIN - w, W - MARGIN], [(W - w) / 2, W / 2]];
      const ys = [[MARGIN, MARGIN], [H - MARGIN - h, H - MARGIN], [(H - h) / 2, H / 2]];
      for (const [oid, r] of rects) {
        if (oid === id || !panels.find((p) => p.id === oid && visiblePanel(p))) continue;
        xs.push([r.left, r.left], [r.left + r.w - w, r.left + r.w], [r.left + r.w + gap, r.left + r.w + gap], [r.left - gap - w, r.left - gap]);
        ys.push([r.top, r.top], [r.top + r.h - h, r.top + r.h], [r.top + r.h + gap, r.top + r.h + gap], [r.top - gap - h, r.top - gap]);
      }
      const best = (cands, v) => cands.reduce((b, c) => (Math.abs(c[0] - v) < SNAP / (embedded ? stageK : 1) && (!b || Math.abs(c[0] - v) < Math.abs(b[0] - v)) ? c : b), null);
      const bx = best(xs, left), by = best(ys, top);
      if (bx) { left = bx[0]; guides.push(`<i class="v" style="left:${bx[1]}px"></i>`); }
      if (by) { top = by[0]; guides.push(`<i class="h" style="top:${by[1]}px"></i>`); }
    }
    $('guides').innerHTML = guides.join('');
    return { left: Math.round(left), top: Math.round(top) };
  }

  window.addEventListener('keydown', (e) => {
    if (!editing || embedded) return;
    if (e.key === 'Escape') { endEdit(false); return; }
    if (e.key === 'Enter') { endEdit(true); return; }
    if (!selected) return;
    const r = rects.get(selected);
    const d = e.shiftKey ? 10 : 1;
    const mv = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] }[e.key];
    if (mv && r) {
      panels.find((p) => p.id === selected).pos = toPos(r.left + mv[0], r.top + mv[1], r.w, r.h, screenW(), screenH());
      queueLayout(); e.preventDefault();
    }
    if (e.key.toLowerCase() === 'r') rotate(selected);
    if (selectedFn && ['+', '=', '-', '0'].includes(e.key)) {
      setSize(selectedFn, e.key === '0' ? 1 : P.sizeOf(sizes, selectedFn) + (e.key === '-' ? -0.05 : 0.05));
      e.preventDefault();
    }
  });

  // ------------------------------------------------------------ demo data (settings preview, arrange mode)
  let demoTimer = null, frameTimer = null, demoT = 0;
  function resetGraph() { samples.length = 0; clockOffset = null; targetOffset = null; }
  function startDemo() {
    if (demoTimer) return;
    resetGraph();
    let base = 118;
    const mult = () => (cfg?.framegen?.inGameMultiplier === 'off' ? 1 : (+cfg?.framegen?.inGameMultiplier || 2));
    frameTimer = setInterval(() => {
      const disp = base * mult();
      const ft = 1000 / disp;
      const frames = [];
      for (let t = 0; t < FRAME_PUSH_MS; t += ft) {
        demoT += ft;
        let v = ft * (0.93 + Math.random() * 0.14);
        if (Math.random() < 0.003) v *= 3 + Math.random() * 2;
        frames.push([demoT, v]);
      }
      pushFrames(frames, demoT);
    }, FRAME_PUSH_MS);
    const tick = () => {
      base += (Math.random() - 0.5) * 2; base = Math.max(118, Math.min(120, base)); // demo runs pinned at its 120 fps cap
      const m = mult(), disp = base * m;
      applyFrame({
        fps: {
          displayedFps: disp, renderedFps: base, frametimeMs: 1000 / disp, low1Fps: disp * 0.78, latencyMs: 24 + Math.random() * 4, pacingMs: 0.4 + Math.random() * 0.2,
          fg: { active: m > 1, multiplier: m, source: 'frame-type', name: 'AFMF 2' },
        },
        gpu: { load: 94 + Math.random() * 5, temp: 64 + Math.random() * 2, clock: 2950 + Math.random() * 60, vramUsed: 9.4e9, vramTotal: 17.1e9 },
        cpu: 38 + Math.random() * 10,
        ram: { used: 18.2e9, total: 34.2e9 },
        upscaler: { label: 'FSR 4', model: 'ML upscaler (driver)', confidence: 'active' },
        limiter: { limit: 120, mode: 'front-edge' },
        session: { since: Date.now() - 47 * 60000 },
      });
      if (!lastMedia?.active || lastMedia.demo) onMedia({ demo: true, active: true, playing: true, title: 'Midnight City', artist: 'M83', app: 'Spotify' });
    };
    tick();
    demoTimer = setInterval(tick, cfg?.overlay?.updateMs || 250);
  }
  function stopDemo() {
    if (!demoTimer) return;
    clearInterval(demoTimer); clearInterval(frameTimer); demoTimer = null; frameTimer = null; resetGraph();
    if (lastMedia?.demo) { lastMedia = null; setNowPlaying(null); }
  }

  // ------------------------------------------------------------ wiring
  let last = performance.now();
  function loop(now) {
    const dt = Math.min(100, now - last);
    last = now;
    stepTweens(dt);
    if (state.visible) drawGraph(dt);
    requestAnimationFrame(loop);
  }
  requestAnimationFrame(loop);

  if (api) {
    api.onConfig(applyConfig);
    api.onFrame(applyFrame);
    api.onFrames((d) => pushFrames(d.frames, d.now));
    api.onVisible(setVisible);
    api.onMedia(onMedia);
    api.onEdit((on) => setEditing(on));
  } else {
    window.addEventListener('message', (e) => {
      if (e.source !== window.parent || !e.data) return;
      if (e.data.type === 'config') { applyConfig(e.data.config); setVisible(true); }
      if (e.data.type === 'edit') setEditing(!!e.data.on);
    });
    setVisible(true);
  }
})();
