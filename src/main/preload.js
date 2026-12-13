// Preload — güvenli köprü: contextIsolation açık, kanal beyaz listesi var.
'use strict';

const { contextBridge, ipcRenderer } = require('electron');

const INVOKE_CHANNELS = new Set([
  'state:get',
  'download:add', 'download:pause', 'download:resume', 'download:cancel',
  'download:retry', 'download:remove', 'download:schedule',
  'queue:pauseAll', 'queue:resumeAll', 'queue:clearCompleted', 'queue:reorder',
  'settings:set', 'dialog:chooseDir',
  'file:showInFolder', 'file:open',
  'browser:register', 'browser:openExtensionFolder',
  'clipboard:markSeen', 'scheduler:status', 'bridge:status',
]);

const EVENT_CHANNELS = new Set(['sync', 'clipboard-detect', 'toast']);

contextBridge.exposeInMainWorld('taxdown', {
  invoke: (channel, payload) => {
    if (!INVOKE_CHANNELS.has(channel)) {
      return Promise.reject(new Error(`yasak kanal: ${channel}`));
    }
    return ipcRenderer.invoke(channel, payload);
  },
  on: (channel, callback) => {
    if (!EVENT_CHANNELS.has(channel)) throw new Error(`yasak kanal: ${channel}`);
    const listener = (_event, data) => callback(data);
    ipcRenderer.on(channel, listener);
    return () => ipcRenderer.removeListener(channel, listener);
  },
});
