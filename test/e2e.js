'use strict';
// End-to-end check on Linux or macOS: starts SuperLay with a throwaway profile, runs a real 3D program through
// superlay-run and reads what SuperLay measured. Usage: node test/e2e.js [--shots dir] <program> [args...]
//   Linux: node test/e2e.js vkcube     (needs a display, MangoHud and vulkan-tools)
// SUPERLAY_APP=<path> tests a packaged build instead of the source tree.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const argv = process.argv.slice(2);
const shots = argv[0] === '--shots' ? argv.splice(0, 2)[1] : null;
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-e2e-'));
const data = path.join(home, 'data');
const PORT = (+process.env.E2E_PORT || 9333);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const kids = [];
let closing = false;

async function until(what, fn, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } await sleep(250); }
  throw new Error(`Timed out: ${what} (last: ${JSON.stringify(last)})`);
}

async function page(name) {
  const t = await until(`${name} window`, async () => (await (await fetch(`http://127.0.0.1:${PORT}/json`)).json()).find((x) => x.type === 'page' && x.url.endsWith(name)));
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
  let id = 0; const wait = new Map();
  ws.onmessage = (m) => { const d = JSON.parse(m.data); wait.get(d.id)?.(d); wait.delete(d.id); };
  const cdp = (method, params = {}) => new Promise((r) => { wait.set(++id, r); ws.send(JSON.stringify({ id, method, params })); });
  return {
    cdp,
    eval: async (expression) => {
      const r = (await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result;
      if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      return r.result.value;
    },
    shot: async (file) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); fs.writeFileSync(path.join(shots, file), Buffer.from((await cdp('Page.captureScreenshot')).result.data, 'base64')); } },
  };
}

(async () => {
  const packaged = process.env.SUPERLAY_APP;
  const args = [`--user-data-dir=${data}`, `--remote-debugging-port=${PORT}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];
  const env = { ...process.env, SUPERLAY_FG_LOG: path.join(home, 'stats.jsonl') };
  const app = packaged ? spawn(packaged, args, { env, stdio: 'inherit' }) : spawn(require('electron'), [...args, path.join(__dirname, '..')], { env, stdio: 'inherit' });
  kids.push(app);
  const ui = await page('settings.html');
  const overlay = await page('overlay.html');
  const diag = () => ui.eval('superlay.diagnostics()');
  await until('capture ready', async () => (await diag()).presentmon.state === 'running');
  const info = await ui.eval('superlay.getSettings().then((s) => s.platform)');
  console.log('platform', JSON.stringify(info));
  assert.strictEqual(await overlay.eval(`document.body.classList.contains('shown')`), false, 'overlay hidden without a game');

  const game = spawn(info.runner, argv, { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  kids.push(game);
  let said = '';
  for (const o of [game.stdout, game.stderr]) o.on('data', (d) => { said = (said + d).slice(-4000); });
  game.on('exit', (code, sig) => { if (!closing) console.error(`the program ended by itself (${sig || code}):\n${said}`); });
  // A player has the game in front; here SuperLay's settings window may have opened over it.
  const x = process.platform === 'linux' ? await new (require('../src/main/linux/x11').X11)().connect() : null;
  const focusGame = async (pid) => { for (const w of x && pid ? await x.cardinals(x.root, '_NET_CLIENT_LIST') : []) if (await x.pidOf(w) === pid) x.focus(w); };
  const first = await until('frames from the game', async () => { const d = await diag(); if (!d.target) await focusGame(d.processes[0]?.pid); return d.target?.stats?.displayedFps > 0 && d; }, 40000)
    .catch(async (e) => { const d = await diag(); console.error('program output:\n' + said, '\nstate:', JSON.stringify({ ...d, settings: undefined }).slice(0, 2500)); throw e; });
  console.log('target', first.target.app, first.target.exe, 'gpu', JSON.stringify(first.gpu), 'cpu', first.cpu, 'window', JSON.stringify(first.foreground));
  assert.ok(first.target.exe, 'the game\'s file is known');
  // On a slow machine the settings window can still open now and take the focus, which rightly hides the overlay.
  const inGame = async () => {
    const d = await diag();
    if (!d.target) { console.log('in front instead of the game:', JSON.stringify(d.foreground)); await focusGame(first.target.pid || d.processes[0]?.pid); }
    return d.target?.stats?.displayedFps > 0 && d;
  };
  await sleep(3000);
  const s = (await until('the game in front', inGame)).target.stats;
  console.log(`uncapped: ${s.displayedFps.toFixed(1)} fps, 1% low ${s.low1Fps.toFixed(1)}, pacing ${s.pacingMs.toFixed(2)} ms`);
  assert.strictEqual(await overlay.eval(`document.body.classList.contains('shown')`), true, 'overlay shown');
  const shown = +(await overlay.eval(`document.getElementById('fps').textContent`));
  assert.ok(shown > 0, 'the overlay shows a frame rate');
  await ui.shot('settings.png'); await overlay.shot('overlay.png');

  if (info.limiter) {
    const exe = path.basename(first.target.exe);
    for (const cap of [60, 30]) {
      const r = await ui.eval(`superlay.rtssApply({ exe: ${JSON.stringify(exe)}, limit: ${cap}, mode: 'back-edge' })`);
      assert.ok(r.ok, r.message);
      const got = await until(`cap ${cap}`, async () => { const f = (await inGame()).target?.stats?.displayedFps; return f && Math.abs(f - cap) < cap * 0.05 && f; }, 12000);
      console.log(`cap ${cap}: ${got.toFixed(1)} fps`);
    }
    await sleep(1000);
    await overlay.shot('overlay-capped.png');
  }
  if (process.env.E2E_HOLD) { console.log('holding'); await sleep(+process.env.E2E_HOLD); }

  closing = true;
  process.kill(-game.pid);
  await until('overlay hides after the game closes', async () => !(await overlay.eval(`document.body.classList.contains('shown')`)));
  console.log('overlay hidden after exit\ne2e passed');
})().catch((e) => { console.error('e2e FAILED:', e.message); process.exitCode = 1; }).finally(async () => {
  try { process.kill(-kids[1]?.pid); } catch { /* closed */ }
  // through its own Quit path: on Wayland the app restarts itself once, so the first process isn't the app
  try { const v = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json(); const w = new WebSocket(v.webSocketDebuggerUrl); w.onopen = () => w.send('{"id":1,"method":"Browser.close"}'); await sleep(1000); } catch { /* not running */ }
  kids[0]?.kill();
  await sleep(1500);
  fs.rmSync(home, { recursive: true, force: true });
  process.exit();
});
