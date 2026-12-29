'use strict';
// Frame-statistics tests against synthetic PresentMon v2 CSV. Run: npm test
const assert = require('assert');
const { PresentMon } = require('../src/main/presentmon');

const HEADER = 'Application,ProcessID,SwapChainAddress,PresentRuntime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,FrameType,CPUStartTime,MsBetweenSimulationStart,MsPCLatency,MsBetweenPresents,MsBetweenAppStart,MsCPUBusy,MsCPUWait,MsGPULatency,MsGPUTime,MsGPUBusy,MsGPUWait,MsVideoBusy,MsAnimationError,AnimationTime,MsFlipDelay,MsAllInputToPhotonLatency,MsClickToPhotonLatency,MsUntilDisplayed,MsBetweenDisplayChange';

function row({ pid = 100, t, type = 'Application', between, display, sim = 'NA', gpu = 5, chain = '0x1' }) {
  const d = display === null ? 'NA' : display.toFixed(3);
  return `game.exe,${pid},${chain},DXGI,0,512,1,Hardware: Independent Flip,${type},${t.toFixed(3)},${sim},NA,${between.toFixed(3)},${between.toFixed(3)},1,1,1,${gpu},${gpu},0,0,0,0,0,NA,NA,${display === null ? 'NA' : '5'},${d}`;
}

function feed(pm, rows) { pm.onLine(HEADER); rows.forEach((r) => pm.onLine(row(r))); }
const near = (a, b, tol, msg) => assert.ok(Math.abs(a - b) <= tol, `${msg}: expected ≈${b}, got ${a}`);
let passed = 0;
function test(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }

test('plain 144 fps: displayed = rendered, no FG', () => {
  const pm = new PresentMon();
  const ft = 1000 / 144, rows = [];
  for (let i = 0; i < 600; i++) rows.push({ t: i * ft, between: ft, display: ft });
  feed(pm, rows);
  const s = pm.stats(100);
  near(s.displayedFps, 144, 0.5, 'displayed');
  near(s.renderedFps, 144, 0.5, 'rendered');
  assert.strictEqual(s.fg.active, false);
});

test('AFMF tagged frames: displayed 2×, rendered measured', () => {
  const pm = new PresentMon();
  const ft = 1000 / 240, rows = [];
  for (let i = 0; i < 1000; i++) rows.push({ t: i * ft, type: i % 2 ? 'AMD_AFMF' : 'Application', between: i % 2 ? 0 : ft * 2, display: ft });
  feed(pm, rows);
  const s = pm.stats(100);
  near(s.displayedFps, 240, 1, 'displayed');
  near(s.renderedFps, 120, 1, 'rendered');
  assert.strictEqual(s.fg.source, 'frame-type');
  assert.strictEqual(s.fg.name, 'AFMF');
  near(s.fg.multiplier, 2, 0.05, 'multiplier');
});

test('dropped presents are not counted as displayed frames', () => {
  const pm = new PresentMon();
  const ft = 1000 / 200, rows = [];
  // 200 presents/s, every other one dropped → screen shows 100 fps
  for (let i = 0; i < 800; i++) rows.push({ t: i * ft, between: ft, display: i % 2 ? null : ft * 2 });
  feed(pm, rows);
  const s = pm.stats(100);
  near(s.displayedFps, 100, 1, 'displayed');
  near(s.presentFps, 200, 1, 'present');
});

test('in-game FG with Reflex/PCL timing', () => {
  const pm = new PresentMon();
  const ft = 1000 / 180, rows = [];
  for (let i = 0; i < 900; i++) rows.push({ t: i * ft, between: ft, display: ft, sim: i % 2 ? '0' : (ft * 2).toFixed(3) });
  feed(pm, rows);
  const s = pm.stats(100, { fgHint: { library: 'DLSS 4 FG', loaded: true } });
  near(s.renderedFps, 90, 1, 'rendered');
  assert.strictEqual(s.fg.source, 'pcl');
});

test('in-game FG via GPU cadence needs several agreeing windows', () => {
  const pm = new PresentMon();
  const ft = 1000 / 160, rows = [];
  for (let i = 0; i < 2000; i++) rows.push({ t: i * ft, between: ft, display: ft, gpu: i % 2 ? 1.2 + (i % 5) * 0.05 : 9 + (i % 7) * 0.2 });
  feed(pm, rows);
  const hint = { fgHint: { library: 'FSR 3 FG', loaded: true } };
  let s;
  for (let k = 0; k < 2; k++) s = pm.stats(100, hint);
  assert.strictEqual(s.fg.active, false, 'should not trust one or two windows');
  s = pm.stats(100, hint);           // third agreeing window
  assert.strictEqual(s.fg.source, 'cadence');
  near(s.renderedFps, 80, 1, 'rendered');
});

test('cadence: Wuthering Waves rhythm (generated frames not free) and GPU-wait fallback', () => {
  // Heavy 6.6 ms / light 3.2 ms alternating: only ~2x apart, but a strict rhythm.
  const busy = Array.from({ length: 180 }, (_, i) => (i % 2 ? 3.2 + (i % 7) * 0.05 : 6.6 + (i % 5) * 0.05));
  assert.strictEqual(PresentMon.cadenceVote(busy), 2);
  // Light scene: busy converges (no usable rhythm) but GPU wait keeps a big split.
  const flatBusy = Array.from({ length: 180 }, (_, i) => 4.8 + ((i * 7) % 5) * 0.04);
  const wait = Array.from({ length: 180 }, (_, i) => (i % 2 ? 2.5 + (i % 3) * 0.1 : 0.1));
  assert.strictEqual(PresentMon.cadenceVote(flatBusy), 1);
  assert.strictEqual(PresentMon.cadenceVote(wait, { minRatio: 3, minShare: 0.9 }), 2);
  // 3x: heavy, light, light
  const triple = Array.from({ length: 180 }, (_, i) => (i % 3 === 0 ? 8 : 1));
  assert.strictEqual(PresentMon.cadenceVote(triple), 3);
  // Irregular bimodal noise (a browser's compositor) is not frame gen
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const noise = Array.from({ length: 180 }, () => (rnd() < 0.5 ? 0.3 : 1.5));
  assert.strictEqual(PresentMon.cadenceVote(noise), 0);   // unsure: never turns FG on, never forces it off
  // A dropped frame every few pairs breaks the strict rhythm: new FG isn't trusted, FG already on stays on.
  const hitchy = Array.from({ length: 180 }, (_, i) => (i % 2 ? 3.2 : 6.6)).map((v, i) => (i % 9 === 0 ? 6.6 : v));
  assert.strictEqual(PresentMon.cadenceVote(hitchy), 0);
  assert.strictEqual(PresentMon.cadenceVote(hitchy, { keep: 2 }), 2);
});

test('period vote: real Wuthering Waves capture with FSR 3 FG, every 1 s window', () => {
  const fx = require('./fixtures/wuwa-fsr3-fg.json');
  const windows = (xs, n) => Array.from({ length: Math.floor(xs.length / n) }, (_, i) => xs.slice(i * n, (i + 1) * n));
  for (const w of windows(fx.off, 120)) assert.strictEqual(PresentMon.periodVote(w), 1);   // 120 fps, FG off
  for (const w of windows(fx.on, 250)) assert.strictEqual(PresentMon.periodVote(w), 2);    // ~250 fps, FG 2x
  // the threshold vote was unsure on most of these, which kept the badge on "off"
  const unsure = windows(fx.on, 250).filter((w) => PresentMon.cadenceVote(w) !== 2).length;
  assert.ok(unsure >= 5);
  // through the smoothing: FG shows after a few windows and stays
  const pm = new PresentMon();
  const seen = windows(fx.on, 250).map((w) => pm.cadenceMultiplier(1, { busy: w, wait: [] }));
  assert.deepStrictEqual(seen.slice(2), seen.slice(2).map(() => 2));
  // synthetic: 3x and 4x periods, and irregular noise is never frame gen
  let seed = 11; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  assert.strictEqual(PresentMon.periodVote(Array.from({ length: 240 }, (_, i) => (i % 3 ? 2 : 6) + rnd())), 3);
  assert.strictEqual(PresentMon.periodVote(Array.from({ length: 240 }, (_, i) => (i % 4 ? 2 : 7) + rnd())), 4);
  for (let k = 0; k < 20; k++) assert.notStrictEqual(PresentMon.periodVote(Array.from({ length: 200 }, () => 3 + rnd() * 3)), 2);
});

