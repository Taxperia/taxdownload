// Zamanlayıcı: tek seferlik indirme zamanları + günlük indirme penceresi.
// 20 sn çözünürlüklü kontrol; uygulama kapalıyken kaçırılan tek seferlikler
// açılışta ilk kontrolde yakalanır.
'use strict';

const { EventEmitter } = require('events');

const TICK_MS = 20000;

function minutesOfDay(hhmm) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(hhmm || '').trim());
  if (!m) return null;
  const h = Number(m[1]), min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

function inWindow(now, startHHmm, endHHmm) {
  const s = minutesOfDay(startHHmm);
  const e = minutesOfDay(endHHmm);
  if (s === null || e === null) return false;
  const local = now.getHours() * 60 + now.getMinutes();
  if (s === e) return false;
  if (s < e) return local >= s && local < e;
  return local >= s || local < e; // gece yarısını saran pencere
}

class Scheduler extends EventEmitter {
  /**
   * @param {import('./queue').DownloadQueue} queue
   * @param {import('./store').Store} store
   */
  constructor(queue, store) {
    super();
    this.queue = queue;
    this.store = store;
    this.windowActive = false;
    this._timer = setInterval(() => this.tick(), TICK_MS);
    this._timer.unref?.();
  }

  tick() {
    const queue = this.queue;
    let fired = false;

    // 1) Tek seferlik indirme zamanları
    for (const t of queue.tasks) {
      if (!t.scheduledAt) continue;
      const at = Date.parse(t.scheduledAt);
      if (!Number.isFinite(at) || at > Date.now()) continue;
      if (t.status === 'scheduled') {
        t.scheduledAt = null;
        t.status = 'queued';
        fired = true;
        this.emit('toast', {
          kind: 'info',
          message: `Zamanı geldi — "${t.filename || t.url}" kuyruğa alındı`,
        });
      }
    }
    if (fired) queue.pump();

    // 2) Günlük indirme penceresi
    const w = this.settingsWindow();
    if (w.enabled) {
      const inside = inWindow(new Date(), w.start, w.end);
      if (inside && !this.windowActive) {
        this.windowActive = true;
        queue.resumeAll();
        this.emit('toast', { kind: 'info', message: 'İndirme penceresi açıldı — kuyruk başlatıldı' });
      } else if (!inside && this.windowActive) {
        this.windowActive = false;
        if (w.pauseAtEnd) queue.pauseAll();
        this.emit('toast', {
          kind: 'info',
          message: w.pauseAtEnd
            ? 'İndirme penceresi kapandı — indirmeler duraklatıldı'
            : 'İndirme penceresi kapandı',
        });
      }
    } else {
      this.windowActive = false;
    }
  }

  settingsWindow() {
    return this.store.settings.get('window') || { enabled: false, start: '02:00', end: '08:00', pauseAtEnd: true };
  }

  destroy() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
  }
}

module.exports = { Scheduler, inWindow, minutesOfDay };
