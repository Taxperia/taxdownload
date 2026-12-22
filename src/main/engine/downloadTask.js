// Tek indirmenin orkestratörü: HEAD/Range probe, segment planlama,
// dinamik bölme (IDM tarzı), duraklat/sürdür/iptal, resume doğrulama.
'use strict';

const fs = require('fs');
const path = require('path');
const { requestFollow, mayCarryCredentials } = require('./httpreq');
const { SegmentWorker } = require('./segment');
const { Speedometer } = require('./throttle');
const { markFromInternet } = require('./zone');

const MIN_SPLIT_BYTES = 1 * 1024 * 1024;  // 1 MB — segment bölme alt sınırı
const PROGRESS_EMIT_MS = 250;
const PERSIST_INTERVAL_MS = 3000;

const DEFAULT_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

const CATEGORIES = {
  video: ['mp4', 'mkv', 'avi', 'mov', 'webm', 'flv', 'wmv', 'm4v', 'ts'],
  audio: ['mp3', 'flac', 'wav', 'm4a', 'aac', 'ogg', 'opus', 'wma'],
  archive: ['zip', 'rar', '7z', 'tar', 'gz', 'bz2', 'xz', 'iso'],
  image: ['jpg', 'jpeg', 'png', 'gif', 'webp', 'svg', 'bmp', 'ico'],
  doc: ['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'txt', 'epub', 'mobi'],
  program: ['exe', 'msi', 'apk', 'dmg', 'appx', 'msix'],
};

function extnameSafe(name) {
  const e = path.extname(name || '').toLowerCase().replace('.', '');
  return /^[a-z0-9]{1,8}$/.test(e) ? e : '';
}

function categoryOf(filename) {
  const ext = extnameSafe(filename);
  for (const [cat, list] of Object.entries(CATEGORIES)) {
    if (list.includes(ext)) return cat;
  }
  return 'generic';
}

function sanitizeFilename(name, fallback) {
  let n = String(name || '').trim();
  // Content-Disposition içindeki yol parçalarını temizle
  n = n.split(/[\\/]/).pop();
  n = n.replace(/[<>:"|?*\u0000-\u001f]/g, '_');
  n = n.replace(/\s+/g, ' ').trim();
  n = n.replace(/[. ]+$/, ''); // sondaki nokta/boşluk Windows'ta sorunlu
  if (!n) n = fallback || 'indirme';
  // Windows'un ayrılmış aygıt adları (CON, NUL, COM1…) dosya adı olamaz
  if (/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i.test(n)) n = `_${n}`;
  if (n.length > 150) {
    const ext = path.extname(n).slice(0, 20);
    n = n.slice(0, 150 - ext.length) + ext;
  }
  return n;
}

function parseContentDisposition(header) {
  if (!header) return null;
  // filename*=UTF-8''...
  let m = /filename\*=(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (m) {
    try { return decodeURIComponent(m[1].replace(/^"|"$|%'%22/g, '')); } catch { /* düş */ }
  }
  m = /filename="?([^";]+)"?/.exec(header);
  if (m) return m[1];
  return null;
}

function chooseUniquePath(dir, filename) {
  const ext = path.extname(filename);
  const base = filename.slice(0, filename.length - ext.length);
  let candidate = path.join(dir, filename);
  let i = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
    i++;
  }
  return candidate;
}

let ID_SEQ = Date.now();
function newId() {
  ID_SEQ += 1;
  return `dl_${ID_SEQ.toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

class DownloadTask {
  /**
   * @param {object} opts
   * @param {string} opts.url
   * @param {string} opts.dir
   * @param {string=} opts.filename
   * @param {{cookies?:string, referrer?:string, userAgent?:string}=} opts.httpMeta
   * @param {number=} opts.maxSegments
   * @param {number=} opts.maxRetries
   * @param {string=} opts.proxy
   * @param {string=} opts.scheduledAt ISO datetime — kurulumda zamanlanmış başlatma
   * @param {string=} opts.source 'manual' | 'chrome' | 'edge' | 'firefox' | 'clipboard' | 'capture'
   * @param {object} shared { throttle, onEvent, onPersist }
   * @param {object=} restored Kalıcı storage'dan yüklenen kayıt (resume)
   */
  constructor(opts, shared, restored) {
    this.throttle = shared.throttle;
    this._onEvent = shared.onEvent;
    this._onPersist = shared.onPersist;
    this.speedometer = new Speedometer();

    if (restored) {
      // geçici/ano alanlar metotları ezmesin (speed, eta…) — temiz kopya al
      const { speed, eta, activeSegments, _stateChanged, ...clean } = restored;
      void speed; void eta; void activeSegments; void _stateChanged;
      Object.assign(this, clean);
      // 'active' çalışma anı durumudur — kalıcı kayıttan gelmişse temizle
      if (Array.isArray(this.segments)) {
        this.segments = this.segments.map((s) => ({ ...s, active: false }));
      }
      // dahili olmayan alanları sıfırla
      this.workers = [];
      this.fd = null;
      this._dirty = false;
      this._emitTimer = null;
      this._persistTimer = null;
      this._probeError = null;
      this._stateDirty = false;
      this.status = 'paused'; // kuyruk açılışta otomatik sürdürür
    } else {
      this.id = newId();
      this.url = opts.url;
      this.finalUrl = opts.url;
      this.dir = opts.dir;
      this.filename = opts.filename ? sanitizeFilename(opts.filename, 'indirme') : '';
      this.filePath = '';
      this.size = -1;
      this.received = 0;
      this.etag = null;
      this.lastModified = null;
      this.supportsRange = false;
      this.probed = false;
      this.status = 'queued';
      this.error = null;
      this.createdAt = new Date().toISOString();
      this.startedAt = null;
      this.completedAt = null;
      this.scheduledAt = opts.scheduledAt || null;
      this.httpMeta = opts.httpMeta || {};
      this.maxSegments = Math.min(32, Math.max(1, opts.maxSegments || 8));
      this.maxRetries = opts.maxRetries || 5;
      this.proxy = opts.proxy || '';
      this.source = opts.source || 'manual';
      this.segments = [];
      this.workers = [];
      this.fd = null;
      this.category = this.filename ? categoryOf(this.filename) : 'generic';
      this._dirty = false;
      this._emitTimer = null;
      this._persistTimer = null;
      this._probeError = null;
    }
  }

  get userAgent() { return this.httpMeta.userAgent || DEFAULT_UA; }

  get httpHeaders() {
    const h = {};
    if (this.httpMeta.referrer) h.Referer = this.httpMeta.referrer;
    if (this.httpMeta.cookies) h.Cookie = this.httpMeta.cookies;
    return h;
  }

  /** Segmentler yönlendirilmiş adrese doğrudan gider; çerez oraya ait değilse ekleme */
  headersFor(url) {
    const h = this.httpHeaders;
    if (!mayCarryCredentials(this.url, url)) delete h.Cookie;
    return h;
  }

  effectiveUrl() { return this.finalUrl || this.url; }
  setFinalUrl(u) { if (u) this.finalUrl = u; }

  // Yanıt başlıklarından (etkin URL/dosya adı değişimi vb.) haberdar ol
  noticeResponse(res) { /* şu an boş — ileride Content-Disposition yenilemesi için */ }

  onSegmentBytes(n) {
    this.speedometer.push(n);
    this._dirty = true;
    this._emit(false);
    this._maybePersistProgress();
  }

  /* ---------------- probe ---------------- */

  async probe() {
    if (this.probed && this.status !== 'failed') return;
    const headers = {
      ...this.httpHeaders,
      'User-Agent': this.userAgent,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
    };

    // 1) GET bytes=0-0 → Range desteği + boyut + etag tek istekte
    try {
      const { req, res, finalUrl } = await requestFollow(this.url, {
        method: 'GET',
        headers: { ...headers, Range: 'bytes=0-0' },
        proxy: this.proxy,
        timeoutMs: 20000,
      });
      this.finalUrl = finalUrl;
      if (res.statusCode === 206) {
        this.supportsRange = true;
        const cr = res.headers['content-range']; // bytes 0-0/12345
        const m = /\/(\d+)$/.exec(String(cr || ''));
        this.size = m ? Number(m[1]) : -1;
      } else if (res.statusCode === 200) {
        this.supportsRange = false;
        const cl = Number(res.headers['content-length']);
        this.size = Number.isFinite(cl) ? cl : -1;
      } else {
        res.resume();
        throw new Error(`HTTP ${res.statusCode}`);
      }
      this.etag = res.headers.etag || null;
      this.lastModified = res.headers['last-modified'] || null;
      this.extractFilename(res.headers['content-disposition']);
      res.destroy(); // akışı derhal kes — sadece başlıklara baktık
      this.probed = true;
      this._probeError = null;
      return;
    } catch (err) {
      this._probeError = err;
    }

    // 2) Fallback: HEAD
    const { res } = await requestFollow(this.url, {
      method: 'HEAD',
      headers,
      proxy: this.proxy,
      timeoutMs: 20000,
    }).catch((err) => {
      throw new Error(`bağlantı kurulamadı: ${err.message}`);
    });
    if (res.statusCode >= 400) {
      res.resume();
      throw new Error(`HTTP ${res.statusCode}`);
    }
    const cl = Number(res.headers['content-length']);
    this.size = Number.isFinite(cl) ? cl : -1;
    this.supportsRange = /bytes/i.test(String(res.headers['accept-ranges'] || ''));
    this.etag = res.headers.etag || null;
    this.lastModified = res.headers['last-modified'] || null;
    this.extractFilename(res.headers['content-disposition']);
    res.destroy();
    this.probed = true;
    this._probeError = null;
  }

  extractFilename(header) {
    if (!this.filename) {
      const fromCD = parseContentDisposition(header);
      if (fromCD) {
        this.filename = sanitizeFilename(fromCD, '');
        return;
      }
      try {
        const u = new URL(this.finalUrl || this.url);
        let base = decodeURIComponent(u.pathname.split('/').pop() || '');
        if (!base || base.endsWith('/')) {
          base = u.hostname.replace(/^www\./, '') + (u.pathname.replace(/\/+$/, '').replace(/[/:]/g, '_') || '');
        }
        this.filename = sanitizeFilename(base, 'indirme');
      } catch {
        this.filename = sanitizeFilename('', 'indirme');
      }
    }
    if (!this.category || this.category === 'generic') this.category = categoryOf(this.filename);
  }

  /* ---------------- akış kontrolü ---------------- */

  receivedBytes() {
    if (!this.segments.length) return this.received;
    return this.segments.reduce((sum, s) => {
      const len = s.end === -1 ? 0 : s.end - s.start + 1;
      return sum + (s.end === -1 ? s.received : Math.min(s.received, len));
    }, 0);
  }

  segmentCountTarget() {
    if (!this.supportsRange || this.size < 0) return 1;
    if (this.size <= MIN_SPLIT_BYTES * 2) return 1;
    return Math.min(this.maxSegments, Math.max(1, Math.floor(this.size / MIN_SPLIT_BYTES)));
  }

  buildSegments() {
    const n = this.segmentCountTarget();
    if (n <= 1 || this.size < 0) {
      this.segments = [{ start: 0, end: this.size < 0 ? -1 : this.size - 1, received: 0, active: false }];
      return;
    }
    const chunk = Math.floor(this.size / n);
    this.segments = [];
    let start = 0;
    for (let i = 0; i < n; i++) {
      const end = i === n - 1 ? this.size - 1 : start + chunk - 1;
      this.segments.push({ start, end, received: 0, active: false });
      start = end + 1;
    }
  }

  partialFileIntact() {
    try {
      const st = fs.statSync(this.filePath);
      // boyut biliniyorsa dosya baştan tam boyutta ayrılır
      return st.isFile() && (this.size > 0 ? st.size === this.size : st.size >= this.receivedBytes());
    } catch { return false; }
  }

  async openFileForWrite(fresh) {
    if (fresh || !fs.existsSync(this.filePath)) {
      this.fd = await fs.promises.open(this.filePath, 'w+');
      if (this.size > 0) await this.fd.truncate(this.size); // ön ayırım
    } else {
      this.fd = await fs.promises.open(this.filePath, 'r+');
    }
  }

  async start({ fresh = false } = {}) {
    if (this.status === 'downloading') return;
    if (this.scheduledAt) this.scheduledAt = null;

    if (!this.probed) await this.probe();
    if (!this.filename) this.extractFilename(null);
    // Son savunma: ad nereden gelirse gelsin hedef, indirme klasörünün içinde kalır
    this.filename = sanitizeFilename(this.filename, 'indirme');

    if (!fresh && this.receivedBytes() > 0) {
      const intact = this.partialFileIntact();
      if (!intact || !this.supportsRange) {
        // Yarım dosya kaybolmuş/değişmiş ya da sunucu kaldığı yerden devam
        // edemiyor: eksik parçayla sürdürmek bozuk dosya üretir, baştan başla.
        if (intact) { try { fs.unlinkSync(this.filePath); } catch { /* yoksay */ } }
        fresh = true;
        this.filePath = '';
      }
    }

    fs.mkdirSync(this.dir, { recursive: true });
    if (fresh || !this.filePath) {
      this.filePath = chooseUniquePath(this.dir, this.filename || 'indirme');
    }

    if (fresh) {
      this.buildSegments();
    }
    this.received = this.receivedBytes();

    this.status = 'downloading';
    if (!this.startedAt) this.startedAt = new Date().toISOString();
    this.error = null;
    this._emit(true);

    await this.openFileForWrite(fresh);
    await this.spawnWorkers();
    // resume'da tüm segmentler zaten doluysa worker açılmaz — tamamlanmayı kontrol et
    if (!this.workers.length) {
      await this.checkComplete();
      return;
    }
    this._maybePersistProgress(true);
  }

  spawnWorkers() {
    for (const seg of this.segments) {
      // 'active' çalışma anı bilgisidir — başlatma sırasında hiçbir segment çalışmıyor
      const done = seg.end !== -1 && seg.start + seg.received > seg.end;
      if (done) continue;
      const worker = new SegmentWorker(this, seg, this.fd);
      const promise = worker
        .run()
        .then(() => this.onWorkerDone(seg, null))
        .catch((err) => this.onWorkerDone(seg, err));
      this.workers.push({ seg, worker, promise });
    }
  }

  onWorkerDone(seg, err) {
    this.workers = this.workers.filter((w) => w.seg !== seg);
    if (this.stopping) return;

    if (err) {
      if (err.stoppedByUser) return; // duraklatma — sessiz
      this.fail(err.message || String(err));
      return;
    }
    // Dinamik bölme: biten worker'ın yerine en büyük kalan segmenti böl
    this.maybeSplit();
    if (!this.workers.length) {
      this.checkComplete();
    }
  }

  maybeSplit() {
    if (this.status !== 'downloading') return;
    if (this.workers.length >= this.segmentCountTarget()) return;
    // en büyük kalan boşluğu bul
    let best = null;
    let bestRemain = 0;
    for (const w of this.workers) {
      const seg = w.seg;
      if (seg.end === -1) continue;
      const remain = seg.end - (seg.start + seg.received) + 1;
      if (remain > bestRemain) { bestRemain = remain; best = seg; }
    }
    if (!best || bestRemain < MIN_SPLIT_BYTES * 2) return;
    const mid = best.start + best.received + Math.floor(bestRemain / 2) - 1;
    const newSeg = { start: mid + 1, end: best.end, received: 0, active: false };
    best.end = mid;
    this.segments.push(newSeg);
    const worker = new SegmentWorker(this, newSeg, this.fd);
    const promise = worker
      .run()
      .then(() => this.onWorkerDone(newSeg, null))
      .catch((err) => this.onWorkerDone(newSeg, err));
    this.workers.push({ seg: newSeg, worker, promise });
  }

  async checkComplete() {
    if (this.status !== 'downloading') return;
    const unknown = this.segments.some((s) => s.end === -1);
    if (!unknown) {
      // Her segment gerçekten dolu mu? (aralık toplamı yetmez — boşluk olmamalı)
      const incomplete = this.segments.filter((s) => s.received < s.end - s.start + 1);
      if (incomplete.length) {
        if (!this.workers.length) {
          // tutarsızlık: eksik segment var ama worker yok — onları başlat
          this.spawnWorkers();
          if (this.workers.length) return;
          this.fail('indirme tamamlanamadı: eksik segmentler ve aktif bağlantı yok');
          return;
        }
        return; // çalışan worker'lar bitince tekrar çağrılacak
      }
      const total = this.segments.reduce((sum, s) => sum + (s.end - s.start + 1), 0);
      if (this.size > 0 && total < this.size) {
        this.fail(`eksik indirme: ${total}/${this.size} byte`);
        return;
      }
    }
    try {
      if (this.fd) { await this.fd.sync?.(); await this.fd.close(); }
    } catch { /* yoksay */ }
    this.fd = null;
    this.received = this.receivedBytes();
    if (!unknown && this.size > 0) this.received = this.size;
    markFromInternet(this.filePath, this.url);
    this.httpMeta = { ...this.httpMeta, cookies: '' }; // artık gerekmiyor
    this.status = 'completed';
    this.completedAt = new Date().toISOString();
    this._emit(true);
    this._onPersist(this);
  }

  async pause() {
    if (this.status !== 'downloading') return;
    this.stopping = true;
    for (const w of this.workers) w.worker.stop();
    await Promise.allSettled(this.workers.map((w) => w.promise));
    this.workers = [];
    this.stopping = false;
    await this.closeFd();
    this.received = this.receivedBytes();
    this.status = 'paused';
    this._emit(true);
    this._onPersist(this);
  }

  async fail(message) {
    if (this.status === 'failed') return;
    this.stopping = true;
    for (const w of this.workers) w.worker.stop();
    await Promise.allSettled(this.workers.map((w) => w.promise));
    this.workers = [];
    this.stopping = false;
    await this.closeFd();
    this.received = this.receivedBytes();
    this.status = 'failed';
    this.error = message;
    this._emit(true);
    this._onPersist(this);
  }

  async cancel() {
    this.stopping = true;
    for (const w of this.workers) w.worker.stop();
    await Promise.allSettled(this.workers.map((w) => w.promise));
    this.workers = [];
    this.stopping = false;
    await this.closeFd();
    try { if (this.filePath && fs.existsSync(this.filePath)) fs.unlinkSync(this.filePath); } catch { /* yoksay */ }
    this.status = 'canceled';
    this.segments = [];
    this.received = 0;
    this._emit(true);
    this._onPersist(this);
  }

  async closeFd() {
    if (this.fd) {
      try { await this.fd.close(); } catch { /* yoksay */ }
      this.fd = null;
    }
  }

  /* ---------------- resume doğrulama ---------------- */

  // Duraklatılmış/yarıda kesilmiş indirmeyi sürdürmeden önce dosyanın
  // değişip değişmediğini kontrol eder.
  async validateForResume() {
    const prevEtag = this.etag;
    const prevSize = this.size;
    const prevLM = this.lastModified;
    this.probed = false;
    try {
      await this.probe();
    } catch (err) {
      throw new Error(`sürdürme doğrulaması başarısız: ${err.message}`);
    }
    const changed =
      (prevEtag && this.etag && prevEtag !== this.etag) ||
      (prevSize > 0 && this.size > 0 && prevSize !== this.size) ||
      (prevLM && this.lastModified && prevLM !== this.lastModified);
    if (changed) {
      // kaynak değişti — baştan başla
      this.segments = [];
      this.received = 0;
      try { if (this.filePath && fs.existsSync(this.filePath)) fs.unlinkSync(this.filePath); } catch { /* yoksay */ }
      this.filePath = '';
      return true; // fresh restart
    }
    return false;
  }

  /* ---------------- olay ve kalıcılık ---------------- */

  _emit(stateChanged = false) {
    if (stateChanged) this._stateDirty = true;
    if (this._emitTimer) return;
    this._emitTimer = setTimeout(() => {
      this._emitTimer = null;
      const snap = this.serialize();
      snap._stateChanged = !!this._stateDirty;
      this._stateDirty = false;
      this._onEvent('task-progress', snap);
    }, PROGRESS_EMIT_MS);
    if (this._emitTimer.unref) this._emitTimer.unref();
  }

  _maybePersistProgress(force = false) {
    if (this._persistTimer && !force) return;
    const doSave = () => {
      this._persistTimer = null;
      if (this.status === 'downloading') this._onPersist(this);
    };
    if (force) { doSave(); return; }
    this._persistTimer = setTimeout(doSave, PERSIST_INTERVAL_MS);
    if (this._persistTimer.unref) this._persistTimer.unref();
  }

  speed() { return this.status === 'downloading' ? this.speedometer.get() : 0; }

  eta() {
    const spd = this.speed();
    if (!spd || this.size < 0) return null;
    return (this.size - this.receivedBytes()) / spd; // saniye
  }

  serialize() {
    return {
      id: this.id,
      url: this.url,
      finalUrl: this.finalUrl,
      filename: this.filename,
      dir: this.dir,
      filePath: this.filePath,
      size: this.size,
      received: this.receivedBytes(),
      status: this.status,
      error: this.error,
      createdAt: this.createdAt,
      startedAt: this.startedAt,
      completedAt: this.completedAt,
      scheduledAt: this.scheduledAt,
      category: this.category,
      source: this.source,
      supportsRange: this.supportsRange,
      speed: Math.round(this.speed()),
      eta: this.eta(),
      activeSegments: this.workers.length,
      maxSegments: this.maxSegments,
      segments: this.segments.map((s) => ({
        start: s.start, end: s.end, received: s.received, active: !!s.active,
      })),
      proxy: this.proxy,
      etag: this.etag,
      lastModified: this.lastModified,
      maxRetries: this.maxRetries,
      probed: this.probed,
    };
  }

  /** Kalıcı storage'a yazılacak kayıt — çerezler burada YOK, kuyruk şifreleyerek ekler */
  toStorage() {
    const { speed, eta, activeSegments, _stateChanged, ...rest } = this.serialize();
    void speed; void eta; void activeSegments; void _stateChanged;
    const { cookies, ...httpMeta } = this.httpMeta || {};
    void cookies;
    rest.httpMeta = httpMeta;
    return rest;
  }
}

module.exports = { DownloadTask, sanitizeFilename, chooseUniquePath, categoryOf, newId };