test('FG library loaded but uniform GPU cadence → FG off', () => {
  const pm = new PresentMon();
  const ft = 1000 / 120, rows = [];
  for (let i = 0; i < 1200; i++) rows.push({ t: i * ft, between: ft, display: ft, gpu: 7 + (i % 9) * 0.1 });
  feed(pm, rows);
  let s;
  for (let k = 0; k < 6; k++) s = pm.stats(100, { fgHint: { library: 'FSR 3 FG', loaded: true } });
  assert.strictEqual(s.fg.active, false);
  near(s.renderedFps, 120, 1, 'rendered');
});

// Pattern measured in The Witcher 3 with OptiScaler FG: untagged generated frames (0 ms GPU busy) alternate with
// real frames (~7.3 ms), and Fakenvapi's Reflex markers arrive only ~3 times a second.
function witcherLike({ sims = true, until = 12000 } = {}) {
  const rows = [];
  for (let i = 0, t = 0; t < until; i++, t += 8.33) {
    const real = i % 2 === 0;
    rows.push({ t, between: 8.33, display: 8.33, gpu: real ? 7.3 : 0, sim: sims && real && i % 40 === 0 ? '16.7' : 'NA' });
  }
  return rows;
}
// Feeds rows as they'd arrive live and samples stats every 250 ms from `from` on.
function timeline(rows, from, opts) {
  const pm = new PresentMon();
  pm.onLine(HEADER);
  const out = [];
  let next = from;
  for (const r of rows) {
    pm.onLine(row(r));
    if (r.t >= next) { out.push(pm.stats(100, opts)); next += 250; }
  }
  return out;
}

test('untagged FG with sparse Reflex markers: steady ON, no flicker', () => {
  const tl = timeline(witcherLike(), 4000, { fgHint: { library: 'FSR 3 FG', loaded: true } });
  assert.ok(tl.every((s) => s.fg.active), `on in ${tl.filter((s) => s.fg.active).length}/${tl.length} updates`);
  assert.strictEqual(tl[tl.length - 1].fg.multiplier, 2);
  near(tl[tl.length - 1].renderedFps, 60, 1, 'rendered');
});

test('untagged FG without Reflex: 0 ms generated frames drive cadence detection', () => {
  const tl = timeline(witcherLike({ sims: false }), 4000, { fgHint: { library: 'FSR 3 FG', loaded: true } });
  const on = tl.filter((s) => s.fg.active);
  assert.ok(on.length >= tl.length - 5, `on in ${on.length}/${tl.length} updates`);
  assert.ok(on.every((s) => s.fg.source === 'cadence' && s.fg.multiplier === 2));
});

test('untagged FG with dropped frames (Wuthering Waves uncapped): stays on, then turns off when FG stops', () => {
  // 6.6 ms real / 3.2 ms generated, but every ~11th present the pair breaks (a late frame, a second real one),
  // and stretches of heavier hitches. Before 2.0 each broken window voted "off" and the badge blinked.
  let seed = 3; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const rows = [];
  let t = 0;
  for (let i = 0; t < 24000; i++) {
    const fgOn = t < 16000;
    let gpu = fgOn ? (i % 2 ? 3.2 : 6.6) : 6.2 + rnd() * 0.4;
    if (fgOn && rnd() < 0.09) gpu = 6.6;                     // broken pair
    const ft = (fgOn ? 5.6 : 11) * (rnd() < 0.03 ? 3 : 1);    // occasional hitch
    rows.push({ t, between: ft, display: ft, gpu, sim: 'NA' });
    t += ft;
  }
  const tl = timeline(rows, 4000, { fgHint: { library: 'FSR 3 FG', loaded: true } });
  const during = tl.slice(3, 44), after = tl.slice(-8);   // 5-15 s (after the 3-vote warm-up): on; last 2 s: off
  assert.ok(during.every((s) => s.fg.active), `on in ${during.filter((s) => s.fg.active).length}/${during.length} updates`);
  assert.ok(after.every((s) => !s.fg.active), 'turns off once frames are uniform');
});

test('FG hysteresis: brief gaps hold, a real stop turns it off', () => {
  // FG frames for 5 s (tagged), then 4 s of plain 120 fps
  const rows = [];
  let t = 0;
  for (let i = 0; t < 5000; i++, t += 8.33) rows.push({ t, type: i % 2 ? 'Unknown' : 'Application', between: 8.33, display: 8.33 });
  for (; t < 9000; t += 8.33) rows.push({ t, between: 8.33, display: 8.33 });
  const tl = timeline(rows, 2000);
  const at = (ms) => tl[Math.round((ms - 2000) / 250)];
  assert.ok(at(4750).fg.active, 'on during FG');
  assert.ok(at(6250).fg.active, 'held while the 1 s window empties of FG frames');
  assert.ok(!at(8750).fg.active, 'off once FG has really stopped');
  let flips = 0; for (let i = 1; i < tl.length; i++) if (tl[i].fg.active !== tl[i - 1].fg.active) flips++;
  assert.strictEqual(flips, 1, 'exactly one switch');
});

test('manual multiplier', () => {
  const pm = new PresentMon();
  const ft = 1000 / 240, rows = [];
  for (let i = 0; i < 800; i++) rows.push({ t: i * ft, between: ft, display: ft });
  feed(pm, rows);
  const s = pm.stats(100, { fgHint: { library: 'DLSS 4 FG', loaded: true }, multiplierSetting: '4' });
  near(s.renderedFps, 60, 0.5, 'rendered');
  assert.strictEqual(s.fg.source, 'manual');
});

test('1% low reflects stutters', () => {
  const pm = new PresentMon();
  const rows = []; let t = 0;
  for (let i = 0; i < 2000; i++) { const v = i % 50 === 0 ? 40 : 8; t += v; rows.push({ t, between: v, display: v }); }
  feed(pm, rows);
  const s = pm.stats(100);
  near(s.low1Fps, 25, 0.5, '1% low');
});

test('picks the busiest swapchain and ignores other processes', () => {
  const pm = new PresentMon();
  const rows = [];
  for (let i = 0; i < 600; i++) {
    rows.push({ t: i * 5, between: 5, display: 5 });
    if (i % 20 === 0) rows.push({ t: i * 5, between: 100, display: 100, chain: '0x2' });
    rows.push({ pid: 200, t: i * 5 + 1, between: 16.7, display: 16.7 });
  }
  feed(pm, rows);
  near(pm.stats(100).displayedFps, 200, 1, 'game');
  assert.strictEqual(pm.activeProcesses().size, 2);
});

test('v1 CSV columns (TimeInSeconds) still parse', () => {
  const pm = new PresentMon();
  pm.onLine('Application,ProcessID,SwapChainAddress,Runtime,SyncInterval,PresentFlags,Dropped,TimeInSeconds,msInPresentAPI,msBetweenPresents,AllowsTearing,PresentMode,msUntilRenderComplete,msUntilDisplayed,msBetweenDisplayChange');
  for (let i = 0; i < 300; i++) pm.onLine(`old.exe,300,0x9,DXGI,0,0,0,${(i / 60).toFixed(5)},0.1,16.667,0,Hardware: Independent Flip,1,2,16.667`);
  near(pm.stats(300).displayedFps, 60, 0.5, 'v1');
});

