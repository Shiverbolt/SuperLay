'use strict';
// Linux sensors and process information: /proc, /sys, nvidia-smi, and the X server for the focused window.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { LocalHelper } = require('../local-helper');
const { versionInfo } = require('../pe');
const { X11 } = require('./x11');

const read = (f) => { try { return fs.readFileSync(f, 'utf8').trim(); } catch { return null; } };
const num = (f) => { const v = read(f); return v === null || v === '' || !Number.isFinite(+v) ? null : +v; };
const ls = (d) => { try { return fs.readdirSync(d); } catch { return []; } };

function pciName(vendor, device) {
  for (const f of ['/usr/share/hwdata/pci.ids', '/usr/share/misc/pci.ids', '/var/lib/pciutils/pci.ids']) {
    const txt = read(f);
    if (!txt) continue;
    const start = txt.search(new RegExp(`^${vendor}  `, 'm'));
    if (start < 0) continue;
    const rest = txt.slice(start);
    const next = rest.slice(1).search(/^[0-9a-f]{4} {2}/m);
    const m = (next < 0 ? rest : rest.slice(0, next + 1)).match(new RegExp(`^\\t${device}  (.+)$`, 'm'));
    if (m) return (m[1].match(/\[(.+)\]\s*$/) || [])[1] || m[1];   // "Navi 48 [Radeon RX 9070 XT]" -> the bracket
  }
  return '';
}

/** Graphics cards under a /sys/class/drm directory; the one with the most memory (the discrete card) first. */
function findCards(root = '/sys/class/drm') {
  const VENDORS = { '0x1002': 'AMD', '0x10de': 'NVIDIA', '0x8086': 'Intel' };
  return ls(root).filter((d) => /^card\d+$/.test(d)).map((d) => {
    const dev = path.join(root, d, 'device');
    const vendor = read(path.join(dev, 'vendor')), device = read(path.join(dev, 'device'));
    if (!vendor) return null;
    const hw = ls(path.join(dev, 'hwmon'))[0];
    const name = pciName(vendor.slice(2), (device || '').slice(2));
    const brand = VENDORS[vendor] || '';
    return { dir: path.join(root, d), dev, hwmon: hw ? path.join(dev, 'hwmon', hw) : null, vendor, name: [name.startsWith(brand) ? '' : brand, name || 'GPU'].filter(Boolean).join(' '), vramTotal: num(path.join(dev, 'mem_info_vram_total')) || 0 };
  }).filter(Boolean).sort((a, b) => b.vramTotal - a.vramTotal);
}

/** One reading of an AMD or Intel card. Values the driver doesn't expose are left out. */
function readCard(c) {
  const g = { name: c.name };
  const put = (k, v) => { if (v !== null) g[k] = v; };
  const hz = (f) => { const v = c.hwmon && num(path.join(c.hwmon, f)); return v ? v / 1e6 : null; };
  put('load', num(path.join(c.dev, 'gpu_busy_percent')));
  put('vramUsed', num(path.join(c.dev, 'mem_info_vram_used')));
  if (c.vramTotal) g.vramTotal = c.vramTotal;
  if (c.hwmon) {
    // "edge" is what other tools call GPU temperature; it's temp1 on amdgpu
    const t = num(path.join(c.hwmon, 'temp1_input'));
    if (t) g.temp = t / 1000;
  }
  put('clock', hz('freq1_input') ?? num(path.join(c.dir, 'gt_act_freq_mhz')));
  put('memClock', hz('freq2_input'));
  return g;
}

const SMI = ['name', 'utilization.gpu', 'memory.used', 'memory.total', 'temperature.gpu', 'clocks.gr', 'clocks.mem'];
function parseSmi(line) {
  const [name, ...v] = line.split(',').map((s) => s.trim());
  const [load, used, total, temp, clock, memClock] = v.map((x) => (x !== '' && Number.isFinite(+x) ? +x : null));
  const g = { name: /nvidia/i.test(name) ? name : `NVIDIA ${name}`, load, vramUsed: used === null ? null : used * 1048576, vramTotal: total === null ? null : total * 1048576, temp, clock, memClock };
  for (const k of Object.keys(g)) if (g[k] === null) delete g[k];
  return g;
}

