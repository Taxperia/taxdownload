// Uzantı derleme: extension/ (Chromium kaynağı) → extension/firefox/ ortak
// dosyaları kopyalar ve dağıtım paketlerini üretir:
//   dist-ext/taxdownload-chrome-<sürüm>.zip   (Chrome Web Store / Edge Add-ons)
//   dist-ext/taxdownload-firefox-<sürüm>.xpi  (AMO'ya yükleme / imzalama)
// Bağımlılıksız: zip yazıcı burada (deflate + CRC32, ileri eğik çizgili yollar).
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'extension');
const FF = path.join(SRC, 'firefox');
const OUT = path.join(ROOT, 'dist-ext');

const SHARED = ['background.js', 'popup.html', 'popup.js', 'options.html', 'options.js', 'ui.css', 'icons'];

function copyRecursive(from, to) {
  const st = fs.statSync(from);
  if (st.isDirectory()) {
    fs.mkdirSync(to, { recursive: true });
    for (const f of fs.readdirSync(from)) copyRecursive(path.join(from, f), path.join(to, f));
  } else {
    fs.copyFileSync(from, to);
  }
}

/* ---------- minimal zip yazıcı ---------- */

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function listFiles(dir, base = dir, skip = new Set()) {
  const out = [];
  for (const f of fs.readdirSync(dir).sort()) {
    const full = path.join(dir, f);
    if (skip.has(full)) continue;
    if (fs.statSync(full).isDirectory()) out.push(...listFiles(full, base, skip));
    else out.push({ full, name: path.relative(base, full).split(path.sep).join('/') });
  }
  return out;
}

function writeZip(files, outPath) {
  const locals = [];
  const centrals = [];
  let offset = 0;
  // sabit DOS zamanı (yeniden üretilebilir paket): 2026-01-01 00:00
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const { full, name } of files) {
    const data = fs.readFileSync(full);
    const comp = zlib.deflateRawSync(data, { level: 9 });
    const nameBuf = Buffer.from(name, 'utf8');
    const crc = crc32(data);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(0x0800, 6); // UTF-8 adlar
    lh.writeUInt16LE(8, 8);
    lh.writeUInt16LE(dosTime, 10);
    lh.writeUInt16LE(dosDate, 12);
    lh.writeUInt32LE(crc, 14);
    lh.writeUInt32LE(comp.length, 18);
    lh.writeUInt32LE(data.length, 22);
    lh.writeUInt16LE(nameBuf.length, 26);
    lh.writeUInt16LE(0, 28);
    locals.push(lh, nameBuf, comp);

    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0);
    ch.writeUInt16LE(20, 4);
    ch.writeUInt16LE(20, 6);
    ch.writeUInt16LE(0x0800, 8);
    ch.writeUInt16LE(8, 10);
    ch.writeUInt16LE(dosTime, 12);
    ch.writeUInt16LE(dosDate, 14);
    ch.writeUInt32LE(crc, 16);
    ch.writeUInt32LE(comp.length, 20);
    ch.writeUInt32LE(data.length, 24);
    ch.writeUInt16LE(nameBuf.length, 28);
    ch.writeUInt32LE(offset, 42);
    centrals.push(ch, nameBuf);
    offset += lh.length + nameBuf.length + comp.length;
  }
  const centralSize = centrals.reduce((s, b) => s + b.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  fs.writeFileSync(outPath, Buffer.concat([...locals, ...centrals, end]));
}

/* ---------- çalıştır ---------- */

for (const f of SHARED) {
  const from = path.join(SRC, f);
  if (!fs.existsSync(from)) throw new Error(`eksik dosya: ${from}`);
  copyRecursive(from, path.join(FF, f));
}
console.log('✓ extension/firefox/ ortak dosyalar güncellendi');

const version = JSON.parse(fs.readFileSync(path.join(SRC, 'manifest.json'), 'utf8')).version;
fs.mkdirSync(OUT, { recursive: true });

const chromeZip = path.join(OUT, `taxdownload-chrome-${version}.zip`);
writeZip(listFiles(SRC, SRC, new Set([FF])), chromeZip);
console.log('✓', path.relative(ROOT, chromeZip));

const ffXpi = path.join(OUT, `taxdownload-firefox-${version}.xpi`);
writeZip(listFiles(FF), ffXpi);
console.log('✓', path.relative(ROOT, ffXpi));
