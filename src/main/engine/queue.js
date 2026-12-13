// İndirme kuyruğu: öncelik sırası, eşzamanlılık, durum geçişleri, kalıcılık.
'use strict';

const { EventEmitter } = require('events');
const fs = require('fs');
const { DownloadTask, newId } = require('./downloadTask');

class DownloadQueue extends EventEmitter {
  /**
   * @param {import('./store').Store} store
   * @param {{throttle: import('./throttle').Throttle}} deps
   */
  constructor(store, deps) {
    super();
    this.store = store;
    this.throttle = deps.throttle;
    this.tasks = []; // dizi sırası = kuyruk önceliği
  }

  get settings() { return this.store.settings.all(); }

  /* ---------------- ekleme / geri yükleme ---------------- */

  async add(opts = {}) {
    const settings = this.settings;
    const task = new DownloadTask({
      url: opts.url,
      dir: opts.dir || settings.downloadDir,
      filename: opts.filename || '',
      httpMeta: { cookies: opts.cookies, referrer: opts.referrer, userAgent: opts.userAgent },
      maxSegments: opts.maxSegments || settings.maxSegments,
      proxy: opts.proxy !== undefined ? opts.proxy : settings.proxy,
      scheduledAt: opts.scheduledAt,
      source: opts.source || 'manual',
    }, {
      throttle: this.throttle,
      onEvent: (type, snap) => this.emit('task-progress', snap),
      onPersist: (t) => this._persistTask(t),
    });

    if (task.scheduledAt) task.status = 'scheduled';
    this.tasks.push(task);
    this._persistAll();
    this.emit('changed', { task: task.serialize() });

    // Probe hemen: kuyrukta beklerken ad/boyut görünsün
    task.probe()
      .then(() => {
        if (task.status === 'scheduled' || task.status === 'queued') this._persistAll();
        this.emit('changed', { task: task.serialize() });
        this._pump();
      })
      .catch((err) => {
        task.fail(err.message || String(err));
      });

    return task.serialize();
  }

  restore() {
    const items = this.store.downloads.get('items') || [];
    const autoResume = this.settings.autoResumeOnStart;
    for (const rec of items) {
      if (!rec || !rec.id || !rec.url) continue;
      const task = new DownloadTask({}, {
        throttle: this.throttle,
        onEvent: (type, snap) => this.emit('task-progress', snap),
        onPersist: (t) => this._persistTask(t),
      }, { ...rec });
      if (task.scheduledAt && Date.parse(task.scheduledAt) > Date.now() &&
          ['paused', 'scheduled', 'queued', 'downloading'].includes(rec.status)) {
        task.status = 'scheduled';
      } else if (['completed', 'failed', 'canceled'].includes(rec.status)) {
        task.status = rec.status;
      } else if (autoResume && rec.status !== 'paused') {
        task.status = 'queued';
      } else {
        task.status = 'paused';
      }
      if (task.status === 'completed') {
        task.received = task.size > 0 ? task.size : rec.received;
      }
      this.tasks.push(task);
    }
    this._persistAll();
    this._pump();
  }

  /* ---------------- pump ---------------- */

  _pump() {
    const max = Math.max(1, Number(this.settings.parallelDownloads) || 3);
    let active = this.tasks.filter((t) => t.status === 'downloading').length;
    for (const t of this.tasks) {
      if (active >= max) break;
      if (t.status !== 'queued') continue;
      active++;
      this._begin(t);
    }
    this.emit('changed', {});
  }

  _begin(task) {
    (async () => {
      try {
        if (!task.probed) await task.probe();
        // Yarım kalan segmentler varsa kaynak değişmiş mi diye doğrula;
        // değiştiyse task segmentleri sıfırlar ve baştan başlar.
        if (task.segments.length > 0 && task.supportsRange) {
          await task.validateForResume();
        }
        await task.start({ fresh: task.segments.length === 0 });
      } catch (err) {
        task.fail(err.message || String(err));
      }
    })();
  }

  /** Scheduler'ın çağırması için */
  pump() { this._pump(); }

  /* ---------------- eylemler ---------------- */

  _find(id) { return this.tasks.find((t) => t.id === id); }

  async pause(id) {
    const t = this._find(id);
    if (!t) return;
    if (t.status === 'downloading') await t.pause();
    else if (t.status === 'queued' || t.status === 'scheduled') { t.status = 'paused'; this._sync(t); }
  }

