'use strict';
// Linux frame capture and frame limiter, both through MangoHud (what RTSS + PresentMon are on Windows).
// Games start through a small launcher (superlay-run) that turns MangoHud on with SuperLay's own settings: its
// HUD hidden, every frame time logged to a file SuperLay reads, and the game's frame cap.
const fs = require('fs');
const path = require('path');
const { performance } = require('perf_hooks');
const { FrameSource } = require('../frame-source');
const { recommendCap } = require('../rtss');

const TRIM_BYTES = 4 * 1024 * 1024;
const RENEW_MS = 30 * 60 * 1000;

const sh = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const safeId = (s) => String(s).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80);
/** Which settings file a game uses. The launcher works out the same name; keep the two in step. */
const confId = ({ appId, exe }) => (appId ? `steam-${safeId(appId)}` : safeId(path.basename(exe || 'game')));

const baseConf = (logs) => `# Written by SuperLay. Changes to fps_limit apply while the game runs.
no_display
output_folder=${logs}
autostart_log=1
log_interval=0
fps_limit=0
`;

const launcher = (confs, logs) => `#!/bin/sh
# SuperLay game launcher (rewritten each time SuperLay starts).
# In Steam: Properties > Launch options:  "<path to this file>" %command%
confs=${sh(confs)}
logs=${sh(logs)}
if ! command -v mangohud >/dev/null 2>&1; then exec "$@"; fi   # never stop a game from starting
if [ -n "$SteamAppId" ] && [ "$SteamAppId" != 0 ]; then id="steam-$SteamAppId"; else id=$(basename -- "$1"); fi
# Wine games: name the settings after the .exe, not after wine
for a in "$@"; do case "$a" in *.exe|*.EXE) [ -n "\${SteamAppId#0}" ] || id=$(printf %s "$a" | sed 's|.*[/\\\\]||') ;; esac; done
id=$(printf %s "$id" | tr -c 'A-Za-z0-9._-' _ | cut -c1-80)
mkdir -p "$confs" "$logs"
conf="$confs/$id.conf"
[ -s "$conf" ] || cat > "$conf" <<EOF
${baseConf(logs)}EOF
unset MANGOHUD_CONFIG
export MANGOHUD_CONFIGFILE="$conf"
exec mangohud "$@"
`;

function findMangoHud(dirs = (process.env.PATH || '').split(':')) {
  for (const d of [...dirs, '/usr/bin', '/usr/local/bin']) {
    const f = path.join(d, 'mangohud');
    try { fs.accessSync(f, fs.constants.X_OK); return f; } catch { /* next */ }
  }
  return null;
}

class MangoHud extends FrameSource {
  constructor(dataDir) {
    super();
    this.dir = path.join(dataDir, 'mangohud');
    this.confs = path.join(this.dir, 'games');
    this.logs = path.join(this.dir, 'logs');
    this.runner = path.join(dataDir, 'superlay-run');
    this.files = new Map();     // log file -> { fd, pid, app, offset, rest, cols, base }
  }

  start() {
    this.stop();
    fs.mkdirSync(this.confs, { recursive: true });
    fs.mkdirSync(this.logs, { recursive: true });
    fs.writeFileSync(this.runner, launcher(this.confs, this.logs), { mode: 0o755 });
    fs.chmodSync(this.runner, 0o755);
    this.check();
    this.scanTimer = setInterval(() => { this.check(); this.scan(); }, 500);
    this.readTimer = setInterval(() => this.poll(), 50);
  }

  check() {
    const bin = findMangoHud();
    if (bin) this.setStatus('running', '', bin); else this.setStatus('missing', 'MangoHud isn\'t installed.');
  }

  stop() {
    clearInterval(this.scanTimer); clearInterval(this.readTimer);
    for (const f of this.files.values()) fs.closeSync(f.fd);
    this.files.clear();
    this.setStatus('stopped', '');
  }

  /** Finds new logs and which process writes each one; removes the logs of games that have closed. */
  scan() {
    let names;
    try { names = fs.readdirSync(this.logs).filter((n) => n.endsWith('.csv')); } catch { return; }
    const owners = names.length ? this.owners() : new Map();
    for (const n of names) {
      const file = path.join(this.logs, n);
      const pid = owners.get(n);
      const open = this.files.get(file);
      if (pid) { if (!open) this.open(file, pid); continue; }
      // Nobody is writing it: a finished game, a MangoHud summary, or a log it is just about to open.
      try {
        if (!open && Date.now() - fs.statSync(file).mtimeMs < 5000) continue;
        if (open) { this.readLog(open); fs.closeSync(open.fd); this.files.delete(file); }
        fs.unlinkSync(file);
      } catch { /* gone */ }
    }
  }

