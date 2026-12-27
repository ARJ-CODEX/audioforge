'use strict';
/* AudioForge main process — A.R.J. Least-privilege IPC, no shell,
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
const ARJ_LINKS = ['https://github.com/ARJ-CODEX',
  'https://arj-apps.pages.dev', 'https://arj-donate.pages.dev'];
let settings = core.validateSettings(null);

function settingsPath() { return path.join(app.getPath('userData'), 'settings.json'); }
async function loadSettings() {
  try {
    // Cap the read: a corrupt or hostile oversized settings file must
    // not be loaded whole into memory.
    const st = await fsp.stat(settingsPath());
    if (!st.isFile() || st.size > 65536) throw new Error('settings file too large');
    settings = core.validateSettings(JSON.parse(await fsp.readFile(settingsPath(), 'utf8')));
  } catch { settings = core.validateSettings(null); }
  return settings;
}
/* Saves are serialized and the in-memory settings only change after the
   rename succeeds: a failed write (storage full, permissions) must roll
   back instead of leaving memory claiming values that were never saved,
   and two overlapping saves must not rename out of order. */
let settingsSaveQueue = Promise.resolve();
function saveSettings(next) {
  const run = settingsSaveQueue.then(() => saveSettingsNow(next));
  settingsSaveQueue = run.catch(() => {});
  return run;
}
async function saveSettingsNow(next) {
  const validated = core.validateSettings(next);
  await fsp.mkdir(path.dirname(settingsPath()), { recursive: true });
  // Unique tmp name opened with 'wx': a pre-planted symlink at a fixed
  // .tmp path must never redirect this write outside the settings file.
  const tmp = settingsPath() + '.tmp-' + process.pid + '-' +
    Math.random().toString(36).slice(2);
  try {
    await fsp.writeFile(tmp, JSON.stringify(validated, null, 2),
      { mode: 0o600, flag: 'wx' });
    await fsp.rename(tmp, settingsPath());
  } catch (e) {
    try { await fsp.unlink(tmp); } catch { /* never created */ }
    throw e;
  }
  settings = validated;
  return settings;
}
/* Atomic export write: unique 'wx' tmp file in the target directory,
   then rename. A failed or interrupted write never truncates the file
   the user already had, and a planted symlink at the target is replaced
   rather than followed. */
async function writeFileAtomic(filePath, body) {
  const tmp = path.join(path.dirname(filePath),
    '.audioforge-export-' + process.pid + '-' + Math.random().toString(36).slice(2) + '.tmp');
  try {
    const handle = await fsp.open(tmp, 'wx', 0o600);
    try { await handle.writeFile(body, 'utf8'); await handle.sync(); }
    finally { await handle.close(); }
    await fsp.rename(tmp, filePath);
  } catch (e) {
    try { await fsp.unlink(tmp); } catch { /* never created */ }
    throw e;
  }
}


/* ---------- Presets (scenes), stored locally ----------
   Same discipline as settings: capped load, validated shape, serialized
   atomic saves, in-memory state changes only after the rename succeeds
   (storage-full rolls back instead of claiming a save). */
let presets = [];
function presetsPath() { return path.join(app.getPath('userData'), 'presets.json'); }
async function loadPresets() {
  try {
    const st = await fsp.stat(presetsPath());
    if (!st.isFile() || st.size > 262144) throw new Error('presets file too large');
    const parsed = core.validatePresetList(JSON.parse(await fsp.readFile(presetsPath(), 'utf8')));
    presets = parsed || [];
  } catch { presets = []; }
  return presets;
}
let presetsSaveQueue = Promise.resolve();
function savePresets(next) {
  const run = presetsSaveQueue.then(() => savePresetsNow(next));
  presetsSaveQueue = run.catch(() => {});
  return run;
}
async function savePresetsNow(next) {
  const validated = core.validatePresetList(next);
  if (!validated) throw new Error('Invalid preset list.');
  await fsp.mkdir(path.dirname(presetsPath()), { recursive: true });
  await writeFileAtomic(presetsPath(), JSON.stringify(validated, null, 2) + '\n');
  presets = validated;
  return presets;
}

/* ---------- Back/close law (2026-12-17) ----------
   Closing the window from the root screen always asks Stay/Exit first
   (Stay is the default). Unsaved data or a running operation gets
   stronger wording naming exactly what would be lost or stopped.
   Cleanup (child processes, timers, auto-revert/restore) runs only
   after Exit is confirmed, so a confirmed exit leaves no zombie or
   orphaned processes behind. Internal navigation stays immediate
   unless unsaved data or a running operation is involved. */
