// Panoya izci worker'ı — renderer sürecinde çalışır (nodeIntegration açık).
'use strict';
const { clipboard, ipcRenderer } = require('electron');

const POLL_MS = 1200;
let lastText = clipboard.readText() || '';

// main'den tek seferlik okuma talebi (kullanıcı eylemi anında)
ipcRenderer.on('read-request', () => {
  const text = (clipboard.readText() || '').trim();
  lastText = text;
  ipcRenderer.send('read-result', text);
});

setInterval(() => {
  const text = (clipboard.readText() || '').trim();
  if (!text || text === lastText) return;
  lastText = text;
  ipcRenderer.send('clipboard-text', text);
}, POLL_MS);