test('PresentMon 2.6 CSV (TimeInMs) parses — real Forza Horizon 6 header', () => {
  const pm = new PresentMon();
  pm.onLine('Application,ProcessID,SwapChainAddress,PresentRuntime,SyncInterval,PresentFlags,AllowsTearing,PresentMode,FrameType,TimeInMs,MsBetweenSimulationStart,MsBetweenPresents,MsBetweenDisplayChange,MsInPresentAPI,MsRenderPresentLatency,MsUntilDisplayed,CPUStartTimeInMs,MsBetweenAppStart,MsCPUBusy,MsCPUWait,MsGPULatency,MsGPUTime,MsGPUBusy,MsGPUWait,MsAnimationError,AnimationTime,MsFlipDelay,MsAllInputToPhotonLatency,MsClickToPhotonLatency');
  for (let i = 0; i < 300; i++) {
    const t = (27.943 + i * 11.11).toFixed(4);
    pm.onLine(`forzahorizon6.exe,14236,0x212264FF390,DXGI,1,0,0,Hardware Composed: Independent Flip,Application,${t},NA,11.11,11.11,0.09,2.37,5.89,${t},10.99,10.90,0.09,6.45,6.82,6.67,0.15,NA,${t},NA,NA,NA`);
  }
  const s = pm.stats(14236);
  near(s.displayedFps, 90, 0.5, 'displayed');
  assert.strictEqual(s.presentMode, 'Hardware Composed: Independent Flip');
  assert.strictEqual(pm.activeProcesses().size, 1);
});

test('pacing: steady frames ≈ 0, alternating frames show jitter', () => {
  const steady = new PresentMon();
  const rows = [];
  for (let i = 0; i < 600; i++) rows.push({ t: i * 10, between: 10, display: 10 });
  feed(steady, rows);
  near(steady.stats(100).pacingMs, 0, 0.01, 'steady');
  const uneven = new PresentMon();
  const rows2 = []; let t = 0;
  for (let i = 0; i < 600; i++) { const v = i % 2 ? 6 : 14; t += v; rows2.push({ t, between: v, display: v }); }
  feed(uneven, rows2);
  const s = uneven.stats(100);
  near(s.displayedFps, 100, 0.5, 'same average fps');
  near(s.pacingMs, 8, 0.05, 'jitter');
});

test('frame-time source: capped game is steady at present, quantized at display (Forza capture)', () => {
  // 90 fps cap on a 180 Hz display: presents every ~11.1 ms, display changes snap to 5.55 / 11.1 / 16.7 ms.
  const mk = () => {
    const pm = new PresentMon(); const rows = []; let t = 0;
    const disp = [11.11, 11.11, 5.55, 16.67, 11.11, 11.11, 16.67, 5.55];
    for (let i = 0; i < 900; i++) { t += 11.11; rows.push({ t, between: 11.11 + (i % 3 - 1) * 0.05, display: disp[i % disp.length] }); }
    feed(pm, rows); return pm;
  };
  const p = mk().stats(100, { frametimeSource: 'present' });
  const d = mk().stats(100, { frametimeSource: 'display' });
  assert.strictEqual(p.frametimeSource, 'present');
  assert.ok(p.pacingMs < 0.1, `present pacing ${p.pacingMs}`);
  assert.ok(d.pacingMs > 3, `display pacing ${d.pacingMs}`);
  near(p.low1Fps, 90, 1, 'present 1% low stays at the cap');
  near(p.displayedFps, d.displayedFps, 0.01, 'FPS is display-based either way');
});

test('frame-time source: driver FG forces display timing', () => {
  const pm = new PresentMon(); const ft = 1000 / 240, rows = [];
  for (let i = 0; i < 1000; i++) rows.push({ t: i * ft, type: i % 2 ? 'AMD_AFMF' : 'Application', between: i % 2 ? 0 : ft * 2, display: ft });
  feed(pm, rows);
  assert.strictEqual(pm.stats(100, { frametimeSource: 'present' }).frametimeSource, 'display');
});

test('component version comparison', () => {
  const { newer } = require('../src/main/components');
  assert.ok(newer('2.10.1', '2.6.0'));
  assert.ok(newer('7.3.8', '7.3.7'));
  assert.ok(!newer('2.6.0', '2.6.0'));
  assert.ok(!newer('2.6', '2.6.0'));
});

const rtss = require('../src/main/rtss');
test('RTSS profile parsing (real Forza profile shape)', () => {
  const p = rtss.parseFramerate('[OSD]\nEnableOSD=1\n[Framerate]\nLimit=5994\nLimitDenominator=100\nLimitTime=0\nSyncLimiter=1\n[Hooking]\nEnableHooking=1\n');
  near(p.limit, 59.94, 0.001, 'limit');
  assert.strictEqual(p.mode, 'front-edge');
});

test('cap recommendation: VRR, driver FG, sustained fps', () => {
  assert.strictEqual(rtss.recommendCap({ refresh: 165, vrr: true }).cap, 162);
  assert.strictEqual(rtss.recommendCap({ refresh: 144, vrr: true }).cap, 141);
  assert.strictEqual(rtss.recommendCap({ refresh: 240, vrr: true }).cap, 237);
  assert.strictEqual(rtss.recommendCap({ refresh: 60, vrr: false }).cap, 60);
  // AFMF 2× on 165 Hz: base frames capped at 81 so output stays under 162
  assert.strictEqual(rtss.recommendCap({ refresh: 165, vrr: true, fg: { active: true, multiplier: 2, source: 'frame-type', name: 'AFMF' } }).cap, 81);
  // can only hold ~97 fps → cap at 97 instead of 162
  assert.strictEqual(rtss.recommendCap({ refresh: 165, vrr: true, sustainedFps: 97.6 }).cap, 97);
});

// ---------------------------------------------------------------- OptiScaler installer (fake game + package)
const fsx = require('fs');
const osx = require('os');
const pathx = require('path');
const { OptiScaler, findAntiCheat } = require('../src/main/optiscaler');

function optiFixture() {
  const root = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'sl-opti-'));
  const data = pathx.join(root, 'data');
  const pkg = pathx.join(data, 'optiscaler', 'packages', '0.9.4');
  const w = (p, s) => { fsx.mkdirSync(pathx.dirname(p), { recursive: true }); fsx.writeFileSync(p, s); };
  for (const [f, s] of Object.entries({
    'OptiScaler.dll': 'OPTI', 'OptiScaler.ini': '[Spoofing]\nDxgi=auto\n', 'libxess.dll': 'XESS-OPTI', 'amd_fidelityfx_dx12.dll': 'FFX-OPTI',
    'fakenvapi.dll': 'FNV', 'fakenvapi.ini': 'x', 'D3D12_Optiscaler/D3D12Core.dll': 'D3D', 'Licenses/XeSS_LICENSE.txt': 'L',
    'setup_windows.bat': 'bat', '!! README_EXTRACT ALL FILES TO GAME FOLDER !!.txt': 'r',
  })) w(pathx.join(pkg, f), s);
  const game = pathx.join(root, 'steamapps', 'common', 'MyGame', 'Bin');
  w(pathx.join(game, 'MyGame.exe'), 'EXE');
  w(pathx.join(game, 'libxess.dll'), 'XESS-GAME');
  const origs = {};
  const helper = {
    versions: async (paths) => ({ files: paths.map((p) => ({ path: p, version: '1.0', orig: origs[pathx.basename(p).toLowerCase()] || '' })) }),
    mapped: async (paths) => ({ files: paths.map((p) => ({ path: p, state: 'idle' })) }),
  };
  const opti = new OptiScaler({ net: null, dataDir: data, helper });
  const g = { key: 'k1', name: 'MyGame', exe: pathx.join(game, 'MyGame.exe') };
  const read = (f) => fsx.readFileSync(pathx.join(game, f), 'utf8');
  const has = (f) => fsx.existsSync(pathx.join(game, f));
  return { root, game, g, opti, helper, origs, w, read, has, cleanup: () => fsx.rmSync(root, { recursive: true, force: true }) };
}

