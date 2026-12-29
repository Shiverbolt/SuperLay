'use strict';
// Base for the Linux and macOS sensor helpers. Same interface as helper.js (the Windows one), but in this
// process: subclasses fill in sample(), which returns the parts of a tick the platform can read.
const { EventEmitter } = require('events');
const os = require('os');
const { versionInfo } = require('./pe');

class LocalHelper extends EventEmitter {
  constructor() { super(); this.last = null; this.busy = false; }

  start(intervalMs = 500) {
    this.prevCpu = os.cpus();
    const tick = async () => {
      if (this.busy || this.stopped) return;    // a slow sample must not pile up
      this.busy = true;
      try {
        const s = await this.sample();
        if (this.stopped) return;
        this.last = { type: 'tick', cpu: this.cpuLoad(), ramTotal: os.totalmem(), admin: false, perfLogUser: false, ...s };
        this.emit('tick', this.last);
        this.report('running');
      } catch (e) { this.report('error', e.message); } finally { this.busy = false; }
    };
    this.timer = setInterval(tick, intervalMs);
    tick();
  }

  report(state, message = '') {
    if (this.state === state && this.message === message) return;
    this.state = state; this.message = message;
    this.emit('status', { state, message, gpu: this.last?.gpu?.name || '' });
  }

  cpuLoad() {
    const now = os.cpus();
    let idle = 0, total = 0;
    now.forEach((c, i) => {
      const p = this.prevCpu[i]?.times;
      if (!p) return;
      for (const k of Object.keys(c.times)) total += c.times[k] - p[k];
      idle += c.times.idle - p.idle;
    });
    this.prevCpu = now;
    return total > 0 ? Math.max(0, Math.min(100, 100 * (1 - idle / total))) : this.last?.cpu;
  }

  async versions(paths) { return { files: paths.map((p) => { const v = versionInfo(p); return { path: p, version: v.version, orig: v.orig }; }) }; }
  async modules() { return null; }
  async mapped(paths) { return { files: paths.map((path) => ({ path, state: 'unknown' })) }; }
  focusOverlay() { /* only needed on X11 */ }
  stop() { this.stopped = true; clearInterval(this.timer); }
}

module.exports = { LocalHelper };
