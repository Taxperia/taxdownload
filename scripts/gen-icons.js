// TaxDownload ikon üretici — harici bağımlılık yok.
// PNG'yi zlib ile, ICO'yu PNG-in-ICO biçiminde elle yazar.
// Çıktılar: build/icon.ico, src/main/assets/tray.png, src/renderer/assets/icon.png,
//           extension/icons/icon{16,48,128}.png
'use strict';

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const ROOT = path.join(__dirname, '..');

/* ---------------- PNG ---------------- */
const CRC_TABLE = (() => {
  const t = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c;
  }
  return t;
})();

function crc32(buf) {
  let c = ~0;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (~c) >>> 0;
}

function chunk(type, data) {
  const head = Buffer.alloc(4);
  head.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([head, body, crc]);
}

function pngEncode(width, height, rgba) {
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;   // bit depth
  ihdr[9] = 6;   // color type RGBA
  const stride = width * 4 + 1;
  const raw = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    raw[y * stride] = 0; // filter: none
    rgba.copy(raw, y * stride + 1, y * width * 4, (y + 1) * width * 4);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

/* ---------------- Çizim ---------------- */
function lerp(a, b, t) { return a + (b - a) * t; }
function mix(c1, c2, t) {
  return [
    Math.round(lerp(c1[0], c2[0], t)),
    Math.round(lerp(c1[1], c2[1], t)),
    Math.round(lerp(c1[2], c2[2], t)),
  ];
}

function insideRoundedRect(px, py, cx, cy, hw, hh, r) {
  const dx = Math.max(Math.abs(px - cx) - hw + r, 0);
  const dy = Math.max(Math.abs(py - cy) - hh + r, 0);
  return dx * dx + dy * dy <= r * r;
}

function insideTriangle(px, py, a, b, c) {
  const s1 = (b[0] - a[0]) * (py - a[1]) - (b[1] - a[1]) * (px - a[0]);
  const s2 = (c[0] - b[0]) * (py - b[1]) - (c[1] - b[1]) * (px - b[0]);
  const s3 = (a[0] - c[0]) * (py - c[1]) - (a[1] - c[1]) * (px - c[0]);
  const hasNeg = s1 < 0 || s2 < 0 || s3 < 0;
  const hasPos = s1 > 0 || s2 > 0 || s3 > 0;
  return !(hasNeg && hasPos);
}

function insideRect(px, py, x0, y0, x1, y1) {
  return px >= x0 && px <= x1 && py >= y0 && py <= y1;
}

// Koyu zemin + gökyüzü mavisi aşağı ok
function drawIcon(size) {
  const SS = 3; // süperörnekleme
  const rgba = Buffer.alloc(size * size * 4);
  const bgTop = [17, 28, 48], bgBottom = [13, 20, 34];
  const arrowTop = [125, 211, 252], arrowBottom = [56, 189, 248];
  const stroke = [56, 189, 248];

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let bgCov = 0, arCov = 0, stCov = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const px = x + (sx + 0.5) / SS;
          const py = y + (sy + 0.5) / SS;
          const u = px / size, v = py / size;
          const bg = insideRoundedRect(px, py, size / 2, size / 2, size * 0.49, size * 0.49, size * 0.22);
          if (!bg) continue;
          bgCov++;
          // iç kenar çizgisi
          const outer = insideRoundedRect(px, py, size / 2, size / 2, size * 0.435, size * 0.435, size * 0.19);
          if (!outer) stCov++;
          // ok: gövde + üçgen kafa
          const stem = insideRect(px, py, size * 0.415, size * 0.20, size * 0.585, size * 0.52);
          const head = insideTriangle(px, py,
            [size * 0.27, size * 0.50],
            [size * 0.73, size * 0.50],
            [size * 0.50, size * 0.82]);
          if (stem || head) arCov++;
        }
      }
      const total = SS * SS;
      const i = (y * size + x) * 4;
      if (bgCov === 0) { rgba[i + 3] = 0; continue; }
      const t = y / size;
      let r = lerp(bgTop[0], bgBottom[0], t);
      let g = lerp(bgTop[1], bgBottom[1], t);
      let b = lerp(bgTop[2], bgBottom[2], t);
      const bc = bgCov / total;
      if (arCov > 0) {
        const ac = Math.min(arCov / total, 1);
        const ar = mix(arrowTop, arrowBottom, t);
        r = lerp(r, ar[0], ac); g = lerp(g, ar[1], ac); b = lerp(b, ar[2], ac);
      }
      if (stCov > 0) {
        const sc = Math.min(stCov / total, 1) * 0.55;
        r = lerp(r, stroke[0], sc); g = lerp(g, stroke[1], sc); b = lerp(b, stroke[2], sc);
      }
      rgba[i] = Math.round(r);
      rgba[i + 1] = Math.round(g);
      rgba[i + 2] = Math.round(b);
      rgba[i + 3] = Math.round(bc * 255);
    }
  }
  return rgba;
}

/* ---------------- ICO ---------------- */
function icoEncode(pngs) {
  const count = pngs.length;
  const dir = Buffer.alloc(6);
  dir.writeUInt16LE(0, 0);
  dir.writeUInt16LE(1, 2);
  dir.writeUInt16LE(count, 4);
  const entries = [];
  let offset = 6 + 16 * count;
  const blobs = [];
  for (const { size, png } of pngs) {
    const e = Buffer.alloc(16);
    e[0] = size === 256 ? 0 : size;
    e[1] = size === 256 ? 0 : size;
    e[2] = 0; // palet yok
    e[3] = 0;
    e.writeUInt16LE(1, 4);  // planes
    e.writeUInt16LE(32, 6); // bpp
    e.writeUInt32LE(png.length, 8);
    e.writeUInt32LE(offset, 12);
    offset += png.length;
    entries.push(e);
    blobs.push(png);
  }
  return Buffer.concat([dir, ...entries, ...blobs]);
}

/* ---------------- Üretim ---------------- */
function main() {
  const sizes = [16, 24, 32, 48, 64, 128, 256];
  const pngBySize = new Map();
  for (const s of sizes) {
    const png = pngEncode(s, s, drawIcon(s));
    pngBySize.set(s, png);
  }

  const ico = icoEncode(sizes.map((s) => ({ size: s, png: pngBySize.get(s) })));
  const outIco = path.join(ROOT, 'build');
  fs.mkdirSync(outIco, { recursive: true });
  fs.writeFileSync(path.join(outIco, 'icon.ico'), ico);

  const write = (rel, size) => {
    const p = path.join(ROOT, rel);
    fs.mkdirSync(path.dirname(p), { recursive: true });
    fs.writeFileSync(p, pngBySize.get(size));
    console.log('yazıldı:', path.relative(ROOT, p));
  };
  write('src/main/assets/tray.png', 32);
  write('src/renderer/assets/icon.png', 256);
  write('extension/icons/icon16.png', 16);
  write('extension/icons/icon48.png', 48);
  write('extension/icons/icon128.png', 128);
  console.log('yazıldı: build/icon.ico');
}

main();