const asyncTests = [];
const atest = (name, fn) => asyncTests.push([name, fn]);

atest('OptiScaler: install backs up game files, uninstall restores exactly', async () => {
  const t = optiFixture();
  try {
    const r = await t.opti.install(t.g, { vendor: 'amd' });
    assert.strictEqual(r.proxy, 'dxgi.dll');
    assert.deepStrictEqual(r.replaced, ['libxess.dll']);
    assert.strictEqual(t.read('dxgi.dll'), 'OPTI');
    assert.strictEqual(t.read('libxess.dll'), 'XESS-OPTI');
    assert.ok(t.has('fakenvapi.dll'), 'fakenvapi installed for AMD');
    assert.ok(!t.has('setup_windows.bat') && !t.has('OptiScaler.dll'), 'setup script skipped, dll renamed');
    assert.strictEqual((await t.opti.gameStatus(t.g)).state, 'installed');
    await t.opti.uninstall(t.g);
    assert.strictEqual(t.read('libxess.dll'), 'XESS-GAME', 'original restored');
    assert.deepStrictEqual(fsx.readdirSync(t.game).sort(), ['MyGame.exe', 'libxess.dll'], 'nothing left behind');
    assert.strictEqual((await t.opti.gameStatus(t.g)).state, 'none');
  } finally { t.cleanup(); }
});

atest('OptiScaler: NVIDIA skips fakenvapi', async () => {
  const t = optiFixture();
  try { await t.opti.install(t.g, { vendor: 'nvidia' }); assert.ok(!t.has('fakenvapi.dll') && !t.has('fakenvapi.ini')); } finally { t.cleanup(); }
});

atest('OptiScaler: a game update after install wins over the backup', async () => {
  const t = optiFixture();
  try {
    await t.opti.install(t.g, { vendor: 'amd' });
    t.w(pathx.join(t.game, 'libxess.dll'), 'XESS-GAME-V2');            // game patch replaced it
    const r = await t.opti.uninstall(t.g);
    assert.strictEqual(t.read('libxess.dll'), 'XESS-GAME-V2');
    assert.deepStrictEqual(r.kept, ['libxess.dll']);
  } finally { t.cleanup(); }
});

atest('OptiScaler: Steam verify removing the proxy shows as damaged', async () => {
  const t = optiFixture();
  try {
    await t.opti.install(t.g, { vendor: 'amd' });
    fsx.rmSync(pathx.join(t.game, 'dxgi.dll'));
    assert.strictEqual((await t.opti.gameStatus(t.g)).state, 'damaged');
  } finally { t.cleanup(); }
});

atest('OptiScaler: existing dxgi.dll (ReShade) is left alone, next name used', async () => {
  const t = optiFixture();
  try {
    t.w(pathx.join(t.game, 'dxgi.dll'), 'RESHADE'); t.origs['dxgi.dll'] = 'ReShade64.dll';
    const r = await t.opti.install(t.g, { vendor: 'amd' });
    assert.strictEqual(r.proxy, 'winmm.dll');
    assert.strictEqual(t.read('dxgi.dll'), 'RESHADE');
    await assert.rejects(t.opti.install(t.g, { vendor: 'amd', proxy: 'dxgi.dll' }), /already exists/);
  } finally { t.cleanup(); }
});

atest('OptiScaler: anti-cheat blocks install unless explicitly allowed', async () => {
  const t = optiFixture();
  try {
    t.w(pathx.join(t.game, 'AntiCheatExpert', 'ACE-Base64.dll'), 'ace');   // Wuthering Waves layout
    await assert.rejects(t.opti.install(t.g, { vendor: 'amd' }), /ACE/);
    assert.ok(!t.has('dxgi.dll'));
    await t.opti.install(t.g, { vendor: 'amd', allowRisk: true });
    assert.ok(t.has('dxgi.dll'));
  } finally { t.cleanup(); }
});

atest('OptiScaler: running game blocks install; manual installs are recognised', async () => {
  const t = optiFixture();
  try {
    t.helper.mapped = async (paths) => ({ files: paths.map((p) => ({ path: p, state: 'loaded' })) });
    await assert.rejects(t.opti.install(t.g, { vendor: 'amd' }), /Close the game/);
    t.w(pathx.join(t.game, 'winmm.dll'), 'OPTI-MANUAL'); t.origs['winmm.dll'] = 'OptiScaler.dll';
    const s = await t.opti.gameStatus(t.g);
    assert.strictEqual(s.state, 'manual');
    assert.strictEqual(s.proxy, 'winmm.dll');
  } finally { t.cleanup(); }
});

test('library: picks the game exe, not launchers, redistributables or crash tools', () => {
  const { pickExe } = require('../src/main/library');
  const root = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'sl-lib-'));
  const mk = (rel, mb) => { const p = pathx.join(root, rel); fsx.mkdirSync(pathx.dirname(p), { recursive: true }); fsx.writeFileSync(p, Buffer.alloc(mb * 1024 * 1024)); };
  try {
    // Wuthering Waves layout: small launcher at the root, big redist, Unreal shipping exe deep down
    mk('WW/Wuthering Waves.exe', 1); mk('WW/Engine/Extras/Redist/en-us/UE4PrereqSetup_x64.exe', 39);
    mk('WW/Client/Binaries/Win64/Client-Win64-Shipping.exe', 20); mk('WW/Client/Binaries/Win64/AntiCheatExpert/ACE-Service64.exe', 3);
    assert.ok(pickExe(pathx.join(root, 'WW')).endsWith('Client-Win64-Shipping.exe'));
    // Witcher 3: launcher + crash reporter + the real exe
    mk('W3/REDprelauncher.exe', 1); mk('W3/bin/x64_dx12/crashreporter/CrashReporter.exe', 2); mk('W3/bin/x64_dx12/witcher3.exe', 12);
    assert.ok(pickExe(pathx.join(root, 'W3')).endsWith('witcher3.exe'));
    // Forza: protocol helper next to the game
    mk('FH/forzaprotocolselector.exe', 2); mk('FH/forzahorizon6.exe', 9);
    assert.ok(pickExe(pathx.join(root, 'FH')).endsWith('forzahorizon6.exe'));
    // Where Winds Meet: the game itself lives under Engine\Binaries\Win64r
    mk('WWM/Engine/Binaries/Win64r/wwm.exe', 8); mk('WWM/Engine/Binaries/Win64r/UniCrashReporter.exe', 3);
    assert.ok(pickExe(pathx.join(root, 'WWM')).endsWith('wwm.exe'));
  } finally { fsx.rmSync(root, { recursive: true, force: true }); }
});

atest('OptiScaler: online PvP (Steam) and protected processes need confirmation', async () => {
  const t = optiFixture();
  try {
    const cats = { 100: [2, 1, 36, 38], 200: [2, 38], 300: [2] };
    t.opti.d.net = { fetch: async (url) => { const id = url.match(/appids=(\d+)/)[1]; return { json: async () => ({ [id]: { data: { categories: cats[id].map((x) => ({ id: x })) } } }) }; } };
    const pvp = { ...t.g, appId: '100' };
    await assert.rejects(t.opti.install(pvp, { vendor: 'amd' }), /Online multiplayer/);
    const coop = await t.opti.risks({ ...t.g, appId: '200' }, await t.opti.scanGame(t.g.exe));
    assert.deepStrictEqual(coop.map((r) => r.level), ['warn'], 'co-op only warns');
    const solo = { ...t.g, appId: '300' };
    t.opti.markProtected(solo.exe);
    await assert.rejects(t.opti.install(solo, { vendor: 'amd' }), /Blocked inspection/);
    await t.opti.install(solo, { vendor: 'amd', allowRisk: true });
    assert.ok(t.has('dxgi.dll'));
  } finally { t.cleanup(); }
});

