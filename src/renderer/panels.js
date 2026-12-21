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

  /** Switch one function on or off. On: joins the main panel when connected, else becomes its own tile. */
  function setFn(panels, id, on, style) {
    let out = normalize(panels);
    if (on === isOn(out, id) || ORDER[id] === undefined) return out;
    if (!on) return normalize(out.map((p) => ({ ...p, fns: p.fns.filter((f) => f !== id) })));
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

  return { FNS, IDS, DEFAULT_PANELS, normalize, enabled, isOn, connect, separate, setFn, detach, merge, fromTiles, fromLayout, validPos };
}));
