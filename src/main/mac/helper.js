'use strict';
// macOS sensors and process information: ioreg for the GPU, vm_stat for memory, window.js for the front window.
const path = require('path');
const { execFile, spawn } = require('child_process');
const { LocalHelper } = require('../local-helper');

// osascript can't read inside the asar archive
const SCRIPT = path.join(__dirname, 'window.js').replace('app.asar', 'app.asar.unpacked');

const run = (cmd, args) => new Promise((resolve) => execFile(cmd, args, { timeout: 5000, maxBuffer: 8 * 1024 * 1024 }, (e, out) => resolve(e ? '' : String(out))));

/** ioreg's IOAccelerator entries -> the busiest GPU. Apple GPUs share system memory, so they have no VRAM total. */
function parseIoreg(txt) {
  const gpus = txt.split(/^\+-o /m).slice(1).map((b) => {
    const stats = (b.match(/"PerformanceStatistics" = \{(.*)\}/) || [])[1] || '';
    const v = (k) => { const m = stats.match(new RegExp(`"${k.replace(/[()%]/g, '\\$&')}"=(\\d+)`)); return m ? +m[1] : null; };
    const g = { name: (b.match(/"model" = <?"([^"]+)"/) || [])[1] || 'GPU' };
    const put = (k, x) => { if (x !== null && x !== undefined) g[k] = x; };
    put('load', v('Device Utilization %') ?? v('GPU Activity(%)'));
    put('vramUsed', v('In use system memory') ?? v('vramUsedBytes'));
    const mb = (b.match(/"VRAM,totalMB" = (\d+)/) || [])[1];
    if (mb) g.vramTotal = +mb * 1048576;
    put('temp', v('Temperature(C)'));             // AMD cards in Intel Macs
    put('clock', v('Core Clock(MHz)'));
    put('memClock', v('Memory Clock(MHz)'));
    return g;
  });
  return gpus.sort((a, b) => (b.load || 0) - (a.load || 0))[0] || null;
}

/** Memory in use the way Activity Monitor counts it: app + wired + compressed. */
function parseVmStat(txt) {
  const page = +(txt.match(/page size of (\d+)/) || [])[1] || 4096;
  const v = (k) => +(txt.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) || [])[1] || 0;
  return page * (v('Anonymous pages') - v('Pages purgeable') + v('Pages wired down') + v('Pages occupied by compressor'));
}

class MacHelper extends LocalHelper {
  start(intervalMs = 500) { this.startWindows(intervalMs); super.start(intervalMs); }

  startWindows(ms) {
    const p = spawn('/usr/bin/osascript', ['-l', 'JavaScript', SCRIPT, String(ms), String(process.pid)], { stdio: ['ignore', 'pipe', 'pipe'] });
    this.win = p;
    let buf = '', err = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { buf += d; const l = buf.split('\n'); buf = l.pop(); for (const s of l) { try { this.fg = JSON.parse(s).fg; } catch { /* partial */ } } });
    p.stderr.setEncoding('utf8');
    p.stderr.on('data', (d) => { err = (err + d).slice(-500); });
    p.on('error', () => {});
    p.on('exit', (code) => {
      if (this.stopped) return;
      if (code === 0) { this.startWindows(ms); return; }     // it ends itself regularly, see window.js
      this.fg = null;
      console.error('window helper:', err.trim());
      this.winTimer = setTimeout(() => this.startWindows(ms), 3000);
    });
  }

  async sample() {
    const [io, vm] = await Promise.all([run('/usr/sbin/ioreg', ['-r', '-d', '1', '-w', '0', '-c', 'IOAccelerator']), run('/usr/bin/vm_stat', [])]);
    return { gpu: parseIoreg(io) || { name: '' }, ramUsed: parseVmStat(vm), fg: this.fg || null };
  }

  async procInfo(pid) {
    const exe = (await run('/bin/ps', ['-o', 'comm=', '-p', String(pid)])).trim();
    if (!exe) return null;
    const bundle = (exe.match(/([^/]+)\.app\/Contents\/MacOS\//) || [])[1] || '';
    return { pid, path: exe, product: bundle, description: '', company: '' };
  }

  stop() { super.stop(); clearTimeout(this.winTimer); this.win?.kill(); }
}

module.exports = { MacHelper, parseIoreg, parseVmStat };
