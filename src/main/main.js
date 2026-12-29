'use strict';
const { app, BrowserWindow, Tray, Menu, Notification, globalShortcut, ipcMain, screen, dialog, clipboard, shell, net } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const { Settings, DEFAULTS } = require('./settings');
const { PresentMon } = require('./presentmon');
const platform = require('./platform');
const { Detector } = require('./detect');
const { ThemeStore, identify, presetTheme, customTheme, PRESETS } = require('./theme');
const { makeIcon } = require('./icon');
const { Components } = require('./components');
const { OptiScaler } = require('./optiscaler');
const optiConfig = require('./opti-config');
const { scanLibrary, isNonGameExe } = require('./library');

app.setAppUserModelId('app.superlay');
const { OS } = platform;
// Wayland has no way for an app to place itself or stay on top, so on Linux SuperLay is an X11 (XWayland) app.
// Chromium picks its platform before this file runs, so a start without the switch has to be repeated with it
// (the installed menu entry already passes it).
if (OS === 'linux' && process.env.WAYLAND_DISPLAY && app.commandLine.getSwitchValue('ozone-platform') !== 'x11') {
  spawn(process.env.APPIMAGE || process.execPath, ['--ozone-platform=x11', ...process.argv.slice(1)], { detached: true, stdio: 'inherit' }).unref();
  process.exit(0);
}
if (OS === 'mac') app.dock?.hide();     // lives in the menu bar; also what lets the overlay sit over full-screen games
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const RENDERER = path.join(__dirname, '..', 'renderer');
const PRELOAD = path.join(__dirname, '..', 'preload');

let settings, themes, helper, pm, detector, components, opti, rtss;
let overlayWin = null, settingsWin = null, tray = null;
let loopTimer = null;
let hotkeyFailures = [];

const state = {
  target: null,          // { pid, app, info, game, entry, detection, disabled }
  userVisible: true,     // toggled by hotkey / tray
  demo: false,           // settings "preview on screen"
  lastBounds: null,
  editing: false,        // arrange mode: the overlay takes the mouse so tiles can be dragged
  session: null,         // { pid, since } play time of the current game
  shown: false,
  lastStats: null,
  helperStatus: { state: 'starting' },
  fpsHistory: [],        // [{ t, displayed, rendered }] for the current target, last 30 s
  rtss: { install: null, running: false, cap: null, checkedAt: 0 },
  library: { games: [], scannedAt: 0, scanning: null },
};

// ------------------------------------------------------------------ windows
// The overlay is one transparent, click-through window covering the game's display; tiles sit anywhere on it.
function createOverlay() {
  const b = screen.getPrimaryDisplay().bounds;
  overlayWin = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height,
    transparent: true, frame: false, resizable: false, movable: false, focusable: false,
    skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false,
    backgroundColor: '#00000000',
    webPreferences: { preload: path.join(PRELOAD, 'overlay.js'), backgroundThrottling: false, contextIsolation: true, sandbox: true },
  });
  overlayWin.setIgnoreMouseEvents(true);
  overlayWin.setAlwaysOnTop(true, 'screen-saver');
  overlayWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true, skipTransformProcessType: true });
  overlayWin.loadFile(path.join(RENDERER, 'overlay.html'));
  overlayWin.webContents.on('did-finish-load', pushConfig);
  overlayWin.on('closed', () => { overlayWin = null; });
}

/** A window's screen-pixel rectangle in Electron's units. macOS already reports those; X11 uses one scale for all screens. */
function toDip(w) {
  const r = { x: w.x, y: w.y, width: w.w, height: w.h };
  if (OS === 'win') return screen.screenToDipRect(null, r);
  const k = OS === 'linux' ? screen.getPrimaryDisplay().scaleFactor || 1 : 1;
  return { x: Math.round(r.x / k), y: Math.round(r.y / k), width: Math.round(r.width / k), height: Math.round(r.height / k) };
}

const GLASS = process.platform === 'win32' && Number(os.release().split('.')[2] || 0) >= 22621;

function openSettings() {
  if (settingsWin) { settingsWin.show(); settingsWin.focus(); return; }
  settingsWin = new BrowserWindow({
    width: 1120, height: 760, minWidth: 760, minHeight: 560,
    title: 'SuperLay', icon: makeIcon(64), show: false,
    // Windows 11 22H2+: acrylic glass behind the page (it paints its own tint over it). Older: solid.
    ...(GLASS ? { backgroundMaterial: 'acrylic', backgroundColor: '#00000000' } : { backgroundColor: '#111116' }),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#00000000', symbolColor: '#c9c9d4', height: 40 },
    webPreferences: { preload: path.join(PRELOAD, 'settings.js'), contextIsolation: true, sandbox: true },
  });
  settingsWin.loadFile(path.join(RENDERER, 'settings.html'));
  settingsWin.once('ready-to-show', () => settingsWin.show());
  // Big windows (maximized on a 1440p/4K screen) scale the whole page up instead of leaving it small in a corner.
  const fitZoom = () => {
    if (!settingsWin || settingsWin.isDestroyed()) return;
    const { width, height } = settingsWin.getContentBounds();
    const z = Math.round(Math.max(1, Math.min(1.45, width / 1240, height / 800)) * 20) / 20;
    if (Math.abs(settingsWin.webContents.getZoomFactor() - z) < 0.01) return;
    settingsWin.webContents.setZoomFactor(z);
    try { settingsWin.setTitleBarOverlay({ height: Math.round(40 * z) }); } catch {}
  };
  settingsWin.on('resize', fitZoom);
  settingsWin.webContents.on('did-finish-load', fitZoom);
  settingsWin.on('closed', () => { settingsWin = null; state.demo = false; });
}

// ------------------------------------------------------------------ theme + config
function currentTheme() {
  const S = settings.get();
  const t = state.target;
  const override = t?.game && S.games[t.game.key]?.themeOverride;
  if (override) return override.startsWith('#') ? customTheme(override) : presetTheme(override);
  if (S.theme.mode === 'preset') return presetTheme(S.theme.preset);
  if (S.theme.mode === 'custom') return customTheme(S.theme.customAccent);
  return t?.entry?.theme || presetTheme(S.theme.preset);
}