  pauseAll() {
    for (const t of this.tasks) {
      if (t.status === 'downloading') t.pause().catch(() => {});
      else if (t.status === 'queued') { t.status = 'paused'; this._sync(t); }
    }
  }

  resume(id) {
    const t = this._find(id);
    if (!t) return;
    if (['paused', 'scheduled', 'failed', 'canceled'].includes(t.status)) {
      t.scheduledAt = null;
      t.status = 'queued';
      t.error = null;
      this._sync(t);
      this._pump();
    }
  }

  resumeAll() {
    for (const t of this.tasks) {
      if (['paused', 'scheduled'].includes(t.status)) {
        t.scheduledAt = t.scheduledAt && Date.parse(t.scheduledAt) > Date.now() ? t.scheduledAt : null;
        if (!t.scheduledAt) { t.status = 'queued'; t.error = null; this._sync(t); }
      }
    }
    this._pump();
  }

  async retry(id) {
    const t = this._find(id);
    if (!t || t.status !== 'failed') return;
    t.error = null;
    t.status = 'queued';
    this._sync(t);
    this._pump();
  }

  async cancel(id) {
    const t = this._find(id);
    if (!t) return;
    if (t.status === 'downloading') await t.cancel();
    else { t.status = 'canceled'; this._sync(t); }
    this._persistAll();
  }

  async remove(id, { deleteFile = false } = {}) {
    const t = this._find(id);
    if (!t) return;
    if (t.status === 'downloading') await t.cancel();
    if (deleteFile && t.filePath) {
      try { if (fs.existsSync(t.filePath)) fs.unlinkSync(t.filePath); } catch { /* yoksay */ }
    }
    this.tasks = this.tasks.filter((x) => x.id !== id);
    this._persistAll();
    this.emit('changed', { removedId: id });
  }

  clearCompleted() {
    const done = this.tasks.filter((t) => ['completed', 'canceled'].includes(t.status));
    this.tasks = this.tasks.filter((t) => !['completed', 'canceled'].includes(t.status));
    this._persistAll();
    for (const t of done) this.emit('changed', { removedId: t.id });
    this.emit('changed', {});
  }

  /** Sürükle-bırak sıralaması: id listesi geldikçe yeniden diz */
  reorder(ids) {
    const map = new Map(this.tasks.map((t) => [t.id, t]));
    const next = [];
    for (const id of ids) {
      const t = map.get(id);
      if (t) { next.push(t); map.delete(id); }
    }
    for (const t of map.values()) next.push(t); // listelenmeyenler sona
    this.tasks = next;
    this._persistAll();
    this.emit('changed', {});
  }

  schedule(id, isoDate) {
    const t = this._find(id);
    if (!t) return;
    if (!isoDate) { t.scheduledAt = null; if (t.status === 'scheduled') t.status = 'paused'; this._sync(t); return; }
    const at = Date.parse(isoDate);
    if (!Number.isFinite(at)) throw new Error('geçersiz tarih');
    t.scheduledAt = new Date(at).toISOString();
    if (t.status === 'downloading') {
      t.pause().then(() => { t.status = 'scheduled'; this._sync(t); }).catch(() => {});
    } else {
      t.status = 'scheduled';
      this._sync(t);
    }
  }

  /* ---------------- hız ---------------- */

  globalSpeed() {
    return this.tasks
      .filter((t) => t.status === 'downloading')
      .reduce((sum, t) => sum + t.speed(), 0);
  }

  /* ---------------- olaylar & kalıcılık ---------------- */

  _sync(task) {
    this._persistAll();
    this.emit('changed', { task: task.serialize() });
  }

  _persistAll() {
    this.store.downloads.set('items', this.tasks.map((t) => t.toStorage()));
  }

  _persistTask(task) {
    const items = (this.store.downloads.get('items') || []).slice();
    const idx = items.findIndex((x) => x && x.id === task.id);
    if (idx >= 0) items[idx] = task.toStorage();
    else items.push(task.toStorage());
    this.store.downloads.set('items', items);
  }

  serialize() {
    return this.tasks.map((t) => t.serialize());
  }

  async shutdown() {
    // Aktifleri düzgün durdur ve kaydet
    for (const t of this.tasks) {
      if (t.status === 'downloading') await t.pause().catch(() => {});
    }
    this._persistAll();
    this.store.flushAll();
  }
}

module.exports = { DownloadQueue, newId };
