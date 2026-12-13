// register.js testi: launcher.cmd + manifest üretimi + registry kayıt/durum.
// Electron bağımsızdır — ctx elle verilir.
'use strict';
const path = require('path');
const fs = require('fs');
const reg = require('../src/main/native/register');

const ctx = {
  userDataDir: path.join(process.env.APPDATA, 'taxdownload'),
  packaged: false,
  execPath: path.resolve(__dirname, '..', 'node_modules', 'electron', 'dist', 'electron.exe'),
  appRoot: path.resolve(__dirname, '..'),
  resourcesPath: '',
};

(async () => {
  const extDir = reg.extensionDir(ctx);
  console.log('hesaplanan unpacked uzantı ID:', reg.unpackedExtensionId(extDir));

  const results = await reg.installAll(ctx);
  for (const r of results) {
    console.log(`${r.browser}: ${r.ok ? 'kaydedildi → ' + r.manifestPath : 'HATA: ' + r.error}`);
  }

  const launcher = fs.readFileSync(path.join(ctx.userDataDir, 'native-host', 'launcher.cmd'), 'utf8');
  console.log('--- launcher.cmd ---');
  console.log(launcher);

  const chromeManifest = JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'native-host', 'chrome-com.taxdownload.host.json'), 'utf8'));
  console.log('--- chrome manifest ---');
  console.log(JSON.stringify(chromeManifest, null, 2));

  const status = await reg.status(ctx);
  console.log('--- durum ---');
  console.log(JSON.stringify(status, null, 2));
})();
