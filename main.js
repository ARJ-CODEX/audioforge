'use strict';
/* AudioForge main process by A.R.J. Least-privilege IPC, no shell,
   sandboxed renderer, tracked child processes killed on quit.
   Microphone access is granted only for audio-only media requests from
   this app's own window, and only the renderer asks after an explicit
   user click; no recording is ever saved. */
const { app, BrowserWindow, ipcMain, shell, dialog, session } = require('electron');
const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const core = require('./core');
const engine = require('./engine');

let win = null;
let settings = core.validateSettings(null);

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
async function loadSettings() {
  try { settings = core.validateSettings(JSON.parse(await fsp.readFile(settingsPath(), 'utf8'))); }
  catch { settings = core.validateSettings(null); }
  return settings;
}
async function saveSettings(next) {
  settings = core.validateSettings(next);
  await fsp.mkdir(path.dirname(settingsPath()), { recursive: true });
  const tmp = settingsPath() + '.tmp';
  await fsp.writeFile(tmp, JSON.stringify(settings, null, 2), { mode: 0o600 });
  await fsp.rename(tmp, settingsPath());
  return settings;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1220, height: 860, minWidth: 380, minHeight: 560,
    backgroundColor: '#0a0a0c', title: 'AudioForge',
    icon: path.join(__dirname, 'icon-512.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.on('closed', () => { win = null; });
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(async () => {
    await loadSettings();
    // Deny every permission except audio-only microphone capture, which
    // the renderer requests only after the user clicks the mic-test button.
    session.defaultSession.setPermissionRequestHandler((_wc, permission, callback, details) => {
      const audioOnly = permission === 'media' && details &&
        Array.isArray(details.mediaTypes) && details.mediaTypes.length > 0 &&
        details.mediaTypes.every(t => t === 'audio');
      callback(!!audioOnly);
    });
    session.defaultSession.setPermissionCheckHandler((_wc, permission, _origin, details) => {
      return permission === 'media' && details && details.mediaType === 'audio';
    });
    ipcMain.handle('af:snapshot', () => engine.snapshot());
    ipcMain.handle('af:settings-get', () => settings);
    ipcMain.handle('af:settings-set', (_e, input) => saveSettings(input));
    ipcMain.handle('af:plan', (_e, input) => engine.createPlan(input));
    ipcMain.handle('af:plan-confirm', (_e, input) => engine.confirmPlan(input && input.token));
    ipcMain.handle('af:plan-cancel', (_e, input) => engine.cancelPlan(input && input.token));
    ipcMain.handle('af:export', async (_e, input) => {
      const kind = input && input.kind;
      if (!['json', 'text'].includes(kind)) return { ok: false, error: 'Invalid export type.' };
      // The report is generated in the main process from fresh system data,
      // never from renderer-supplied content.
      const report = engine.buildReport(await engine.snapshot());
      const { canceled, filePath } = await dialog.showSaveDialog(win, {
        title: 'Export AudioForge report',
        defaultPath: kind === 'json' ? 'audioforge-report.json' : 'audioforge-report.txt',
        filters: [{ name: kind === 'json' ? 'JSON' : 'Text', extensions: [kind === 'json' ? 'json' : 'txt'] }],
      });
      if (canceled || !filePath) return { ok: false, canceled: true };
      const body = kind === 'json' ? JSON.stringify(report, null, 2) + '\n' : core.buildReportText(report);
      await fsp.writeFile(filePath, body, 'utf8');
      return { ok: true, filePath };
    });
    ipcMain.handle('af:open-github', () => shell.openExternal('https://github.com/ARJ-CODEX'));
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on('before-quit', () => engine.killAllChildren());
app.on('window-all-closed', () => {
  engine.killAllChildren();
  if (process.platform !== 'darwin') app.quit();
});
