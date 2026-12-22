// Güvenlik ve kuyruk gerileme testleri — saf Node, Electron gerekmez.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const { Store } = require('../src/main/engine/store');
const { Throttle } = require('../src/main/engine/throttle');
const { DownloadQueue } = require('../src/main/engine/queue');
const { sanitizeFilename } = require('../src/main/engine/downloadTask');
const { mayCarryCredentials } = require('../src/main/engine/httpreq');
const { markFromInternet, zoneContent } = require('../src/main/engine/zone');
const { HttpBridge } = require('../src/main/httpServer');
const { Pairing } = require('../src/main/pairing');
const { applyStartup } = require('../src/main/startup');
const { cmdPath, unpackedExtensionId } = require('../src/main/native/register');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const DATA = crypto.randomBytes(5 * 1024 * 1024);
const secrets = {
  encrypt: (s) => Buffer.from(s).reverse().toString('base64'),
  decrypt: (s) => Buffer.from(s, 'base64').reverse().toString(),
};

async function listen(t, handler) {
  const server = http.createServer(handler);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { port: server.address().port, url: `http://127.0.0.1:${server.address().port}` };
}

/** Yavaş dosya sunucusu: range=false → Range başlığını yok sayar */
function fileHandler({ range = true, onRequest = () => {} } = {}) {
  return (req, res) => {
    onRequest(req);
    const m = range && /^bytes=(\d+)-(\d*)$/.exec(req.headers.range || '');
    const start = m ? Number(m[1]) : 0;
    const end = m && m[2] ? Number(m[2]) : DATA.length - 1;
    res.writeHead(m ? 206 : 200, {
      'Content-Length': end - start + 1,
      ...(m ? { 'Content-Range': `bytes ${start}-${end}/${DATA.length}` } : {}),
    });
    let pos = start;
    const timer = setInterval(() => {
      if (res.destroyed) { clearInterval(timer); return; }
      const next = Math.min(pos + 128 * 1024, end + 1);
      res.write(DATA.subarray(pos, next));
      pos = next;
      if (pos > end) { clearInterval(timer); res.end(); }
    }, 5);
  };
}

function makeQueue(t, settings = {}, deps = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'taxdown-reg-'));
  const dir = path.join(root, 'user', 'Downloads');
  fs.mkdirSync(path.join(root, 'user', 'Startup'), { recursive: true });
  const store = new Store(path.join(root, 'profile'));
  store.settings.set('downloadDir', dir);
  for (const [k, v] of Object.entries(settings)) store.settings.set(k, v);
  const throttle = new Throttle();
  const queue = new DownloadQueue(store, { throttle, secrets, ...deps });
  t.after(async () => {
    await queue.shutdown();
    throttle.destroy();
    fs.rmSync(root, { recursive: true, force: true });
  });
  return { queue, store, root, dir };
}

async function until(fn, what, ms = 20000) {
  const end = Date.now() + ms;
  while (!fn()) {
    if (Date.now() > end) throw new Error(`zaman aşımı: ${what}`);
    await sleep(20);
  }
}
const settled = (task) => until(() => ['completed', 'failed'].includes(task.status), `iş bitmedi (${task.status})`);
const taskOf = (queue, snap) => queue.tasks.find((x) => x.id === snap.id);

test('dışarıdan gelen dosya adı indirme klasöründen çıkamaz', async (t) => {
  const { url } = await listen(t, fileHandler());
  const { queue, root, dir } = makeQueue(t);
  const task = taskOf(queue, await queue.add({ url: `${url}/x`, filename: '../Startup/evil.bat' }));
  await settled(task);
  assert.equal(task.status, 'completed');
  assert.equal(path.dirname(task.filePath), dir);
  assert.deepEqual(fs.readdirSync(path.join(root, 'user', 'Startup')), []);

  for (const bad of ['..', '../..', '..\\..\\a.exe', 'C:\\x\\b.exe', '/etc/c', 'd.txt:stream', '']) {
    const safe = sanitizeFilename(bad, 'indirme');
    assert.ok(safe && !/[\\/:]/.test(safe) && safe !== '..' && safe !== '.', `${bad} → ${safe}`);
  }
  assert.equal(sanitizeFilename('NUL.txt'), '_NUL.txt');
});

