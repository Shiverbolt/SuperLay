'use strict';
// The overlay is made of panels. A panel is a glass box holding one or more functions (FPS, graph, GPU load…)
// in a row or a column. One panel holding everything is the classic connected bar; one function per panel is
// fully separate tiles; anything in between works too. Shared by the overlay, the settings page and main.
//
// panel: { id, fns: [fnId…], dir: 'row' | 'column', pos: null | { ax: 'l'|'c'|'r', ay: 't'|'b', x, y } }
// pos null: the panel lines up with the other unplaced panels from overlay.position.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Panels = api;
}(typeof self !== 'undefined' ? self : this, () => {
  const FNS = [
    { id: 'fps', label: 'FPS', group: 'Frames', desc: 'Frame rate, frame-gen multiplier and rendered rate' },
    { id: 'graph', label: 'Frame-time graph', group: 'Frames', desc: 'Smooth 5-second history with stutter spikes' },
    { id: 'frametime', label: 'Frame time', group: 'Frames', desc: 'Average displayed frame time' },
    { id: 'low1', label: '1% low', group: 'Frames', desc: 'The slowest 1% of frames, as FPS' },
    { id: 'latency', label: 'PC latency', group: 'Frames', desc: 'Needs Reflex/PCL markers from the game' },
    { id: 'pacing', label: 'Pacing', group: 'Frames', desc: 'Frame-to-frame change; lower is smoother' },
    { id: 'gpuLoad', label: 'GPU load', group: 'Hardware', desc: 'With a load bar' },
    { id: 'gpuTemp', label: 'GPU temperature', group: 'Hardware', desc: '' },
    { id: 'gpuClock', label: 'GPU clock', group: 'Hardware', desc: '' },
    { id: 'vram', label: 'VRAM', group: 'Hardware', desc: 'Video memory in use' },
    { id: 'cpuLoad', label: 'CPU load', group: 'Hardware', desc: 'With a load bar' },
    { id: 'ram', label: 'RAM', group: 'Hardware', desc: 'Memory in use' },
    { id: 'upscaler', label: 'Upscaler', group: 'Game tech', desc: 'DLSS / FSR / XeSS and version' },
    { id: 'fgname', label: 'Frame-gen name', group: 'Game tech', desc: 'Which frame generation is running' },
    { id: 'cap', label: 'Frame cap', group: 'Game tech', desc: 'RTSS cap and limiter mode' },
    { id: 'clock', label: 'Clock', group: 'Extras', desc: 'Time and date' },
    { id: 'music', label: 'Music', group: 'Extras', desc: 'What is playing; reacts to the music hotkeys' },
    { id: 'game', label: 'Game', group: 'Extras', desc: 'Cover, name and how long you have played' },
  ];
  const IDS = FNS.map((f) => f.id);
  const ORDER = Object.fromEntries(IDS.map((id, i) => [id, i]));

  let seq = 0;
  const newId = () => `p${Date.now().toString(36)}${(seq++).toString(36)}`;

  function DEFAULT_PANELS() {
    return [{ id: 'main', fns: ['fps', 'graph', 'frametime', 'low1', 'gpuLoad', 'gpuTemp', 'vram', 'cpuLoad', 'upscaler', 'fgname', 'cap'], dir: 'row', pos: null }];
  }

  /** Drops unknown/duplicate functions and empty panels; always returns fresh objects. */
  function normalize(panels) {
    const seen = new Set();
    const out = [];
    for (const p of Array.isArray(panels) ? panels : []) {
      if (!p || !Array.isArray(p.fns)) continue;
      const fns = p.fns.filter((f) => ORDER[f] !== undefined && !seen.has(f) && seen.add(f));
      if (!fns.length) continue;
      out.push({ id: String(p.id || newId()), fns, dir: p.dir === 'column' ? 'column' : 'row', pos: validPos(p.pos) });
    }
    return out;
  }
  function validPos(p) {
    if (!p || typeof p !== 'object') return null;
    const ax = ['l', 'c', 'r'].includes(p.ax) ? p.ax : 'l', ay = p.ay === 'b' ? 'b' : 't';
    const x = Number(p.x), y = Number(p.y);
    return Number.isFinite(x) && Number.isFinite(y) ? { ax, ay, x: Math.round(x), y: Math.round(y) } : null;
  }

  const enabled = (panels) => panels.flatMap((p) => p.fns);
  const isOn = (panels, id) => panels.some((p) => p.fns.includes(id));

  /** Everything in one panel, in the current order, where the first panel was. */
  function connect(panels, dir) {
    const fns = enabled(panels);
    if (!fns.length) return [];
    return [{ id: panels[0].id, fns, dir: dir || panels[0].dir || 'row', pos: panels[0].pos }];
  }

  /** One panel per function, lined up from the corner. */
  function separate(panels) {
    return enabled(panels).map((f, i) => ({ id: i === 0 ? panels[0].id : newId(), fns: [f], dir: 'row', pos: null }));
  }

  // ---- preset arrangements. They rearrange what is switched on; only Pill hides parts.
  const PRESETS = [
    { id: 'bar', label: 'Bar', desc: 'Everything in one row' },
    { id: 'card', label: 'Card', desc: 'Everything in one column' },
    { id: 'pill', label: 'Pill', desc: 'Just FPS and the frame cap' },
    { id: 'corners', label: 'Corners', desc: 'Frames, hardware, game and music each in a corner' },
    { id: 'separate', label: 'Separate tiles', desc: 'Every function in a tile of its own' },
  ];
  const PILL = ['fps', 'cap'];
  const CORNERS = [
    { fns: ['fps', 'graph', 'frametime', 'low1', 'latency', 'pacing'], dir: 'row', pos: { ax: 'l', ay: 't', x: 12, y: 12 } },
    { fns: ['gpuLoad', 'gpuTemp', 'gpuClock', 'vram', 'cpuLoad', 'ram', 'upscaler', 'fgname', 'cap'], dir: 'column', pos: { ax: 'r', ay: 't', x: 12, y: 12 } },
    { fns: ['game', 'clock'], dir: 'row', pos: { ax: 'l', ay: 'b', x: 12, y: 12 } },
    { fns: ['music'], dir: 'row', pos: { ax: 'r', ay: 'b', x: 12, y: 12 } },
  ];

  /** Which preset the panels currently match, wherever they are placed; '' for a layout of your own. */
  function presetOf(panels) {
    if (!panels.length) return '';
    if (panels.length === 1) {
      const p = panels[0];
      if (p.fns.includes('fps') && p.fns.every((f) => PILL.includes(f))) return 'pill';
      return p.dir === 'column' ? 'card' : 'bar';
    }
    if (panels.every((p) => p.fns.length === 1)) return 'separate';
    const corner = (p) => CORNERS.findIndex((c) => c.dir === p.dir && p.fns.every((f) => c.fns.includes(f)));
    const at = panels.map(corner);
    return at.every((i) => i >= 0) && new Set(at).size === at.length ? 'corners' : '';
  }

  /**
   * Arrange the panels as a preset. Pill hides most parts, so it also returns what was on (lastFns);
   * pass that back in and the next preset brings those parts back. Returns { panels, lastFns, style }.
   */
  function applyPreset(name, panels, lastFns) {
    const from = presetOf(panels);
    const cur = enabled(panels);
    const kept = Array.isArray(lastFns) ? lastFns.filter((f) => ORDER[f] !== undefined) : [];
    const fns = [...new Set([...kept, ...cur])];
    // one panel stays where it was, unless the old place belonged to a spread-out preset
    const pos = from === 'corners' || from === 'separate' ? null : validPos(panels[0]?.pos);
    const one = (list, dir) => (list.length ? [{ id: panels[0]?.id || newId(), fns: list, dir, pos }] : []);
    if (name === 'pill') return { panels: one(PILL.slice(), 'row'), lastFns: from === 'pill' && kept.length ? kept : fns, style: 'connected' };
    let next;
    if (name === 'separate') next = fns.map((f) => ({ id: newId(), fns: [f], dir: 'row', pos: null }));
    else if (name === 'corners') {
      next = CORNERS.map((c) => ({ id: newId(), fns: c.fns.filter((f) => fns.includes(f)), dir: c.dir, pos: { ...c.pos } })).filter((p) => p.fns.length);
    } else next = one(fns, name === 'card' ? 'column' : 'row');
    return { panels: next, lastFns: null, style: name === 'separate' ? 'separate' : 'connected' };
  }

  // ---- size of each function, on top of the overall scale: { fnId: 0.6..2.5 }, 1 is left out
  const SIZE_MIN = 0.6, SIZE_MAX = 2.5;
  const clampSize = (v) => Math.round(Math.max(SIZE_MIN, Math.min(SIZE_MAX, Number(v) || 1)) * 20) / 20;
  const sizeOf = (sizes, fn) => clampSize(sizes?.[fn] ?? 1);

  /** Switch one function on or off. On: joins the main panel when connected, else becomes its own tile. */
  function setFn(panels, id, on, style) {
    let out = normalize(panels);
    if (on === isOn(out, id) || ORDER[id] === undefined) return out;
    if (!on) return normalize(out.map((p) => ({ ...p, fns: p.fns.filter((f) => f !== id) })));
    const c = style !== 'separate' && presetOf(out) === 'corners' && CORNERS.find((x) => x.fns.includes(id));
    if (c) {
      // Corners: it goes where its kind already is, or opens that corner
      const p = out.find((x) => x.fns.some((f) => c.fns.includes(f)));
      if (p) p.fns = c.fns.filter((f) => f === id || p.fns.includes(f));
      else out.push({ id: newId(), fns: [id], dir: c.dir, pos: { ...c.pos } });
      return out;
    }
    if (style !== 'separate' && out.length) {
      // Insert in catalogue order, so FPS stays first and extras stay last.
      const main = out[0];
      const at = main.fns.findIndex((f) => ORDER[f] > ORDER[id]);
      main.fns.splice(at < 0 ? main.fns.length : at, 0, id);
      return out;
    }
    out.push({ id: newId(), fns: [id], dir: 'row', pos: null });
    return out;
  }

  /** Take a function out of its panel into a new one of its own at pos. Returns [panels, newPanelId]. */
  function detach(panels, fn, pos) {
    const out = normalize(panels);
    const src = out.find((p) => p.fns.includes(fn));
    if (!src) return [out, null];
    if (src.fns.length === 1) return [out, src.id];
    src.fns = src.fns.filter((f) => f !== fn);
    const id = newId();
    out.splice(out.indexOf(src) + 1, 0, { id, fns: [fn], dir: 'row', pos: validPos(pos) });
    return [out, id];
  }

  /** Move every function of panel `fromId` into panel `toId` at index. */
  function merge(panels, fromId, toId, index) {
    const out = normalize(panels);
    const from = out.find((p) => p.id === fromId), to = out.find((p) => p.id === toId);
    if (!from || !to || from === to) return out;
    const at = Math.max(0, Math.min(to.fns.length, index ?? to.fns.length));
    to.fns.splice(at, 0, ...from.fns);
    return out.filter((p) => p !== from);
  }

  /** 2.0 previews grouped functions into fixed tiles; turn those into panels, keeping placement. */
  const TILE_FNS = {
    fps: ['fps'], graph: ['graph'], frame: ['frametime', 'low1', 'latency', 'pacing'], gpu: ['gpuLoad', 'gpuTemp', 'gpuClock', 'vram'],
    cpu: ['cpuLoad', 'ram'], tech: ['upscaler', 'fgname', 'cap'], clock: ['clock'], music: ['music'], game: ['game'],
  };
  // 1.x metric switches that became functions
  const METRIC_FN = { frametime: 'frametime', low1: 'low1', latency: 'latency', pacing: 'pacing', gpuLoad: 'gpuLoad', gpuTemp: 'gpuTemp',
    gpuClock: 'gpuClock', vram: 'vram', cpuLoad: 'cpuLoad', ram: 'ram', upscaler: 'upscaler', limiter: 'cap', graph: 'graph', time: 'clock' };
  const METRIC_DEFAULTS = { frametime: true, graph: true, low1: true, gpuLoad: true, gpuTemp: true, gpuClock: false, vram: true, cpuLoad: true,
    ram: false, upscaler: true, framegen: true, latency: false, pacing: false, limiter: true, time: false };

  function fromTiles(tiles, metrics) {
    const m = { ...METRIC_DEFAULTS, ...(metrics || {}) };
    const metricOn = (fn) => {
      const key = Object.keys(METRIC_FN).find((k) => METRIC_FN[k] === fn);
      if (fn === 'fgname') return m.framegen !== false;
      return !key || ['graph', 'time'].includes(key) || m[key] !== false;
    };
    return normalize(tiles.filter((t) => t && t.on && TILE_FNS[t.id]).map((t) => ({
      id: t.id, fns: TILE_FNS[t.id].filter(metricOn), dir: ['frame', 'tech'].includes(t.id) ? 'row' : TILE_FNS[t.id].length > 1 ? 'column' : 'row', pos: t.pos,
    })));
  }

  /** 1.x one-panel layouts: Bar (pill) → one row, Card → one column, Pill (minimal) → FPS alone. */
  function fromLayout(layout, metrics, extras) {
    const m = { ...METRIC_DEFAULTS, ...(metrics || {}) };
    if (layout === 'minimal') return [{ id: 'main', fns: ['fps', ...(m.limiter ? ['cap'] : [])], dir: 'row', pos: null }];
    const fns = ['fps'];
    for (const [k, fn] of Object.entries(METRIC_FN)) if (m[k]) fns.push(fn);
    if (m.framegen) fns.push('fgname');
    if (extras?.music) fns.push('music');
    if (layout === 'card' && extras?.game) fns.push('game');
    fns.sort((a, b) => ORDER[a] - ORDER[b]);
    return normalize([{ id: 'main', fns, dir: layout === 'card' ? 'column' : 'row', pos: null }]);
  }

  return { FNS, IDS, DEFAULT_PANELS, normalize, enabled, isOn, connect, separate, setFn, detach, merge, fromTiles, fromLayout, validPos,
    PRESETS, presetOf, applyPreset, SIZE_MIN, SIZE_MAX, clampSize, sizeOf };
}));
