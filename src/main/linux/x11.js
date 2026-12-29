'use strict';
// A very small X11 client (just what SuperLay asks the X server), so no native module or xprop/xdotool is needed.
// Works on X11 desktops and, through XWayland, for the X11 windows that Wine/Proton and most games create.
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const pad = (n) => (4 - (n % 4)) % 4;

/** The MIT-MAGIC-COOKIE-1 for a local display from an Xauthority file, or null. */
function readCookie(buf, display) {
  let o = 0;
  const field = () => { const n = buf.readUInt16BE(o); const v = buf.subarray(o + 2, o + 2 + n); o += 2 + n; return v; };
  while (o + 2 <= buf.length) {
    const family = buf.readUInt16BE(o); o += 2;
    const [addr, num, name, data] = [field(), field(), field(), field()];
    if (name.toString() !== 'MIT-MAGIC-COOKIE-1') continue;
    if (num.length && num.toString() !== String(display)) continue;
    if (family === 65535 || (family === 256 && addr.toString() === os.hostname())) return data;
  }
  return null;
}

class X11 extends EventEmitter {
  constructor() { super(); this.seq = 0; this.waiting = new Map(); this.atoms = new Map(); }

  connect(display = process.env.DISPLAY) {
    const m = String(display || '').match(/^(?:unix)?:(\d+)/);
    if (!m) return Promise.reject(new Error('No local X display'));
    const files = [process.env.XAUTHORITY, path.join(os.homedir(), '.Xauthority')].filter(Boolean);
    let cookie = null;
    for (const f of files) { try { cookie = cookie || readCookie(fs.readFileSync(f), m[1]); } catch { /* none */ } }
    return new Promise((resolve, reject) => {
      const s = net.connect(`/tmp/.X11-unix/X${m[1]}`);
      this.sock = s;
      let buf = Buffer.alloc(0), ready = false;
      const fail = (e) => { this.close(); if (!ready) reject(e); };
      s.on('error', fail);
      s.on('close', () => { fail(new Error('X connection closed')); this.emit('close'); });
      s.on('connect', () => {
        const name = Buffer.from(cookie ? 'MIT-MAGIC-COOKIE-1' : ''), data = cookie || Buffer.alloc(0);
        const h = Buffer.alloc(12);
        h.write('l', 0); h.writeUInt16LE(11, 2); h.writeUInt16LE(name.length, 6); h.writeUInt16LE(data.length, 8);
        s.write(Buffer.concat([h, name, Buffer.alloc(pad(name.length)), data, Buffer.alloc(pad(data.length))]));
      });
      s.on('data', (d) => {
        buf = Buffer.concat([buf, d]);
        if (!ready) {
          if (buf.length < 8) return;
          const len = 8 + buf.readUInt16LE(6) * 4;
          if (buf.length < len) return;
          if (buf[0] !== 1) return fail(new Error(`X server refused the connection: ${buf.subarray(8, 8 + buf[1]).toString()}`));
          const vendor = buf.readUInt16LE(24), formats = buf[29];
          this.root = buf.readUInt32LE(40 + vendor + pad(vendor) + formats * 8);
          buf = buf.subarray(len);
          ready = true;
          resolve(this);
        }
        while (buf.length >= 32) {
          const len = buf[0] === 1 || (buf[0] & 127) === 35 ? 32 + buf.readUInt32LE(4) * 4 : 32;
          if (buf.length < len) return;
          const msg = buf.subarray(0, len);
          buf = buf.subarray(len);
          if (msg[0] > 1) continue;                       // events: none are selected
          const w = this.waiting.get(msg.readUInt16LE(2));
          if (w) { this.waiting.delete(msg.readUInt16LE(2)); w(msg[0] === 1 ? msg : null); }   // errors (window gone) read as null
        }
      });
    });
  }

  close() {
    for (const w of this.waiting.values()) w(null);
    this.waiting.clear();
    this.sock?.destroy();
    this.sock = null;
  }