test('non-games: Windows, launchers and the blocklist are never games', () => {
  const { isNonGameExe } = require('../src/main/library');
  const win = process.env.SystemRoot || 'C:\\Windows';
  assert.ok(isNonGameExe(`${win}\\explorer.exe`), 'explorer (desktop window "Program Manager")');
  assert.ok(isNonGameExe('C:\\Users\\x\\AppData\\Local\\Programs\\CD Projekt Red\\REDlauncher\\REDlauncher.exe'));
  assert.ok(isNonGameExe('C:\\Program Files (x86)\\Epic Games\\Launcher\\Portal\\Binaries\\Win64\\EpicGamesLauncher.exe'));
  assert.ok(isNonGameExe('C:\\Tools\\chrome.exe', ['chrome.exe']));
  assert.ok(isNonGameExe(''), 'no path');
  assert.ok(!isNonGameExe('C:\\Program Files (x86)\\Steam\\steamapps\\common\\The Witcher 3\\bin\\x64_dx12\\witcher3.exe'));
  assert.ok(!isNonGameExe('E:\\SteamLibrary\\steamapps\\common\\ForzaHorizon6\\forzahorizon6.exe'));
});

atest('OptiScaler: install records written by another SuperLay copy are picked up', async () => {
  const t = optiFixture();
  try {
    const other = new OptiScaler({ net: null, dataDir: t.opti.d.dataDir, helper: t.helper });  // e.g. the dev build
    assert.strictEqual((await t.opti.gameStatus(t.g)).state, 'none');
    await new Promise((r) => setTimeout(r, 20));
    await other.install(t.g, { vendor: 'amd' });
    const s = await t.opti.gameStatus(t.g);
    assert.strictEqual(s.state, 'installed', 'not "manual"');
    await t.opti.uninstall(t.g);
    assert.strictEqual(t.read('libxess.dll'), 'XESS-GAME');
  } finally { t.cleanup(); }
});

atest('RTSS helper: back-to-back and concurrent requests never lose contact', async () => {
  const dir = 'C:\\Program Files (x86)\\RivaTuner Statistics Server';
  if (!fsx.existsSync(pathx.join(dir, 'RTSSHooks64.dll'))) { console.log('    (skipped: RTSS not installed)'); return; }
  const rtssMod = require('../src/main/rtss');
  // elevated=true starts the helper unelevated (no UAC): it can't write RTSS's profiles, but the pipe
  // protocol is identical, and "Lost contact" is exactly the failure users saw.
  const cap = { limit: 60, mode: 'async' };
  const results = [];
  for (let i = 0; i < 8; i++) results.push(await rtssMod.applyCap(dir, 'superlay-selftest.exe', cap, true));
  results.push(...await Promise.all(Array.from({ length: 5 }, () => rtssMod.applyCap(dir, 'superlay-selftest.exe', cap, true))));
  const lost = results.filter((r) => /lost contact|did not start/i.test(r.message));
  assert.strictEqual(lost.length, 0, `${lost.length} of ${results.length} lost contact`);
});

atest('OptiScaler: our install never shows as "manual", whatever happened in memory', async () => {
  const t = optiFixture();
  try {
    await t.opti.install(t.g, { vendor: 'amd' });
    // 1. in-memory records lost while the file is unchanged (mtime same): status must still find it
    t.opti.installs = {};
    assert.strictEqual((await t.opti.gameStatus(t.g)).state, 'installed', 'lost memory');
    // 2. same game looked up under another key (e.g. a different path form while running)
    const otherKey = { ...t.g, key: 'different-key' };
    assert.strictEqual((await t.opti.gameStatus(otherKey)).state, 'installed', 'key mismatch');
    await t.opti.uninstall(otherKey);
    assert.strictEqual(t.read('libxess.dll'), 'XESS-GAME', 'restored via folder match');
    assert.deepStrictEqual(JSON.parse(fsx.readFileSync(t.opti.manifestFile, 'utf8')), {}, 'record removed');
  } finally { t.cleanup(); }
});

atest('OptiScaler: a copy with an outdated view never drops another copy\'s records', async () => {
  const t = optiFixture();
  try {
    const stale = new OptiScaler({ net: null, dataDir: t.opti.d.dataDir, helper: t.helper });  // started first
    await t.opti.install(t.g, { vendor: 'amd' });                                                 // other copy installs game 1
    // second game in another folder, installed by the stale copy
    const g2dir = pathx.join(t.root, 'steamapps', 'common', 'Game2');
    t.w(pathx.join(g2dir, 'Game2.exe'), 'EXE2');
    stale.installs = {};                                                                           // its view is outdated
    stale.manifestMtime = Date.now() + 1e9;                                                        // and it thinks it's current
    await stale.install({ key: 'k2', name: 'Game2', exe: pathx.join(g2dir, 'Game2.exe') }, { vendor: 'amd' });
    const onDisk = JSON.parse(fsx.readFileSync(t.opti.manifestFile, 'utf8'));
    assert.deepStrictEqual(Object.keys(onDisk).sort(), ['k1', 'k2'], 'both records kept');
  } finally { t.cleanup(); }
});

atest('OptiScaler: Remove works without a record (manual install), keeps game files', async () => {
  const t = optiFixture();
  try {
    // A hand-made install: renamed DLL, its files, plus the game's own files that must survive
    t.w(pathx.join(t.game, 'dxgi.dll'), 'OPTI'); t.origs['dxgi.dll'] = 'OptiScaler.dll';
    t.w(pathx.join(t.game, 'OptiScaler.ini'), 'ini'); t.w(pathx.join(t.game, 'OptiScaler.log'), 'log');
    t.w(pathx.join(t.game, 'fakenvapi.dll'), 'f'); t.w(pathx.join(t.game, 'fakenvapi.ini'), 'f');
    t.w(pathx.join(t.game, 'D3D12_Optiscaler', 'D3D12Core.dll'), 'd');
    t.w(pathx.join(t.game, 'Licenses', 'XeSS_LICENSE.txt'), 'l');
    t.w(pathx.join(t.game, 'd3d12.dll'), 'GAME-D3D12'); t.origs['d3d12.dll'] = 'd3d12.dll';   // the game's own (PBZ ships one)
    assert.strictEqual((await t.opti.gameStatus(t.g)).state, 'manual');
    const r = await t.opti.removeUnmanaged(t.g);
    assert.strictEqual(r.managed, false);
    assert.deepStrictEqual(r.moved.sort(), ['D3D12_Optiscaler', 'Licenses', 'OptiScaler.ini', 'OptiScaler.log', 'dxgi.dll', 'fakenvapi.dll', 'fakenvapi.ini'].sort());
    assert.deepStrictEqual(r.kept, ['libxess.dll'], 'shared library left in place');
    assert.deepStrictEqual(fsx.readdirSync(t.game).sort(), ['MyGame.exe', 'd3d12.dll', 'libxess.dll'], 'only game files remain');
    assert.ok(fsx.existsSync(pathx.join(r.backup, 'dxgi.dll')), 'moved to backup, not deleted');
    assert.strictEqual((await t.opti.gameStatus(t.g)).state, 'none');
  } finally { t.cleanup(); }
});

