'use strict';
// Writes the app icon from the procedural drawing: build/icon.png (1024 px; electron-builder turns it into the
// Windows and macOS formats) and build/icons/ (the sizes Linux menus look for).
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { drawIcon } = require('../src/main/icon');

const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function png(size) {
  const bgra = drawIcon(size);
  // PNG wants straight (non-premultiplied) RGBA rows, each prefixed with a filter byte.
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4, o = y * (size * 4 + 1) + 1 + x * 4;
      const a = bgra[i + 3], un = a ? 255 / a : 0;
      raw[o] = Math.min(255, Math.round(bgra[i + 2] * un));
      raw[o + 1] = Math.min(255, Math.round(bgra[i + 1] * un));
      raw[o + 2] = Math.min(255, Math.round(bgra[i] * un));
      raw[o + 3] = a;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const build = path.join(__dirname, '..', 'build');
fs.mkdirSync(path.join(build, 'icons'), { recursive: true });
fs.writeFileSync(path.join(build, 'icon.png'), png(1024));
for (const n of [512, 256, 128, 64, 48, 32]) fs.writeFileSync(path.join(build, 'icons', `${n}x${n}.png`), png(n));
console.log(`wrote icons to ${build}`);
