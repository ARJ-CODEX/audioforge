'use strict';
/* AudioForge preload by A.R.J. Narrow, explicit bridge only. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('audioForge', {
  snapshot: () => ipcRenderer.invoke('af:snapshot'),
  settingsGet: () => ipcRenderer.invoke('af:settings-get'),
  settingsSet: s => ipcRenderer.invoke('af:settings-set', s),
  plan: action => ipcRenderer.invoke('af:plan', action),
  planConfirm: token => ipcRenderer.invoke('af:plan-confirm', { token }),
  planCancel: token => ipcRenderer.invoke('af:plan-cancel', { token }),
  exportReport: kind => ipcRenderer.invoke('af:export', { kind }),
  openGithub: () => ipcRenderer.invoke('af:open-github'),
});