/** SuperLay's own palette (the global theme setting), or one game's palette. */
function superlayTheme() {
  const S = settings.get();
  return S.theme.mode === 'custom' ? customTheme(S.theme.customAccent) : presetTheme(S.theme.preset);
}
function gameTheme(key) {
  const override = settings.get().games[key]?.themeOverride;
  if (override) return override.startsWith('#') ? customTheme(override) : presetTheme(override);
  return themes.get(key)?.theme || superlayTheme();
}

const Panels = require('../renderer/panels');
const fnOn = (id) => Panels.isOn(Panels.normalize(settings.get().overlay.panels), id);
// Demo data: the settings "preview on screen" switch, or arranging tiles with no game running.
const overlayDemo = () => state.demo || (state.editing && !state.target);

function pushConfig() {
  if (!overlayWin) return;
  const S = settings.get();
  overlayWin.webContents.send('overlay:config', {
    overlay: S.overlay, metrics: S.metrics, stats: S.stats, theme: S.theme, framegen: S.framegen, limiter: S.limiter, media: S.media,
    palette: currentTheme(),
    cover: state.target?.entry?.thumb || null,
    gameName: overlayDemo() ? 'Preview' : (state.target?.entry?.name || state.target?.game?.name || ''),
    demo: overlayDemo(),
  });
}

// ------------------------------------------------------------------ target game
function pickTarget() {
  const S = settings.get();
  const fg = helper.last?.fg;
  const active = pm.activeProcesses(OS === 'win' ? 1500 : 3000);
  const blocked = (name) => S.blocklist.includes(String(name || '').toLowerCase());
  let pid = null;
  if (fg && !fg.minimized && active.has(fg.pid) && !blocked(active.get(fg.pid).app)) pid = fg.pid;
  else if (!S.general.hideWhenUnfocused && state.target && active.has(state.target.pid)) pid = state.target.pid;
  else if (OS === 'linux' && !fg) {
    // No X11 window has focus. A game without any X11 window runs natively on Wayland, which doesn't say what is
    // focused: show the overlay for it. One that has an X11 window is simply in the background.
    const wins = helper.last?.windowPids || [];
    const native = [...active.values()].filter((p) => !blocked(p.app) && !wins.includes(p.pid)).sort((a, b) => b.rate - a.rate)[0];
    if (native) pid = native.pid;
  } else if (OS === 'win' && pm.status.state !== 'running' && fg && !fg.minimized && coversDisplay(fg)) pid = fg.pid; // no frame data: sensors-only overlay for fullscreen apps
  if (pid !== (state.target?.pid ?? null)) setTarget(pid, active.get(pid)?.app, fg?.title);
  return active;
}

function coversDisplay(fg) {
  const r = toDip(fg);
  const b = screen.getDisplayMatching(r).bounds;
  return r.x <= b.x + 2 && r.y <= b.y + 2 && r.x + r.width >= b.x + b.width - 2 && r.y + r.height >= b.y + b.height - 2;
}

async function setTarget(pid, appName, title) {
  if (state.target?.detectTimer) clearInterval(state.target.detectTimer);
  if (!pid) { state.target = null; pushConfig(); return; }
  const t = { pid, app: appName, info: null, game: null, entry: null, detection: null, disabled: false };
  state.target = t;
  state.fpsHistory = [];
  state.rtss.checkedAt = 0;
  pm.resetGraph(pid);

  // A hung or just-starting process can fail the path query; retry briefly before giving up.
  let info = (await helper.procInfo(pid)) || {};
  for (let i = 0; i < 3 && !info.path && state.target === t; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    info = (await helper.procInfo(pid)) || {};
  }
  if (state.target !== t) return;
  t.info = info;
  t.game = identify({ ...info, title, app: appName });
  const exeName = path.basename(info.path || appName || '').toLowerCase();
  // System apps, launchers and the "never a game" list: no overlay, no game entry, no detection.
  const notAGame = isNonGameExe(info.path || appName, settings.get().blocklist) || exeName === path.basename(process.execPath).toLowerCase();
  t.disabled = notAGame || !!settings.get().games[t.game.key]?.disabled;
  if (notAGame) { pushConfig(); return; }

  // Theme: cached instantly, otherwise fetched once (cover art lookup) and stored.
  const cached = themes.get(t.game.key);
  if (cached) { t.entry = cached; themes.touch(t.game.key); }
  pushConfig();
  // Without an exe path there's no stable identity, so don't create a game entry (it would be named
  // after a window title such as "Client (Not Responding)").
  if ((!cached || !cached.theme) && info.path) {
    themes.resolve(t.game, { online: settings.get().theme.onlineLookup }).then((entry) => {
      if (state.target === t) { t.entry = entry; pushConfig(); }
      sendSettings('games:changed');
    });
  }

  const runDetect = async () => {
    if (state.target !== t || !info.path) return;
    try { t.detection = await detector.detect(pid, info.path, helper.last?.gpu?.name || ''); } catch (e) { console.error('detect', e); }
    // The game refused module inspection: remember it, so the OptiScaler page treats it as protected.
    if (t.detection && t.detection.method !== 'modules') opti?.markProtected(info.path);
  };
  runDetect();
  t.detectTimer = setInterval(runDetect, 10000); // upscalers often load only once a level starts
}

