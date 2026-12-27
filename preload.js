'use strict';
/* AudioForge preload — A.R.J. Narrow, explicit bridge only. */
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('audioForge', {
  snapshot: () => ipcRenderer.invoke('af:snapshot'),
  settingsGet: () => ipcRenderer.invoke('af:settings-get'),
  settingsSet: s => ipcRenderer.invoke('af:settings-set', s),
  plan: action => ipcRenderer.invoke('af:plan', action),
  planConfirm: token => ipcRenderer.invoke('af:plan-confirm', { token }),
  planCancel: token => ipcRenderer.invoke('af:plan-cancel', { token }),
  exportReport: kind => ipcRenderer.invoke('af:export', { kind }),
  openLink: url => ipcRenderer.invoke('af:open-link', { url }),
  presetsGet: () => ipcRenderer.invoke('af:presets-get'),
  presetSave: name => ipcRenderer.invoke('af:preset-save', { name }),
  presetDelete: name => ipcRenderer.invoke('af:preset-delete', { name }),
  presetPlan: name => ipcRenderer.invoke('af:preset-plan', { name }),
  presetsExport: () => ipcRenderer.invoke('af:presets-export'),
  presetsImport: () => ipcRenderer.invoke('af:presets-import'),
});
