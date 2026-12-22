// Windows açılışında (tepside, penceresiz) başlatma kaydı.
'use strict';

const HIDDEN_FLAG = '--hidden';

function applyStartup(app, enabled) {
  if (!app.isPackaged) return; // geliştirmede electron.exe'yi kaydetme
  try {
    app.setLoginItemSettings({ openAtLogin: !!enabled, args: [HIDDEN_FLAG] });
  } catch { /* mağaza sürümlerinde kısıtlı olabilir */ }
}

module.exports = { applyStartup, HIDDEN_FLAG };