// ------------------------------------------------------------------ main loop
function computeFrame() {
  const S = settings.get();
  const active = pickTarget();
  const t = state.target;
  const tick = helper.last || {};
  let fps = null;

  if (t) {
    const fgDet = t.detection?.fg;
    let fgHint = fgDet ? { library: fgDet.label, loaded: fgDet.state !== 'idle' } : null;
    // Where the frame-gen library can't be seen, a multiplier chosen by hand is still taken at its word.
    if (!fgHint && OS !== 'win' && +S.framegen.inGameMultiplier >= 2) fgHint = { library: 'Frame gen', loaded: true };
    fps = pm.stats(t.pid, {
      fpsWindowMs: S.stats.fpsWindowMs, lowWindowSec: S.stats.lowWindowSec, fgHint, multiplierSetting: S.framegen.inGameMultiplier,
      frametimeSource: S.stats.frametimeSource,
    });
    // Lossless Scaling presents its own window: its rate is what you see, the game's is what's rendered.
    if (fps && S.framegen.detectLosslessScaling) {
      for (const p of active.values()) {
        if (!/^losslessscaling/i.test(p.app || '')) continue;
        const ls = pm.stats(p.pid, { fpsWindowMs: S.stats.fpsWindowMs, lowWindowSec: S.stats.lowWindowSec });
        if (ls && fps.presentFps > 0 && ls.displayedFps > fps.presentFps * 1.3) {
          Object.assign(fps, {
            renderedFps: fps.presentFps, displayedFps: ls.displayedFps, frametimeMs: 1000 / ls.displayedFps,
            low1Fps: ls.low1Fps, frames: ls.frames,
            fg: { active: true, multiplier: +(ls.displayedFps / fps.presentFps).toFixed(2), source: 'lossless', name: 'Lossless Scaling' },
          });
        }
      }
    }
    if (fps) fps.fg.available = fgDet ? fgDet.label : null;
  }
  state.lastStats = fps;
  // Developer aid: SUPERLAY_FG_LOG=<file> records every frame-gen decision (off unless the variable is set).
  if (process.env.SUPERLAY_FG_LOG && t) {
    const chains = [...pm.chains.values()].filter((c) => c.pid === t.pid).map((c) => c.rows.length);
    fs.appendFile(process.env.SUPERLAY_FG_LOG, `${JSON.stringify({
      t: Date.now(), app: t.app, disp: fps && +fps.displayedFps.toFixed(1), rend: fps && +fps.renderedFps.toFixed(1),
      fg: fps?.fg, typeCol: fps?.frameTypeColumn, chains, hint: t.detection?.fg?.label || null, pmNow: Math.round(pm.now),
    })}\n`, () => {});
  }
  if (fps && fps.displayedFps > 0) {
    const now = Date.now();
    state.fpsHistory.push({ t: now, displayed: fps.displayedFps, rendered: fps.renderedFps });
    while (state.fpsHistory.length && state.fpsHistory[0].t < now - 30000) state.fpsHistory.shift();
  }
  refreshRtssCap();

  const inGame = !!t && !t.disabled && (!!fps || (OS === 'win' && pm.status.state !== 'running'));
  const visible = state.demo || state.editing || (state.userVisible && (S.general.showOnlyInGames ? inGame : true));
  setOverlayShown(visible);
  if (t && inGame && state.session?.pid !== t.pid) state.session = { pid: t.pid, since: Date.now() };
  if (!overlayWin || !visible) return;
  placeOverlay();
  if (overlayDemo()) return; // the overlay generates its own demo frames; real ones would interleave and flicker

  const det = t?.detection;
  const cap = state.rtss.running && state.rtss.cap?.limit > 0 ? state.rtss.cap : null;
  overlayWin.webContents.send('overlay:frame', {
    fps,
    limiter: cap ? { limit: cap.limit, mode: cap.mode } : null,
    upscaler: det?.upscaler ? { label: det.upscaler.label, model: det.upscaler.model, confidence: det.upscaler.confidence, opti: !!det.optiscaler } : null,
    gpu: tick.gpu || null,
    cpu: tick.cpu,
    ram: tick.ramTotal ? { used: tick.ramUsed, total: tick.ramTotal } : null,
    gameGpu: tick.fgGpu || null,
    session: state.session && t && state.session.pid === t.pid ? { since: state.session.since } : null,
  });
}

function setOverlayShown(v) {
  if (!overlayWin) return;
  if (v === state.shown) return;
  state.shown = v;
  overlayWin.webContents.send('overlay:visible', v);
  clearTimeout(state.hideTimer);
  if (v) {
    placeOverlay(true);
    overlayWin.showInactive();
    overlayWin.setAlwaysOnTop(true, 'screen-saver');
  } else {
    // Let the exit animation play, then really hide so DWM can return the game to independent flip.
    state.hideTimer = setTimeout(() => { if (!state.shown && overlayWin) overlayWin.hide(); }, 450);
  }
}

function placeOverlay(force = false) {
  if (!overlayWin) return;
  const fg = helper.last?.fg;
  let display = screen.getPrimaryDisplay();
  if (state.target && fg && fg.w > 0 && !state.demo) {
    display = screen.getDisplayMatching(toDip(fg));
  }
  const nb = { ...display.bounds };
  const lb = state.lastBounds;
  if (force || !lb || lb.x !== nb.x || lb.y !== nb.y || lb.width !== nb.width || lb.height !== nb.height) {
    overlayWin.setBounds(nb);
    state.lastBounds = nb;
  }
}

// The graph gets new frame times every 100 ms, independent of the (slower) number refresh.
function pushGraphFrames() {
  const t = state.target;
  if (!overlayWin || !state.shown || !t || overlayDemo() || !fnOn('graph')) return;
  const g = pm.graphFrames(t.pid);
  if (g && g.frames.length) overlayWin.webContents.send('overlay:frames', g);
}

function startLoop() {
  clearInterval(loopTimer);
  loopTimer = setInterval(computeFrame, Math.max(100, settings.get().overlay.updateMs));
  clearInterval(state.graphTimer);
  state.graphTimer = setInterval(pushGraphFrames, 100);
  clearInterval(state.houseTimer);
  state.houseTimer = setInterval(() => {
    pm.housekeeping();
    // Some games re-assert topmost on focus changes; take it back.
    if (overlayWin && state.shown) overlayWin.setAlwaysOnTop(true, 'screen-saver');
  }, 3000);
}

// ------------------------------------------------------------------ PresentMon
function vendorDirs() {
  return [path.join(process.resourcesPath || '', 'vendor'), path.join(app.getAppPath(), 'vendor'), path.join(app.getPath('userData'), 'vendor')];
}

function startPresentMon() {
  if (OS !== 'win') { pm.start(); return; }
  const S = settings.get();
  pm.start(PresentMon.locate(S.presentmon.path, vendorDirs()), S.presentmon.extraArgs);
}

