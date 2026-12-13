// Panoya kopyalanan indirme bağlantısı izleme.
//
// ÖNEMLİ: Electron/Windows'ta main process'ten sık clipboard.readText()
// çağrıları named pipe sunucusunun 'connection' olaylarını sessizce bozuyor
// (OLE mesaj pompası libuv IOCP teslimatını kırıyor). Bu yüzden okumalar
// gizli bir worker penceresinde (renderer süreci) yapılır; main yalnızca
// IPC ile sonucu alır. Modlar: 'off' | 'ask' (renderer'a sor) | 'auto' (ekle)
'use strict';

const path = require('path');
const { BrowserWindow, ipcMain } = require('electron');

const URL_RE = /^https?:\/\/\S+$/i;

class ClipboardMonitor {
  /**
   * @param {import('./engine/queue').DownloadQueue} queue
   * @param {import('./engine/store').Store} store
   * @param {{onDetect:(url:string)=>void, onAutoAdded:(url:string, task:object)=>void}} hooks
   */
  constructor(queue, store, hooks) {
    this.queue = queue;
    this.store = store;
    this.hooks = hooks;
    this.win = null;
    this._pendingReads = [];
  }

  start() {
    ipcMain.on('clipboard-text', (_e, text) => this._handle(text));
    ipcMain.on('read-result', (_e, text) => {
      const pending = this._pendingReads.splice(0);
      for (const cb of pending) cb(text);
    });
    this._spawn();
  }

  _spawn() {
    this.win = new BrowserWindow({
      show: false,
      width: 1,
      height: 1,
      webPreferences: {
        nodeIntegration: true,
        contextIsolation: false,
        sandbox: false,
        backgroundThrottling: false,
      },
    });
    this.win.loadFile(path.join(__dirname, 'clipboard', 'worker.html'));
    this.win.on('closed', () => { this.win = null; });
  }

  _handle(text) {
    const mode = this.store.settings.get('clipboardMode');
    if (mode === 'off') return;
    if (!text || !URL_RE.test(text)) return;
    if (mode === 'auto') {
      this.queue.add({ url: text, source: 'clipboard' })
        .then((t) => this.hooks.onAutoAdded(text, t))
        .catch(() => {});
    } else {
      this.hooks.onDetect(text);
    }
  }

  /** Kullanıcı eylemi anında tek okuma (dialog ön-doldurma vb.) */
  readOnce(cb) {
    if (!this.win || this.win.isDestroyed()) { cb(''); return; }
    this._pendingReads.push(cb);
    this.win.webContents.send('read-request');
  }

  markSeen(text) {
    // worker zaten son değeri tutuyor; main tarafında yapılacak bir şey yok
    void text;
  }

  stop() {
    if (this.win && !this.win.isDestroyed()) this.win.destroy();
    this.win = null;
  }
}

module.exports = { ClipboardMonitor };
