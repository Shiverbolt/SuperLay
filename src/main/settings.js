'use strict';
// Linux desktops use Ctrl+Alt+arrows to switch workspaces.
const LINUX = process.platform === 'linux';
const fs = require('fs');
const path = require('path');
const Panels = require('../renderer/panels');

const DEFAULTS = {
  ui: {
    navCollapsed: false,       // settings sidebar: icons only
  },
  general: {
    launchAtStartup: false,
    startMinimized: true,
    showOnlyInGames: true,
    hideWhenUnfocused: true,
  },
  overlay: {
    // Panels of functions (see src/renderer/panels.js). One panel = the connected bar; one per function =
    // separate tiles. pos null = lines up with the other unplaced panels from `position`; otherwise placed
    // by hand in arrange mode: { ax: l|c|r, ay: t|b, x, y } measured from that side of the screen.
    panels: Panels.DEFAULT_PANELS(),
    style: 'connected',        // connected | separate: where a function goes when you switch it on
    sizes: {},                 // size of single functions on top of scale: { fps: 1.5 }
    lastFns: null,             // what was on before the Pill preset hid it
    flow: 'row',               // row | column: how unplaced panels line up
    position: 'top-left',      // corner (or top-center) unplaced panels start from
    offsetX: 12,
    offsetY: 12,
    glass: true,
    scale: 1,
    opacity: 0.9,
    updateMs: 250,
    coverBackdrop: true,
    radius: 14,
  },
  metrics: {
    fps: true,
    renderedFps: true,
    frametime: true,
    graph: true,
    low1: true,
    gpuLoad: true,
    gpuTemp: true,
    gpuClock: false,
    vram: true,
    cpuLoad: true,
    ram: false,
    upscaler: true,
    framegen: true,
    latency: false,
    pacing: false,
    limiter: true,
    time: false,
  },
  stats: {
    fpsWindowMs: 1000,
    lowWindowSec: 10,
    graphSeconds: 5,
    frametimeSource: 'present', // present (like RTSS) | display
  },
  optiscaler: {
    menu: { style: 'superlay', key: 0x2d, scale: 1, splash: false },   // OptiScaler's in-game menu, every game
  },
  theme: {
    mode: 'auto',              // auto (cover art) | preset | custom
    preset: 'midnight',
    customAccent: '#8b7bff',
    onlineLookup: true,
    transitionMs: 900,
    reduceMotion: false,
  },
  framegen: {
    inGameMultiplier: 'auto',  // auto | off | 2 | 3 | 4
    detectLosslessScaling: true,
    showSource: true,
  },
  limiter: {
    vrr: true,                 // display uses FreeSync / G-Sync: cap a few fps under refresh
    defaultMode: 'front-edge', // async | front-edge | back-edge
    showTargetLine: true,      // draw the cap's frame time on the overlay graph
  },
  hotkeys: {
    toggleOverlay: 'Alt+Shift+O',
    arrangeTiles: 'Alt+Shift+E',
    openSettings: 'Alt+Shift+S',
    mediaPlayPause: 'Ctrl+Alt+Space',
    mediaNext: LINUX ? 'Ctrl+Alt+.' : 'Ctrl+Alt+Right',
    mediaPrev: LINUX ? 'Ctrl+Alt+,' : 'Ctrl+Alt+Left',
  },
  media: {
    enabled: true,           // music hotkeys
    showToast: true,         // show the track on the overlay after a music hotkey
    showNowPlaying: false,   // keep a "now playing" chip on the overlay (Metrics page toggle)
  },
  presentmon: {
    path: '',
    extraArgs: '',
  },
  games: {},                   // key -> { disabled, themeOverride }
  blocklist: [
    'explorer.exe', 'chrome.exe', 'msedge.exe', 'firefox.exe', 'opera.exe', 'brave.exe', 'discord.exe',
    'steamwebhelper.exe', 'steam.exe', 'epicgameslauncher.exe', 'code.exe', 'claude.exe', 'electron.exe',
    'superlay.exe', 'dwm.exe', 'searchhost.exe', 'shellexperiencehost.exe', 'startmenuexperiencehost.exe',
    'radeonsoftware.exe', 'nvidia app.exe', 'obs64.exe', 'spotify.exe', 'textinputhost.exe', 'applicationframehost.exe',
  ],
};

/**
 * 1.x had one panel with a layout (pill | card | minimal) and metric switches; the 2.0 previews had fixed tiles.
 * Both become panels of functions, keeping what was switched on and where tiles were placed.
 */
function migrate(saved) {
  const o = saved.overlay;
  if (!o || Array.isArray(o.panels)) return saved;
  const { layout, showGameName, tiles, ...rest } = o;
  let panels, style;
  if (Array.isArray(tiles)) {
    panels = Panels.fromTiles(tiles, saved.metrics);
    style = 'separate';
  } else {
    panels = Panels.fromLayout(layout || 'pill', saved.metrics, { music: !!saved.media?.showNowPlaying, game: showGameName !== false });
    style = 'connected';
  }
  if (!panels.length) panels = Panels.DEFAULT_PANELS();
  return { ...saved, overlay: { ...rest, panels, style } };
}

function isObj(v) { return v && typeof v === 'object' && !Array.isArray(v); }

function merge(base, patch) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined) continue;
    out[k] = isObj(v) && isObj(base[k]) ? merge(base[k], v) : v;
  }
  return out;
}

class Settings {
  constructor(dir) {
    this.file = path.join(dir, 'settings.json');
    this.listeners = new Set();
    let saved = {};
    let exists = true;
    try { saved = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { exists = false; }
    const migrated = migrate(saved);
    this.data = merge(DEFAULTS, migrated);
    if (this.data.hotkeys.cycleLayout !== undefined) {
      // "Cycle layout" became "Arrange tiles"; keep the user's key if they had changed it
      const k = this.data.hotkeys.cycleLayout;
      if (k && k !== 'Alt+Shift+L' && !saved.hotkeys?.arrangeTiles) this.data.hotkeys.arrangeTiles = k;
      delete this.data.hotkeys.cycleLayout;
    }
    if (!exists || migrated !== saved) this.save();
  }

  get() { return this.data; }

  set(patch) {
    this.data = merge(this.data, patch);
    this.save();
    for (const fn of this.listeners) fn(this.data, patch);
    return this.data;
  }

  reset(section) {
    this.data = section ? { ...this.data, [section]: structuredClone(DEFAULTS[section]) } : structuredClone(DEFAULTS);
    this.save();
    for (const fn of this.listeners) fn(this.data, {});
    return this.data;
  }

  onChange(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  save() {
    clearTimeout(this._t);
    this._t = setTimeout(() => {
      try {
        fs.mkdirSync(path.dirname(this.file), { recursive: true });
        fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2));
        fs.renameSync(this.file + '.tmp', this.file);
      } catch (e) { console.error('settings save failed', e); }
    }, 150);
  }
}

module.exports = { migrate, Settings, DEFAULTS, merge };
