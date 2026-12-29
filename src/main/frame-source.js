'use strict';
// Frame times from sources other than PresentMon (MangoHud on Linux, the Metal HUD log on macOS). The
// statistics are PresentMon's; only where the frames come from, and the clock, differ.
const { performance } = require('perf_hooks');
const { PresentMon } = require('./presentmon');

class FrameSource extends PresentMon {
  constructor() { super(); this.lastRowAt = 0; }

  addFrame(pid, app, t, between, gpu = null) {
    let ch = this.chains.get(String(pid));
    if (!ch) { ch = { pid, app, rows: [], runtime: '', mode: '' }; this.chains.set(String(pid), ch); }
    ch.app = app;
    ch.rows.push({ t, between, display: null, type: '', sim: null, gpu, gw: null, lat: null });
    if (t > this.now) this.now = t;
    this.lastRowAt = performance.now();
  }

  /** PresentMon sees every process, so its clock never stops. Here it must run on when the only game goes quiet. */
  advanceClock(graceMs = 700) {
    const p = performance.now();
    if (this.lastRowAt && p - this.lastRowAt > graceMs) this.now += p - Math.max(this.lastRowAt + graceMs, this.clockAt || 0);
    this.clockAt = p;
  }

  setStatus(state, message, exe) {
    if (this.status.state === state && this.status.message === message) return;
    this.status = { state, message, exe: exe || this.status.exe, frameTypeTracking: true };
    this.emit('status', this.status);
  }
}

module.exports = { FrameSource };