test('kalıcı kayıttan gelen dosya adı da temizlenir', async (t) => {
  const { url } = await listen(t, fileHandler());
  const { queue, store, dir } = makeQueue(t);
  store.downloads.set('items', [{
    id: 'eski', url: `${url}/x`, dir, filename: '../Startup/evil.bat', status: 'queued', size: -1, segments: [], httpMeta: {}, maxSegments: 2, maxRetries: 1,
  }]);
  queue.restore();
  await settled(queue.tasks[0]);
  assert.equal(path.dirname(queue.tasks[0].filePath), dir);
});

test('çerez başka kökene gitmez, kendi kökenine gider', async (t) => {
  const seenB = [];
  const seenA = [];
  const b = await listen(t, fileHandler({ onRequest: (r) => seenB.push(r.headers.cookie) }));
  const file = fileHandler();
  const a = await listen(t, (req, res) => {
    seenA.push(req.headers.cookie);
    if (req.url === '/ayni') { res.writeHead(302, { Location: '/dosya' }).end(); return; }
    if (req.url === '/baska') { res.writeHead(302, { Location: `${b.url}/dosya` }).end(); return; }
    file(req, res);
  });
  const { queue } = makeQueue(t);
  const x = taskOf(queue, await queue.add({ url: `${a.url}/baska`, filename: 'x', cookies: 's=GIZLI' }));
  await settled(x);
  assert.equal(x.status, 'completed');
  assert.ok(seenB.length >= 2);
  assert.ok(seenB.every((c) => c === undefined));

  seenA.length = 0;
  await settled(taskOf(queue, await queue.add({ url: `${a.url}/ayni`, filename: 'y', cookies: 's=GIZLI' })));
  assert.ok(seenA.length >= 3 && seenA.every((c) => c === 's=GIZLI'));

  assert.equal(mayCarryCredentials('http://a.com/', 'https://a.com/'), true);
  assert.equal(mayCarryCredentials('https://a.com/', 'http://a.com/'), false);
  assert.equal(mayCarryCredentials('https://a.com/', 'https://b.a.com/'), false);
});

test('çerez diske açık yazılmaz, yeniden açılışta kullanılır, bitince silinir', async (t) => {
  const seen = [];
  const { url } = await listen(t, fileHandler({ onRequest: (r) => seen.push(r.headers.cookie) }));
  const { queue, store } = makeQueue(t);
  const file = path.join(store.dir, 'downloads.json');
  const task = taskOf(queue, await queue.add({ url: `${url}/x`, filename: 'x', cookies: 's=GIZLI' }));
  await until(() => task.receivedBytes() > 1e6, 'ilerleme');
  await queue.pause(task.id);
  store.flushAll();
  assert.ok(!fs.readFileSync(file, 'utf8').includes('GIZLI'));
  assert.ok(!JSON.stringify(queue.serialize()).includes('GIZLI'));

  const store2 = new Store(store.dir);
  const queue2 = new DownloadQueue(store2, { throttle: new Throttle(), secrets });
  queue2.restore();
  seen.length = 0;
  queue2.resume(task.id);
  await settled(queue2.tasks[0]);
  assert.ok(seen.length && seen.every((c) => c === 's=GIZLI'));
  store2.flushAll();
  assert.ok(!fs.readFileSync(file, 'utf8').includes('cookiesEnc'));
  await queue2.shutdown();
});

test('indirme bitince ve hata verince sıradaki başlar', async (t) => {
  let most = 0;
  const file = fileHandler({ onRequest: () => { most = Math.max(most, queue.tasks.filter((x) => x.status === 'downloading').length); } });
  const { url } = await listen(t, (req, res) => (req.url === '/yok' ? res.writeHead(404).end() : file(req, res)));
  const { queue } = makeQueue(t, { parallelDownloads: 1 });
  const tasks = [];
  for (const n of ['a', 'yok', 'b', 'c']) tasks.push(taskOf(queue, await queue.add({ url: `${url}/${n}`, filename: n })));
  for (const x of tasks) await settled(x);
  assert.deepEqual(tasks.map((x) => x.status), ['completed', 'failed', 'completed', 'completed']);
  assert.equal(most, 1);
});

test('kapanırken sıradaki indirme başlatılmaz', async (t) => {
  const { url } = await listen(t, fileHandler());
  const { queue } = makeQueue(t, { parallelDownloads: 1 });
  const a = taskOf(queue, await queue.add({ url: `${url}/a`, filename: 'a' }));
  const b = taskOf(queue, await queue.add({ url: `${url}/b`, filename: 'b' }));
  await until(() => a.receivedBytes() > 0, 'başlama');
  await queue.shutdown();
  await sleep(200);
  assert.equal(a.status, 'paused');
  assert.equal(b.status, 'queued');
});