// Installs/updates of PresentMon and RTSS live in components.js.
async function componentAct(id, action) {
  const res = await components.act(id, action);
  if (id === 'rtss') await refreshRtssStatus();
  sendSettings('components:changed');
  return res;
}

function relaunchElevated() {
  if (OS !== 'win') return;
  const args = process.argv.slice(1).map((a) => `'${a.replace(/'/g, "''")}'`).join(',');
  const cmd = `Start-Process -FilePath '${process.execPath.replace(/'/g, "''")}'${args ? ` -ArgumentList ${args}` : ''} -Verb RunAs`;
  app.releaseSingleInstanceLock();
  const p = spawn('powershell.exe', ['-NoProfile', '-Command', cmd], { windowsHide: true });
  p.on('exit', (code) => {
    if (code === 0) app.quit();
    else app.requestSingleInstanceLock(); // user declined UAC
  });
}

// ------------------------------------------------------------------ RTSS frame limiter
const exeOf = (t) => (t?.info?.path ? path.basename(t.info.path) : t?.app || null);

async function refreshRtssStatus() {
  state.rtss.install = await rtss.locate();
  state.rtss.running = state.rtss.install ? await rtss.isRunning() : false;
  state.rtss.checkedAt = 0;
}

/** Re-reads the current game's cap from its RTSS profile every few seconds (cheap file read). */
function refreshRtssCap(force = false) {
  const R = state.rtss;
  if (!R.install) { R.cap = null; return; }
  if (!force && Date.now() - R.checkedAt < 5000) return;
  R.checkedAt = Date.now();
  const exe = exeOf(state.target);
  R.cap = exe ? rtss.readProfile(R.install.dir, exe) : null;
}

function gameRefreshRate() {
  const fg = helper.last?.fg;
  let display = screen.getPrimaryDisplay();
  if (state.target && fg && fg.w > 0) display = screen.getDisplayMatching(toDip(fg));
  return Math.round(display.displayFrequency || 0);
}

function sustainedFps(field) {
  const v = state.fpsHistory.map((h) => h[field]).filter((x) => x > 0).sort((a, b) => a - b);
  if (v.length < 20) return 0; // need ~5 s of data
  return v[Math.floor(v.length * 0.1)];
}

async function rtssStatus(exeOverride) {
  if (!state.rtss.install || !state.rtss.checkedStatusAt || Date.now() - state.rtss.checkedStatusAt > 5000) {
    await refreshRtssStatus();
    state.rtss.checkedStatusAt = Date.now();
  }
  const R = state.rtss;
  const exe = exeOverride || exeOf(state.target);
  const fg = state.lastStats?.fg || null;
  const driverFg = fg?.active && fg.source === 'frame-type';
  const refresh = gameRefreshRate();
  const rec = rtss.recommendCap({
    refresh, vrr: settings.get().limiter.vrr, fg,
    sustainedFps: sustainedFps(driverFg ? 'rendered' : 'displayed'),
  });
  return {
    installed: !!R.install,
    version: R.install?.version || '',
    running: R.running,
    elevated: !!helper.last?.admin,
    brokerReady: rtss.brokerReady(),
    exe,
    isCurrentGame: !!exe && exe === exeOf(state.target),
    profile: R.install && exe ? rtss.readProfile(R.install.dir, exe) : null,
    refresh,
    recommendation: rec,
    games: themes.list().filter((g) => g.exe).map((g) => ({ exe: path.basename(g.exe), name: g.name })),
  };
}

async function rtssApply(exe, limit, mode) {
  if (!state.rtss.install) await refreshRtssStatus();
  if (!state.rtss.install) return { ok: false, message: 'RTSS is not installed.' };
  if (!exe) return { ok: false, message: 'No game selected.' };
  const res = await rtss.applyCap(state.rtss.install.dir, exe, { limit: Math.max(0, +limit || 0), mode }, !!helper.last?.admin);
  refreshRtssCap(true);
  return { ...res, profile: rtss.readProfile(state.rtss.install.dir, exe) };
}

// ------------------------------------------------------------------ OptiScaler
function gpuVendor() {
  const n = helper.last?.gpu?.name || '';
  return /nvidia|geforce|rtx|gtx/i.test(n) ? 'nvidia' : /amd|radeon/i.test(n) ? 'amd' : /intel|arc/i.test(n) ? 'intel' : '';
}

// ------------------------------------------------------------------ installed-games library
/** The game the limiter page means by an exe name (rtss.js keys its profiles by name; MangoHud also needs the Steam id). */
function gameOfExe(exe) {
  const same = (p) => !!p && path.basename(p).toLowerCase() === String(exe).toLowerCase();
  const t = state.target;
  const g = knownGames().find((k) => same(k.exe));
  const live = t && (same(t.info?.path) || same(t.app));
  return { exe, appId: g?.appId && (g.store === 'steam' || /[\\/]steamapps[\\/]/i.test(g.exe)) ? g.appId : null, pid: live ? t.pid : null };
}

async function rescanLibrary() {
  if (state.library.scanning) return state.library.scanning;
  state.library.scanning = (async () => {
    const seen = themes.list().map((g) => g.exe).filter(Boolean);
    try { state.library.games = await scanLibrary(seen); } catch (e) { console.error('library scan', e); }
    state.library.scannedAt = Date.now();
    sendSettings('opti:changed');
    themeLibrary();
  })().finally(() => { state.library.scanning = null; });
  return state.library.scanning;
}

/** Fetch cover-art themes for newly found games, one at a time so a big library doesn't flood the network. */
async function themeLibrary() {
  if (state.library.theming || !settings.get().theme.onlineLookup) return;
  state.library.theming = true;
  try {
    for (const g of state.library.games) {
      if (themes.get(g.key)?.theme) continue;
      await themes.resolve({ key: g.key, exe: g.exe, name: g.name, steamAppId: g.appId }, { online: true }).catch(() => {});
      sendSettings('games:changed');
      sendSettings('opti:changed');
    }
  } finally { state.library.theming = false; }
}