atest('OptiScaler: Remove refuses folders without OptiScaler and a game\'s own Licenses folder survives', async () => {
  const t = optiFixture();
  try {
    await assert.rejects(t.opti.removeUnmanaged(t.g), /No OptiScaler files/);
    t.w(pathx.join(t.game, 'winmm.dll'), 'OPTI'); t.origs['winmm.dll'] = 'OptiScaler.dll';
    t.w(pathx.join(t.game, 'Licenses', 'GameEngine_LICENSE.txt'), 'game');
    const r = await t.opti.removeUnmanaged(t.g);
    assert.deepStrictEqual(r.moved, ['winmm.dll']);
    assert.ok(t.has('Licenses/GameEngine_LICENSE.txt'));
  } finally { t.cleanup(); }
});

atest('OptiScaler: Remove with a record uses the exact managed uninstall', async () => {
  const t = optiFixture();
  try {
    await t.opti.install(t.g, { vendor: 'amd' });
    const r = await t.opti.removeUnmanaged(t.g);
    assert.notStrictEqual(r.managed, false);
    assert.strictEqual(t.read('libxess.dll'), 'XESS-GAME', 'original restored from backup');
  } finally { t.cleanup(); }
});

// ---------------------------------------------------------------- Linux and macOS (parsers run on every system)
test('MangoHud: a real log becomes frame rates, follows a reopened log, and survives unknown columns', () => {
  const { MangoHud } = require('../src/main/linux/mangohud');
  const m = new MangoHud(osx.tmpdir());
  const f = { pid: 7, app: 'game', cols: null, base: null };
  // MangoHud 0.8 header; older versions have fewer columns
  const head = ['os,cpu,gpu,ram,kernel,driver,cpuscheduler', 'Arch,CPU,GPU,1,6,4,', 'fps,frametime,cpu_load,cpu_power,gpu_load,cpu_temp,gpu_temp,gpu_core_clock,gpu_mem_clock,gpu_vram_used,gpu_power,ram_used,swap_used,process_rss,cpu_mhz,elapsed'];
  const rows = (n, ms) => Array.from({ length: n }, (_, i) => `${1000 / ms},${ms},1,1,1,1,1,1,1,1,1,1,1,1,1,${Math.round((i + 1) * ms * 1e6)}`);
  m.onLines(f, [...head, ...rows(400, 10)]);
  near(m.stats(7).displayedFps, 100, 1, 'fps');
  near(m.activeProcesses(1500).get(7).rate, 100, 3, 'rate');
  assert.strictEqual(m.stats(7).fg.active, false);
  // new log after a cap change: elapsed starts at zero again, frames still land at the end
  m.onLines({ pid: 7, app: 'game', cols: null, base: null }, [...head, ...rows(60, 20)]);
  near(m.stats(7).displayedFps, 50, 6, 'fps after reopening');
});

test('MangoHud: caps are written into the settings and nothing else changes', () => {
  const { withCap, parseConf, confId } = require('../src/main/linux/mangohud');
  const conf = 'no_display\noutput_folder=/x y\nfps_limit=0\n# mine\nposition=top-left\n';
  const out = withCap(conf, { limit: 141, mode: 'front-edge' });
  assert.deepStrictEqual(parseConf(out), { limit: 141, mode: 'front-edge', source: 'game' });
  assert.ok(out.includes('output_folder=/x y\n') && out.includes('# mine\nposition=top-left\n'));
  assert.strictEqual(withCap(out, { limit: 60, mode: 'back-edge' }).match(/^fps_limit/gm).length, 2);   // limit + method, replaced not repeated
  assert.strictEqual(confId({ appId: '3513350', exe: '/a/b.exe' }), 'steam-3513350');
  assert.strictEqual(confId({ exe: '/games/My Game.exe' }), 'My_Game.exe');
});

test('Metal HUD: log lines become [interval, gpu] pairs, played out steadily', () => {
  const { MetalHud, parseHud } = require('../src/main/mac/metalhud');
  assert.deepStrictEqual(parseHud('metal-HUD: 120,45.2,310.5,16.67,4.1,16.66,4.2'), [[16.67, 4.1], [16.66, 4.2]]);
  assert.deepStrictEqual(parseHud('metal-HUD: 120,0,45.2,310.5,16.67,4.1,16.66,4.2'), [[16.67, 4.1], [16.66, 4.2]]);
  assert.strictEqual(parseHud('something else'), null);
  const m = new MetalHud(osx.tmpdir());
  for (let s = 1; s <= 4; s++) m.onFrames(9, 'Game', Array.from({ length: 60 }, () => [1000 / 60, 4]), 10000 + s * 1000 + (s % 2) * 40);   // batches arrive a little unevenly
  m.play(12000);
  const early = m.now;
  m.play(20000);
  assert.ok(early <= 12000 && m.now > early, 'frames are released over time');
  near(m.stats(9).displayedFps, 60, 0.5, 'fps');
  near(m.stats(9).pacingMs, 0, 0.01, 'pacing');
});

test('Linux sensors: amdgpu files, nvidia-smi and MPRIS', () => {
  const { findCards, readCard, parseSmi } = require('../src/main/linux/helper');
  const { readMetadata, playerName } = require('../src/main/linux/media');
  const root = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'sl-drm-'));
  try {
    const put = (f, v) => { const p = pathx.join(root, f); fsx.mkdirSync(pathx.dirname(p), { recursive: true }); fsx.writeFileSync(p, `${v}\n`); };
    put('card0/device/vendor', '0x8086'); put('card0/device/device', '0x1');
    put('card1/device/vendor', '0x1002'); put('card1/device/device', '0xffff'); put('card1/device/gpu_busy_percent', 97);
    put('card1/device/mem_info_vram_total', 17163091968); put('card1/device/mem_info_vram_used', 9000000000);
    put('card1/device/hwmon/hwmon3/temp1_input', 64000); put('card1/device/hwmon/hwmon3/freq1_input', 2950000000);
    fsx.mkdirSync(pathx.join(root, 'card1-DP-1'));
    const [card, igpu] = findCards(root);
    const g = readCard(card);
    assert.deepStrictEqual([g.load, g.temp, g.clock, g.vramTotal, g.vramUsed], [97, 64, 2950, 17163091968, 9000000000]);
    assert.ok(g.name.startsWith('AMD') && igpu.name.startsWith('Intel'));
    assert.ok(!('load' in readCard(igpu)), 'unknown values are left out, not zero');
  } finally { fsx.rmSync(root, { recursive: true, force: true }); }
  const n = parseSmi('NVIDIA GeForce RTX 5080, 88, 8192, 16303, 61, 2700, [N/A]');
  assert.deepStrictEqual([n.name, n.load, n.vramUsed, n.temp, n.clock, n.memClock], ['NVIDIA GeForce RTX 5080', 88, 8192 * 1048576, 61, 2700, undefined]);
  assert.deepStrictEqual(readMetadata({ type: 'a{sv}', data: { 'xesam:title': { type: 's', data: 'Song' }, 'xesam:artist': { type: 'as', data: ['A', 'B'] } } }), { title: 'Song', artist: 'A, B', album: '' });
  assert.strictEqual(playerName('org.mpris.MediaPlayer2.firefox.instance_1_42'), 'Firefox');
});

test('macOS sensors: ioreg and vm_stat', () => {
  const { parseIoreg, parseVmStat } = require('../src/main/mac/helper');
  const { parsePlayer } = require('../src/main/mac/media');
  const g = parseIoreg('+-o AGXAcceleratorG16X  <class AGXAcceleratorG16X, id 0x1>\n    {\n      "model" = "Apple M4 Pro"\n      "PerformanceStatistics" = {"In use system memory"=1073741824,"Device Utilization %"=73,"Renderer Utilization %"=70}\n    }\n');
  assert.deepStrictEqual(g, { name: 'Apple M4 Pro', load: 73, vramUsed: 1073741824 });
  assert.strictEqual(parseIoreg(''), null);
  assert.strictEqual(parseVmStat('Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages purgeable:      10.\nPages wired down:     100.\nAnonymous pages:      200.\nPages occupied by compressor:   50.\n'), 340 * 16384);
  assert.strictEqual(parsePlayer('Spotify', 'playing\u001fSong\u001fArtist\u001fAlbum').title, 'Song');
  assert.strictEqual(parsePlayer('Music', 'stopped'), null);
});