  send(op, data, body) {
    if (!this.sock) return false;
    const len = 4 + body.length + pad(body.length);
    const b = Buffer.alloc(len);
    b[0] = op; b[1] = data; b.writeUInt16LE(len / 4, 2); body.copy(b, 4);
    this.seq = (this.seq + 1) & 0xffff;
    this.sock.write(b);
    return true;
  }
  ask(op, data, body) {
    if (!this.send(op, data, body)) return Promise.resolve(null);
    const seq = this.seq;
    return new Promise((r) => this.waiting.set(seq, r));
  }
  static u32(...v) { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32LE(x >>> 0, i * 4)); return b; }

  async atom(name) {
    if (this.atoms.has(name)) return this.atoms.get(name);
    const n = Buffer.from(name), h = Buffer.alloc(4);
    h.writeUInt16LE(n.length, 0);
    const r = await this.ask(16, 0, Buffer.concat([h, n]));
    const a = r ? r.readUInt32LE(8) : 0;
    this.atoms.set(name, a);
    return a;
  }

  async property(win, name) {
    const r = await this.ask(20, 0, X11.u32(win, await this.atom(name), 0, 0, 4096));
    if (!r || !r[1]) return null;
    return r.subarray(32, 32 + r.readUInt32LE(16) * (r[1] / 8));
  }
  async cardinals(win, name) {
    const p = await this.property(win, name);
    return p ? Array.from({ length: p.length >> 2 }, (_, i) => p.readUInt32LE(i * 4)) : [];
  }

  /**
   * The process behind a window, from the X server itself (X-Resource QueryClientIds). Programs may not set
   * _NET_WM_PID at all, and in a container it is the wrong number; the server always knows. Falls back to the property.
   */
  async pidOf(win) {
    if (this.xres === undefined) {
      const n = Buffer.from('X-Resource'), h = Buffer.alloc(4);
      h.writeUInt16LE(n.length, 0);
      const e = await this.ask(98, 0, Buffer.concat([h, n]));
      this.xres = e && e[8] ? e[9] : 0;
      // 1.2 has client ids; the server wants the version negotiated first
      if (this.xres) { const v = await this.ask(this.xres, 0, Buffer.from([1, 2, 0, 0])); if (!v || v.readUInt16LE(8) * 100 + v.readUInt16LE(10) < 102) this.xres = 0; }
    }
    if (this.xres) {
      const r = await this.ask(this.xres, 4, X11.u32(1, win, 2));
      if (r && r.readUInt32LE(8) && r.length >= 48 && r.readUInt32LE(40) >= 4) return r.readUInt32LE(44);
    }
    return (await this.cardinals(win, '_NET_WM_PID'))[0] || 0;
  }

  /** The active window as { pid, title, minimized, x, y, w, h } in screen pixels, or null when no X11 window has focus. */
  async activeWindow() {
    const [win] = await this.cardinals(this.root, '_NET_ACTIVE_WINDOW');
    if (!win) return null;
    const [pid, name, geo, pos, attr] = await Promise.all([
      this.pidOf(win), this.property(win, '_NET_WM_NAME'), this.ask(14, 0, X11.u32(win)),
      this.ask(40, 0, X11.u32(win, this.root, 0)), this.ask(3, 0, X11.u32(win)),
    ]);
    if (!geo || !pos) return null;
    return {
      pid, title: name ? name.toString('utf8').replace(/\0+$/, '') : '', minimized: attr ? attr[26] !== 2 : false,
      x: pos.readInt16LE(12), y: pos.readInt16LE(14), w: geo.readUInt16LE(16), h: geo.readUInt16LE(18),
    };
  }

  /** Pids that own a managed X11 window (used to tell "in the background" from "a native Wayland game"). */
  async windowPids() {
    const wins = await this.cardinals(this.root, '_NET_CLIENT_LIST');
    const pids = await Promise.all(wins.map((w) => this.pidOf(w)));
    return [...new Set(pids.filter(Boolean))];
  }

  /** Gives a window the keyboard (arrange mode: the overlay isn't managed by the window manager). */
  focus(win) { this.send(42, 1, X11.u32(win, 0)); }
}

module.exports = { X11, readCookie };
