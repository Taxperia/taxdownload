// Motor duman testi — saf Node, Electron gerekmez.
// Lokal Range destekli HTTP sunucusuyla sırayla:
//  1) çok segmentli indirme + SHA bütünlüğü
//  2) ortada duraklat → sürdür → bütünlük
//  3) hız sınırı (~1 MB/s)
//  4) zamanlanmış indirme
//  5) store üzerinden "yeniden başlatma" simülasyonu → otomatik resume
'use strict';

const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { Store } = require('../src/main/engine/store');
const { Throttle } = require('../src/main/engine/throttle');
const { DownloadQueue } = require('../src/main/engine/queue');
const { Scheduler } = require('../src/main/engine/scheduler');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let PASS = 0;
let FAIL = 0;
function ok(cond, name) {
  if (cond) { PASS++; console.log(`  ✓ ${name}`); }
  else { FAIL++; console.error(`  ✗ HATA: ${name}`); }
}

/* ---- test sunucusu: sabit içerik + Range desteği ---- */
function startServer(data) {
  const etag = `"${crypto.createHash('md5').update(data).digest('hex')}"`;
  const server = http.createServer((req, res) => {
    if (req.method === 'HEAD') {
      res.writeHead(200, {
        'Content-Length': data.length,
        'Accept-Ranges': 'bytes',
        ETag: etag,
        'Content-Disposition': 'attachment; filename="smoke.bin"',
      });
      res.end();
      return;
    }
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      let start = m && m[1] !== '' ? Number(m[1]) : 0;
      let end = m && m[2] !== '' ? Number(m[2]) : data.length - 1;
      if (start >= data.length) {
        res.writeHead(416, { 'Content-Range': `bytes */${data.length}` });
        res.end();
        return;
      }
      end = Math.min(end, data.length - 1);
      res.writeHead(206, {
        'Content-Type': 'application/octet-stream',
        'Content-Range': `bytes ${start}-${end}/${data.length}`,
        'Content-Length': end - start + 1,
        ETag: etag,
        'Content-Disposition': 'attachment; filename="smoke.bin"',
      });
      res.end(data.subarray(start, end + 1));
      return;
    }
    res.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': data.length,
      'Accept-Ranges': 'bytes',
      ETag: etag,
      'Content-Disposition': 'attachment; filename="smoke.bin"',
    });
    res.end(data);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port, etag })));
}

function waitFor(queue, id, statuses, timeoutMs = 120000) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve, reject) => {
    const t = setInterval(() => {
      const task = queue.tasks.find((x) => x.id === id);
      if (!task) { clearInterval(t); reject(new Error('görev bulunamadı')); return; }
      if (statuses.includes(task.status)) {
        clearInterval(t);
        resolve(task);
      } else if (Date.now() > deadline) {
        clearInterval(t);
        reject(new Error(`zaman aşımı: durum=${task.status} hata=${task.error}`));
      }
    }, 100);
  });
}

async function sha256(file) {
  const h = crypto.createHash('sha256');
  h.update(await fs.promises.readFile(file));
  return h.digest('hex');
}