test('exe versions are read from the file itself (Proton games on Linux)', () => {
  const { versionInfo } = require('../src/main/pe');
  const u = (s) => Buffer.from(s, 'utf16le');
  const rsrc = Buffer.concat([u('VS_VERSION_INFO\0'), Buffer.alloc(4), Buffer.from([0xbd, 0x04, 0xef, 0xfe]), Buffer.alloc(4), Buffer.from([0x36, 1, 0, 0, 0, 0, 5, 0]), Buffer.alloc(8), u('ProductName\0'), Buffer.alloc(2), u('NVIDIA DLSS\0'), u('OriginalFilename\0'), u('nvngx_dlss.dll\0'), Buffer.alloc(64)]);
  const pe = Buffer.alloc(1024);
  pe.write('MZ'); pe.writeUInt32LE(0x80, 0x3c); pe.write('PE\0\0', 0x80, 'latin1'); pe.writeUInt16LE(1, 0x86); pe.writeUInt16LE(0, 0x94);
  pe.write('.rsrc', 0x98); pe.writeUInt32LE(rsrc.length, 0x98 + 16); pe.writeUInt32LE(1024, 0x98 + 20);
  const f = pathx.join(osx.tmpdir(), `sl-pe-${process.pid}.dll`);
  fsx.writeFileSync(f, Buffer.concat([pe, rsrc]));
  try {
    const v = versionInfo(f);
    // file version words: 0x0000 0x0136 0x0005 0x0000
    assert.deepStrictEqual([v.version, v.product, v.orig], ['0.310.5.0', 'NVIDIA DLSS', 'nvngx_dlss.dll']);
  } finally { fsx.unlinkSync(f); }
  assert.strictEqual(versionInfo('/nope').version, '');
});

test('X11 authority file: the cookie for this display', () => {
  const { readCookie } = require('../src/main/linux/x11');
  const f = (s) => { const b = Buffer.from(s); const n = Buffer.alloc(2); n.writeUInt16BE(b.length); return Buffer.concat([n, b]); };
  const rec = (fam, host, num, data) => { const h = Buffer.alloc(2); h.writeUInt16BE(fam); return Buffer.concat([h, f(host), f(num), f('MIT-MAGIC-COOKIE-1'), f(data)]); };
  const file = Buffer.concat([rec(256, 'elsewhere', '0', 'no'), rec(256, osx.hostname(), '1', 'other'), rec(256, osx.hostname(), '0', 'yes')]);
  assert.strictEqual(readCookie(file, 0).toString(), 'yes');
  assert.strictEqual(readCookie(rec(65535, '', '', 'any'), 5).toString(), 'any');
  assert.strictEqual(readCookie(file, 9), null);
});

test('MangoHud install command per distribution', () => {
  const { installCommand } = require('../src/main/components');
  assert.match(installCommand('ID=cachyos\nID_LIKE=arch\n'), /pacman/);
  assert.match(installCommand('NAME="Pop"\nID=pop\nID_LIKE="ubuntu debian"\n'), /apt/);
  assert.match(installCommand('ID=fedora\n'), /dnf/);
  assert.match(installCommand(''), /mangohud/);
});

test('anti-cheat signatures', () => {
  const root = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'sl-ac-'));
  try {
    fsx.mkdirSync(pathx.join(root, 'EasyAntiCheat'), { recursive: true });
    fsx.writeFileSync(pathx.join(root, 'BEService_x64.exe'), '');
    assert.deepStrictEqual(findAntiCheat(root).sort(), ['BattlEye', 'Easy Anti-Cheat']);
  } finally { fsx.rmSync(root, { recursive: true, force: true }); }
});

test('OptiScaler config: options map to ini keys, the rest of the ini is untouched', () => {
  const oc = require('../src/main/opti-config');
  const ini = [
    '; header', '[Upscalers]', '; pick one', 'Dx11Upscaler=auto', 'Dx12Upscaler=auto', 'VulkanUpscaler=auto', '',
    '[FrameGen]', 'Enabled=auto', 'FGInput=auto', 'FGOutput=auto', 'DebugView=auto', '',
    '[FSR]', 'UpscalerIndex=auto', '[Menu]', 'ShortcutKey=auto', 'FpsOverlayPos=auto',
  ].join('\r\n');
  const palette = { accent: '#ff8000', bg: '#000000' };
  const out = oc.patchIni(ini, oc.iniValues({ upscaler: 'fsr4', fg: 'dlssg', fgEngine: 'xefg', xefgMultiplier: 3, sharpen: 0.4 }, { key: 0x77, style: 'superlay' }, palette));
  const r = oc.readIni(out);
  assert.strictEqual(r.Upscalers.Dx12Upscaler, 'fsr31');
  assert.strictEqual(r.Upscalers.Dx11Upscaler, 'fsr31_12');
  assert.strictEqual(r.FSR.UpscalerIndex, '0');
  assert.strictEqual(r.FSR.Fsr4Update, 'true');                 // missing key added inside its section
  assert.deepStrictEqual([r.FrameGen.Enabled, r.FrameGen.FGInput, r.FrameGen.FGOutput], ['true', 'dlssg', 'xefg']);
  assert.strictEqual(r.XeFG.InterpolationCount, '2');           // missing section appended; 3× = 2 generated
  assert.strictEqual(r.Sharpness.Sharpness, '0.4');
  assert.strictEqual(r.Menu.ShortcutKey, '0x77');
  assert.deepStrictEqual([r.Menu.AccentColorR, r.Menu.AccentColorG, r.Menu.AccentColorB], ['1', '0.502', '0']);
  assert.strictEqual(r.Menu.DisableSplash, 'true');
  assert.strictEqual(r.Menu.FpsOverlayPos, 'auto');              // not managed: untouched
  assert.ok(out.includes('; pick one') && out.includes('\r\n'));  // comments and line endings kept
  // Back to defaults: every managed key returns to auto, so the ini behaves like a fresh one.
  const back = oc.readIni(oc.patchIni(out, oc.iniValues({}, { style: 'optiscaler', splash: true }, null)));
  assert.strictEqual(back.Upscalers.Dx12Upscaler, 'auto');
  assert.strictEqual(back.FrameGen.FGInput, 'auto');
  assert.strictEqual(back.Menu.AccentColorR, 'auto');
  assert.strictEqual(back.Menu.ShortcutKey, 'auto');
  // No hotkey
  assert.strictEqual(oc.readIni(oc.patchIni(ini, oc.iniValues({}, { key: -1 }, null))).Menu.ShortcutKey, '-1');
});

test('frame-gen watchdog: reverts once for a game that never shows a frame, never for one that does', () => {
  const { fgHangStep } = require('../src/main/opti-config');
  const run = (presentAt, until, limitMs = 75000) => {
    let w = null, reverts = 0;
    for (let t = 0; t <= until; t += 5000) {
      w = fgHangStep(w, { running: true, presenting: presentAt !== null && t >= presentAt, now: t, limitMs });
      if (w.revertNow) reverts++;
    }
    return reverts;
  };
  assert.strictEqual(run(null, 300000), 1);        // hung: exactly one revert
  assert.strictEqual(run(20000, 300000), 0);       // normal start: frames within 20 s
  assert.strictEqual(run(70000, 300000), 0);       // slow start, still under the limit
  assert.strictEqual(run(null, 70000), 0);         // not long enough yet
  // Game closed: state resets, so the next start is watched again.
  assert.strictEqual(fgHangStep({ since: 0, presented: false, reverted: true }, { running: false, presenting: false, now: 1, limitMs: 1 }), null);
});

