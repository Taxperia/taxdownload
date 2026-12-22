'use strict';

const B = globalThis.browser || globalThis.chrome;
const $ = (id) => document.getElementById(id);

// background.js ile aynı varsayılanlar (oradaki listeyle eş tutun)
const DEFAULT_EXTENSIONS = 'zip rar 7z tar gz tgz bz2 xz zst iso img dmg cab exe msi msix appx apk xapk deb rpm appimage pkg bin jar mp4 mkv avi mov wmv flv webm m4v mpg mpeg 3gp ts mp3 flac wav aac m4a ogg opus wma pdf epub mobi djvu doc docx xls xlsx ppt pptx odt ods csv torrent psd ai svgz ttf otf woff2 vhd vhdx vmdk ova';
const DEFAULTS = {
  captureEnabled: true,
  captureAllTypes: typeof B.runtime.getBrowserInfo === 'function',
  extensions: DEFAULT_EXTENSIONS,
  minSizeKB: 0,
  excludedHosts: '',
  notifications: true,
};

async function load() {
  const s = await B.storage.sync.get(DEFAULTS);
  $('captureEnabled').checked = !!s.captureEnabled;
  $('captureAllTypes').checked = !!s.captureAllTypes;
  $('notifications').checked = !!s.notifications;
  $('extensions').value = s.extensions;
  $('minSizeKB').value = s.minSizeKB;
  $('excludedHosts').value = s.excludedHosts;
  $('extensions').disabled = s.captureAllTypes;
}

async function save() {
  await B.storage.sync.set({
    captureEnabled: $('captureEnabled').checked,
    captureAllTypes: $('captureAllTypes').checked,
    notifications: $('notifications').checked,
    extensions: $('extensions').value.toLowerCase().split(/[\s,;]+/).map((x) => x.replace(/^\./, '')).filter(Boolean).join(' '),
    minSizeKB: Math.max(0, Number($('minSizeKB').value) || 0),
    excludedHosts: $('excludedHosts').value.trim(),
  });
  const el = $('saved');
  el.className = 'result ok';
  el.textContent = 'Kaydedildi';
  setTimeout(() => { el.textContent = ''; }, 2500);
}

async function status() {
  const el = $('status');
  const set = (kind, text) => { el.className = `status ${kind}`; el.querySelector('span').textContent = text; };
  try {
    const s = await B.runtime.sendMessage({ type: 'status' });
    if (s && s.running) set('ok', `Uygulamaya bağlı${s.version ? ` · v${s.version}` : ''} (${s.transport === 'native' ? 'Native Messaging' : 'yerel HTTP'})`);
    else if (s && s.available) set('warn', 'Uygulama kapalı — indirme gelince başlatılır');
    else set('bad', s && s.browser === 'firefox'
      ? 'TaxDownload > Tarayıcılar > Firefox bölümünde Native kaydı yapın'
      : 'Bağlı değil — TaxDownload uygulamasını açıp bağlantı sorusunu onaylayın');
  } catch {
    set('bad', 'Uygulamaya ulaşılamıyor');
  }
}

async function checkPermissions() {
  if (!B.permissions || !B.permissions.contains) return;
  const has = await B.permissions.contains({ origins: ['<all_urls>'] });
  $('perm-card').hidden = has;
}

$('captureAllTypes').addEventListener('change', () => { $('extensions').disabled = $('captureAllTypes').checked; });
$('reset-ext').addEventListener('click', () => { $('extensions').value = DEFAULT_EXTENSIONS; });
$('save').addEventListener('click', save);
$('grant').addEventListener('click', async () => {
  try { await B.permissions.request({ origins: ['<all_urls>'] }); } catch { /* reddedildi */ }
  checkPermissions();
});

$('pair-card').hidden = typeof B.runtime.getBrowserInfo === 'function'; // Firefox native köprü kullanır
$('repair').addEventListener('click', async () => {
  $('repair').disabled = true;
  try { await B.runtime.sendMessage({ type: 'repair' }); } catch { /* durum aşağıda görünür */ }
  $('repair').disabled = false;
  status();
});

load();
status();
checkPermissions();
