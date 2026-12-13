// Named pipe sunucusu — native host (ve ileride CLI) isteklerini alır.
// Satır-tabanlı JSON protokolü: {"type":"add-download",...}\n → {"ok":true,...}\n
//
// İki isimde de dinler:
//  • sabit ad: \\.\\pipe\\taxdownload  (uyumluluk)
//  • benzersiz ad: \\.\\pipe\\taxdownload-<pid> — çökmüş eski bir örneğin
//    zombi pipe handle'ı sabit adı gölgeleyebildiği için nmh benzersiz adı
//    öncelikli dener (ad userData/pipe-name.txt üzerinden paylaşılır).
'use strict';

const net = require('net');

const PIPE_PATH = '\\\\.\\pipe\\taxdownload';

class PipeServer {
  /**
   * @param {(msg: object, reply: (resp: object) => void) => void} handler
   */
  constructor(handler) {
    this.handler = handler;
    this.servers = [];
    this.paths = [];
  }

  start(uniquePath) {
    const paths = [PIPE_PATH];
    if (uniquePath) paths.unshift(uniquePath); // benzersiz ad öncelikli
    for (const p of paths) this._startOn(p);
  }

  _startOn(pipePath) {
    const server = net.createServer((socket) => {
      if (process.env.TAXDOWN_DEBUG) console.error(`[pipe] istemci bağlandı (${pipePath})`);
      let buf = '';
      socket.on('data', (d) => {
        buf += d.toString('utf8');
        let i;
        while ((i = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, i).trim();
          buf = buf.slice(i + 1);
          if (!line) continue;
          let msg;
          try { msg = JSON.parse(line); } catch {
            this._reply(socket, { ok: false, error: 'geçersiz JSON' });
            continue;
          }
          try {
            if (process.env.TAXDOWN_DEBUG) console.error('[pipe] mesaj:', msg.type);
            this.handler(msg, (resp) => this._reply(socket, resp));
          } catch (err) {
            this._reply(socket, { ok: false, error: err.message || String(err) });
          }
        }
      });
      socket.on('error', () => { /* istemci koptu */ });
      socket.setNoDelay(true);
    });

    server.on('error', (err) => {
      // çökmüş eski bir örnekten kalmış zombi pipe handle'ı olabilir —
      // temizlene kadar aralıklarla tekrar dene (yalnız sabit ad için)
      if (pipePath === PIPE_PATH) {
        if (!server._retries) server._retries = 0;
        if (server._retries < 15) {
          server._retries++;
          if (process.env.TAXDOWN_DEBUG) console.error(`[pipe] dinleme hatası (${pipePath}: ${err.message}), 1 sn sonra tekrar…`);
          setTimeout(() => {
            try { server.close(); } catch { /* yoksay */ }
            server.listen(pipePath);
          }, 1000);
          return;
        }
      }
      console.error('[pipe] dinleme başarısız:', pipePath, err.message);
    });

    server.listen(pipePath, () => {
      if (process.env.TAXDOWN_DEBUG) console.error('[pipe] dinleniyor:', pipePath);
      this.paths.push(pipePath);
    });

    this.servers.push(server);
  }

  _reply(socket, obj) {
    try { socket.write(JSON.stringify(obj) + '\n'); } catch { /* yoksay */ }
  }

  /** Dinlenen yollar (başarılı olanlar) */
  listeningPaths() {
    return this.paths.slice();
  }

  stop() {
    for (const s of this.servers) {
      try { s.close(); } catch { /* yoksay */ }
    }
    this.servers = [];
  }
}

module.exports = { PipeServer, PIPE_PATH };