/** Installed games (store records) merged with games SuperLay has seen running. */
function knownGames() {
  const byKey = new Map();
  const blocklist = settings.get().blocklist;
  const add = (g) => { if (g.exe && !byKey.has(g.key) && !isNonGameExe(g.exe, blocklist) && fs.existsSync(g.exe)) byKey.set(g.key, g); };
  const t = state.target;
  if (t?.game?.key && t.info?.path) add({ key: t.game.key, name: t.entry?.name || t.game.name, exe: t.info.path });
  for (const g of state.library.games) add({ key: g.key, name: g.name, exe: g.exe, store: g.store, appId: g.appId });
  // Games seen running but not in any store record (or living outside a store's folder).
  const libDirs = state.library.games.map((g) => `${g.dir.toLowerCase()}\\`);
  for (const g of themes.list()) {
    if (!g.exe || libDirs.some((d) => g.exe.toLowerCase().startsWith(d))) continue;
    add({ key: g.key, name: g.name, exe: g.exe });
  }
  return [...byKey.values()].map((g) => {
    const th = themes.get(g.key);
    return { ...g, name: th?.name || g.name, thumb: th?.thumb || null, appId: g.appId || th?.appId || null };
  }).sort((a, b) => a.name.localeCompare(b.name));
}

/** Writes SuperLay's OptiScaler options for one game into its OptiScaler.ini. */
function optiApply(game) {
  const S = settings.get();
  const menu = S.optiscaler.menu;
  const palette = menu.style === 'game' ? gameTheme(game.key) : menu.style === 'superlay' ? superlayTheme() : null;
  return optiConfig.applyToDir(path.dirname(game.exe), S.games[game.key]?.opti, menu, palette);
}

/** Saves one game's options (patch null = back to defaults) and writes them into its ini. */
async function optiConfigure(key, patch) {
  const game = knownGames().find((g) => g.key === key);
  if (!game) return { ok: false, message: 'Game not found.' };
  const cur = settings.get().games[key] || {};
  // settings.set merges, so "reset" writes every default explicitly.
  settings.set({ games: { [key]: { ...cur, opti: patch === null ? { ...optiConfig.GAME_DEFAULTS } : { ...(cur.opti || {}), ...patch }, ...(patch === null || patch.fg ? { optiNote: null } : {}) } } });
  fgWatch.delete(key);   // a new frame-gen choice gets a fresh check
  try {
    const applied = optiApply(game);
    return { ok: true, applied, running: state.target?.info?.path?.toLowerCase() === game.exe.toLowerCase() };
  } catch (e) { return { ok: false, message: `Couldn't write OptiScaler.ini: ${e.message}` }; }
}

/** Menu options apply to every game that has OptiScaler. */
async function optiMenu(patch) {
  settings.set({ optiscaler: { menu: { ...settings.get().optiscaler.menu, ...patch } } });
  let applied = 0;
  for (const g of knownGames()) {
    try { if (optiApply(g)) applied++; } catch { /* folder not writable; reported when that game is configured */ }
  }
  return { ok: true, applied };
}

/**
 * Safety net for OptiScaler frame generation set from SuperLay: it hooks the game's swapchain from the first
 * frame, and with some games (or other mods) the game then never shows a picture. If a game with such a setting
 * runs for FG_HANG_MS without presenting a single frame, frame gen goes back to OptiScaler's default (off),
 * so the next start works, and the user is told.
 */
const FG_HANG_MS = 75000;
const fgWatch = new Map();   // game key -> { since, presented, reverted }
let fgWatchBusy = false;
async function fgWatchdog() {
  if (fgWatchBusy) return;
  fgWatchBusy = true;
  try {
    const S = settings.get();
    const risky = pm.status.state !== 'running' ? [] : knownGames().filter((g) => {
      const fg = S.games[g.key]?.opti?.fg;
      return fg && fg !== 'default' && fg !== 'off';
    });
    for (const k of [...fgWatch.keys()]) if (!risky.some((g) => g.key === k)) fgWatch.delete(k);
    if (!risky.length) return;
    const mapped = await helper.mapped(risky.map((g) => g.exe));
    const presenting = new Set([...pm.activeProcesses(6000).values()].map((p) => String(p.app || '').toLowerCase()));
    risky.forEach((g, i) => {
      const running = mapped?.files?.[i]?.state === 'loaded';
      const w = optiConfig.fgHangStep(fgWatch.get(g.key), { running, presenting: presenting.has(path.basename(g.exe).toLowerCase()), now: Date.now(), limitMs: FG_HANG_MS });
      if (w) fgWatch.set(g.key, w); else fgWatch.delete(g.key);
      if (!w?.revertNow) return;
      const cur = settings.get().games[g.key] || {};
      const was = cur.opti.fg;
      settings.set({ games: { [g.key]: { ...cur, opti: { ...cur.opti, fg: 'default' }, optiNote: { at: Date.now(), kind: 'fg-hang', was } } } });
      try { optiApply(g); } catch (e) { console.error('fg revert', e); }
      const name = themes.get(g.key)?.name || g.name;
      try {
        new Notification({ title: `${name}: frame generation turned off`, body: 'The game showed no picture with OptiScaler frame generation on. Close it and start it again.' }).show();
      } catch { /* notifications unavailable */ }
      sendSettings('opti:changed');
    });
  } catch (e) {
    console.error('fg watchdog', e);
  } finally { fgWatchBusy = false; }
}

async function optiStatus({ checkUpdates = false } = {}) {
  const cached = opti.cachedPackage();
  const latest = checkUpdates ? await opti.latest(false) : opti.latestInfo;
  const games = await Promise.all(knownGames().map(async (g) => {
    let status;
    try { status = await opti.gameStatus(g); } catch (e) { status = { state: 'error', error: e.message }; }
    const running = state.target?.info?.path?.toLowerCase() === g.exe.toLowerCase();
    return { ...g, running, ...status, busy: opti.busy[g.key] || null, opti: { ...optiConfig.GAME_DEFAULTS, ...(settings.get().games[g.key]?.opti || {}) }, optiNote: settings.get().games[g.key]?.optiNote || null };
  }));
  return {
    package: { version: cached?.version || '', latest: latest?.version || '', updateAvailable: !!(cached && latest?.version && latest.version !== cached.version), busy: opti.busy.package || null },
    vendor: gpuVendor(),
    gpuName: helper.last?.gpu?.name || '',
    menu: settings.get().optiscaler.menu,
    rtssInstalled: !!state.rtss.install,
    library: { scanning: !!state.library.scanning, scannedAt: state.library.scannedAt, stores: [...new Set(state.library.games.map((g) => g.store))] },
    games,
  };
}