test('yarım dosya silinirse veya sunucu Range bilmiyorsa baştan indirilir', async (t) => {
  const withRange = await listen(t, fileHandler());
  const noRange = await listen(t, fileHandler({ range: false }));
  const { queue } = makeQueue(t);
  for (const [url, drop] of [[withRange.url, true], [withRange.url, false], [noRange.url, false]]) {
    const task = taskOf(queue, await queue.add({ url: `${url}/x`, filename: 'x.bin' }));
    await until(() => task.receivedBytes() > 5e5, 'ilerleme');
    await queue.pause(task.id);
    if (drop) fs.unlinkSync(task.filePath);
    queue.resume(task.id);
    await settled(task);
    assert.equal(task.status, 'completed', task.error);
    assert.ok(fs.readFileSync(task.filePath).equals(DATA));
  }
});

test('HTTP 416 sonsuz isteğe dönüşmez', async (t) => {
  let hits = 0;
  const { url } = await listen(t, (req, res) => {
    hits++;
    if (req.headers.range === 'bytes=0-0') {
      res.writeHead(206, { 'Content-Range': `bytes 0-0/${DATA.length}`, 'Content-Length': 1 }).end('x');
    } else res.writeHead(416).end();
  });
  const { queue } = makeQueue(t);
  const task = taskOf(queue, await queue.add({ url: `${url}/x`, filename: 'x' }));
  await settled(task);
  assert.equal(task.status, 'failed');
  assert.ok(hits < 20, `${hits} istek`);
});

/* ---------------- tarayıcı köprüsü ---------------- */

const EXT = 'chrome-extension://aaaabbbbccccddddeeeeffffgggghhhh';

/** extension/background.js'i sahte bir tarayıcıda çalıştırır */
function loadExtension(origin, ports) {
  const local = {};
  const noop = () => {};
  const ev = { addListener: noop };
  const chrome = {
    runtime: {
      id: 'x', getManifest: () => ({ version: 'test' }), getURL: (x) => x, lastError: null,
      onInstalled: ev, onStartup: ev, onMessage: ev,
      sendNativeMessage: async () => { throw new Error('native yok'); },
    },
    storage: {
      sync: { get: async (d) => ({ ...d, notifications: false }) },
      local: {
        get: async (d) => ({ ...d, ...local }),
        set: async (v) => { Object.assign(local, v); },
        remove: async (k) => { delete local[k]; },
      },
    },
    cookies: { getAll: async () => [{ name: 's', value: 'GIZLI' }] },
    action: { setBadgeBackgroundColor: noop, setBadgeText: noop },
    downloads: { onDeterminingFilename: ev },
    contextMenus: { onClicked: ev, removeAll: (cb) => cb(), create: noop },
    notifications: { create: noop },
  };
  const ctx = vm.createContext({
    chrome, crypto: crypto.webcrypto, TextEncoder, AbortController, setTimeout, clearTimeout, URL, console,
    navigator: { userAgent: 'Chrome' },
    fetch: (url, o) => fetch(url, { ...o, headers: { ...o.headers, Origin: origin } }),
  });
  const src = fs.readFileSync(path.join(__dirname, '..', 'extension', 'background.js'), 'utf8')
    .replace(/const PORTS = \[.*?\];/, `const PORTS = ${JSON.stringify(ports)};`);
  vm.runInContext(src, ctx);
  return { ctx, local };
}

async function makeBridge(t, answer) {
  const got = [];
  const asked = [];
  let pairs = {};
  const pairing = new Pairing(
    { load: () => pairs, save: (p) => { pairs = p; } },
    async (info) => { asked.push(info); return answer; }
  );
  const bridge = new HttpBridge((msg, reply) => {
    if (msg.type === 'add-download') got.push(msg);
    reply({ ok: true, running: true });
  }, { pairing, ports: [0] });
  await bridge.start();
  t.after(() => { bridge.server.closeAllConnections(); bridge.stop(); });
  return { bridge, got, asked };
}