  owners() {
    const out = new Map();
    for (const pid of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(pid) || +pid === process.pid) continue;
      let fds;
      try { fds = fs.readdirSync(`/proc/${pid}/fd`); } catch { continue; }
      for (const fd of fds) {
        try {
          const to = fs.readlinkSync(`/proc/${pid}/fd/${fd}`);
          if (path.dirname(to) === this.logs) out.set(path.basename(to), +pid);
        } catch { /* closed meanwhile */ }
      }
    }
    return out;
  }

  open(file, pid) {
    let fd;
    try { fd = fs.openSync(file, 'r+'); } catch { return; }
    const app = path.basename(file).replace(/_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.csv$/, '');
    this.files.set(file, { file, fd, pid, app, offset: 0, rest: '', cols: null, base: null, openedAt: Date.now() });
  }

  poll() {
    for (const f of this.files.values()) this.readLog(f);
    this.advanceClock();
  }

  readLog(f) {
    let size;
    try { size = fs.fstatSync(f.fd).size; } catch { return; }
    if (size > f.offset) {
      const buf = Buffer.alloc(Math.min(size - f.offset, TRIM_BYTES));
      const n = fs.readSync(f.fd, buf, 0, buf.length, f.offset);
      f.offset += n;
      const lines = (f.rest + buf.toString('latin1', 0, n)).split('\n');
      f.rest = lines.pop();
      this.onLines(f, lines);
    }
    // MangoHud appends, so emptying the file under it is safe; otherwise a long session would fill the disk.
    if (f.offset > TRIM_BYTES && f.offset === size) { try { fs.ftruncateSync(f.fd, 0); f.offset = 0; } catch { /* keep growing */ } }
  }

  onLines(f, lines) {
    const frames = [];
    for (const line of lines) {
      const c = line.split(',');
      if (!f.cols) {
        if (c.includes('frametime') && c.includes('elapsed')) f.cols = { ms: c.indexOf('frametime'), at: c.indexOf('elapsed') };
        continue;
      }
      const ms = +c[f.cols.ms], at = +c[f.cols.at] / 1e6;
      if (ms > 0 && at > 0 && ms < 60000) frames.push([at, ms]);
    }
    if (!frames.length) return;
    // Each log counts from its own start: line its newest frame up with the wall clock once.
    if (f.base === null) f.base = performance.now() - frames[frames.length - 1][0];
    for (const [at, ms] of frames) this.addFrame(f.pid, f.app, f.base + at, ms);
  }

  /** MangoHud keeps every logged frame in the game's memory until its settings reload, so reload them now and then. */
  housekeeping() {
    super.housekeeping();
    for (const f of this.files.values()) {
      if (Date.now() - f.openedAt < RENEW_MS) continue;
      f.openedAt = Date.now();
      const conf = confOfPid(f.pid);
      if (conf && path.dirname(conf) === this.confs) { try { fs.writeFileSync(conf, fs.readFileSync(conf)); } catch { /* next time */ } }
    }
  }
}

function confOfPid(pid) {
  try { return (fs.readFileSync(`/proc/${pid}/environ`, 'latin1').split('\0').find((e) => e.startsWith('MANGOHUD_CONFIGFILE=')) || '').slice(20) || null; } catch { return null; }
}

// ---------------------------------------------------------------- limiter: the same interface as rtss.js
const METHODS = { 'front-edge': 'early', 'back-edge': 'late' };

function parseConf(text) {
  const get = (k) => (text.match(new RegExp(`^${k}=([^\\s,]*)`, 'm')) || [])[1];
  const limit = +get('fps_limit') || 0;
  return { limit, mode: get('fps_limit_method') === 'early' ? 'front-edge' : 'back-edge', source: 'game' };
}

function withCap(text, { limit, mode }) {
  const set = { fps_limit: limit, fps_limit_method: METHODS[mode] || 'late' };
  let out = text;
  for (const [k, v] of Object.entries(set)) {
    const re = new RegExp(`^${k}=.*$`, 'm');
    out = re.test(out) ? out.replace(re, `${k}=${v}`) : `${out.replace(/\n*$/, '\n')}${k}=${v}\n`;
  }
  return out;
}

class MangoLimiter {
  /** gameOf(exeName) -> { pid?, appId?, exe }: which game the limiter page means by an exe name. */
  constructor(source, gameOf) { this.source = source; this.gameOf = gameOf; this.recommendCap = recommendCap; }

  async locate() { const f = findMangoHud(); return f ? { dir: this.source.confs, version: '' } : null; }
  async isRunning() { return true; }
  brokerReady() { return true; }

  fileFor(exe) {
    const g = this.gameOf(exe) || { exe };
    const live = g.pid && confOfPid(g.pid);
    return live && path.dirname(live) === this.source.confs ? live : path.join(this.source.confs, `${confId(g)}.conf`);
  }
  readProfile(_dir, exe) {
    try { return parseConf(fs.readFileSync(this.fileFor(exe), 'utf8')); } catch { return { limit: 0, mode: 'back-edge', source: 'none' }; }
  }
  async applyCap(_dir, exe, { limit, mode }) {
    const file = this.fileFor(exe);
    let text = baseConf(this.source.logs);
    try { text = fs.readFileSync(file, 'utf8') || text; } catch { /* first cap for this game */ }
    try { fs.writeFileSync(file, withCap(text, { limit: Math.round(limit), mode })); } catch (e) { return { ok: false, message: e.message }; }
    return { ok: true, message: 'Applied.' };
  }
}

module.exports = { MangoHud, MangoLimiter, findMangoHud, parseConf, withCap, confId };
