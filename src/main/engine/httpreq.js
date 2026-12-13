// HTTP yardımcıları: yönlendirme (redirect) takibi + HTTP proxy desteği.
// http/https core modülleri kullanılır — akış ve Range kontrolü için fetch yerine bu.
'use strict';

const http = require('http');
const https = require('https');
const tls = require('tls');
const { URL } = require('url');

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

// Proxy üzerinden HTTPS: CONNECT tüneli
function tunnelThroughProxy(proxyUrl, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const auth = proxyUrl.username
      ? `Basic ${Buffer.from(
          `${decodeURIComponent(proxyUrl.username)}:${decodeURIComponent(proxyUrl.password || '')}`
        ).toString('base64')}`
      : undefined;
    const req = http.request({
      host: proxyUrl.hostname,
      port: Number(proxyUrl.port) || 80,
      method: 'CONNECT',
      path: `${host}:${port}`,
      headers: auth ? { 'Proxy-Authorization': auth } : {},
      timeout: timeoutMs,
    });
    req.on('connect', (res, socket) => {
      if (res.statusCode !== 200) {
        socket.destroy();
        reject(new Error(`proxy CONNECT başarısız: ${res.statusCode}`));
        return;
      }
      resolve(socket);
    });
    req.on('timeout', () => req.destroy(new Error('proxy zaman aşımı')));
    req.on('error', reject);
    req.end();
  });
}

// Tek istek; {req, res} döner. Proxy ayarına göre doğrudan ya da tünel üzerinden.
function rawRequest(urlStr, method, headers, proxy, timeoutMs) {
  return new Promise((resolve, reject) => {
    const targetUrl = new URL(urlStr);
    const isHttps = targetUrl.protocol === 'https:';
    let req;

    const wireTimeout = (r) => {
      r.setTimeout(timeoutMs);
      r.on('timeout', () => r.destroy(new Error('zaman aşımı')));
    };

    const commonOpts = { method, headers: { ...headers } };

    if (proxy) {
      let pu;
      try { pu = new URL(proxy); } catch { return reject(new Error('geçersiz proxy adresi')); }
      const proxyAuth = pu.username
        ? `Basic ${Buffer.from(
            `${decodeURIComponent(pu.username)}:${decodeURIComponent(pu.password || '')}`
          ).toString('base64')}`
        : undefined;

      if (!isHttps) {
        req = http.request({
          ...commonOpts,
          host: pu.hostname,
          port: Number(pu.port) || 80,
          path: targetUrl.href, // absolute-URI biçimi
          headers: proxyAuth ? { ...commonOpts.headers, 'Proxy-Authorization': proxyAuth } : commonOpts.headers,
          agent: false,
        });
      } else {
        tunnelThroughProxy(pu, targetUrl.hostname, Number(targetUrl.port) || 443, timeoutMs)
          .then((socket) => {
            req = https.request({
              ...commonOpts,
              host: targetUrl.hostname,
              port: Number(targetUrl.port) || 443,
              path: targetUrl.pathname + targetUrl.search,
              servername: targetUrl.hostname,
              agent: false,
              createConnection: () => tls.connect({ socket, servername: targetUrl.hostname }),
            });
            wireTimeout(req);
            req.on('response', (res) => resolve({ req, res }));
            req.on('error', reject);
            req.end();
          })
          .catch(reject);
        return;
      }
    } else {
      const mod = isHttps ? https : http;
      req = mod.request(targetUrl.href, { ...commonOpts, agent: false });
    }

    wireTimeout(req);
    req.on('response', (res) => resolve({ req, res }));
    req.on('error', reject);
    req.end();
  });
}

// Yönlendirmeleri takip eder; son {req, res, finalUrl} döner.
async function requestFollow(urlStr, { method = 'GET', headers = {}, proxy = '', timeoutMs = 20000, maxRedirects = 10 } = {}) {
  let current = urlStr;
  for (let i = 0; i <= maxRedirects; i++) {
    const { req, res } = await rawRequest(current, method, headers, proxy, timeoutMs);
    if (REDIRECT_STATUSES.has(res.statusCode) && res.headers.location) {
      res.resume(); // gövdeyi boşalt
      if (res.statusCode === 303) method = 'GET';
      current = new URL(res.headers.location, current).href;
      continue;
    }
    return { req, res, finalUrl: current };
  }
  throw new Error('çok fazla yönlendirme (10+)');
}

module.exports = { requestFollow };
