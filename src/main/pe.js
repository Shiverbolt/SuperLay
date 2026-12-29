'use strict';
// Version information of a Windows .exe/.dll, read from the file itself: on Linux, games run under Proton/Wine
// and there is no Windows API to ask.
const fs = require('fs');

function resourceSection(fd) {
  const h = Buffer.alloc(4096);
  const n = fs.readSync(fd, h, 0, h.length, 0);
  if (n < 512 || h.toString('latin1', 0, 2) !== 'MZ') return null;
  const pe = h.readUInt32LE(0x3c);
  if (pe + 24 > n || h.toString('latin1', pe, pe + 4) !== 'PE\0\0') return null;
  const count = h.readUInt16LE(pe + 6), first = pe + 24 + h.readUInt16LE(pe + 20);
  for (let i = 0; i < count; i++) {
    const o = first + i * 40;
    if (o + 40 > n) return null;
    if (h.toString('latin1', o, o + 8).replace(/\0+$/, '') !== '.rsrc') continue;
    const size = h.readUInt32LE(o + 16);
    if (size > 64 * 1024 * 1024) return null;
    const buf = Buffer.alloc(size);
    return buf.subarray(0, fs.readSync(fd, buf, 0, size, h.readUInt32LE(o + 20)));
  }
  return null;
}

/** { version, product, description, company, orig }, empty strings where the file doesn't say. */
function versionInfo(file) {
  const out = { version: '', product: '', description: '', company: '', orig: '' };
  let fd;
  try {
    fd = fs.openSync(file, 'r');
    const rs = resourceSection(fd);
    const root = rs ? rs.indexOf(Buffer.from('VS_VERSION_INFO', 'utf16le')) : -1;
    if (root < 0) return out;
    const info = rs.subarray(root, root + 8192);
    const fixed = info.indexOf(Buffer.from([0xbd, 0x04, 0xef, 0xfe]));
    if (fixed >= 0 && fixed + 16 <= info.length) {
      const ms = info.readUInt32LE(fixed + 8), ls = info.readUInt32LE(fixed + 12);
      out.version = [ms >>> 16, ms & 0xffff, ls >>> 16, ls & 0xffff].join('.');
    }
    const text = (name) => {
      const k = Buffer.from(`${name}\0`, 'utf16le');
      const at = info.indexOf(k);
      if (at < 0) return '';
      let o = at + k.length, s = '';
      while (o + 1 < info.length && !info.readUInt16LE(o)) o += 2;   // alignment padding
      // an empty value is followed directly by the next entry's header, whose first word is a length, not text
      if (o - (at + k.length) > 4) return '';
      for (; o + 1 < info.length; o += 2) { const c = info.readUInt16LE(o); if (!c) break; s += String.fromCharCode(c); }
      return s.trim();
    };
    Object.assign(out, { product: text('ProductName'), description: text('FileDescription'), company: text('CompanyName'), orig: text('OriginalFilename') });
  } catch { /* unreadable */ } finally { if (fd !== undefined) fs.closeSync(fd); }
  return out;
}

module.exports = { versionInfo };
