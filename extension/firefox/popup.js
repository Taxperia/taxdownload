'use strict';

const B = globalThis.browser || globalThis.chrome;
const $ = (id) => document.getElementById(id);

function setStatus(kind, text) {
  const el = $('status');
  el.className = `status ${kind}`;
  el.querySelector('span').textContent = text;
}

function setResult(kind, text) {
  const el = $('result');
  el.className = `result ${kind}`;
  el.textContent = text;
}

function timeAgo(ts) {
  const s = Math.round((Date.now() - ts) / 1000);
  if (s < 60) return 'az önce';
  if (s < 3600) return `${Math.floor(s / 60)} dk önce`;
  if (s < 86400) return `${Math.floor(s / 3600)} sa önce`;
  return new Date(ts).toLocaleDateString('tr-TR');
}

async function refreshStatus() {
  try {
    const s = await B.runtime.sendMessage({ type: 'status' });
    $('skip').checked = !!(s && s.skipNext);
    if (s && s.running) {
      setStatus('ok', `Bağlı${s.version ? ` · v${s.version}` : ''}${s.transport === 'native' ? ' · native' : ''}`);
    } else if (s && s.available) {
      setStatus('warn', 'Uygulama kapalı — gerekince başlatılır');
    } else {
      setStatus('bad', s && s.browser === 'firefox' ? 'Firefox için Native kaydı gerekli' : 'Bağlı değil — uygulamayı açıp bağlantı sorusunu onaylayın');
    }
  } catch {
    setStatus('bad', 'Uygulamaya ulaşılamıyor');
  }
}

async function renderRecent() {
  const { recent = [] } = await B.storage.local.get({ recent: [] });
  const ul = $('recent');
  ul.textContent = '';
  if (!recent.length) {
    const li = document.createElement('li');
    li.className = 'empty';
    li.textContent = 'Henüz aktarılan indirme yok';
    ul.appendChild(li);
    return;
  }
  for (const r of recent.slice(0, 6)) {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'r-name';
    name.textContent = r.filename || r.url;
    name.title = r.url;
    const meta = document.createElement('span');
    meta.className = 'r-meta';
    meta.textContent = `${r.source === 'capture' ? 'Yakalandı' : 'Elle'} · ${timeAgo(r.at)}`;
    li.append(name, meta);
    ul.appendChild(li);
  }
}

async function add() {
  const url = $('url').value.trim();
  if (!/^https?:\/\/\S+$/i.test(url)) {
    setResult('bad', 'Geçerli bir http(s) adresi girin');
    return;
  }
  $('add').disabled = true;
  setResult('', 'Gönderiliyor…');
  try {
    const res = await B.runtime.sendMessage({ type: 'add', url });
    if (res && res.ok) {
      setResult('ok', `Eklendi: ${res.filename || url}`);
      $('url').value = '';
      renderRecent();
    } else {
      setResult('bad', `Hata: ${(res && res.error) || 'yanıt yok'}`);
    }
  } catch (err) {
    setResult('bad', String(err && err.message || err));
  } finally {
    $('add').disabled = false;
  }
}

B.storage.sync.get({ captureEnabled: true }).then(({ captureEnabled }) => {
  $('capture').checked = !!captureEnabled;
});
$('capture').addEventListener('change', () => B.storage.sync.set({ captureEnabled: $('capture').checked }));
$('skip').addEventListener('change', () => B.runtime.sendMessage({ type: 'skip-next', value: $('skip').checked }));
$('add').addEventListener('click', add);
$('url').addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
$('open-options').addEventListener('click', () => B.runtime.openOptionsPage());

refreshStatus();
renderRecent();
