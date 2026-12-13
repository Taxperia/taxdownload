// Paketli uygulama pipe ping testi — iki userData adayını da dener.
'use strict';
const net = require('net');
const fs = require('fs');
const path = require('path');

let name = null;
for (const n of ['TaxDownload', 'taxdownload']) {
  try {
    const v = fs.readFileSync(path.join(process.env.APPDATA, n, 'pipe-name.txt'), 'utf8').trim();
    if (v.startsWith('\\\\.\\pipe\\')) { name = v; break; }
  } catch { /* yok */ }
}
if (!name) { console.error('pipe adı bulunamadı'); process.exit(1); }
console.log('bulunan pipe:', name);
const s = net.connect(name);
s.setTimeout(8000);
s.on('connect', () => s.write(JSON.stringify({ type: 'ping' }) + '\n'));
s.on('data', (d) => { console.log('paketli uygulama yanıtı:', d.toString().trim()); process.exit(0); });
s.on('error', (e) => { console.error('hata:', e.message); process.exit(1); });
s.on('timeout', () => { console.error('zaman aşımı'); process.exit(2); });
