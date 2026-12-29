'use strict';
// macOS frame capture: Apple's Metal performance HUD can log every frame's present interval and GPU time to the
// system log. Games started through superlay-run have it on (invisible); SuperLay reads the log.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { performance } = require('perf_hooks');
const { FrameSource } = require('../frame-source');

// Frames arrive in one batch a second. They're played out this much later, so the graph and numbers move
// steadily instead of in one-second jumps.
const DELAY_MS = 1200;

const LAUNCHER = `#!/bin/sh
# SuperLay game launcher (rewritten each time SuperLay starts).
# In Steam: Properties > Launch options:  "<path to this file>" %command%
# Other games, in Terminal:  "<path to this file>" /Applications/Game.app
export MTL_HUD_ENABLED=1 MTL_HUD_LOG_ENABLED=1 MTL_HUD_OPACITY=0 MTL_HUD_DISABLE_MENU_BAR=1
case "$1" in
  *.app|*.app/)
    exec open --env MTL_HUD_ENABLED=1 --env MTL_HUD_LOG_ENABLED=1 --env MTL_HUD_OPACITY=0 --env MTL_HUD_DISABLE_MENU_BAR=1 "$@" ;;
esac
exec "$@"
`;

/**
 * "metal-HUD: <first frame>,<memory...>,<interval>,<gpu>,<interval>,<gpu>..." -> [[intervalMs, gpuMs], ...]
 * Some versions put a missed-frames count before the two memory values, so the number of fields ahead of the pairs
 * follows from whether the total is odd or even.
 */
function parseHud(msg) {
  const m = String(msg).match(/metal-HUD:\s*([\d.,\s-]+)/);
  if (!m) return null;
  const v = m[1].split(',').map((s) => parseFloat(s)).filter(Number.isFinite);
  const head = v.length % 2 ? 3 : 4;
  const out = [];
  for (let i = head; i + 1 < v.length; i += 2) if (v[i] > 0) out.push([v[i], v[i + 1]]);
  return out;
}

class MetalHud extends FrameSource {
  constructor(dataDir) { super(); this.runner = path.join(dataDir, 'superlay-run'); this.queue = []; this.ends = new Map(); }

  start() {
    this.stop();
    fs.mkdirSync(path.dirname(this.runner), { recursive: true });
    fs.writeFileSync(this.runner, LAUNCHER, { mode: 0o755 });
    fs.chmodSync(this.runner, 0o755);
    const p = spawn('/usr/bin/log', ['stream', '--style', 'ndjson', '--level', 'debug', '--predicate', 'eventMessage CONTAINS "metal-HUD:"'], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.proc = p;
    this.setStatus('running', '', '/usr/bin/log');
    let buf = '', err = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); for (const s of l) this.onLog(s); });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => { err = (err + d).slice(-500); });
    p.on('error', (e) => this.setStatus('error', e.message));
    p.on('exit', (code) => {
      if (this.proc !== p) return;
      this.proc = null;
      if (/admin/i.test(err)) return this.setStatus('denied', 'macOS lets only administrator accounts read the frame log.');
      this.setStatus('error', `Log reader exited (${code}). ${err.trim()}`);
      this.retry = setTimeout(() => this.start(), 4000);
    });
    this.playTimer = setInterval(() => { this.play(); this.advanceClock(); }, 50);
  }

  onLog(line) {
    if (line[0] !== '{') return;                    // the "Filtering the log data" banner
    let e;
    try { e = JSON.parse(line); } catch { return; }
    const frames = parseHud(e.eventMessage);
    if (frames?.length) this.onFrames(e.processID, path.basename(e.processImagePath || ''), frames);
  }

  onFrames(pid, app, frames, now = performance.now()) {
    // Batches follow one another: continue where the last one ended unless that has drifted from the clock.
    const total = frames.reduce((a, f) => a + f[0], 0);
    const prev = this.ends.get(pid);
    let t = prev !== undefined && Math.abs(prev + total - now) < 400 ? prev : now - total;
    for (const [ms, gpu] of frames) { t += ms; this.queue.push([t + DELAY_MS, pid, app, ms, gpu]); }
    this.ends.set(pid, t);
  }

  play(now = performance.now()) {
    let i = 0;
    while (i < this.queue.length && this.queue[i][0] <= now) { const [t, pid, app, ms, gpu] = this.queue[i++]; this.addFrame(pid, app, t, ms, gpu); }
    if (i) this.queue.splice(0, i);
  }

  stop() {
    clearInterval(this.playTimer); clearTimeout(this.retry);
    const p = this.proc;
    this.proc = null;
    p?.kill();
    this.setStatus('stopped', '');
  }
}

module.exports = { MetalHud, parseHud, LAUNCHER };
