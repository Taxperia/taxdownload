// Global token-bucket hız sınırı — tüm aktif indirmeler bu tek örneği paylaşır.
// rate = 0 → sınırsız.
'use strict';

const TICK_MS = 100;

class Throttle {
  constructor() {
    this.rate = 0;            // byte/sn
    this.tokens = 0;          // byte
    this.lastRefill = Date.now();
    this.waiters = [];        // {n, resolve}
    this._timer = setInterval(() => this._tick(), TICK_MS);
    this._timer.unref?.();
  }

  setRate(bytesPerSec) {
    this.rate = Math.max(0, bytesPerSec | 0);
    this._tick();
  }

  // n byte yazmadan önce beklenir; parça parça bütçe dağıtılır.
  acquire(n) {
    if (!this.rate) return Promise.resolve();
    return new Promise((resolve) => {
      this.waiters.push({ n, resolve });
      this._tick();
    });
  }

  _tick() {
    const now = Date.now();
    const dt = (now - this.lastRefill) / 1000;
    this.lastRefill = now;

    if (!this.rate) {
      // sınırsız: bekleyen herkesi serbest bırak
      if (this.waiters.length) {
        const w = this.waiters;
        this.waiters = [];
        for (const item of w) item.resolve();
      }
      return;
    }

    this.tokens = Math.min(this.rate, this.tokens + this.rate * dt);
    while (this.waiters.length && this.tokens > 0) {
      const w = this.waiters[0];
      const grant = Math.min(w.n, this.tokens);
      w.n -= grant;
      this.tokens -= grant;
      if (w.n <= 0) {
        this.waiters.shift();
        w.resolve();
      }
    }
  }

  destroy() {
    if (this._timer) clearInterval(this._timer);
    this._timer = null;
    this.rate = 0;
    this._tick();
  }
}

// Kayan pencere hız ölçer (byte/sn)
class Speedometer {
  constructor(windowMs = 3000) {
    this.windowMs = windowMs;
    this.samples = []; // {t, b}
    this.total = 0;
  }

  push(bytes) {
    const now = Date.now();
    this.samples.push({ t: now, b: bytes });
    this.total += bytes;
    const cutoff = now - this.windowMs;
    while (this.samples.length && this.samples[0].t < cutoff) {
      this.total -= this.samples[0].b;
      this.samples.shift();
    }
  }

  // byte/sn — en az 250ms örnek yoksa 0
  get() {
    const now = Date.now();
    const cutoff = now - this.windowMs;
    while (this.samples.length && this.samples[0].t < cutoff) {
      this.total -= this.samples[0].b;
      this.samples.shift();
    }
    const span = this.samples.length ? now - this.samples[0].t : 0;
    if (span < 250 || this.total <= 0) return 0;
    return this.total / (span / 1000);
  }
}

module.exports = { Throttle, Speedometer };
