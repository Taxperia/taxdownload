// Mark-of-the-Web: indirilen dosyayı "internetten geldi" diye işaretler;
// böylece SmartScreen ve Office Korumalı Görünüm devreye girer.
'use strict';

const fs = require('fs');

function zoneContent(url) {
  let origin = '';
  try { origin = new URL(url).origin; } catch { /* adres olmadan da işaretle */ }
  // Tam adres imza/jeton taşıyabilir — yalnızca kökeni yaz
  return `[ZoneTransfer]\r\nZoneId=3\r\n${origin ? `HostUrl=${origin}/\r\n` : ''}`;
}

function markFromInternet(filePath, url, platform = process.platform) {
  if (platform !== 'win32') return false;
  try {
    fs.writeFileSync(`${filePath}:Zone.Identifier`, zoneContent(url), 'utf8');
    return true;
  } catch { return false; } // FAT/exFAT ve bazı ağ sürücüleri desteklemez
}

module.exports = { markFromInternet, zoneContent };