async function optiAct(key, action, opts = {}) {
  const busyKey = action === 'download' ? 'package' : key;
  if (opti.busy[busyKey]) return { ok: false, message: 'Already in progress.' };
  opti.busy[busyKey] = action;
  sendSettings('opti:changed');
  try {
    if (action === 'download') return { ok: true, ...(await opti.downloadPackage()) };
    const game = knownGames().find((g) => g.key === key);
    if (!game) return { ok: false, message: 'Game not found.' };
    if (action === 'folder') { await shell.openPath(path.dirname(game.exe)); return { ok: true }; }
    let res;
    if (action === 'install' || action === 'update') res = await opti.install(game, { proxy: opts.proxy || 'auto', vendor: gpuVendor(), allowRisk: !!opts.allowRisk });
    if (res && (action === 'install' || action === 'update')) { try { optiApply(game); } catch { /* OptiScaler's defaults still work */ } }
    // Managed installs are undone exactly; anything else (manual install, lost record) is cleaned up safely.
    else if (action === 'remove') res = await opti.removeUnmanaged(game);
    else return { ok: false, message: 'Unknown action.' };
    if (state.target?.game?.key === key) state.target.detection = null; // re-detect upscaler on next pass
    return { ok: true, ...res };
  } catch (e) {
    return { ok: false, message: e.message };
  } finally {
    delete opti.busy[busyKey];
    sendSettings('opti:changed');
    sendSettings('components:changed');
  }
}

// ------------------------------------------------------------------ hotkeys, tray
// ------------------------------------------------------------------ music controls
const media = platform.createMedia();
let lastMedia = null;

async function mediaAction(kind) {
  const res = await media[kind]();
  if (!res) return;
  lastMedia = res;
  // Show the track on the overlay (only while it's visible: outside a game you can see your player).
  if (overlayWin && state.shown && settings.get().media.showToast) {
    overlayWin.webContents.send('overlay:media', { ...res, toast: kind });
  }
}

// "Now playing" chip: refresh every few seconds while the overlay is up and the chip is enabled.
setInterval(async () => {
  if (!settings || !fnOn('music') || !overlayWin || !state.shown) return;
  const res = await media.state();
  if (!res) return;
  lastMedia = res;
  overlayWin.webContents.send('overlay:media', res);
}, 3000);

function registerHotkeys() {
  globalShortcut.unregisterAll();
  const H = settings.get().hotkeys;
  hotkeyFailures = [];
  const reg = (acc, fn, name) => {
    if (!acc) return;
    try { if (!globalShortcut.register(acc, fn)) hotkeyFailures.push(name); } catch { hotkeyFailures.push(name); }
  };
  reg(H.toggleOverlay, () => { state.userVisible = !state.userVisible; refreshTray(); }, 'toggleOverlay');
  reg(H.arrangeTiles, () => setEditing(!state.editing), 'arrangeTiles');
  reg(H.openSettings, openSettings, 'openSettings');
  if (settings.get().media.enabled) {
    reg(H.mediaPlayPause, () => mediaAction('playPause'), 'mediaPlayPause');
    reg(H.mediaNext, () => mediaAction('next'), 'mediaNext');
    reg(H.mediaPrev, () => mediaAction('prev'), 'mediaPrev');
  }
}

// Arrange mode: the overlay takes keyboard + mouse so tiles can be dragged; Done/Esc hands them back to the game.
function setEditing(on) {
  if (!overlayWin || on === state.editing) return;
  state.editing = on;
  pushConfig();
  computeFrame();
  overlayWin.webContents.send('overlay:edit', on);
  overlayWin.setIgnoreMouseEvents(!on);
  overlayWin.setFocusable(on);
  if (on) {
    overlayWin.showInactive(); overlayWin.focus();
    if (OS === 'linux') helper.focusOverlay(overlayWin.getNativeWindowHandle());
  } else overlayWin.blur();
  sendSettings('tiles:editing', on);
  refreshTray();
}

function refreshTray() {
  if (!tray) return;
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'SuperLay', enabled: false },
    { type: 'separator' },
    { label: 'Show overlay', type: 'checkbox', checked: state.userVisible, click: (i) => { state.userVisible = i.checked; } },
    { label: 'Arrange overlay', click: () => setEditing(true) },
    { label: 'Settings…', click: openSettings },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() },
  ]));
}

function sendSettings(channel, payload) { if (settingsWin) settingsWin.webContents.send(channel, payload); }

// ------------------------------------------------------------------ IPC
function diagnostics() {
  const t = state.target;
  const tick = helper.last || {};
  const procs = [...pm.activeProcesses(1500).values()].sort((a, b) => b.rate - a.rate).slice(0, 8);
  return {
    presentmon: pm.status,
    helper: state.helperStatus,
    admin: !!tick.admin,
    perfLogUser: !!tick.perfLogUser,
    gpu: tick.gpu || null,
    cpu: tick.cpu,
    foreground: tick.fg || null,
    hotkeyFailures,
    processes: procs,
    target: t ? {
      pid: t.pid, app: t.app, exe: t.info?.path, name: t.entry?.name || t.game?.name, key: t.game?.key, disabled: t.disabled,
      detection: t.detection,
      stats: state.lastStats && { ...state.lastStats, frames: undefined },
    } : null,
  };
}

