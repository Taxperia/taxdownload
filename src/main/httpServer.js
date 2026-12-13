// Yerel HTTP alıcısı — tarayıcı uzantıları için kurulum gerektirmeyen köprü.
// Yalnızca 127.0.0.1'de dinler. Native Messaging'in aksine uzantı ID'si /
// registry kaydı gerekmez; uzantı önce burayı dener, olmazsa native host'a düşer.
//
// Güvenlik: POST istekleri yalnızca uzantı kökenlerinden (chrome-extension://,
// moz-extension://, extension://) kabul edilir ve özel X-TaxDownload başlığı
// zorunludur — sıradan bir web sayfası bu başlıkla istek atmak için CORS
// preflight'ından geçmek zorundadır ve preflight yalnızca uzantı kökenlerine
// izin verir.
'use strict';

const http = require('http');

const PORTS = [58321, 58322, 58323, 58324, 58325];
const MAX_BODY = 1024 * 1024;
const EXT_ORIGIN_RE = /^(chrome-extension|moz-extension|extension|safari-web-extension):\/\/[a-z0-9.\-_{}]+$/i;

class HttpBridge {
  /**
   * @param {(msg: object, reply: (resp: object) => void) => void} handler
   * @param {{ onExtensionSeen?: (info: {browser: string, version: string}) => void }} [opts]
   */
  constructor(handler, opts = {}) {
    this.handler = handler;
    this.onExtensionSeen = opts.onExtensionSeen || (() => {});
    this.server = null;
    this.port = 0;
  }

  start() {
    return this._tryPort(0);
  }

  _tryPort(i) {
    if (i >= PORTS.length) {
      console.error('[http] uygun port bulunamadı');
      return Promise.resolve(0);
    }
    return new Promise((resolve) => {
      const server = http.createServer((req, res) => this._handle(req, res));
      server.once('error', () => {
        try { server.close(); } catch { /* yoksay */ }
        resolve(this._tryPort(i + 1));
      });
      server.listen(PORTS[i], '127.0.0.1', () => {
        this.server = server;
        this.port = PORTS[i];
        if (process.env.TAXDOWN_DEBUG) console.error('[http] dinleniyor:', this.port);
        resolve(this.port);
      });
    });
  }

  _cors(req, res) {
    const origin = req.headers.origin || '';
    if (EXT_ORIGIN_RE.test(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-TaxDownload, X-TaxDownload-Browser, X-TaxDownload-Version');
      res.setHeader('Access-Control-Max-Age', '600');
      res.setHeader('Access-Control-Allow-Private-Network', 'true');
      return true;
    }
    return false;
  }

  _send(res, status, obj) {
    const body = JSON.stringify(obj);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(body);
  }

  _seen(req) {
    const browser = String(req.headers['x-taxdownload-browser'] || '').slice(0, 20).toLowerCase();
    const version = String(req.headers['x-taxdownload-version'] || '').slice(0, 20);
    if (browser) this.onExtensionSeen({ browser, version });
  }

  _handle(req, res) {
    const fromExtension = this._cors(req, res);
    const url = (req.url || '/').split('?')[0];

    if (req.method === 'OPTIONS') {
      res.writeHead(fromExtension ? 204 : 403);
      res.end();
      return;
    }

    // kimlik doğrulaması: uzantı kökeni + özel başlık
    if (!fromExtension || req.headers['x-taxdownload'] !== '1') {
      this._send(res, 403, { ok: false, error: 'yalnızca TaxDownload uzantısı' });
      return;
    }

    if (req.method === 'GET' && url === '/ping') {
      this._seen(req);
      this.handler({ type: 'ping' }, (resp) => this._send(res, 200, { ...resp, transport: 'http' }));
      return;
    }

    if (req.method === 'POST' && url === '/add') {
      let size = 0;
      const chunks = [];
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) {
          this._send(res, 413, { ok: false, error: 'istek çok büyük' });
          req.destroy();
          return;
        }
        chunks.push(c);
      });
      req.on('end', () => {
        if (res.writableEnded) return;
        let msg;
        try { msg = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
          this._send(res, 400, { ok: false, error: 'geçersiz JSON' });
          return;
        }
        this._seen(req);
        try {
          this.handler({ ...msg, type: 'add-download' }, (resp) => this._send(res, 200, resp));
        } catch (err) {
          this._send(res, 500, { ok: false, error: err.message || String(err) });
        }
      });
      return;
    }

    this._send(res, 404, { ok: false, error: 'bulunamadı' });
  }

  stop() {
    if (this.server) {
      try { this.server.close(); } catch { /* yoksay */ }
      this.server = null;
    }
  }
}

module.exports = { HttpBridge, PORTS };
