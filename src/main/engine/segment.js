// Tek segment worker'ı: Range isteği, dosyanın kendi offset'ine akış,
// duraklama (stall) algılama ve üstel bekleme ile tekrar deneme.
'use strict';

const { requestFollow } = require('./httpreq');

const STALL_TIMEOUT_MS = 30000;
const HEADER_TIMEOUT_MS = 30000;

class SegmentWorker {
  /**
   * @param {import('./DownloadTask').DownloadTask} task
   * @param {{start:number,end:number,received:number,active?:boolean}} seg  end = -1 → boyut bilinmiyor
   * @param {import('fs').promises.FileHandle} fd
   */
  constructor(task, seg, fd) {
    this.task = task;
    this.seg = seg;
    this.fd = fd;
    this.stopped = false;
    this.req = null;
  }

  stop() {
    this.stopped = true;
    if (this.req) {
      try { this.req.destroy(); } catch { /* yoksay */ }
      this.req = null;
    }
  }

  run() {
    return this._loop();
  }

  async _loop() {
    const seg = this.seg;
    seg.active = true;
    let attempt = 0;
    try {
      while (!this.stopped) {
        const from = seg.start + seg.received;
        const to = seg.end;
        if (to !== -1 && from > to) break; // zaten dolu
        try {
          await this._downloadRange(from, to);
          break; // segment tamamlandı
        } catch (err) {
          if (this.stopped) break;
          if (err && err.fatal) throw err;
          attempt++;
          if (attempt > this.task.maxRetries) throw err;
          let delay = Math.min(30000, 1000 * Math.pow(1.7, attempt)) + Math.random() * 500;
          if (err.retryAfterMs) delay = Math.max(delay, err.retryAfterMs);
          await new Promise((r) => setTimeout(r, delay));
        }
      }
    } finally {
      seg.active = false;
    }
  }

  async _downloadRange(from, to) {
    const task = this.task;
    const headers = {
      ...task.headersFor(task.effectiveUrl()),
      'User-Agent': task.userAgent,
      Accept: '*/*',
      'Accept-Encoding': 'identity',
      Connection: 'close',
    };
    const wantsRange = to !== -1 || from > 0;
    if (wantsRange) headers.Range = `bytes=${from}-${to === -1 ? '' : to}`;

    const { req, res, finalUrl } = await requestFollow(task.effectiveUrl(), {
      method: 'GET',
      headers,
      proxy: task.proxy,
      timeoutMs: HEADER_TIMEOUT_MS,
    });
    this.req = req;
    task.setFinalUrl(finalUrl);
    task.noticeResponse(res);

    return await new Promise((resolve, reject) => {
      const seg = this.seg;
      const expected = to === -1 ? Infinity : to - from + 1; // bu çağrının getirmesi gereken
      const callStart = seg.received;                          // mutlak başlangıç
      let received = seg.received;                             // mutlak sayaç (yazma konumu için)
      let finished = false;
      let stall = null;

      const finish = (err) => {
        if (finished) return;
        finished = true;
        if (stall) clearTimeout(stall);
        try { this.req && this.req.destroy(); } catch { /* yoksay */ }
        if (err) reject(err); else resolve();
      };

      const retryable = (message, retryAfterMs) =>
        finish(Object.assign(new Error(message), { retryAfterMs }));
      const fatal = (message) => finish(Object.assign(new Error(message), { fatal: true }));

      // Durum kodu kontrolü
      const sc = res.statusCode;
      if (sc === 416) {
        res.resume();
        // Boyutu bilinmeyen dosyada tam sonda durulmuşsa aralık gerçekten boştur;
        // diğer her durumda veri eksiktir ve tamamlanmış sayılamaz.
        const total = /^bytes\s+\*\/(\d+)$/.exec(String(res.headers['content-range'] || '').trim());
        if (to === -1 && total && Number(total[1]) === from) finish();
        else fatal('sunucu istenen aralığı reddetti (HTTP 416)');
        return;
      }
      if (sc === 206) {
        const cr = res.headers['content-range']; // örn. bytes 100-999/1234
        if (cr && to !== -1) {
          const m = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/.exec(String(cr).trim());
          if (!m || Number(m[1]) !== from) {
            fatal('sunucu geçersiz aralık döndürdü (Range desteklenmiyor)');
            return;
          }
        }
      } else if (sc === 200) {
        if (from > 0) {
          fatal('sunucu aralık (Range) isteklerini desteklemiyor');
          return;
        }
        // from === 0: tüm gövde — kabul edilir
      } else if (sc === 429 || sc === 503 || sc >= 500) {
        const ra = Number.parseInt(res.headers['retry-after'], 10);
        res.resume();
        retryable(`sunucu ${sc} döndürdü`, Number.isFinite(ra) ? ra * 1000 : undefined);
        return;
      } else {
        res.resume();
        fatal(`HTTP ${sc}`);
        return;
      }

      const armStall = () => {
        if (stall) clearTimeout(stall);
        stall = setTimeout(() => retryable('zaman aşımı (veri akışı durdu)'), STALL_TIMEOUT_MS);
        if (stall.unref) stall.unref();
      };

      // Yazmalar sıralanır: throttle bekleme sırasında gelen veri kaybolmasın.
      let writing = Promise.resolve();

      const processChunk = async (chunk) => {
        try {
          await task.throttle.acquire(chunk.length);
        } catch { /* throttle kapanmış — yoksay */ }
        if (finished) return;
        if (this.stopped) {
          finish(Object.assign(new Error('duraklatıldı'), { stoppedByUser: true }));
          return;
        }
        try {
          await this.fd.write(chunk, 0, chunk.length, seg.start + received);
        } catch (err) {
          fatal(`disk yazma hatası: ${err.message}`);
          return;
        }
        received += chunk.length;
        seg.received = received;
        task.onSegmentBytes(chunk.length);
      };

      res.on('data', (chunk) => {
        if (finished) return;
        res.pause();
        armStall();
        writing = writing
          .then(() => processChunk(chunk))
          .then(() => {
            // sıradaki parça için akışı yeniden başlat
            if (!finished && !this.stopped) res.resume();
          })
          .catch((err) => finish(err));
      });

      res.on('end', () => {
        if (finished) return;
        writing
          .then(() => {
            if (finished) return;
            const got = received - callStart; // bu çağrıda gelen byte
            if (expected !== Infinity && got < expected) {
              retryable(`bağlantı beklenenden önce kesildi (istek ${from}-${to}, beklenen ${expected}, gelen ${got})`);
            } else if (expected !== Infinity && got > expected) {
              fatal(`sunucu beklenenden fazla veri gönderdi (istek ${from}-${to}, beklenen ${expected}, gelen ${got})`);
            } else {
              finish();
            }
          })
          .catch((err) => finish(err));
      });

      res.on('error', (err) => finish(err));
      res.on('aborted', () => {
        if (!finished) retryable('bağlantı kesildi (aborted)');
      });

      armStall();
      res.resume();
    });
  }
}

module.exports = { SegmentWorker, STALL_TIMEOUT_MS };