function setupIpc() {
  ipcMain.on('overlay:endEdit', (_e, edit) => {
    if (Array.isArray(edit?.panels)) {
      const { sizes, style, lastFns } = edit;
      settings.set({ overlay: { panels: Panels.normalize(edit.panels), sizes: sizes || {}, style: style === 'separate' ? 'separate' : 'connected', lastFns: lastFns || null } });
    }
    setEditing(false);
  });
  ipcMain.handle('tiles:edit', (_e, on) => { setEditing(!!on); return state.editing; });

  ipcMain.handle('settings:get', () => ({
    settings: settings.get(),
    defaults: DEFAULTS,
    presets: Object.fromEntries(Object.keys(PRESETS).map((k) => [k, presetTheme(k)])),
    version: app.getVersion(),
    glass: GLASS,
    platform: { ...platform.INFO, runner: pm.runner || null },
  }));
  ipcMain.handle('settings:set', (_e, patch) => settings.set(patch));
  ipcMain.handle('settings:reset', (_e, section) => settings.reset(section));
  ipcMain.handle('theme:preview', (_e, { mode, preset, customAccent }) => (
    mode === 'custom' ? customTheme(customAccent) : mode === 'preset' ? presetTheme(preset) : currentTheme()
  ));

  ipcMain.handle('games:list', () => themes.list().map((g) => ({ ...g, ...(settings.get().games[g.key] || {}) })));
  ipcMain.handle('games:update', (_e, key, patch) => {
    settings.set({ games: { [key]: { ...(settings.get().games[key] || {}), ...patch } } });
    if (state.target?.game?.key === key) state.target.disabled = !!settings.get().games[key].disabled;
    pushConfig();
    return true;
  });
  ipcMain.handle('games:refetch', async (_e, key) => {
    const g = themes.get(key);
    if (!g) return null;
    const entry = await themes.resolve({ key, exe: g.exe, name: g.name, steamAppId: g.appId }, { online: true, force: true });
    if (state.target?.game?.key === key) { state.target.entry = entry; pushConfig(); }
    return entry;
  });
  ipcMain.handle('games:forget', (_e, key) => { themes.forget(key); return true; });

  ipcMain.handle('diag:get', diagnostics);
  ipcMain.handle('components:status', (_e, opts) => components.status(opts || {}));
  ipcMain.handle('components:act', (_e, id, action) => (id === 'optiscaler' ? optiAct(null, 'download') : componentAct(id, action)));
  ipcMain.handle('opti:status', (_e, opts) => optiStatus(opts || {}));
  ipcMain.handle('opti:act', (_e, key, action, opts) => optiAct(key, action, opts || {}));
  ipcMain.handle('opti:configure', (_e, key, patch) => optiConfigure(key, patch));
  ipcMain.handle('opti:menu', (_e, patch) => optiMenu(patch || {}));
  ipcMain.handle('library:rescan', async () => { await rescanLibrary(); return state.library.games.length; });
  ipcMain.handle('pm:browse', async () => {
    const r = await dialog.showOpenDialog(settingsWin, { title: 'Locate PresentMon', filters: [{ name: 'PresentMon', extensions: ['exe'] }], properties: ['openFile'] });
    if (r.canceled || !r.filePaths[0]) return null;
    settings.set({ presentmon: { path: r.filePaths[0] } });
    startPresentMon();
    return r.filePaths[0];
  });
  ipcMain.handle('pm:restart', () => { startPresentMon(); return true; });
  ipcMain.handle('app:relaunchAdmin', () => { relaunchElevated(); return true; });
  ipcMain.handle('app:copyRunner', () => { if (pm.runner) clipboard.writeText(`"${pm.runner}" %command%`); return !!pm.runner; });
  ipcMain.handle('app:openData', () => shell.openPath(app.getPath('userData')));
  ipcMain.handle('app:openUrl', (_e, url) => { if (/^https:\/\/(github\.com|store\.steampowered\.com)\//.test(url)) shell.openExternal(url); });
  ipcMain.handle('overlay:demo', (_e, on) => { state.demo = !!on; pushConfig(); return state.demo; });
  ipcMain.handle('rtss:status', (_e, exe) => rtssStatus(exe));
  ipcMain.handle('rtss:apply', (_e, { exe, limit, mode }) => rtssApply(exe, limit, mode));
  ipcMain.handle('media:state', () => media.state());
  ipcMain.handle('media:act', (_e, kind) => (['playPause', 'next', 'prev'].includes(kind) ? media[kind]() : null));
  ipcMain.handle('hotkeys:pause', (_e, paused) => { if (paused) globalShortcut.unregisterAll(); else registerHotkeys(); return hotkeyFailures; });
}

// ------------------------------------------------------------------ README screenshots (npm run shots)
async function captureShots(dir) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  fs.mkdirSync(dir, { recursive: true });
  openSettings();
  const wc = settingsWin.webContents;
  await new Promise((r) => wc.once('did-finish-load', r));
  await wait(3000);
  const shot = async (name) => fs.writeFileSync(path.join(dir, `${name}.png`), (await wc.capturePage()).toPNG());
  const original = structuredClone(settings.get().overlay);
  // Shots use the expanded sidebar whatever you prefer; it's put back at the end.
  const navWas = !!settings.get().ui?.navCollapsed;
  if (navWas) { await wc.executeJavaScript(`document.querySelector('#navCollapse').click()`); await wait(600); }
  // The README shows the Games and OptiScaler pages: only games with real cover art / from Steam, not whatever
  // odd exes ran on this PC.
  await wc.executeJavaScript(`(() => { const strip = () => document.querySelectorAll('#games .game').forEach((g) => { if (/App icon|no art/i.test(g.textContent)) g.remove(); }) || document.querySelectorAll('#optiGames .og').forEach((g) => { if (!/\\bSteam\\b/i.test(g.textContent)) g.remove(); }); for (const id of ['games', 'optiGames']) new MutationObserver(strip).observe(document.getElementById(id), { childList: true, subtree: true }); strip(); return 1; })()`);
  // Diagnostics is left out on purpose: it shows local paths and running processes.
  for (const page of ['home', 'overlay', 'metrics', 'themes', 'framegen', 'limiter', 'optiscaler', 'components', 'games']) {
    await wc.executeJavaScript(`document.querySelector('#nav [data-page="${page}"]').click()`);
    await wait(page === 'components' || page === 'optiscaler' ? 9000 : 2000); // these check GitHub/winget for updates
    await shot(page);
  }
  await wc.executeJavaScript(`document.querySelector('#nav [data-page="overlay"]').click(); document.querySelector('#navCollapse').click()`);
  await wait(2000);
  await shot('overlay-collapsed');
  await wc.executeJavaScript(`document.querySelector('#navCollapse').click()`);
  if (navWas) { await wait(600); await wc.executeJavaScript(`document.querySelector('#navCollapse').click()`); }

  // The real overlay window in demo mode: the connected bar, separate tiles, then a mix placed around the screen.
  const crop = async (name, rect) => fs.writeFileSync(path.join(dir, `${name}.png`), (await overlayWin.webContents.capturePage(rect)).toPNG());
  state.demo = true;
  const bar = Panels.DEFAULT_PANELS();
  settings.set({ overlay: { panels: bar, position: 'top-left', flow: 'row', scale: DEFAULTS.overlay.scale, opacity: DEFAULTS.overlay.opacity, glass: true, sizes: Object.fromEntries(Panels.IDS.map((id) => [id, 1])) } });
  await wait(3500);
  await crop('overlay-bar', { x: 0, y: 0, width: 1280, height: 90 });
  settings.set({ overlay: { panels: Panels.separate(bar) } });
  await wait(3500);
  await crop('overlay-separate', { x: 0, y: 0, width: 1800, height: 90 });
  const at = (ax, ay, x, y) => ({ ax, ay, x, y });
  settings.set({ overlay: { panels: [
    { id: 'a', fns: ['fps', 'graph', 'frametime', 'low1'], dir: 'row', pos: at('l', 't', 12, 12) },
    { id: 'b', fns: ['clock'], dir: 'row', pos: at('c', 't', 0, 12) },
    { id: 'c', fns: ['gpuLoad', 'gpuTemp', 'vram', 'cpuLoad', 'ram'], dir: 'column', pos: at('r', 't', 12, 12) },
    { id: 'd', fns: ['upscaler', 'fgname', 'cap'], dir: 'row', pos: at('l', 't', 12, 84) },
    { id: 'e', fns: ['game'], dir: 'row', pos: at('l', 'b', 12, 12) },
    { id: 'f', fns: ['music'], dir: 'row', pos: at('r', 'b', 12, 12) },
  ] } });
  await wait(3500);
  await crop('overlay-mixed', undefined);
  state.demo = false;
  settings.set({ overlay: original });
  await wait(300);
  app.quit();
}

// ------------------------------------------------------------------ start at sign-in
function setLaunchAtLogin(on) {
  if (OS !== 'linux') { app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] }); return; }
  const file = path.join(app.getPath('appData'), 'autostart', 'superlay.desktop');
  try {
    if (!on) { fs.rmSync(file, { force: true }); return; }
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // an AppImage runs from a temporary mount: start the AppImage itself
    fs.writeFileSync(file, `[Desktop Entry]\nType=Application\nName=SuperLay\nExec="${process.env.APPIMAGE || process.execPath}" --hidden\nX-GNOME-Autostart-enabled=true\n`);
  } catch (e) { console.error('autostart', e); }
}

