// Kalıcılık: userData altında atomic-write JSON dosyaları.
// Electron'a bağımlı değil — dizin parametrik, duman testinde de kullanılabilir.
'use strict';

const fs = require('fs');
const path = require('path');

const FLUSH_DELAY_MS = 400;

class JsonFile {
  constructor(filePath, defaults) {
    this.filePath = filePath;
    this.defaults = defaults;
    this.data = this._load();
    this._timer = null;
  }

  _load() {
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') return { ...this.defaults, ...parsed };
    } catch (_) { /* ilk çalıştırma ya da bozuk dosya */ }
    return { ...this.defaults };
  }

  get(key) { return this.data[key]; }
  set(key, value) { this.data[key] = value; this.saveSoon(); }
  all() { return this.data; }

  replace(next) { this.data = { ...this.defaults, ...next }; this.saveSoon(); }

  saveSoon() {
    if (this._timer) return;
    this._timer = setTimeout(() => this.flush(), FLUSH_DELAY_MS);
    this._timer.unref?.();
  }

  flush() {
    if (this._timer) { clearTimeout(this._timer); this._timer = null; }
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const tmp = this.filePath + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify(this.data, null, 2), 'utf8');
      fs.renameSync(tmp, this.filePath); // atomic — yarım yazma kalmaz
    } catch (err) {
      console.error('[store] yazma hatası:', this.filePath, err.message);
    }
  }
}

class Store {
  constructor(dir) {
    this.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    this.settings = new JsonFile(path.join(dir, 'settings.json'), {
      downloadDir: dir, // main.js bunu app.getPath('downloads') ile ezebilir
      maxSegments: 8,
      parallelDownloads: 3,
      speedLimitKBps: 0,          // 0 = sınırsız
      clipboardMode: 'ask',       // 'off' | 'ask' | 'auto'
      proxy: '',                  // örn. http://127.0.0.1:8080
      autoResumeOnStart: true,    // açılışta yarım kalanları sürdür
      launchOnStartup: false,
      extensionPairs: {},         // onaylı uzantı kökeni → anahtar
      window: { enabled: false, start: '02:00', end: '08:00', pauseAtEnd: true },
    });
    this.downloads = new JsonFile(path.join(dir, 'downloads.json'), { items: [] });
    this._loaded = true;
  }

  flushAll() {
    this.settings.flush();
    this.downloads.flush();
  }
}

module.exports = { Store };
