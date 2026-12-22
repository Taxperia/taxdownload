// Native Messaging Host kaydı: manifest JSON'ları + HKCU registry anahtarları.
// Chrome / Edge unpacked uzantı ID'si yol üzerinden deterministik hesaplanır
// (SHA-256 → a-p eşlemesi); Firefox için sabit gecko ID kullanılır.
'use strict';

const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const { execFile } = require('child_process');

const HOST_NAME = 'com.taxdownload.host';
const GECKO_ID = 'taxdownload@taxdown.local';

const BROWSER_KEYS = {
  chrome: 'HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts',
  edge: 'HKCU\\Software\\Microsoft\\Edge\\NativeMessagingHosts',
  firefox: 'HKCU\\Software\\Mozilla\\NativeMessagingHosts',
};

function regExec(args) {
  return new Promise((resolve, reject) => {
    execFile('reg', args, { windowsHide: true }, (err, stdout, stderr) => {
      if (err) {
        const e = new Error(stderr || err.message);
        e.code = err.code;
        reject(e);
      } else resolve(stdout);
    });
  });
}

// Chromium unpacked uzantı ID'si: mutlak yolun SHA-256'sının ilk 32 hex'i, 0-f → a-p.
// Windows'ta Chromium yolu UTF-16 olarak ve büyük sürücü harfiyle özetler.
function unpackedExtensionId(dir, platform = process.platform) {
  const bytes = platform === 'win32'
    ? Buffer.from(dir.replace(/^[a-z]:/, (d) => d.toUpperCase()), 'utf16le')
    : Buffer.from(dir, 'utf8');
  const hex = crypto.createHash('sha256').update(bytes).digest('hex');
  let id = '';
  for (let i = 0; i < 32; i++) {
    id += String.fromCharCode(97 + Number.parseInt(hex[i], 16));
  }
  return id;
}

function extensionDir(ctx) {
  return ctx.packaged
    ? path.join(process.resourcesPath, 'app.asar.unpacked', 'extension')
    : path.join(ctx.appRoot, 'extension');
}

function firefoxExtensionDir(ctx) {
  return path.join(extensionDir(ctx), 'firefox');
}

// Saf Node host script'i: packaged → extraResources; dev → kaynak dosya
function hostScriptPath(ctx) {
  return ctx.packaged
    ? path.join(ctx.resourcesPath || process.resourcesPath, 'nmh-host.js')
    : path.join(ctx.appRoot, 'src', 'main', 'native', 'nmh-host.js');
}

// Launcher .cmd: tarayıcı bunu başlatır; ELECTRON_RUN_AS_NODE ile host
// script'i saf Node olarak koşar (Electron GUI modu stdout'a CRLF basıp
// native messaging protokolünü bozduğu için gerekli).
function launcherCmdPath(ctx) {
  return path.join(ctx.userDataDir, 'native-host', 'launcher.cmd');
}

// cmd, .cmd dosyasını OEM kod sayfasıyla okur; UTF-8 yazılmış "C:\\Users\\Gökçe"
// bozulur. Kullanıcı klasörünü ortam değişkeniyle yazınca dosya ASCII kalır.
function cmdPath(p, env = process.env) {
  for (const name of ['LOCALAPPDATA', 'APPDATA', 'USERPROFILE']) {
    const base = env[name];
    if (base && p.toLowerCase().startsWith(`${base.toLowerCase()}\\`)) {
      return `%${name}%${p.slice(base.length).replace(/%/g, '%%')}`;
    }
  }
  return p.replace(/%/g, '%%'); // tırnak içinde de % genişletilir
}

function writeLauncherCmd(ctx) {
  const exe = cmdPath(ctx.execPath);
  const hostJs = cmdPath(hostScriptPath(ctx));
  const appDir = ctx.packaged ? '' : cmdPath(ctx.appRoot);
  const cmd = [
    '@echo off',
    'setlocal DisableDelayedExpansion',
    'set "ELECTRON_RUN_AS_NODE=1"',
    `set "TAXDOWN_APP_DIR=${appDir}"`,
    `"${exe}" "${hostJs}"`,
    '',
  ].join('\r\n');
  const p = launcherCmdPath(ctx);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  fs.writeFileSync(p, cmd, 'utf8');
  return p;
}

function manifestFor(browser, ctx, overrideId) {
  const manifest = {
    name: HOST_NAME,
    description: 'TaxDownload Native Messaging Host',
    path: launcherCmdPath(ctx),
    type: 'stdio',
  };
  if (browser === 'firefox') {
    manifest.allowed_extensions = [GECKO_ID];
  } else {
    const id = overrideId || unpackedExtensionId(extensionDir(ctx));
    manifest.allowed_origins = [`chrome-extension://${id}/`];
  }
  return manifest;
}

function manifestPathFor(browser, ctx) {
  return path.join(ctx.userDataDir, 'native-host', `${browser}-${HOST_NAME}.json`);
}

/** Bir tarayıcı için launcher + manifest + registry kaydı */
async function install(browser, ctx, { overrideId } = {}) {
  const key = BROWSER_KEYS[browser];
  if (!key) throw new Error(`bilinmeyen tarayıcı: ${browser}`);
  writeLauncherCmd(ctx);
  const mPath = manifestPathFor(browser, ctx);
  fs.mkdirSync(path.dirname(mPath), { recursive: true });
  fs.writeFileSync(mPath, JSON.stringify(manifestFor(browser, ctx, overrideId), null, 2), 'utf8');
  await regExec(['add', `${key}\\${HOST_NAME}`, '/ve', '/t', 'REG_SZ', '/d', mPath, '/f']);
  const originId = browser === 'firefox' ? GECKO_ID : (overrideId || unpackedExtensionId(extensionDir(ctx)));
  return { browser, manifestPath: mPath, originId };
}

async function installAll(ctx) {
  const results = [];
  for (const browser of Object.keys(BROWSER_KEYS)) {
    try {
      const override = ctx.overrides && ctx.overrides[browser];
      results.push({ browser, ok: true, ...(await install(browser, ctx, { overrideId: override })) });
    } catch (err) {
      results.push({ browser, ok: false, error: err.message });
    }
  }
  return results;
}

/** Kayıt durumu: registry anahtarı var mı + manifest dosyası yerinde mi */
async function status(ctx) {
  const out = {};
  for (const [browser, key] of Object.entries(BROWSER_KEYS)) {
    let registered = false;
    let manifestOk = false;
    try {
      const stdout = await regExec(['query', `${key}\\${HOST_NAME}`]);
      registered = stdout.includes(HOST_NAME);
    } catch { registered = false; }
    if (registered) {
      try {
        const stdout = await regExec(['query', `${key}\\${HOST_NAME}`, '/ve']);
        const m = /REG_SZ\s+(\S.+\S)\s*$/m.exec(stdout);
        const mPath = m ? m[1].trim() : '';
        manifestOk = mPath && fs.existsSync(mPath);
        if (!manifestOk) registered = false; // manifest yoksa kayıt ölü
      } catch { /* registered kalır */ }
    }
    out[browser] = { registered, manifestOk };
  }
  return out;
}

module.exports = {
  HOST_NAME,
  GECKO_ID,
  unpackedExtensionId,
  cmdPath,
  extensionDir,
  firefoxExtensionDir,
  install,
  installAll,
  status,
  manifestFor,
};
