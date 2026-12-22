// Uzantı eşleştirme: yerel HTTP köprüsünü yalnızca kullanıcının onayladığı
// tarayıcı uzantıları kullanabilir.
//
// Onaydan sonra uzantıya bir anahtar verilir. Anahtar bir daha ağda
// dolaşmaz; iki taraf da onu bildiğini HMAC ile kanıtlar:
//   uygulama → uzantı : "app|<port>|<nonce>"         (portu başka program tutuyorsa anlaşılır)
//   uzantı → uygulama : "ext|<yöntem>|<yol>|<port>|<nonce>|<gövde>"
'use strict';

const crypto = require('crypto');

const hmac = (key, text) => crypto.createHmac('sha256', Buffer.from(key, 'hex')).update(text, 'utf8').digest('hex');
const NONCE_RE = /^[0-9a-f]{32}$/;

class Pairing {
  /**
   * @param {{load:()=>object, save:(pairs:object)=>void}} storage köken → anahtar
   * @param {(info:{origin:string, browser:string})=>Promise<boolean>} askUser
   */
  constructor(storage, askUser) {
    this.storage = storage;
    this.askUser = askUser;
    this.asking = false;
    this.denied = new Set(); // bu oturumda reddedilenleri tekrar sorma
  }

  key(origin) {
    const pairs = this.storage.load() || {};
    return Object.hasOwn(pairs, origin) ? pairs[origin] : null;
  }

  /** Kullanıcı onaylarsa yeni anahtar döner; aksi halde null */
  async request(origin, browser) {
    if (this.asking || this.denied.has(origin)) return null;
    this.asking = true;
    try {
      if (!(await this.askUser({ origin, browser }))) {
        this.denied.add(origin);
        return null;
      }
      const key = crypto.randomBytes(32).toString('hex');
      this.storage.save({ ...(this.storage.load() || {}), [origin]: key });
      return key;
    } finally {
      this.asking = false;
    }
  }

  proveApp(origin, port, nonce) {
    const key = this.key(origin);
    return key && NONCE_RE.test(nonce) ? hmac(key, `app|${port}|${nonce}`) : null;
  }

  verifyExtension(origin, { method, path, port, nonce, body, proof }) {
    const key = this.key(origin);
    if (!key || !NONCE_RE.test(nonce) || !/^[0-9a-f]{64}$/.test(proof)) return false;
    const want = hmac(key, `ext|${method}|${path}|${port}|${nonce}|${body}`);
    return crypto.timingSafeEqual(Buffer.from(want, 'hex'), Buffer.from(proof, 'hex'));
  }
}

module.exports = { Pairing };