// ------------------------------------------------------------------ boot
app.whenReady().then(() => {
  const dataDir = app.getPath('userData');
  const firstRun = !fs.existsSync(path.join(dataDir, 'settings.json'));
  settings = new Settings(dataDir);
  themes = new ThemeStore(dataDir);
  // Entries older versions created for non-games (the Windows desktop, launchers, window-title-only names).
  themes.prune((g) => !g.exe || isNonGameExe(g.exe, settings.get().blocklist));
  helper = platform.createHelper();
  pm = platform.createCapture(dataDir);
  rtss = platform.createLimiter(pm, gameOfExe);
  detector = new Detector(helper);
  opti = new OptiScaler({ net, dataDir, helper });
  components = new Components({
    net, shell, settings, dataDir, opti,
    vendorDirs, pmStatus: () => pm.status, stopPresentMon: () => pm.stop(false),
  });

  helper.on('status', (s) => { state.helperStatus = s; });
  pm.on('status', (s) => sendSettings('pm:status', s));
  helper.start(500);
  startPresentMon();
  refreshRtssStatus();
  setInterval(refreshRtssStatus, 15000);
  rescanLibrary();
  setInterval(rescanLibrary, 10 * 60 * 1000);
  if (platform.INFO.optiscaler) setInterval(fgWatchdog, 5000);
  if (settings.get().media.enabled) media.start(); // warm up so the first music hotkey is instant

  setupIpc();
  createOverlay();
  tray = new Tray(OS === 'mac' ? makeIcon(36, 2) : makeIcon(32));
  tray.setToolTip('SuperLay');
  tray.on('click', openSettings);
  refreshTray();
  registerHotkeys();
  startLoop();

  const S = settings.get();
  const shotsArg = process.argv.find((a) => a.startsWith('--shots='));
  if (!shotsArg) {
    setLaunchAtLogin(S.general.launchAtStartup);
    if (firstRun || (!S.general.startMinimized && !process.argv.includes('--hidden'))) openSettings();
  }

  settings.onChange((data, patch) => {
    if (patch.overlay?.updateMs) startLoop();
    if (patch.hotkeys || patch.media) registerHotkeys();
    if (patch.overlay?.panels && fnOn('music') && overlayWin) {
      media.state().then((res) => { if (res) overlayWin?.webContents.send('overlay:media', res); });
    }
    if (patch.presentmon) startPresentMon();
    if (patch.general && 'launchAtStartup' in patch.general) setLaunchAtLogin(data.general.launchAtStartup);
    pushConfig();
    sendSettings('settings:changed', data);
  });

  if (shotsArg) captureShots(path.resolve(shotsArg.slice(8)));
});

app.on('second-instance', openSettings);
app.on('window-all-closed', (e) => e?.preventDefault?.()); // keep running in the tray
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  pm?.stop(true);
  helper?.stop();
  media.stop();
});
