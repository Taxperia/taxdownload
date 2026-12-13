// TaxDownload uzantısı — Chrome / Edge / Firefox ortak arka plan betiği.
// (extension/ kaynaktır; extension/firefox/ kopyası `npm run ext:build` ile üretilir.)
//
// Akış:
//   1. Tarayıcıda bir indirme başlar → filtrelerden geçerse yakalanır.
//   2. Firefox Native Messaging kullanır. Chromium yerel HTTP alıcısını
//      dener ve gerekirse Native Messaging kullanır.
//   3. Uygulama indirmeyi kabul ederse tarayıcıdaki indirme iptal edilip
//      listeden silinir; ulaşılamazsa indirme tarayıcıda normal devam eder.
'use strict';

const B = globalThis.browser || globalThis.chrome;
const IS_FIREFOX = typeof globalThis.browser !== 'undefined' && !!globalThis.browser.runtime.getBrowserInfo;
const BROWSER_NAME = IS_FIREFOX ? 'firefox' : (/Edg\//.test(navigator.userAgent) ? 'edge' : 'chrome');
const VERSION = B.runtime.getManifest().version;
const HOST_NAME = 'com.taxdownload.host';
const PORTS = [58321, 58322, 58323, 58324, 58325];

const DEFAULT_EXTENSIONS = [
  // arşiv
  'zip', 'rar', '7z', 'tar', 'gz', 'tgz', 'bz2', 'xz', 'zst', 'iso', 'img', 'dmg', 'cab',
  // program
  'exe', 'msi', 'msix', 'appx', 'apk', 'xapk', 'deb', 'rpm', 'appimage', 'pkg', 'bin', 'jar',
  // video
  'mp4', 'mkv', 'avi', 'mov', 'wmv', 'flv', 'webm', 'm4v', 'mpg', 'mpeg', '3gp', 'ts',
  // ses
  'mp3', 'flac', 'wav', 'aac', 'm4a', 'ogg', 'opus', 'wma',
  // belge
  'pdf', 'epub', 'mobi', 'djvu', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'csv',
  // diğer
  'torrent', 'psd', 'ai', 'svgz', 'ttf', 'otf', 'woff2', 'vhd', 'vhdx', 'vmdk', 'ova',
];

const DEFAULTS = {
  captureEnabled: true,
  captureAllTypes: IS_FIREFOX,   // Firefox'ta varsayılan olarak tüm dosya türleri
  extensions: DEFAULT_EXTENSIONS.join(' '),
  minSizeKB: 0,                  // bilinen boyut bundan küçükse tarayıcıya bırak
  excludedHosts: '',             // boşlukla/satırla ayrılmış alan adları
  notifications: true,
};

/* ---------------- yardımcılar ---------------- */

async function getSettings() {
  return B.storage.sync.get(DEFAULTS);
}

function basename(p) {
  return String(p || '').split(/[\\/]/).pop();
}

function extOf(name) {
  const m = /\.([a-z0-9]{1,10})$/i.exec(String(name || '').split(/[?#]/)[0]);
  return m ? m[1].toLowerCase() : '';
}

function hostOf(url) {
  try { return new URL(url).hostname.toLowerCase(); } catch { return ''; }
}

function parseList(s) {
  return String(s || '').toLowerCase().split(/[\s,;]+/).map((x) => x.replace(/^\./, '').trim()).filter(Boolean);
}

function hostExcluded(host, list) {
  return list.some((h) => host === h || host.endsWith('.' + h));
}

async function getCookies(url, storeId) {
  try {
    const jar = await B.cookies.getAll(storeId ? { url, storeId } : { url });
    return jar.map((c) => `${c.name}=${c.value}`).join('; ');
  } catch {
    return '';
  }
}

async function notify(text) {
  const { notifications } = await getSettings();
  if (!notifications) return;
  try {
    B.notifications.create({
      type: 'basic',
      iconUrl: B.runtime.getURL('icons/icon48.png'),
      title: 'TaxDownload',
      message: text,
    });
  } catch { /* bildirim izni yoksa yoksay */ }
}

function flashBadge(text, color) {
  try {
    B.action.setBadgeBackgroundColor({ color });
    B.action.setBadgeText({ text });
    setTimeout(() => B.action.setBadgeText({ text: '' }), 4000);
  } catch { /* yoksay */ }
}

async function pushRecent(entry) {
  const { recent = [] } = await B.storage.local.get({ recent: [] });
  recent.unshift({ ...entry, at: Date.now() });
  await B.storage.local.set({ recent: recent.slice(0, 15) });
}

/* ---------------- taşıma: HTTP → Native Messaging ---------------- */

let lastGoodPort = null;

async function httpRequest(path, { method = 'GET', body, timeout = 1500 } = {}) {
  const order = lastGoodPort ? [lastGoodPort, ...PORTS.filter((p) => p !== lastGoodPort)] : PORTS;
  let lastErr = null;
  for (const port of order) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(`http://127.0.0.1:${port}${path}`, {
        method,
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-TaxDownload': '1',
          'X-TaxDownload-Browser': BROWSER_NAME,
          'X-TaxDownload-Version': VERSION,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      if (res.status === 403 || res.status === 404) continue;
      const json = await res.json();
      if (json && typeof json === 'object' && 'ok' in json) {
        lastGoodPort = port;
        return json;
      }
    } catch (err) {
      lastErr = err;
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr || new Error('HTTP alıcısına ulaşılamadı');
}

async function nativeRequest(msg) {
  return B.runtime.sendNativeMessage(HOST_NAME, { browser: BROWSER_NAME, version: VERSION, ...msg });
}

/**
 * Uygulamanın durumu. available = indirme devredilebilir mi
 * (HTTP alıcısı açık ya da native host kayıtlı → uygulamayı başlatabilir).
 */
async function probeApp() {
  if (!IS_FIREFOX) {
    try {
      const r = await httpRequest('/ping', { timeout: 700 });
      if (r && r.ok) return { available: true, running: true, transport: 'http', version: r.version };
    } catch { /* native'e düş */ }
  }
  try {
    const r = await nativeRequest({ type: 'ping' });
    if (r && r.ok) return { available: true, running: !!r.running, transport: 'native', version: r.version };
  } catch (err) {
    return { available: false, running: false, transport: null, error: String(err && err.message || err) };
  }
  return { available: false, running: false, transport: null };
}

async function sendToApp(payload) {
  if (!IS_FIREFOX) {
    try {
      return await httpRequest('/add', { method: 'POST', body: payload, timeout: 5000 });
    } catch { /* native'e düş */ }
  }
  return nativeRequest({ type: 'add-download', ...payload });
}

async function addToTaxDownload({ url, filename, referrer, source, cookieStoreId }) {
  const cookies = await getCookies(url, cookieStoreId);
  let res;
  try {
    res = await sendToApp({
      url,
      filename: filename || '',
      referrer: referrer || '',
      cookies,
      source: source || 'manual',
      browser: BROWSER_NAME,
      userAgent: navigator.userAgent,
    });
  } catch (err) {
    const msg = String(err && err.message || err);
    notify(IS_FIREFOX
      ? 'Firefox bağlantısı kurulamadı. TaxDownload > Tarayıcılar > Firefox bölümünden Native kaydını onarın.'
      : `TaxDownload'a ulaşılamadı — uygulama açık mı? (${msg})`);
    flashBadge('!', '#e5484d');
    return { ok: false, error: msg };
  }
  if (res && res.ok) {
    const name = res.filename || filename || basename(url);
    notify(`Kuyruğa eklendi: ${name}`);
    flashBadge('✓', '#2f9e6b');
    pushRecent({ url, filename: name, source: source || 'manual' });
    return res;
  }
  notify(`Eklenemedi: ${(res && res.error) || 'bilinmeyen hata'}`);
  flashBadge('!', '#e5484d');
  return res || { ok: false, error: 'yanıt yok' };
}

/* ---------------- yakalama kararı ---------------- */

let skipNext = false;

/** Tarayıcıya bırakılacaksa nedenini, yakalanacaksa null döndürür. */
async function captureVeto(item) {
  const s = await getSettings();
  if (!s.captureEnabled) return 'kapalı';
  if (skipNext) { skipNext = false; return 'bir kez atla'; }
  const url = item.finalUrl || item.url;
  if (!url || !/^https?:\/\//i.test(url)) return 'desteklenmeyen şema'; // blob:, data:, file:
  if (item.byExtensionId && item.byExtensionId === B.runtime.id) return 'kendi indirmemiz';
  if (hostExcluded(hostOf(url), parseList(s.excludedHosts))) return 'hariç tutulan site';
  const size = Number(item.totalBytes || item.fileSize || 0);
  if (s.minSizeKB > 0 && size > 0 && size < s.minSizeKB * 1024) return 'boyut küçük';
  if (!s.captureAllTypes) {
    const ext = extOf(basename(item.filename)) || extOf(url);
    if (!ext || !parseList(s.extensions).includes(ext)) return 'tür listede yok';
  }
  return null;
}

async function handOff(item) {
  const url = item.finalUrl || item.url;
  const res = await addToTaxDownload({
    url,
    filename: basename(item.filename),
    referrer: item.referrer || '',
    source: 'capture',
    cookieStoreId: item.cookieStoreId,
  });
  return !!(res && res.ok);
}

async function dropBrowserDownload(id) {
  try { await B.downloads.cancel(id); } catch { return; }
  try { await B.downloads.erase({ id }); } catch { /* yoksay */ }
}

/* ---------------- Chromium: onDeterminingFilename ---------------- */
// Burada dosya adı, MIME ve boyut bilinir ve indirme biz suggest() çağırana
// kadar bekler — böylece uygulama yoksa hiçbir şey kaybolmadan devam eder.

if (B.downloads.onDeterminingFilename) {
  B.downloads.onDeterminingFilename.addListener((item, suggest) => {
    (async () => {
      let captured = false;
      try {
        const veto = await captureVeto(item);
        if (!veto) {
          const app = await probeApp();
          if (app.available) {
            captured = await handOff(item);
          }
        }
      } catch { captured = false; }
      if (captured) {
        try { suggest(); } catch { /* yoksay */ }
        dropBrowserDownload(item.id);
      } else {
        try { suggest(); } catch { /* yoksay */ }
      }
    })();
    return true; // suggest asenkron çağrılacak
  });
} else {
  /* ---------------- Firefox: onCreated ---------------- */
  B.downloads.onCreated.addListener(async (item) => {
    let paused = false;
    let captured = false;
    try {
      if (await captureVeto(item)) return;
      // Firefox duraklatmayı indirmeyi keserek yapar. Native köprü yoksa
      // devam edebilmek için Firefox'un orijinal bağlantısına dokunma.
      if (!(await probeApp()).available) return;
      await B.downloads.pause(item.id);
      paused = true;
      const [download] = await B.downloads.search({ id: item.id });
      captured = await handOff(download || item);
      if (captured) await dropBrowserDownload(item.id);
    } catch { /* indirme Firefox'ta kalır */ }
    finally {
      if (paused && !captured) {
        try { await B.downloads.resume(item.id); } catch { /* indirme artık aktif olmayabilir */ }
      }
    }
  });
}

/* ---------------- bağlam menüsü ---------------- */

async function createMenus() {
  if (IS_FIREFOX) await B.contextMenus.removeAll();
  else await new Promise((resolve) => B.contextMenus.removeAll(() => {
    void B.runtime.lastError;
    resolve();
  }));
  for (const item of [
    {
      id: 'taxdown-link',
      title: 'TaxDownload ile indir',
      contexts: ['link', 'video', 'audio', 'image'],
    },
    {
      id: 'taxdown-selection',
      title: 'Seçili bağlantıyı TaxDownload ile indir',
      contexts: ['selection'],
    },
    {
      id: 'taxdown-page',
      title: 'Bu sayfayı TaxDownload ile indir',
      contexts: ['page'],
    },
  ]) B.contextMenus.create(item, () => void B.runtime.lastError);
}

// açılışta uygulamaya kendini tanıt (arayüzdeki "uzantı bağlı" göstergesi için)
function announce() {
  createMenus().catch((err) => console.warn('TaxDownload menüsü oluşturulamadı', err));
  probeApp();
}

B.runtime.onInstalled.addListener(announce);
if (B.runtime.onStartup) B.runtime.onStartup.addListener(announce);

function pickUrl(info) {
  if (info.menuItemId === 'taxdown-selection') {
    const sel = (info.selectionText || '').trim();
    return /^https?:\/\/\S+$/i.test(sel) ? sel : null;
  }
  if (info.menuItemId === 'taxdown-page') return info.pageUrl || null;
  return info.linkUrl || info.srcUrl || null;
}

B.contextMenus.onClicked.addListener(async (info, tab) => {
  const url = pickUrl(info);
  if (!url || !/^https?:\/\//i.test(url)) {
    notify('Geçerli bir http(s) bağlantısı bulunamadı');
    return;
  }
  await addToTaxDownload({ url, referrer: tab?.url || info.pageUrl || '', source: 'manual', cookieStoreId: tab?.cookieStoreId });
});

/* ---------------- popup / ayarlar mesajları ---------------- */

B.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.type === 'add' && msg.url) {
    addToTaxDownload({ url: msg.url, referrer: msg.referrer || '', source: 'manual' }).then(sendResponse);
    return true;
  }
  if (msg.type === 'status') {
    probeApp().then((s) => sendResponse({ ...s, browser: BROWSER_NAME, skipNext }));
    return true;
  }
  if (msg.type === 'skip-next') {
    skipNext = !!msg.value;
    sendResponse({ ok: true, skipNext });
    return false;
  }
  return false;
});