test('settings 2.0: 1.x layouts and the 2.0 preview tiles become panels, keeping what was on', () => {
  const { migrate, Settings } = require('../src/main/settings');
  const fnsOf = (s) => s.overlay.panels.map((p) => p.fns);
  // Card → one connected column; music and the game name come along
  const card = migrate({ overlay: { layout: 'card', position: 'top-right', showGameName: true }, metrics: { time: true, cpuLoad: false, ram: false }, media: { showNowPlaying: true } });
  assert.deepStrictEqual(fnsOf(card), [['fps', 'graph', 'frametime', 'low1', 'gpuLoad', 'gpuTemp', 'vram', 'upscaler', 'fgname', 'cap', 'clock', 'music', 'game']]);
  assert.strictEqual(card.overlay.panels[0].dir, 'column');
  assert.strictEqual(card.overlay.style, 'connected');
  assert.strictEqual(card.overlay.position, 'top-right');
  assert.ok(!('layout' in card.overlay) && !('showGameName' in card.overlay));
  assert.deepStrictEqual(fnsOf(migrate({ overlay: { layout: 'minimal' } })), [['fps', 'cap']]);
  // 2.0 preview tiles keep their grouping and placement, as separate panels
  const tiles = migrate({ overlay: { tiles: [
    { id: 'fps', on: true, pos: { ax: 'l', ay: 't', x: 12, y: 12 } }, { id: 'gpu', on: true, pos: { ax: 'r', ay: 't', x: 12, y: 12 } },
    { id: 'graph', on: false, pos: null }, { id: 'music', on: true, pos: null },
  ] }, metrics: { gpuClock: false } });
  assert.deepStrictEqual(fnsOf(tiles), [['fps'], ['gpuLoad', 'gpuTemp', 'vram'], ['music']]);
  assert.deepStrictEqual(tiles.overlay.panels[1].pos, { ax: 'r', ay: 't', x: 12, y: 12 });
  assert.strictEqual(tiles.overlay.panels[1].dir, 'column');
  assert.strictEqual(tiles.overlay.style, 'separate');
  const already = { overlay: { panels: [{ id: 'a', fns: ['clock'], dir: 'row', pos: null }] } };
  assert.strictEqual(migrate(already), already);                   // current settings are left alone
  // Through the store: an old file is migrated and saved, and the layout hotkey becomes the arrange hotkey.
  const dir = fsx.mkdtempSync(pathx.join(osx.tmpdir(), 'sl-mig-'));
  fsx.writeFileSync(pathx.join(dir, 'settings.json'), JSON.stringify({ overlay: { layout: 'pill' }, hotkeys: { cycleLayout: 'Ctrl+F9' } }));
  const s = new Settings(dir).get();
  assert.strictEqual(s.hotkeys.arrangeTiles, 'Ctrl+F9');
  assert.ok(!('cycleLayout' in s.hotkeys));
  assert.strictEqual(s.overlay.panels.length, 1);
});

test('panels: connect, separate, switch functions, pull one out and drop it back', () => {
  const P = require('../src/renderer/panels');
  let ps = P.DEFAULT_PANELS();
  const all = P.enabled(ps);
  const sep = P.separate(ps);
  assert.strictEqual(sep.length, all.length);
  assert.ok(sep.every((p) => p.fns.length === 1 && p.pos === null));
  assert.deepStrictEqual(P.connect(sep)[0].fns, all);               // and back, same order
  // switching on joins the bar in catalogue order when connected, becomes a tile when separate
  ps = P.setFn(ps, 'gpuClock', true, 'connected');
  assert.strictEqual(ps.length, 1);
  assert.strictEqual(ps[0].fns[ps[0].fns.indexOf('gpuTemp') + 1], 'gpuClock');
  ps = P.setFn(ps, 'clock', true, 'separate');
  assert.deepStrictEqual(ps.map((p) => p.fns.length), [12, 1]);
  ps = P.setFn(ps, 'clock', false);
  assert.strictEqual(ps.length, 1);                                // empty panels go away
  // pull GPU load out, then drop it back before VRAM
  let id;
  [ps, id] = P.detach(ps, 'gpuLoad', { ax: 'c', ay: 't', x: 0, y: 300 });
  assert.deepStrictEqual(ps.find((p) => p.id === id).fns, ['gpuLoad']);
  assert.ok(!ps[0].fns.includes('gpuLoad'));
  ps = P.merge(ps, id, ps[0].id, ps[0].fns.indexOf('vram'));
  assert.strictEqual(ps.length, 1);
  assert.strictEqual(ps[0].fns[ps[0].fns.indexOf('vram') - 1], 'gpuLoad');
  // a lone function can't be detached from itself; junk is cleaned up
  const [same, sid] = P.detach([{ id: 'x', fns: ['fps'] }], 'fps');
  assert.strictEqual(sid, 'x'); assert.strictEqual(same.length, 1);
  assert.deepStrictEqual(P.normalize([{ fns: ['fps', 'nope', 'fps'] }, { fns: [] }, null]).map((p) => p.fns), [['fps']]);
});

test('panels: presets rearrange what is on, Pill gives it back, Corners keeps its groups', () => {
  const P = require('../src/renderer/panels');
  const start = P.setFn(P.setFn(P.DEFAULT_PANELS(), 'clock', true), 'music', true);
  const all = P.enabled(start).slice().sort();
  let st = { panels: start, lastFns: null };
  for (const name of ['card', 'corners', 'separate', 'pill', 'corners', 'pill', 'pill', 'bar']) {
    st = P.applyPreset(name, st.panels, st.lastFns);
    assert.strictEqual(P.presetOf(st.panels), name);
    assert.deepStrictEqual(P.normalize(st.panels), st.panels);
    if (name === 'pill') assert.deepStrictEqual(P.enabled(st.panels), ['fps', 'cap']);
    else { assert.deepStrictEqual(P.enabled(st.panels).slice().sort(), all, name); assert.strictEqual(st.lastFns, null); }
  }
  // a bar placed by hand stays there as a card; a spread-out preset's corner isn't inherited
  const pos = { ax: 'c', ay: 't', x: 0, y: 40 };
  assert.deepStrictEqual(P.applyPreset('card', [{ ...start[0], pos }]).panels[0].pos, pos);
  const corners = P.applyPreset('corners', start).panels;
  assert.strictEqual(P.applyPreset('bar', corners).panels[0].pos, null);
  // switching parts on in Corners: joins its kind, or opens the corner
  const ram = P.setFn(corners, 'ram', true, 'connected');
  assert.ok(ram.find((p) => p.fns.includes('gpuLoad')).fns.includes('ram'));
  const noMusic = P.setFn(corners, 'music', false);
  assert.strictEqual(P.setFn(noMusic, 'music', true, 'connected').length, corners.length);
  // a layout of your own matches no preset
  assert.strictEqual(P.presetOf(P.detach(start, 'vram', pos)[0]), '');
  // sizes: 5% steps, within limits, junk is normal size
  assert.deepStrictEqual([P.clampSize(1.23), P.clampSize(9), P.clampSize(0.1), P.sizeOf({ fps: 'x' }, 'fps'), P.sizeOf(null, 'fps')], [1.25, 2.5, 0.6, 1, 1]);
});

(async () => {
  for (const [name, fn] of asyncTests) { await fn(); passed++; console.log(`  ✓ ${name}`); }
  console.log(`\n${passed} passed`);
})().catch((e) => { console.error(e); process.exit(1); });