/** Files a process has mapped: under Proton/Wine that includes the game's exe and every DLL it loaded. */
function mappedFiles(pid) {
  const txt = read(`/proc/${pid}/maps`);
  if (txt === null) return null;
  const out = new Set();
  for (const l of txt.split('\n')) { const i = l.indexOf('/'); if (i > 0) out.add(l.slice(i).replace(/ \(deleted\)$/, '')); }
  return [...out];
}

/** The game's file for a pid: the .exe for Proton/Wine processes, otherwise the executable itself. */
function exeOf(pid) {
  const winExe = (read(`/proc/${pid}/cmdline`) || '').split('\0').map((a) => (a.match(/([^\\/]+\.exe)$/i) || [])[1]).find(Boolean);
  if (winExe) {
    const hit = (mappedFiles(pid) || []).find((f) => path.basename(f).toLowerCase() === winExe.toLowerCase());
    if (hit) return hit;
  }
  try { return fs.readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, ''); } catch { return null; }
}

class LinuxHelper extends LocalHelper {
  start(intervalMs) {
    this.cards = findCards();
    if (this.cards.some((c) => c.vendor === '0x10de') || fs.existsSync('/proc/driver/nvidia/version')) this.startSmi();
    super.start(intervalMs);
  }

  startSmi() {
    const p = spawn('nvidia-smi', [`--query-gpu=${SMI.join(',')}`, '--format=csv,noheader,nounits', '-lms', '1000'], { stdio: ['ignore', 'pipe', 'ignore'] });
    this.smi = p;
    let buf = '';
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { buf += d; const lines = buf.split('\n'); buf = lines.pop(); for (const l of lines) if (l.trim()) this.nvidia = parseSmi(l); });
    p.on('error', () => { this.smi = null; });
    p.on('exit', () => { this.smi = null; this.nvidia = null; });
  }

  async sample() {
    const mem = read('/proc/meminfo') || '';
    const kb = (k) => +(mem.match(new RegExp(`^${k}:\\s+(\\d+)`, 'm')) || [])[1] * 1024 || 0;
    const card = this.cards[0];
    const gpu = this.nvidia || (card ? readCard(card) : { name: '' });
    const [fg, windowPids] = await this.focus();
    return { ramUsed: kb('MemTotal') - kb('MemAvailable'), ramTotal: kb('MemTotal'), gpu, fg, windowPids };
  }

  async focus() {
    if (!this.x) {
      if (Date.now() < (this.xRetry || 0)) return [null, []];
      this.xRetry = Date.now() + 5000;
      const x = new X11();
      try { await x.connect(); } catch { return [null, []]; }
      x.on('close', () => { if (this.x === x) this.x = null; });
      this.x = x;
    }
    return Promise.all([this.x.activeWindow(), this.x.windowPids()]);
  }
  focusOverlay(handle) { this.x?.focus(handle.readUInt32LE(0)); }

  async procInfo(pid) {
    const exe = exeOf(pid);
    if (!exe) return null;
    const v = /\.exe$/i.test(exe) ? versionInfo(exe) : {};
    return { pid, path: exe, product: v.product || '', description: v.description || '', company: v.company || '' };
  }

  async modules(pid, pattern) {
    const files = mappedFiles(pid);
    if (!files) return { ok: false, error: 'Process not readable' };
    const re = new RegExp(pattern, 'i');
    return { ok: true, modules: files.filter((f) => re.test(path.basename(f))).map((f) => ({ name: path.basename(f), path: f, version: versionInfo(f).version })) };
  }

  stop() { super.stop(); this.smi?.kill(); this.x?.close(); }
}

module.exports = { LinuxHelper, findCards, readCard, parseSmi, exeOf, mappedFiles };