let arjAllowClose = false;
let arjClosePromptOpen = false;
const arjMainCloseState = () => engine.activeChildCount() > 0
    ? { running: true, detail: 'An audio command is still running and will be stopped.' } : null;
const arjCleanupBeforeExit = () => { engine.killAllChildren(); };
async function arjRendererCloseState(target) {
  try {
    if (!target || target.isDestroyed() || target.webContents.isDestroyed()) return null;
    return await Promise.race([
      target.webContents.executeJavaScript(
        'window.__arjCloseState ? window.__arjCloseState() : null'),
      new Promise(resolve => setTimeout(() => resolve(null), 1500)),
    ]);
  } catch { return null; }
}
function installCloseGuard(target) {
  target.on('close', event => {
    if (arjAllowClose) return;
    event.preventDefault();
    if (arjClosePromptOpen) return;
    arjClosePromptOpen = true;
    void (async () => {
      try {
        const states = [await arjRendererCloseState(target)];
        try { states.push(arjMainCloseState ? arjMainCloseState() : null); } catch {}
        const details = [];
        let dirty = false;
        let running = false;
        for (const state of states) {
          if (!state || typeof state !== 'object') continue;
          if (state.dirty) dirty = true;
          if (state.running) running = true;
          if (typeof state.detail === 'string' && state.detail.trim() &&
              !details.includes(state.detail.trim())) details.push(state.detail.trim());
        }
        const atRisk = dirty || running || details.length > 0;
        const { response } = await dialog.showMessageBox(target, {
          type: atRisk ? 'warning' : 'question',
          title: 'Exit AudioForge?',
          message: atRisk
            ? 'Exit AudioForge and discard or stop what is in progress?'
            : 'Exit AudioForge?',
          detail: details.length ? details.join('\n\n')
            : 'Choose Stay to keep using AudioForge, or Exit to close it.',
          buttons: ['Stay', 'Exit'],
          defaultId: 0,
          cancelId: 0,
          noLink: true,
        });
        if (response !== 1) return;
        try { await arjCleanupBeforeExit(); } catch {}
        arjAllowClose = true;
        if (!target.isDestroyed()) target.close();
      } finally {
        arjClosePromptOpen = false;
      }
    })();
  });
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
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Only the three A.R.J links may leave the app, in the system browser.
    if (ARJ_LINKS.includes(url)) shell.openExternal(url).catch(() => {});
    return { action: 'deny' };
  });
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('will-attach-webview', e => e.preventDefault());
  win.on('closed', () => { win = null; });
  installCloseGuard(win);
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) app.quit();
else {
  app.on('second-instance', () => {
    if (win) { if (win.isMinimized()) win.restore(); win.focus(); }
  });
  app.whenReady().then(async () => {
    await loadSettings();
    await loadPresets();
    // Deny every permission except audio-only microphone capture, which
    // the renderer requests only after the user clicks the mic-test button.
    /* IPC sender guard: only this app's own index.html main frame may
       invoke handlers or receive the microphone permission. Any other
       frame, window, or URL is refused. */
    const indexUrl = require('url').pathToFileURL(path.join(__dirname, 'index.html')).href;
    const isOwnFrame = (wc, frame) => !!wc && win && wc === win.webContents &&
      wc.getURL() === indexUrl && (!frame || frame === wc.mainFrame);
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback, details) => {
      const audioOnly = permission === 'media' && details &&
        Array.isArray(details.mediaTypes) && details.mediaTypes.length > 0 &&
        details.mediaTypes.every(t => t === 'audio');
      callback(!!audioOnly && isOwnFrame(wc, null));
    });
    session.defaultSession.setPermissionCheckHandler((wc, permission, _origin, details) => {
      return permission === 'media' && details && details.mediaType === 'audio' &&
        isOwnFrame(wc, null);
    });
    const guard = fn => (event, input) => {
      if (!isOwnFrame(event.sender, event.senderFrame)) {
        throw new Error('Refused: IPC from an untrusted frame.');
      }
      return fn(input);
    };
    ipcMain.handle('af:snapshot', guard(() => engine.snapshot()));
    ipcMain.handle('af:settings-get', guard(() => settings));
    ipcMain.handle('af:settings-set', guard(input => saveSettings(input)));
    ipcMain.handle('af:plan', guard(input => engine.createPlan(input)));
    ipcMain.handle('af:plan-confirm', guard(input => engine.confirmPlan(input && input.token)));
    ipcMain.handle('af:plan-cancel', guard(input => engine.cancelPlan(input && input.token)));
    let exporting = false;
    ipcMain.handle('af:export', guard(async input => {
      if (exporting) return { ok: false, error: 'An export is already in progress.' };
      exporting = true;
      try { return await exportReport(input); }
      finally { exporting = false; }
    }));
    async function exportReport(input) {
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
      await writeFileAtomic(filePath, body);
      return { ok: true, filePath };
    }
    ipcMain.handle('af:open-link', guard(input => {
      const url = input && input.url;
      if (!ARJ_LINKS.includes(url)) return { ok: false, error: 'That link is not allowed.' };
      return shell.openExternal(url).then(() => ({ ok: true }),
        e => ({ ok: false, error: String(e && e.message || e) }));
    }));
    ipcMain.handle('af:presets-get', guard(() => presets));
    ipcMain.handle('af:preset-save', guard(async input => {
      const name = core.cleanText(input && input.name, 60);
      if (!name) return { ok: false, error: 'Give the preset a name first.' };
      const snap = await engine.snapshot();
      if (!snap.available) return { ok: false, error: snap.error };
      const preset = core.presetFromSnapshot(name, snap);
      if (!preset) return { ok: false, error: 'Could not build a preset from the current state (more than 64 controllable devices, or an invalid name). Nothing was saved.' };
      const merged = core.mergePresets(presets, [preset]);
      if (!merged || (merged.added === 0 && merged.replaced === 0)) {
        return { ok: false, error: `Preset limit reached (${core.MAX_PRESETS}). Delete one first.` };
      }
      try { await savePresets(merged.presets); }
      catch (e) { return { ok: false, error: `Could not save the preset: ${e.message || e}` }; }
      return { ok: true, presets, replaced: merged.replaced > 0 };
    }));
    ipcMain.handle('af:preset-delete', guard(async input => {
      const name = core.cleanText(input && input.name, 60).toLowerCase();
      const next = presets.filter(pr => pr.name.toLowerCase() !== name);
      if (next.length === presets.length) return { ok: false, error: 'That preset no longer exists.' };
      try { await savePresets(next); }
      catch (e) { return { ok: false, error: `Could not delete the preset: ${e.message || e}` }; }
      return { ok: true, presets };
    }));
    ipcMain.handle('af:preset-plan', guard(input => {
      const name = core.cleanText(input && input.name, 60).toLowerCase();
      const preset = presets.find(pr => pr.name.toLowerCase() === name);
      if (!preset) return { ok: false, error: 'That preset no longer exists. Refresh and try again.' };
      return engine.createPresetPlan(preset);
    }));
    let presetFileBusy = false;
    ipcMain.handle('af:presets-export', guard(async () => {
      if (presetFileBusy) return { ok: false, error: 'A preset file operation is already in progress.' };
      presetFileBusy = true;
      try {
        const { canceled, filePath } = await dialog.showSaveDialog(win, {
          title: 'Export AudioForge presets',
          defaultPath: 'audioforge-presets.json',
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (canceled || !filePath) return { ok: false, canceled: true };
        await writeFileAtomic(filePath, JSON.stringify(presets, null, 2) + '\n');
        return { ok: true, filePath, count: presets.length };
      } finally { presetFileBusy = false; }
    }));
    ipcMain.handle('af:presets-import', guard(async () => {
      if (presetFileBusy) return { ok: false, error: 'A preset file operation is already in progress.' };
      presetFileBusy = true;
      try {
        const { canceled, filePaths } = await dialog.showOpenDialog(win, {
          title: 'Import AudioForge presets',
          properties: ['openFile'],
          filters: [{ name: 'JSON', extensions: ['json'] }],
        });
        if (canceled || !filePaths || !filePaths.length) return { ok: false, canceled: true };
        const st = await fsp.stat(filePaths[0]);
        if (!st.isFile() || st.size > 262144) {
          return { ok: false, error: 'That preset file is not a regular file or is too large to import.' };
        }
        let parsed;
        try { parsed = JSON.parse(await fsp.readFile(filePaths[0], 'utf8')); }
        catch { return { ok: false, error: 'That file is not valid JSON. Nothing was imported.' }; }
        const merged = core.mergePresets(presets, parsed);
        if (!merged) return { ok: false, error: 'That file does not contain valid AudioForge presets. Nothing was imported.' };
        await savePresets(merged.presets);
        return { ok: true, presets, added: merged.added,
          replaced: merged.replaced, skippedCap: merged.skippedCap };
      } catch (e) {
        return { ok: false, error: `Import failed: ${e.message || e}. Nothing was changed.` };
      } finally { presetFileBusy = false; }
    }));
    createWindow();
    app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
  });
}
app.on('before-quit', () => engine.killAllChildren());
app.on('window-all-closed', () => {
  engine.killAllChildren();
  if (process.platform !== 'darwin') app.quit();
});
