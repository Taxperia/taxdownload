// Çalışan TaxDownload uygulamasına karşı uçtan uca test:
//  1) Named pipe → add-download → uygulama kuyruğu → indirme tamamlanmalı
//  2) Native messaging host modu (electron --native-messaging-host):
//     tarayıcının göndereceği gibi çerçeveli mesaj → pipe → yanıt
'use strict';

const http = require('http');
const net = require('net');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const PIPE = '\\\\.\\pipe\\taxdownload';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function candidatePaths() {
  const paths = [];
  try {
    const unique = fs.readFileSync(path.join(process.env.APPDATA, 'taxdownload', 'pipe-name.txt'), 'utf8').trim();
    if (unique.startsWith('\\\\.\\pipe\\')) paths.push(unique);
  } catch { /* yok */ }
  paths.push(PIPE);
  return paths;
}

async function pipeRequest(msg, timeoutMs = 20000) {
  let lastErr;
  for (const p of candidatePaths()) {
    try {
      return await new Promise((resolve, reject) => {
        const socket = net.connect(p);
        let buf = '';
        let done = false;
        const finish = (fn, v) => { if (!done) { done = true; try { socket.destroy(); } catch {} fn(v); } };
        socket.setTimeout(timeoutMs);
        socket.on('connect', () => socket.write(JSON.stringify(msg) + '\n'));
        socket.on('data', (d) => {
          buf += d.toString('utf8');
          const i = buf.indexOf('\n');
          if (i >= 0) {
            try { finish(resolve, JSON.parse(buf.slice(0, i))); } catch (e) { finish(reject, e); }
          }
        });
        socket.on('error', (e) => finish(reject, e));
        socket.on('timeout', () => finish(reject, new Error('pipe zaman aşımı')));
      });
    } catch (e) { lastErr = e; }
  }
  throw lastErr;
}

function nmFrame(obj) {
  const payload = Buffer.from(JSON.stringify(obj), 'utf8');
  const head = Buffer.alloc(4);
  head.writeUInt32LE(payload.length, 0);
  return Buffer.concat([head, payload]);
}

(async () => {
  // yerel test dosyası sunucusu
  const block = crypto.randomBytes(1024 * 1024);
  const data = Buffer.concat(Array.from({ length: 6 }, () => block));
  const server = http.createServer((req, res) => {
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (m) {
      const start = m[1] !== '' ? Number(m[1]) : 0;
      let end = m[2] !== '' ? Number(m[2]) : data.length - 1;
      end = Math.min(end, data.length - 1);
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${data.length}`,
        'Content-Length': end - start + 1,
        ETag: '"e2e"',
      });
      res.end(data.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, { 'Content-Length': data.length, ETag: '"e2e"', 'Accept-Ranges': 'bytes' });
    res.end(data);
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  const url = `http://127.0.0.1:${port}/e2e-test.bin`;
  console.log('[test] yerel sunucu:', url);

  // 1) Pipe üzerinden ekleme
  const resp1 = await pipeRequest({ type: 'add-download', url, source: 'chrome' });
  console.log('[pipe] yanıt:', JSON.stringify(resp1));
  if (!resp1.ok) { console.error('pipe ekleme BAŞARISIZ'); process.exit(1); }

  // ping
  const ping = await pipeRequest({ type: 'ping' });
  console.log('[pipe] ping:', JSON.stringify(ping));

  // 2) Native messaging host — tarayıcı simülasyonu.
  // Gerçek akış: tarayıcı → launcher.cmd → electron.exe (ELECTRON_RUN_AS_NODE=1) → nmh-host.js
  const electronExe = path.join(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe');
  const appRoot = path.join(__dirname, '..');
  const hostJs = path.join(appRoot, 'src', 'main', 'native', 'nmh-host.js');
  const nmh = spawn(electronExe, [hostJs], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', TAXDOWN_APP_DIR: appRoot },
  });
  let nmBuf = Buffer.alloc(0);
  const nmResponse = new Promise((resolve, reject) => {
    nmh.stdout.on('data', (d) => {
      nmBuf = Buffer.concat([nmBuf, d]);
      while (nmBuf.length >= 4) {
        const len = nmBuf.readUInt32LE(0);
        if (len > 1024 * 1024) { nmBuf = nmBuf.subarray(1); continue; }
        if (nmBuf.length < 4 + len) break;
        try { resolve(JSON.parse(nmBuf.slice(4, 4 + len).toString('utf8'))); }
        catch (e) { reject(e); }
        return;
      }
    });
    nmh.on('error', reject);
    setTimeout(() => reject(new Error('nmh yanıt zaman aşımı')), 30000);
  });
  await sleep(1000); // host'un stdin'i bağlamasına izin ver
  nmh.stdin.write(nmFrame({ type: 'add-download', url: `${url}?src=nmh`, referrer: 'http://localhost/test', source: 'firefox' }));
  const resp2 = await nmResponse;
  console.log('[nmh] yanıt:', JSON.stringify(resp2));
  nmh.stdin.end();
  await sleep(500);
  nmh.kill();

  // 3) Kalıcı kayıttan tamamlanma kontrolü (userData)
  const storeFile = path.join(process.env.APPDATA, 'taxdownload', 'downloads.json');
  let completed = false;
  for (let i = 0; i < 60; i++) {
    await sleep(1000);
    try {
      const j = JSON.parse(fs.readFileSync(storeFile, 'utf8'));
      const ours = (j.items || []).filter((x) => x.url && x.url.startsWith(url));
      if (ours.length >= 2 && ours.every((x) => x.status === 'completed')) { completed = true; break; }
      if (ours.some((x) => x.status === 'failed')) {
        console.error('görev hatalı:', JSON.stringify(ours.find((x) => x.status === 'failed')));
        process.exit(1);
      }
    } catch { /* henüz yazılmamış olabilir */ }
  }
  console.log(completed ? '[store] her iki indirme de tamamlandı ✓' : '[store] tamamlanma doğrulanamadı');
  server.close();
  process.exit(completed && resp2.ok ? 0 : 1);
})().catch((e) => { console.error('E2E HATA:', e); process.exit(1); });