async function main() {
  // 20 MB test verisi (1MB blok × 20 — rastgele ama hızlı)
  const block = crypto.randomBytes(1024 * 1024);
  const data = Buffer.concat(Array.from({ length: 20 }, () => block));
  const expectedSha = crypto.createHash('sha256').update(data).digest('hex');

  const { server, port } = await startServer(data);
  const url = (name) => `http://127.0.0.1:${port}/${name}.bin`;

  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'taxdown-smoke-'));
  const store = new Store(workDir);
  store.settings.set('downloadDir', workDir);
  const throttle = new Throttle();
  const queue = new DownloadQueue(store, { throttle });

  console.log('— 1) Çok segmentli indirme (8 bağlantı, 20 MB) —');
  // ilerleme olaylarını görebilmek için test boyunca makul bir hızda sınırla
  throttle.setRate(8 * 1024 * 1024);
  let maxActive = 0;
  queue.on('task-progress', (snap) => { maxActive = Math.max(maxActive, snap.activeSegments || 0); });
  const s1 = await queue.add({ url: url('multi'), source: 'manual' });
  const t1 = await waitFor(queue, s1.id, ['completed'], 60000);
  ok(t1.size === data.length, `boyut doğru (${t1.size} byte)`);
  ok(t1.segments.length >= 2, `segment sayısı ≥ 2 (${t1.segments.length})`);
  ok(maxActive >= 2, `paralel çalışma görüldü (max ${maxActive} aktif segment)`);
  ok((await sha256(t1.filePath)) === expectedSha, 'SHA-256 bütünlüğü');

  console.log('— 2) Duraklat / Sürdür —');
  throttle.setRate(4 * 1024 * 1024);
  const s2 = await queue.add({ url: url('pausable'), source: 'manual' });
  const t2 = await waitFor(queue, s2.id, ['downloading']);
  while (t2.receivedBytes() < 4 * 1024 * 1024 && t2.status === 'downloading') await sleep(50);
  await queue.pause(t2.id);
  ok(t2.status === 'paused', 'duraklatıldı');
  ok(t2.receivedBytes() < data.length, `tamamlanmadan durdu (${t2.receivedBytes()} byte alındı)`);
  ok(fs.existsSync(t2.filePath), 'yarım dosya diskte');
  throttle.setRate(0);
  await queue.resume(t2.id);
  await waitFor(queue, t2.id, ['completed']);
  ok((await sha256(t2.filePath)) === expectedSha, 'sürdürme sonrası bütünlük');

  console.log('— 3) Hız sınırı (1 MB/s) —');
  throttle.setRate(1024 * 1024);
  const s3 = await queue.add({ url: url('limited'), source: 'manual' });
  await waitFor(queue, s3.id, ['downloading']);
  await sleep(2500);
  const t3 = queue.tasks.find((x) => x.id === s3.id);
  const measured = t3.speed();
  ok(measured > 300 * 1024 && measured < 1900 * 1024, `hız sınırda: ${fmt(measured)}/s`);
  throttle.setRate(0);
  await waitFor(queue, t3.id, ['completed']);
  ok((await sha256(t3.filePath)) === expectedSha, 'sınırlı indirme bütünlüğü');

  console.log('— 4) Zamanlama —');
  const scheduler = new Scheduler(queue, store);
  const s4 = await queue.add({ url: url('scheduled'), source: 'manual', scheduledAt: new Date(Date.now() + 1200).toISOString() });
  const t4 = queue.tasks.find((x) => x.id === s4.id);
  ok(t4.status === 'scheduled', 'kurulumda durum: zamanlandı');
  await waitFor(queue, s4.id, ['downloading', 'completed'], 30000);
  ok(['downloading', 'completed'].includes(t4.status), 'zamanı gelince başladı');
  await waitFor(queue, s4.id, ['completed']);
  scheduler.destroy();

  console.log('— 5) Çökme simülasyonu → otomatik resume —');
  throttle.setRate(4 * 1024 * 1024);
  const s5 = await queue.add({ url: url('restart'), source: 'manual' });
  await waitFor(queue, s5.id, ['downloading']);
  const t5 = queue.tasks.find((x) => x.id === s5.id);
  while (t5.receivedBytes() < 3 * 1024 * 1024 && t5.status === 'downloading') await sleep(50);
  // DÜZGÜN kapanma YOK — çökme: debounce ile yazılan kalıcı kayıt disk'e düşsün yeter
  await sleep(700);
  ok(store.downloads.get('items').some((x) => x.id === s5.id && x.status === 'downloading' && x.segments?.length),
    'çökme anında ilerleme diske yazılmış');

  // yeni "süreç": yeni store + queue, kalıcı kayıttan restore
  const store2 = new Store(workDir);
  store2.settings.set('downloadDir', workDir);
  const throttle2 = new Throttle();
  const queue2 = new DownloadQueue(store2, { throttle: throttle2 });
  throttle2.setRate(0); // restore sonrası tam hız
  queue2.restore();
  const t5b = queue2.tasks.find((x) => x.id === s5.id);
  ok(!!t5b, 'kayıt yeniden yüklendi');
  ok(t5b.status === 'queued', `çökmüş indirme otomatik kuyruğa alındı (durum: ${t5b.status})`);
  await waitFor(queue2, s5.id, ['completed'], 180000);
  ok((await sha256(t5b.filePath)) === expectedSha, 'yeniden başlatma sonrası bütünlük');

  server.close();
  fs.rmSync(workDir, { recursive: true, force: true });
  throttle.destroy();

  console.log(`\nSonuç: ${PASS} başarılı, ${FAIL} hatalı`);
  process.exit(FAIL ? 1 : 0);
}

function fmt(n) {
  if (!Number.isFinite(n)) return '—';
  return n > 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.round(n / 1024)} KB`;
}

main().catch((err) => {
  console.error('DUMAN TESTİ ÇÖKTÜ:', err);
  process.exit(1);
});
