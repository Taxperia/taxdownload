// TaxDownload — Electron ana süreç.
// Native messaging host modu AYRI bir saf Node script'inde çalışır
// (native/nmh-host.js + launcher.cmd); bu dosya yalnızca GUI'dir.
'use strict';

const { app, BrowserWindow, Menu, Tray, nativeImage, dialog, safeStorage } = require('electron');
const path = require('path');
const { Store } = require('./engine/store');
const { Throttle } = require('./engine/throttle');
const { DownloadQueue } = require('./engine/queue');
const { Scheduler } = require('./engine/scheduler');
const { PipeServer } = require('./pipeServer');
const { HttpBridge } = require('./httpServer');
const { ClipboardMonitor } = require('./clipboard');
const { Pairing } = require('./pairing');
const { applyStartup, HIDDEN_FLAG } = require('./startup');
const { registerIpc } = require('./ipc');

const APP_ROOT = path.resolve(__dirname, '..', '..');

bootGUI();

function bootGUI() {
  if (!app.requestSingleInstanceLock()) {
    app.quit();
    return;
  }

  /** @type {BrowserWindow|null} */
  let win = null;
  let tray = null;
  let quitting = false;
  let cleaned = false;

  const store = new Store(app.getPath('userData'));

  // Benzersiz pipe adı: PID tabanlı — eski/zombi örneklerin sabit adı
  // gölgelemesini engeller.
  const uniquePipePath = () => `\\\\.\\pipe\\taxdownload-${process.pid}`;
  // varsayılan indirme klasörü: kullanıcının İndirilenler klasörü
  if (!store.settings.get('downloadDir') || store.settings.get('downloadDir') === app.getPath('userData')) {
    store.settings.set('downloadDir', app.getPath('downloads'));
  }
  const throttle = new Throttle();
  // Çerezler diske yalnızca Windows'un kullanıcıya özel şifrelemesiyle (DPAPI) yazılır
  const secrets = {
    encrypt: (s) => safeStorage.encryptString(s).toString('base64'),
    decrypt: (s) => safeStorage.decryptString(Buffer.from(s, 'base64')),
  };
  const queue = new DownloadQueue(store, { throttle, secrets });
  const scheduler = new Scheduler(queue, store);
  const pipeServer = new PipeServer(pipeHandler);
  // uzantıların en son görüldüğü an (tarayıcı başına) — arayüzde bağlantı durumu
  const extensionSeen = { ...(store.settings.get('extensionSeen') || {}) };
  const pairing = new Pairing({
    load: () => store.settings.get('extensionPairs'),
    save: (pairs) => store.settings.set('extensionPairs', pairs),
  }, askPairing);
  const httpBridge = new HttpBridge(pipeHandler, { pairing, onExtensionSeen: markExtensionSeen });
  let clipboardMonitor;

  function markExtensionSeen({ browser, version }) {
    if (!['chrome', 'edge', 'firefox'].includes(browser)) return;
    const prev = extensionSeen[browser];
    const at = Date.now();
    const extVersion = String(version || '').slice(0, 20);
    extensionSeen[browser] = { at, version: extVersion };
    if (!prev || at - prev.at > 60000 || prev.version !== extVersion) {
      store.settings.set('extensionSeen', { ...extensionSeen });
    }
  }

  async function askPairing({ origin, browser }) {
    const name = { chrome: 'Chrome', edge: 'Edge' }[browser] || 'Tarayıcı';
    showWindow();
    const { response } = await dialog.showMessageBox(win, {
      type: 'question',
      title: 'TaxDownload',
      message: `${name} uzantısı bağlanmak istiyor`,
      detail: `Onaylarsanız bu uzantı indirme ekleyebilir.\n\nUzantı kimliği: ${origin.split('://')[1]}\n\nTaxDownload uzantısını siz kurmadıysanız reddedin.`,
      buttons: ['Reddet', 'İzin ver'],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    return response === 1;
  }

  /* ---------------- pencere ---------------- */

  function showWindow() {
    if (win) {
      win.show();
      win.focus();
      return;
    }
    createWindow();
  }

  function createWindow({ hidden = false } = {}) {
    win = new BrowserWindow({
      width: 1120,
      height: 740,
      minWidth: 920,
      minHeight: 600,
      show: false,
      backgroundColor: '#0b1220',
      title: 'TaxDownload',
      icon: path.join(APP_ROOT, 'src', 'renderer', 'assets', 'icon.png'),
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(__dirname, 'preload.js'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });
    win.loadFile(path.join(APP_ROOT, 'src', 'renderer', 'index.html'));
    if (!hidden) win.once('ready-to-show', () => win.show());
    win.on('close', (e) => {
      if (!quitting) {
        e.preventDefault();
        win.hide(); // tepsiye küçül
      }
    });
    win.webContents.on('before-input-event', (_e, input) => {
      if (input.type === 'keyDown' && input.key === 'F12') {
        win.webContents.toggleDevTools();
      }
    });
    win.on('closed', () => { win = null; });
  }

  /* ---------------- senkron olayları ---------------- */

  let syncTimer = null;
  function markSync() {
    if (syncTimer) return;
    syncTimer = setTimeout(() => {
      syncTimer = null;
      if (!win || win.isDestroyed()) return;
      const downloads = queue.serialize();
      win.webContents.send('sync', {
        downloads,
        globalSpeed: queue.globalSpeed(),
      });
      // görev çubuğu ilerlemesi
      const active = downloads.filter((d) => d.status === 'downloading' && d.size > 0);
      if (active.length) {
        const ratio = active.reduce((s, d) => s + d.received, 0) / active.reduce((s, d) => s + d.size, 0);
        win.setProgressBar(Math.max(0, Math.min(1, ratio)));
      } else if (downloads.some((d) => d.status === 'downloading')) {
        win.setProgressBar(2); // belirsiz mod
      } else {
        win.setProgressBar(-1);
      }
    }, 150);
    if (syncTimer.unref) syncTimer.unref();
  }

  function toast(message, kind = 'info') {
    if (win && !win.isDestroyed()) win.webContents.send('toast', { kind, message });
  }

  /* ---------------- pipe (tarayıcı köprüsü) ---------------- */

  function pipeHandler(msg, reply) {
    if (process.env.TAXDOWN_DEBUG) console.error('[pipe] handler:', msg && msg.type);
    if (!msg || typeof msg !== 'object') return reply({ ok: false, error: 'geçersiz mesaj' });
    if (msg.type === 'ping') {
      markExtensionSeen(msg);
      return reply({ ok: true, running: true, version: app.getVersion() });
    }
    if (msg.type === 'add-download') {
      const url = String(msg.url || '');
      if (!/^https?:\/\//i.test(url)) return reply({ ok: false, error: 'geçersiz URL' });
      if (msg.version) markExtensionSeen(msg);
      queue.add({
        url,
        filename: msg.filename || '',
        referrer: msg.referrer || '',
        cookies: msg.cookies || '',
        userAgent: msg.userAgent || '',
        source: msg.source || 'manual',
      })
        .then((t) => {
          const src = t.source === 'capture' ? 'tarayıcı' : (msg.source || 'tarayıcı');
          toast(`"${t.filename || url}" kuyruğa eklendi (${src})`);
          reply({ ok: true, id: t.id, filename: t.filename });
        })
        .catch((err) => reply({ ok: false, error: err.message || String(err) }));
      return;
    }
    reply({ ok: false, error: 'bilinmeyen mesaj türü' });
  }

  /* ---------------- ayar uygulama ---------------- */

  function applySettings() {
    const s = store.settings.all();
    throttle.setRate((s.speedLimitKBps | 0) * 1024);
    applyStartup(app, s.launchOnStartup);
  }

  /* ---------------- tepsi ---------------- */

  function createTray() {
    try {
      const icon = nativeImage.createFromPath(path.join(__dirname, 'assets', 'tray.png'));
      tray = new Tray(icon);
      tray.setToolTip('TaxDownload');
      tray.setContextMenu(Menu.buildFromTemplate([
        { label: 'Pencereyi Göster', click: showWindow },
        { type: 'separator' },
        { label: 'Tümünü Duraklat', click: () => queue.pauseAll() },
        { label: 'Tümünü Sürdür', click: () => queue.resumeAll() },
        { type: 'separator' },
        {
          label: 'Çıkış',
          click: () => {
            quitting = true;
            app.quit();
          },
        },
      ]));
      tray.on('double-click', showWindow);
    } catch (err) {
      console.error('[tray] oluşturulamadı:', err.message);
    }
  }

  /* ---------------- boot ---------------- */

  app.on('second-instance', () => showWindow());

  app.on('before-quit', () => { quitting = true; });

  app.on('will-quit', (e) => {
    if (cleaned) return;
    e.preventDefault();
    Promise.resolve(queue.shutdown())
      .catch(() => {})
      .then(() => {
        cleaned = true;
        scheduler.destroy();
        pipeServer.stop();
        httpBridge.stop();
        clipboardMonitor && clipboardMonitor.stop();
        app.exit(0);
      });
  });

  // tepsiye küçülme modu: tüm pencereler kapansa da yaşamaya devam
  app.on('window-all-closed', () => { /* kapanma davranışı tray'de */ });

  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow({ hidden: process.argv.includes(HIDDEN_FLAG) });
    createTray();

    queue.restore();
    queue.on('task-progress', markSync);
    queue.on('changed', markSync);
    scheduler.on('toast', ({ message, kind }) => toast(message, kind));
    scheduler.tick(); // kaçırılan zamanlamalar + pencere kontrolü

    pipeServer.start(uniquePipePath());
    httpBridge.start();
    // nmh host'un benzersiz pipe adını bulması için diske yaz
    try {
      const fs = require('fs');
      fs.writeFileSync(path.join(app.getPath('userData'), 'pipe-name.txt'), uniquePipePath(), 'utf8');
    } catch { /* yoksay */ }
    clipboardMonitor = new ClipboardMonitor(queue, store, {
      onDetect: (url) => {
        if (win && !win.isDestroyed()) win.webContents.send('clipboard-detect', { url });
      },
      onAutoAdded: (_url, t) => toast(`Panodan eklendi: "${t.filename || t.url}"`),
    });
    clipboardMonitor.start();

    registerIpc({
      queue,
      store,
      throttle,
      clipboardMonitor,
      scheduler,
      getWindow: () => win,
      getBridgeInfo: () => ({ port: httpBridge.port, extensionSeen: { ...extensionSeen } }),
      getCtx: () => ({
        userDataDir: app.getPath('userData'),
        packaged: app.isPackaged,
        execPath: process.execPath,
        appRoot: APP_ROOT,
        resourcesPath: process.resourcesPath,
      }),
    });

    applySettings();
    markSync();
  });
}