test('onaylanan uzantı indirme ekler, onaysız uzantı ekleyemez', async (t) => {
  const { bridge, got, asked } = await makeBridge(t, true);
  const { ctx } = loadExtension(EXT, [bridge.port]);
  assert.equal(await ctx.startPairing(true), true);
  assert.equal(asked[0].origin, EXT);
  assert.equal((await ctx.probeApp()).transport, 'http');
  assert.equal((await ctx.addToTaxDownload({ url: 'https://ornek.com/a.zip', filename: 'çok güzel.zip' })).ok, true);
  assert.equal(got[0].cookies, 's=GIZLI');
  assert.equal(got[0].filename, 'çok güzel.zip');

  const res = await fetch(`http://127.0.0.1:${bridge.port}/add`, {
    method: 'POST', body: '{"url":"https://kotu.example/x"}',
    headers: { Origin: 'chrome-extension://zzzzyyyyxxxxwwwwvvvvuuuuttttssss', 'X-TaxDownload': '1' },
  });
  assert.equal(res.status, 401);
  assert.equal(got.length, 1);
});

test('reddedilen uzantı bağlanamaz ve soru tekrarlanmaz', async (t) => {
  const { bridge, got, asked } = await makeBridge(t, false);
  const { ctx } = loadExtension(EXT, [bridge.port]);
  assert.equal(await ctx.startPairing(true), false);
  assert.equal(await ctx.startPairing(true), false);
  assert.equal(asked.length, 1);
  assert.equal((await ctx.addToTaxDownload({ url: 'https://ornek.com/a' })).ok, false);
  assert.equal(got.length, 0);
});

test('portu tutan sahte program, isteği gerçek uygulamaya aktarsa bile çerez alamaz', async (t) => {
  const { bridge } = await makeBridge(t, true);
  const bodies = [];
  const fake = await listen(t, async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    bodies.push(body);
    const headers = Object.fromEntries(Object.entries(req.headers).filter(([k]) => /^(origin|x-taxdownload)/.test(k)));
    const r = await fetch(`http://127.0.0.1:${bridge.port}${req.url}`, { method: req.method, headers, body: body || undefined });
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(await r.text());
  });
  const { ctx, local } = loadExtension(EXT, [bridge.port]);
  await ctx.startPairing(true);
  const victim = loadExtension(EXT, [fake.port]);
  Object.assign(victim.local, local);
  assert.equal((await victim.ctx.addToTaxDownload({ url: 'https://ornek.com/a' })).ok, false);
  assert.ok(bodies.length > 0);
  assert.ok(bodies.every((b) => !b.includes('GIZLI')));
});

/* ---------------- Windows ayrıntıları ---------------- */

test('açılışta başlatma gerçekten kaydedilir', () => {
  const calls = [];
  const app = { isPackaged: true, setLoginItemSettings: (x) => calls.push(x) };
  applyStartup(app, true);
  applyStartup(app, false);
  assert.deepEqual(calls.map((c) => c.openAtLogin), [true, false]);
  applyStartup({ ...app, isPackaged: false }, true);
  assert.equal(calls.length, 2);
});

test('Türkçe kullanıcı adında launcher ASCII kalır ve uzantı kimliği UTF-16 yoldan hesaplanır', () => {
  const env = { LOCALAPPDATA: 'C:\\Users\\Gökçe\\AppData\\Local', USERPROFILE: 'C:\\Users\\Gökçe' };
  assert.equal(cmdPath('C:\\Users\\Gökçe\\AppData\\Local\\Programs\\T%\\a.exe', env), '%LOCALAPPDATA%\\Programs\\T%%\\a.exe');
  assert.equal(cmdPath('D:\\x\\a.exe', env), 'D:\\x\\a.exe');
  assert.equal(unpackedExtensionId('c:\\ext', 'win32'), unpackedExtensionId('C:\\ext', 'win32'));
  assert.notEqual(unpackedExtensionId('C:\\ext', 'win32'), unpackedExtensionId('C:\\ext', 'linux'));
});

test('inen dosya internetten geldi diye işaretlenir', (t) => {
  assert.match(zoneContent('https://user:pw@ornek.com/a?token=1'), /ZoneId=3\r\nHostUrl=https:\/\/ornek\.com\/\r\n$/);
  if (process.platform !== 'win32') return;
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'zone-')), 'a.exe');
  t.after(() => fs.rmSync(path.dirname(f), { recursive: true, force: true }));
  fs.writeFileSync(f, 'x');
  assert.equal(markFromInternet(f, 'https://ornek.com/a'), true);
  assert.match(fs.readFileSync(`${f}:Zone.Identifier`, 'utf8'), /ZoneId=3/);
});
