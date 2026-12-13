// TaxDownload renderer — vanilla JS, güvenli köprü (window.taxdown) üzerinden.
'use strict';

/* ---------------- yardımcılar ---------------- */

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];

const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];
function fmtBytes(n) {
  if (!Number.isFinite(n) || n < 0) return '—';
  let i = 0;
  let v = n;
  while (v >= 1024 && i < UNITS.length - 1) { v /= 1024; i++; }
  return `${v >= 100 || i === 0 ? Math.round(v) : v.toFixed(1)} ${UNITS[i]}`;
}
function fmtSpeed(n) { return `${fmtBytes(n)}/s`; }

function fmtEta(sec) {
  if (!Number.isFinite(sec) || sec <= 0) return '—';
  if (sec < 60) return `${Math.ceil(sec)} sn`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m} dk ${Math.floor(sec % 60)} sn`;
  const h = Math.floor(m / 60);
  return `${h} sa ${m % 60} dk`;
}

function fmtDateTimeLocal(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const STATUS_TR = {
  queued: 'Bekliyor',
  downloading: 'İndiriliyor',
  paused: 'Duraklatıldı',
  completed: 'Tamamlandı',
  failed: 'Hata',
  canceled: 'İptal edildi',
  scheduled: 'Zamanlandı',
};

const EXT_LABEL = { video: 'VID', audio: 'MÜZ', archive: 'ARS', image: 'GÖR', doc: 'BEL', program: 'PRG', generic: 'DSY' };

function localToIso(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

/* ---------------- durum ---------------- */

let downloads = [];           // sync'ten gelen tam liste (sıra korunur)
const rows = new Map();       // id → {el, refs...}
let settings = null;
let browserInfo = null;
let currentFilter = 'all';
const selected = new Set();
let lastClickedId = null;
let scheduleTargetId = null;

/* ---------------- API ---------------- */

const api = window.taxdown;
const call = (ch, payload) => api.invoke(ch, payload).catch((err) => {
  showToast({ msg: err.message || String(err), kind: 'error' });
  throw err;
});

/* ---------------- filtreler ---------------- */

const FILTERS = {
  all: () => true,
  downloading: (d) => d.status === 'downloading',
  queued: (d) => d.status === 'queued',
  scheduled: (d) => d.status === 'scheduled' || (d.status === 'paused' && d.scheduledAt),
  completed: (d) => d.status === 'completed',
  failed: (d) => d.status === 'failed' || d.status === 'canceled',
};

const FILTER_TITLES = {
  all: 'Tümü', downloading: 'İndiriliyor', queued: 'Bekleyen',
  scheduled: 'Zamanlanmış', completed: 'Tamamlanan', failed: 'Hatalı',
};

let searchQuery = '';

function matches(d) {
  if (!FILTERS[currentFilter](d)) return false;
  if (!searchQuery) return true;
  return `${d.filename || ''} ${d.url || ''}`.toLocaleLowerCase('tr-TR').includes(searchQuery);
}

function visibleDownloads() {
  return downloads.filter(matches);
}

/* ---------------- ikonlar (satır içi SVG, CSP uyumlu) ---------------- */

const ICON_PATHS = {
  plus: 'M12 5v14M5 12h14',
  list: 'M8 6h13M8 12h13M8 18h13M3.5 6h.01M3.5 12h.01M3.5 18h.01',
  download: 'M12 3v12m0 0-5-5m5 5 5-5M5 21h14',
  arrowDown: 'M12 5v14m0 0-6-6m6 6 6-6',
  queue: 'M4 6h16M4 12h10M4 18h7M17 15l3 3-3 3',
  clock: 'M12 7v5l3 2M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z',
  check: 'M20 6 9 17l-5-5',
  alert: 'M12 8v5m0 3.5h.01M10.3 3.9 2.4 17.5A2 2 0 0 0 4.1 20.5h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z',
  globe: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z',
  search: 'M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4',
  play: 'M7 4.5v15l12-7.5z',
  pause: 'M8 5v14M16 5v14',
  broom: 'M4 6h11M4 12h11M4 18h7M15 15l6 6M21 15l-6 6',
  folder: 'M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  retry: 'M3 12a9 9 0 0 1 15.5-6.2L21 8M21 3v5h-5M21 12a9 9 0 0 1-15.5 6.2L3 16M3 21v-5h5',
  x: 'M18 6 6 18M6 6l12 12',
  trash: 'M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3',
};

function svgIcon(name) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', name === 'play' ? 'currentColor' : 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.9');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.classList.add('i');
  const p = document.createElementNS(NS, 'path');
  p.setAttribute('d', ICON_PATHS[name] || '');
  svg.appendChild(p);
  return svg;
}

function hydrateIcons(root = document) {
  $$('[data-icon]', root).forEach((el) => {
    if (!el.firstChild) el.appendChild(svgIcon(el.dataset.icon));
  });
}

function setBtnIcon(btn, name) {
  if (btn.dataset.ic === name) return;
  btn.dataset.ic = name;
  btn.textContent = '';
  btn.appendChild(svgIcon(name));
}

/* ---------------- satır oluştur / güncelle ---------------- */

function barClass(d) {
  if (d.status === 'failed') return 'error';
  if (d.status === 'completed') return 'done';
  if (d.status === 'paused' || d.status === 'scheduled') return 'paused';
  if (d.status === 'downloading') return d.size > 0 ? '' : 'indeterminate';
  return 'idle';
}

function buildRow(d) {
  const el = document.createElement('div');
  el.className = 'dl';
  el.dataset.id = d.id;
  el.draggable = true;

  const icon = document.createElement('div');
  icon.className = 'ficon generic';

  const main = document.createElement('div');
  main.className = 'dl-main';
  const name = document.createElement('div');
  name.className = 'dl-name';
  const nameText = document.createElement('span');
  nameText.className = 't';
  name.appendChild(nameText);
  const bar = document.createElement('div');
  bar.className = 'bar';
  const solidFill = document.createElement('div');
  solidFill.className = 'fill-whole';
  bar.appendChild(solidFill);
  const meta = document.createElement('div');
  meta.className = 'dl-meta';
  main.append(name, bar, meta);

  const size = document.createElement('div');
  size.className = 'dl-col dl-size';
  const speed = document.createElement('div');
  speed.className = 'dl-col dl-speed';
  const eta = document.createElement('div');
  eta.className = 'dl-col dl-eta';

  const actions = document.createElement('div');
  actions.className = 'dl-actions';
  const mkBtn = (title, ic, extra = '') => {
    const b = document.createElement('button');
    b.className = `btn ${extra}`.trim();
    b.title = title;
    b.tabIndex = -1;
    setBtnIcon(b, ic);
    return b;
  };
  const bToggle = mkBtn('Duraklat / Sürdür', 'pause');
  const bSched = mkBtn('Zamanla', 'clock', 'secondary');
  const bFolder = mkBtn('Klasörde göster', 'folder', 'secondary');
  const bRetry = mkBtn('Tekrar dene', 'retry');
  const bCancel = mkBtn('İptal', 'x', 'secondary danger-hover');
  const bDelete = mkBtn('Sil', 'trash', 'secondary danger-hover');
  actions.append(bRetry, bToggle, bSched, bFolder, bCancel, bDelete);

  el.append(icon, main, size, speed, eta, actions);

  const row = {
    el, icon, name, nameText, bar, solidFill, meta, size, speed, eta,
    segEls: [], segKey: '',
    bToggle, bSched, bFolder, bRetry, bCancel, bDelete,
    last: null,
  };
  wireRowEvents(row);
  return row;
}

function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function updateRow(row, d) {
  row.last = d;
  const r = row;

  // ikon
  const label = EXT_LABEL[d.category] || EXT_LABEL.generic;
  r.icon.className = `ficon ${d.category || 'generic'}`;
  setText(r.icon, label);

  r.el.classList.toggle('selected', selected.has(d.id));

  // ad + rozetler (DOM ile — uzantıdan gelen metin güvenli kalsın)
  setText(r.nameText, d.filename || d.url);
  r.nameText.title = d.url;
  r.name.querySelectorAll('.badge').forEach((b) => b.remove());
  if (['chrome', 'edge', 'firefox', 'capture'].includes(d.source)) {
    const badge = document.createElement('span');
    badge.className = 'badge browser';
    badge.textContent = d.source === 'capture' ? 'tarayıcı' : d.source;
    r.name.appendChild(badge);
  }
  if (d.status === 'scheduled' || (d.status === 'paused' && d.scheduledAt)) {
    const at = new Date(d.scheduledAt);
    if (!Number.isNaN(at.getTime())) {
      const badge = document.createElement('span');
      badge.className = 'badge sched';
      badge.textContent = at.toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' });
      r.name.appendChild(badge);
    }
  }

  // ilerleme çubuğu (çok parçalıysa segment segment)
  const segmented = d.segments && d.segments.length > 1 && d.size > 0;
  const key = `${segmented ? d.segments.length : 0}|${d.size}`;
  if (r.segKey !== key) {
    r.segKey = key;
    r.segEls.forEach((s) => s.el.remove());
    r.segEls = [];
    r.solidFill.style.display = segmented ? 'none' : '';
    if (segmented) {
      for (let i = 0; i < d.segments.length; i++) {
        const segEl = document.createElement('div');
        segEl.className = 'seg';
        const fill = document.createElement('div');
        fill.className = 'fill';
        segEl.appendChild(fill);
        r.bar.appendChild(segEl);
        r.segEls.push({ el: segEl, fill });
      }
    }
  }
  r.bar.className = `bar ${barClass(d)}`;
  if (segmented) {
    d.segments.forEach((s, i) => {
      const cell = r.segEls[i];
      if (!cell || s.end === -1) return;
      const len = s.end - s.start + 1;
      cell.el.style.left = `${(s.start / d.size) * 100}%`;
      cell.el.style.width = `${(len / d.size) * 100}%`;
      cell.fill.style.width = `${Math.min(100, (s.received / len) * 100)}%`;
    });
  } else if (d.size > 0) {
    r.solidFill.style.width = `${Math.min(100, (d.received / d.size) * 100)}%`;
  } else {
    r.solidFill.style.width = d.status === 'completed' ? '100%' : '0';
  }

  // meta satırı
  r.meta.textContent = '';
  const pill = document.createElement('span');
  pill.className = `status-pill ${d.status}`;
  const pct = d.size > 0 ? Math.floor((d.received / d.size) * 100) : null;
  pill.textContent = (STATUS_TR[d.status] || d.status) + (d.status === 'downloading' && pct !== null ? ` · %${pct}` : '');
  r.meta.appendChild(pill);
  const addSpan = (text, cls) => {
    const s = document.createElement('span');
    if (cls) s.className = cls;
    s.textContent = text;
    r.meta.appendChild(s);
  };
  if (d.status === 'downloading' && d.activeSegments) addSpan(`${d.activeSegments} bağlantı`);
  else if (d.status !== 'completed' && pct !== null && pct > 0) addSpan(`%${pct}`);
  if (d.error) addSpan(d.error, 'err');

  // sütunlar
  if (d.size > 0) {
    setText(r.size, d.status === 'completed' ? fmtBytes(d.size) : `${fmtBytes(d.received)} / ${fmtBytes(d.size)}`);
  } else {
    setText(r.size, d.received > 0 ? fmtBytes(d.received) : '—');
  }
  const active = d.status === 'downloading';
  r.speed.classList.toggle('active', active);
  setText(r.speed, active ? fmtSpeed(d.speed) : '');
  setText(r.eta, active && d.eta ? fmtEta(d.eta) : '');

  // eylem butonları
  const canPause = ['downloading', 'queued', 'scheduled'].includes(d.status);
  const canResume = ['paused', 'canceled'].includes(d.status);
  setBtnIcon(r.bToggle, canPause ? 'pause' : 'play');
  r.bToggle.disabled = !canPause && !canResume;
  r.bToggle.title = canPause ? 'Duraklat' : 'Sürdür';
  r.bSched.disabled = d.status === 'completed';
  r.bFolder.disabled = !(d.status === 'completed' || (d.received > 0 && d.status !== 'canceled'));
  r.bRetry.disabled = d.status !== 'failed';
  r.bCancel.disabled = !['downloading', 'queued', 'paused', 'scheduled'].includes(d.status);
  r.bDelete.disabled = false;
}

function wireRowEvents(row) {
  const { el } = row;
  el.addEventListener('click', (e) => {
    if (e.target.closest('button')) return;
    const id = el.dataset.id;
    if (e.ctrlKey || e.metaKey) {
      selected.has(id) ? selected.delete(id) : selected.add(id);
    } else if (e.shiftKey && lastClickedId) {
      const ids = visibleDownloads().map((x) => x.id);
      const i1 = ids.indexOf(lastClickedId);
      const i2 = ids.indexOf(id);
      if (i1 >= 0 && i2 >= 0) {
        for (let i = Math.min(i1, i2); i <= Math.max(i1, i2); i++) selected.add(ids[i]);
      }
    } else {
      selected.clear();
      selected.add(id);
    }
    lastClickedId = id;
    $$('.dl.selected').forEach((x) => x.classList.remove('selected'));
    rows.forEach((r, id) => r.el.classList.toggle('selected', selected.has(id)));
  });

  el.addEventListener('dblclick', (e) => {
    if (e.target.closest('button')) return;
    const d = row.last;
    if (!d) return;
    if (d.status === 'completed') call('file:open', { id: d.id });
    else call('file:showInFolder', { id: d.id });
  });

  row.bToggle.addEventListener('click', () => {
    const d = row.last;
    if (!d) return;
    if (['downloading', 'queued', 'scheduled'].includes(d.status)) call('download:pause', { id: d.id });
    else call('download:resume', { id: d.id });
  });
  row.bSched.addEventListener('click', () => openSchedule(row.last));
  row.bFolder.addEventListener('click', () => call('file:showInFolder', { id: row.last.id }));
  row.bRetry.addEventListener('click', () => call('download:retry', { id: row.last.id }));
  row.bCancel.addEventListener('click', () => call('download:cancel', { id: row.last.id }));
  row.bDelete.addEventListener('click', () => removeSelected(row.last.id));

  // sürükle-bırak sıralama
  el.addEventListener('dragstart', (e) => {
    e.dataTransfer.setData('text/plain', el.dataset.id);
    e.dataTransfer.effectAllowed = 'move';
  });
  el.addEventListener('dragover', (e) => {
    e.preventDefault();
    el.classList.add('drag-over');
  });
  el.addEventListener('dragleave', () => el.classList.remove('drag-over'));
  el.addEventListener('drop', (e) => {
    e.preventDefault();
    el.classList.remove('drag-over');
    const draggedId = e.dataTransfer.getData('text/plain');
    if (!draggedId || draggedId === el.dataset.id) return;
    const ids = [...$('#list').children].map((x) => x.dataset.id);
    const from = ids.indexOf(draggedId);
    const to = ids.indexOf(el.dataset.id);
    if (from >= 0 && to >= 0) {
      ids.splice(to, 0, ids.splice(from, 1)[0]);
      call('queue:reorder', { ids });
    }
  });
}

function removeSelected(id) {
  const target = selected.size > 1 && selected.has(id) ? null : id;
  confirmDlg({
    title: 'Sil',
    message: selected.size > 1
      ? `${selected.size} indirme silinsin mi? Dosyalar diskten de silinecek.`
      : 'Bu indirme silinsin mi? Dosya da diskten silinecek.',
    yesLabel: 'Sil',
  }).then((ok) => {
    if (!ok) return;
    const ids = target ? [target] : [...selected];
    Promise.all(ids.map((x) => call('download:remove', { id: x, deleteFile: true })))
      .then(() => selected.clear());
  });
}

/* ---------------- liste senkronu ---------------- */

function onSync({ downloads: list }) {
  downloads = list || [];
  const listEl = $('#list');
  const seen = new Set();
  for (const d of downloads) {
    seen.add(d.id);
    let row = rows.get(d.id);
    if (!row) {
      row = buildRow(d);
      rows.set(d.id, row);
    }
    updateRow(row, d);
  }
  for (const [id, row] of rows) {
    if (!seen.has(id)) {
      row.el.remove();
      rows.delete(id);
    }
  }
  // DOM sırasını senkron sırasına getir
  for (const d of downloads) {
    const row = rows.get(d.id);
    if (row) listEl.appendChild(row.el);
  }
  applyFilter();
  updateCounts();
  updateEmpty();
}

function applyFilter() {
  for (const [id, row] of rows) {
    const d = downloads.find((x) => x.id === id);
    row.el.classList.toggle('hidden', !d || !matches(d));
  }
}

function updateCounts() {
  const counts = { all: downloads.length, downloading: 0, queued: 0, scheduled: 0, completed: 0, failed: 0 };
  for (const d of downloads) {
    if (d.status === 'downloading') counts.downloading++;
    else if (d.status === 'queued') counts.queued++;
    else if (d.status === 'scheduled' || (d.status === 'paused' && d.scheduledAt)) counts.scheduled++;
    else if (d.status === 'completed') counts.completed++;
    else if (d.status === 'failed' || d.status === 'canceled') counts.failed++;
  }
  $$('[data-count]').forEach((el) => {
    const n = counts[el.dataset.count] ?? 0;
    el.textContent = n;
    el.toggleAttribute('data-zero', n === 0);
  });
  $('#active-count').textContent = `${counts.downloading} aktif`;
}

function updateEmpty() {
  const anyVisible = visibleDownloads().length > 0;
  $('#empty').classList.toggle('hidden', anyVisible);
  const isFresh = downloads.length === 0;
  $('.empty-title').textContent = isFresh ? 'Henüz indirme yok'
    : searchQuery ? 'Aramayla eşleşen indirme yok' : 'Bu görünümde indirme yok';
  $('#empty .dim').classList.toggle('hidden', !isFresh);
  $('.empty-actions').classList.toggle('hidden', !isFresh);
}

/* ---------------- toast ---------------- */

function showToast({ msg, kind = 'info', actionLabel, onAction, sticky = false }) {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  const m = document.createElement('div');
  m.className = 't-msg';
  m.textContent = msg;
  el.appendChild(m);
  if (actionLabel) {
    const b = document.createElement('button');
    b.className = 'btn';
    b.textContent = actionLabel;
    b.addEventListener('click', () => { onAction && onAction(); el.remove(); });
    el.appendChild(b);
  }
  const x = document.createElement('button');
  x.className = 'btn x';
  x.title = 'Kapat';
  x.appendChild(svgIcon('x'));
  x.addEventListener('click', () => el.remove());
  el.appendChild(x);
  $('#toasts').appendChild(el);
  if (!sticky) setTimeout(() => el.remove(), 6000);
}

/* ---------------- onay diyaloğu ---------------- */

let confirmResolve = null;
function confirmDlg({ title = 'Onay', message = '', yesLabel = 'Onayla' }) {
  $('#confirm-title').textContent = title;
  $('#confirm-message').textContent = message;
  $('#confirm-yes').textContent = yesLabel;
  $('#dlg-confirm').showModal();
  return new Promise((resolve) => { confirmResolve = resolve; });
}

/* ---------------- diyaloglar ---------------- */

function openAddDialog(prefillUrl = '') {
  $('#add-url').value = prefillUrl;
  $('#add-name').value = '';
  $('#add-dir').value = '';
  $('#add-dir').placeholder = settings && settings.downloadDir ? settings.downloadDir : 'varsayılan klasör';
  $('#add-schedule').checked = false;
  $('#add-when-wrap').classList.add('hidden');
  $('#dlg-add').showModal();
  $('#add-url').focus();
}

function openSchedule(d) {
  if (!d) return;
  scheduleTargetId = d.id;
  $('#schedule-name').textContent = d.filename || d.url;
  $('#schedule-when').value = d.scheduledAt ? fmtDateTimeLocal(d.scheduledAt) : fmtDateTimeLocal(new Date(Date.now() + 3600e3).toISOString());
  $('#dlg-schedule').showModal();
}

function fillSettings() {
  if (!settings) return;
  $('#set-dir').value = settings.downloadDir || '';
  $('#set-segments').value = settings.maxSegments;
  $('#set-parallel').value = settings.parallelDownloads;
  $('#set-speed').value = settings.speedLimitKBps || 0;
  $('#set-proxy').value = settings.proxy || '';
  $('#set-clipboard').value = settings.clipboardMode || 'ask';
  $('#set-autoresume').checked = !!settings.autoResumeOnStart;
  $('#set-startup').checked = !!settings.launchOnStartup;
  const w = settings.window || {};
  $('#set-window-on').checked = !!w.enabled;
  $('#set-window-start').value = w.start || '02:00';
  $('#set-window-end').value = w.end || '08:00';
  $('#set-window-pause').checked = w.pauseAtEnd !== false;
}

function seenText(info) {
  if (!info || !info.at) return null;
  const sec = Math.round((Date.now() - info.at) / 1000);
  if (sec < 60) return 'az önce görüldü';
  if (sec < 3600) return `${Math.floor(sec / 60)} dk önce görüldü`;
  return `${Math.floor(sec / 3600)} sa önce görüldü`;
}

function updateExtChip(bridge) {
  const chip = $('#ext-chip');
  const seen = (bridge && bridge.extensionSeen) || {};
  const names = Object.keys(seen);
  chip.classList.toggle('ok', names.length > 0);
  $('#ext-chip-text').textContent = names.length
    ? `Uzantı bağlı · ${names.map((n) => n[0].toUpperCase() + n.slice(1)).join(', ')}`
    : 'Uzantı henüz bağlanmadı';
}

async function fillBrowsers() {
  const state = await call('state:get');
  browserInfo = state.browser;
  settings = state.settings;
  const bridge = browserInfo.bridge || {};
  updateExtChip(bridge);

  const bs = $('#bridge-status');
  bs.textContent = '';
  bs.className = `bridge ${bridge.port ? 'ok' : 'bad'}`;
  const dot = document.createElement('i');
  dot.className = 'dot';
  const txt = document.createElement('span');
  txt.textContent = bridge.port
    ? 'Chrome ve Edge için yerel alıcı çalışıyor'
    : 'Yerel alıcı başlatılamadı (port dolu) — Native Messaging kaydı gerekli';
  bs.append(dot, txt);
  if (bridge.port) {
    const code = document.createElement('code');
    code.textContent = `127.0.0.1:${bridge.port}`;
    bs.appendChild(code);
  }

  const cards = $('#browser-cards');
  cards.textContent = '';

  const defs = [
    {
      id: 'chrome', name: 'Google Chrome',
      steps: [
        'chrome://extensions adresini açın, sağ üstten “Geliştirici modu”nu açın',
        '“Paketlenmemiş öğe yükle”ye tıklayın',
        'Şu klasörü seçin: ',
      ],
    },
    {
      id: 'edge', name: 'Microsoft Edge',
      steps: [
        'edge://extensions adresini açın, “Geliştirici modu”nu açın',
        '“Paketlenmemiş öğe yükle”ye tıklayın',
        'Şu klasörü seçin: ',
      ],
    },
    {
      id: 'firefox', name: 'Mozilla Firefox',
      steps: [
        'Aşağıdaki “Native kaydet” veya “Native kaydı onar” düğmesine tıklayın',
        'about:debugging#/runtime/this-firefox adresini açın',
        '“Geçici Eklenti Yükle…” ile şu klasördeki manifest.json dosyasını seçin: ',
        'Firefox araç çubuğundaki TaxDownload simgesinden “İndirmeleri yakala” ayarını açın',
      ],
    },
  ];

  for (const def of defs) {
    const st = browserInfo[def.id] || { registered: false };
    const dir = def.id === 'firefox' ? browserInfo.firefoxExtDir : browserInfo.extensionDir;
    const card = document.createElement('div');
    card.className = 'browser-card';

    const head = document.createElement('div');
    head.className = 'bc-head';
    const title = document.createElement('span');
    title.className = 'bc-title';
    title.textContent = def.name;
    const badges = document.createElement('div');
    badges.className = 'bc-badges';
    const seen = seenText((bridge.extensionSeen || {})[def.id]);
    const seenEl = document.createElement('span');
    seenEl.className = `bc-status ${seen ? 'seen' : 'bad'}`;
    seenEl.textContent = seen ? `Uzantı ${seen}` : 'Uzantı görülmedi';
    const regEl = document.createElement('span');
    regEl.className = `bc-status ${st.registered ? 'ok' : 'bad'}`;
    regEl.textContent = st.registered ? 'Native kayıtlı' : 'Native kayıt yok';
    badges.append(seenEl, regEl);
    head.append(title, badges);

    const ol = document.createElement('ol');
    for (const line of def.steps) {
      const li = document.createElement('li');
      li.textContent = line;
      if (line.endsWith(': ')) {
        const code = document.createElement('code');
        code.textContent = dir || '';
        li.appendChild(code);
      }
      ol.appendChild(li);
    }
    card.append(head, ol);

    if (def.id !== 'firefox') {
      const idWrap = document.createElement('div');
      idWrap.className = 'bc-id';
      const hint = document.createElement('p');
      hint.textContent = 'Native kayıt uzantı ID’sini klasör yolundan hesaplar. Tarayıcıda görünen ID farklıysa yapıştırıp onarın:';
      const rowEl = document.createElement('div');
      rowEl.className = 'field-row';
      const inp = document.createElement('input');
      inp.type = 'text';
      inp.placeholder = 'uzantı ID (32 harf, a–p)';
      inp.value = (settings && settings.browserOrigins && settings.browserOrigins[def.id]) || browserInfo.chromiumExtId || '';
      const save = document.createElement('button');
      save.className = 'btn';
      save.textContent = 'Bu ID ile Onar';
      save.addEventListener('click', async () => {
        const v = inp.value.trim();
        if (!/^[a-p]{32}$/.test(v)) {
          showToast({ msg: 'Geçersiz ID — 32 harf (a–p) olmalı', kind: 'error' });
          return;
        }
        save.disabled = true;
        try {
          await call('browser:register', { browser: def.id, overrideId: v });
          showToast({ msg: 'Manifest bu ID ile güncellendi', kind: 'success' });
          await fillBrowsers();
        } finally { save.disabled = false; }
      });
      rowEl.append(inp, save);
      idWrap.append(hint, rowEl);
      card.appendChild(idWrap);
    }

    const actions = document.createElement('div');
    actions.className = 'bc-actions';
    const openBtn = document.createElement('button');
    openBtn.className = 'btn';
    openBtn.appendChild(svgIcon('folder'));
    openBtn.append('Uzantı klasörünü aç');
    openBtn.addEventListener('click', () => call('browser:openExtensionFolder', { kind: def.id === 'firefox' ? 'firefox' : 'chromium' }));
    const regBtn = document.createElement('button');
    regBtn.className = 'btn';
    regBtn.textContent = st.registered ? 'Native kaydı onar' : 'Native kaydet';
    regBtn.addEventListener('click', async () => {
      regBtn.disabled = true;
      try {
        const res = await call('browser:register', { browser: def.id });
        const result = res.results[0];
        const ok = result && result.ok !== false;
        showToast({ msg: ok ? `${def.name} kaydı tamam` : `Kayıt hatası: ${result?.error || 'yanıt yok'}`, kind: ok ? 'success' : 'error' });
        await fillBrowsers();
      } catch (err) {
        showToast({ msg: err.message, kind: 'error' });
      } finally { regBtn.disabled = false; }
    });
    actions.append(openBtn, regBtn);
    card.appendChild(actions);
    cards.appendChild(card);
  }
}

/* ---------------- olay bağlama ---------------- */

function bindToolbar() {
  $('#btn-add').addEventListener('click', () => openAddDialog());
  $('#btn-settings').addEventListener('click', async () => {
    const state = await call('state:get');
    settings = state.settings;
    fillSettings();
    $('#dlg-settings').showModal();
  });
  $('#btn-browsers').addEventListener('click', async () => {
    await fillBrowsers();
    $('#dlg-browsers').showModal();
  });
  $('#btn-pause-all').addEventListener('click', () => call('queue:pauseAll'));
  $('#btn-resume-all').addEventListener('click', () => call('queue:resumeAll'));
  $('#btn-clear').addEventListener('click', () => {
    confirmDlg({
      title: 'Temizle',
      message: 'Tamamlanan ve iptal edilen indirmeler listeden kaldırılacak (dosyalar silinmez). Devam edilsin mi?',
      yesLabel: 'Temizle',
    }).then((ok) => ok && call('queue:clearCompleted'));
  });

  $('#empty-add').addEventListener('click', () => openAddDialog());
  const openBrowsers = async () => {
    await fillBrowsers();
    $('#dlg-browsers').showModal();
  };
  $('#empty-browsers').addEventListener('click', openBrowsers);
  $('#ext-chip').addEventListener('click', openBrowsers);
  $('#browser-register-all').addEventListener('click', async (e) => {
    const btn = e.currentTarget;
    btn.disabled = true;
    try {
      const res = await call('browser:register', { browser: 'all' });
      const failed = res.results.filter((r) => r.ok === false);
      showToast({
        msg: failed.length ? `Bazı kayıtlar başarısız: ${failed.map((f) => f.browser).join(', ')}` : 'Tüm tarayıcılar kaydedildi',
        kind: failed.length ? 'error' : 'success',
      });
      await fillBrowsers();
    } finally { btn.disabled = false; }
  });

  $('#search').addEventListener('input', (e) => {
    searchQuery = e.target.value.trim().toLocaleLowerCase('tr-TR');
    applyFilter();
    updateEmpty();
  });

  document.addEventListener('keydown', (e) => {
    if (document.querySelector('dialog[open]')) return;
    const mod = e.ctrlKey || e.metaKey;
    if (mod && e.key.toLowerCase() === 'n') { e.preventDefault(); openAddDialog(); }
    else if (mod && e.key.toLowerCase() === 'f') { e.preventDefault(); $('#search').focus(); $('#search').select(); }
    else if (mod && e.key.toLowerCase() === 'a' && document.activeElement !== $('#search')) {
      e.preventDefault();
      visibleDownloads().forEach((d) => selected.add(d.id));
      rows.forEach((r, id) => r.el.classList.toggle('selected', selected.has(id)));
    } else if (e.key === 'Delete' && selected.size && document.activeElement !== $('#search')) {
      removeSelected([...selected][0]);
    } else if (e.key === 'Escape' && document.activeElement === $('#search')) {
      $('#search').value = '';
      searchQuery = '';
      applyFilter();
      updateEmpty();
      $('#search').blur();
    }
  });
}

function bindSidebar() {
  $$('.filter[data-filter]').forEach((btn) => {
    btn.addEventListener('click', () => {
      currentFilter = btn.dataset.filter;
      $$('.filter[data-filter]').forEach((b) => b.classList.toggle('active', b === btn));
      $('#view-title').textContent = FILTER_TITLES[currentFilter] || '';
      applyFilter();
      updateEmpty();
    });
  });
}

function bindDialogs() {
  // kapat butonları
  $$('[data-close]').forEach((b) => {
    b.addEventListener('click', () => {
      const dlg = document.getElementById(b.dataset.close);
      if (dlg.open) dlg.close();
    });
  });

  // yeni indirme
  $('#add-schedule').addEventListener('change', () => {
    $('#add-when-wrap').classList.toggle('hidden', !$('#add-schedule').checked);
    if ($('#add-schedule').checked) {
      $('#add-when').value = fmtDateTimeLocal(new Date(Date.now() + 3600e3).toISOString());
    }
  });
  $('#add-browse').addEventListener('click', async () => {
    const dir = await call('dialog:chooseDir', $('#add-dir').value || settings.downloadDir);
    if (dir) $('#add-dir').value = dir;
  });
  $('#form-add').addEventListener('submit', async (e) => {
    e.preventDefault();
    const url = $('#add-url').value.trim();
    if (!/^https?:\/\/\S+$/i.test(url)) {
      showToast({ msg: 'Geçerli bir http(s) adresi girin', kind: 'error' });
      return;
    }
    const scheduledAt = $('#add-schedule').checked ? localToIso($('#add-when').value) : null;
    await call('download:add', {
      url,
      filename: $('#add-name').value.trim() || undefined,
      dir: $('#add-dir').value.trim() || undefined,
      scheduledAt,
    });
    $('#dlg-add').close();
  });

  // zamanlama
  $('#form-schedule').addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!scheduleTargetId) return;
    const iso = localToIso($('#schedule-when').value);
    if (!iso) {
      showToast({ msg: 'Geçerli bir tarih-saat seçin', kind: 'error' });
      return;
    }
    await call('download:schedule', { id: scheduleTargetId, at: iso });
    $('#dlg-schedule').close();
  });
  $('#schedule-clear').addEventListener('click', async () => {
    if (!scheduleTargetId) return;
    await call('download:schedule', { id: scheduleTargetId, at: null });
    $('#dlg-schedule').close();
  });

  // ayarlar
  $('#set-dir-browse').addEventListener('click', async () => {
    const dir = await call('dialog:chooseDir', $('#set-dir').value);
    if (dir) $('#set-dir').value = dir;
  });
  $('#form-settings').addEventListener('submit', async (e) => {
    e.preventDefault();
    settings = await call('settings:set', {
      downloadDir: $('#set-dir').value.trim(),
      maxSegments: Math.max(1, Math.min(32, Number($('#set-segments').value) || 8)),
      parallelDownloads: Math.max(1, Math.min(10, Number($('#set-parallel').value) || 3)),
      speedLimitKBps: Math.max(0, Number($('#set-speed').value) || 0),
      proxy: $('#set-proxy').value.trim(),
      clipboardMode: $('#set-clipboard').value,
      autoResumeOnStart: $('#set-autoresume').checked,
      launchOnStartup: $('#set-startup').checked,
      window: {
        enabled: $('#set-window-on').checked,
        start: $('#set-window-start').value || '02:00',
        end: $('#set-window-end').value || '08:00',
        pauseAtEnd: $('#set-window-pause').checked,
      },
    });
    showToast({ msg: 'Ayarlar kaydedildi', kind: 'success' });
    $('#dlg-settings').close();
  });

  // onay
  $('#confirm-yes').addEventListener('click', () => {
    $('#dlg-confirm').close();
    confirmResolve && confirmResolve(true);
  });
  $('#confirm-no').addEventListener('click', () => {
    $('#dlg-confirm').close();
    confirmResolve && confirmResolve(false);
  });
}

/* ---------------- başlat ---------------- */

const speedHistory = new Array(60).fill(0);
let lastSpeed = 0;

function drawSpark() {
  const cv = $('#speed-spark');
  const dpr = window.devicePixelRatio || 1;
  const w = cv.clientWidth;
  const h = cv.clientHeight;
  if (!w || !h) return;
  if (cv.width !== Math.round(w * dpr)) { cv.width = Math.round(w * dpr); cv.height = Math.round(h * dpr); }
  const ctx = cv.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const max = Math.max(...speedHistory, 1);
  const step = w / (speedHistory.length - 1);
  const y = (v) => h - 2 - (v / max) * (h - 6);
  ctx.beginPath();
  speedHistory.forEach((v, i) => (i ? ctx.lineTo(i * step, y(v)) : ctx.moveTo(0, y(v))));
  const accent = getComputedStyle(document.documentElement).getPropertyValue('--accent').trim() || '#5b8def';
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.5;
  ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  const g = ctx.createLinearGradient(0, 0, 0, h);
  g.addColorStop(0, 'rgba(91, 141, 239, .28)');
  g.addColorStop(1, 'rgba(91, 141, 239, 0)');
  ctx.fillStyle = g;
  ctx.fill();
}

function initToolbarSpeed() {
  const el = $('#global-speed-text');
  window.__setGlobalSpeed = (v) => {
    lastSpeed = v || 0;
    el.textContent = fmtSpeed(lastSpeed);
  };
  // saniyede bir örnek al — sync aralıklarından bağımsız düzgün grafik
  setInterval(() => {
    speedHistory.push(lastSpeed);
    speedHistory.shift();
    drawSpark();
  }, 1000);
  window.addEventListener('resize', drawSpark);
}

async function refreshExtChip() {
  try {
    updateExtChip(await api.invoke('bridge:status'));
  } catch { /* yoksay */ }
}

function main() {
  hydrateIcons();
  initToolbarSpeed();
  bindToolbar();
  bindSidebar();
  bindDialogs();

  api.on('sync', ({ downloads, globalSpeed }) => {
    onSync({ downloads });
    window.__setGlobalSpeed(globalSpeed);
  });

  api.on('clipboard-detect', ({ url }) => {
    showToast({
      msg: 'Panoda indirme bağlantısı algılandı',
      actionLabel: 'Ekle',
      onAction: () => {
        call('clipboard:markSeen', { url });
        openAddDialog(url);
      },
    });
  });

  api.on('toast', ({ message, kind }) => showToast({ msg: message, kind: kind === 'error' ? 'error' : 'info' }));

  call('state:get').then((state) => {
    settings = state.settings;
    browserInfo = state.browser;
    onSync({ downloads: state.downloads });
    window.__setGlobalSpeed(state.globalSpeed);
    updateExtChip(state.browser && state.browser.bridge);
  });
  setInterval(refreshExtChip, 15000);
}

main();
