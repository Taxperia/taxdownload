// IPC handler kayıtları — renderer ↔ ana süreç köprüsü.
'use strict';

const { ipcMain, dialog, shell, app } = require('electron');
const nativeRegister = require('./native/register');
const { applyStartup } = require('./startup');

const URL_RE = /^https?:\/\/\S+$/i;

function registerIpc(deps) {
  const { queue, store, throttle, clipboardMonitor, getCtx, getWindow, scheduler, getBridgeInfo } = deps;

  // eşleştirme anahtarları arayüze gönderilmez
  const publicSettings = () => {
    const { extensionPairs, ...rest } = store.settings.all();
    void extensionPairs;
    return rest;
  };

  const ensureWin = () => {
    const w = getWindow();
    return w && !w.isDestroyed() ? w : null;
  };

  ipcMain.handle('state:get', async () => {
    const ctx = getCtx();
    const browser = await nativeRegister.status(ctx);
    return {
      downloads: queue.serialize(),
      globalSpeed: queue.globalSpeed(),
      settings: publicSettings(),
      browser: {
        ...browser,
        chromiumExtId: nativeRegister.unpackedExtensionId(nativeRegister.extensionDir(ctx)),
        extensionDir: nativeRegister.extensionDir(ctx),
        firefoxExtDir: nativeRegister.firefoxExtensionDir(ctx),
        bridge: getBridgeInfo ? getBridgeInfo() : null,
      },
      appInfo: { version: app.getVersion(), platform: process.platform },
    };
  });

  ipcMain.handle('bridge:status', () => (getBridgeInfo ? getBridgeInfo() : null));

  ipcMain.handle('download:add', async (_e, opts = {}) => {
    const url = String(opts.url || '').trim();
    if (!URL_RE.test(url)) throw new Error('Geçerli bir http(s) adresi girin');
    return queue.add({
      url,
      filename: opts.filename,
      dir: opts.dir,
      scheduledAt: opts.scheduledAt || null,
      source: opts.source || 'manual',
    });
  });

  ipcMain.handle('download:pause', (_e, { id }) => queue.pause(id));
  ipcMain.handle('download:resume', (_e, { id }) => queue.resume(id));
  ipcMain.handle('download:cancel', (_e, { id }) => queue.cancel(id));
  ipcMain.handle('download:retry', (_e, { id }) => queue.retry(id));
  ipcMain.handle('download:remove', (_e, { id, deleteFile }) => queue.remove(id, { deleteFile }));
  ipcMain.handle('download:schedule', (_e, { id, at }) => queue.schedule(id, at));

  ipcMain.handle('queue:pauseAll', () => queue.pauseAll());
  ipcMain.handle('queue:resumeAll', () => queue.resumeAll());
  ipcMain.handle('queue:clearCompleted', () => queue.clearCompleted());
  ipcMain.handle('queue:reorder', (_e, { ids }) => queue.reorder(ids || []));

  ipcMain.handle('settings:set', (_e, patch = {}) => {
    const s = store.settings.all();
    const next = { ...s, ...patch, extensionPairs: s.extensionPairs }; // anahtarlar arayüzden değişmez
    if (patch.window) next.window = { ...s.window, ...patch.window };
    store.settings.replace(next);
    // yan etkiler
    throttle.setRate((next.speedLimitKBps | 0) * 1024);
    applyStartup(app, next.launchOnStartup);
    if (patch.clipboardMode !== undefined) clipboardMonitor.markSeen('');
    queue.pump(); // eşzamanlılık arttıysa bekleyenleri başlat
    return publicSettings();
  });

  ipcMain.handle('dialog:chooseDir', async (_e, current) => {
    const w = ensureWin();
    const res = await dialog.showOpenDialog(w, {
      title: 'İndirme klasörü seç',
      defaultPath: current || undefined,
      properties: ['openDirectory', 'createDirectory'],
    });
    return res.canceled ? null : res.filePaths[0];
  });

  ipcMain.handle('file:showInFolder', (_e, { id }) => {
    const t = queue.tasks.find((x) => x.id === id);
    if (t && t.filePath) shell.showItemInFolder(t.filePath);
  });

  ipcMain.handle('file:open', async (_e, { id }) => {
    const t = queue.tasks.find((x) => x.id === id);
    if (t && t.filePath) {
      const err = await shell.openPath(t.filePath);
      if (err) throw new Error(err);
    }
  });

  ipcMain.handle('browser:register', async (_e, { browser, overrideId }) => {
    const ctx = getCtx();
    if (overrideId) {
      // kullanıcıdan gelen ID'yi hatırla — sonraki "Tümünü Onar" çağrılarında da kullanılır
      const origins = { ...(store.settings.get('browserOrigins') || {}), [browser]: overrideId };
      store.settings.set('browserOrigins', origins);
    }
    ctx.overrides = store.settings.get('browserOrigins') || {};
    const results = browser && browser !== 'all'
      ? [await nativeRegister.install(browser, ctx, { overrideId })]
      : await nativeRegister.installAll(ctx);
    const status = await nativeRegister.status(ctx);
    return { results, status };
  });

  ipcMain.handle('browser:openExtensionFolder', (_e, { kind }) => {
    const ctx = getCtx();
    const dir = kind === 'firefox'
      ? nativeRegister.firefoxExtensionDir(ctx)
      : nativeRegister.extensionDir(ctx);
    shell.openPath(dir);
    return dir;
  });

  ipcMain.handle('clipboard:markSeen', (_e, { url }) => clipboardMonitor.markSeen(url));

  ipcMain.handle('scheduler:status', () => ({
    windowActive: scheduler.windowActive,
    window: scheduler.settingsWindow(),
  }));

  void ensureWin; // ileride pencere hedefli diyaloglar için hazır
}

module.exports = { registerIpc };
