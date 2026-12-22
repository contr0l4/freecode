'use strict';
const { app, BrowserWindow, Menu, shell, safeStorage } = require('electron');
const fs = require('fs');
const path = require('path');
const { createServer } = require('./server');

let win = null;
let server = null;

async function start() {
  // All data (conversations, settings) lives in the per-user app folder: ~/Library/Application Support/freecode/data
  const dataDir = path.join(app.getPath('userData'), 'data');
  const oldDir = path.join(app.getPath('appData'), 'FREE CODE', 'data'); // folder used by v0.1
  if (!fs.existsSync(dataDir) && fs.existsSync(oldDir)) { try { fs.cpSync(oldDir, dataDir, { recursive: true }); } catch (e) { console.error('migration failed', e); } }
  // API keys are encrypted with the macOS Keychain through Electron's safeStorage; if it is unavailable, keys cannot be saved.
  // On Linux without a keyring Electron falls back to "basic_text", which is not real protection: refuse to store keys then.
  const weak = process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text';
  const secretBox = safeStorage.isEncryptionAvailable() && !weak
    ? { encrypt: (t) => safeStorage.encryptString(t).toString('base64'), decrypt: (b) => safeStorage.decryptString(Buffer.from(b, 'base64')) }
    : null;
  server = createServer({ dataDir, secretBox });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const origin = `http://127.0.0.1:${server.address().port}`;

  win = new BrowserWindow({
    width: 1360, height: 860, minWidth: 720, minHeight: 520,
    backgroundColor: '#0a0a0a', show: false, autoHideMenuBar: true,
    title: 'freecode',
    titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'default',
    trafficLightPosition: { x: 14, y: 11 },
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  // The window may only show the local app; links to the web open in the default browser.
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith(origin)) { e.preventDefault(); if (/^https?:\/\//.test(url)) shell.openExternal(url); } });
  win.once('ready-to-show', () => win.show()); // no white flash while the page loads
  win.on('closed', () => { win = null; });
  await win.loadURL(origin);
}

process.on('unhandledRejection', (e) => console.error('unhandled rejection', e));

const lock = app.requestSingleInstanceLock();
if (!lock) app.quit();
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(process.platform === 'darwin' ? [{ role: 'appMenu' }] : []), { role: 'editMenu' },
      { label: 'View', submenu: [{ role: 'reload' }, { role: 'toggleDevTools' }, { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] },
      { label: 'Fenêtre', submenu: [
        { label: 'Fermer l\'onglet', accelerator: 'CommandOrControl+W', click: () => { if (win) win.webContents.executeJavaScript("window.dispatchEvent(new KeyboardEvent('keydown',{key:'w',metaKey:true,bubbles:true}))").catch(() => {}); } },
        { role: 'minimize' }, { role: 'zoom' },
      ] },
    ]));
    return start();
  }).catch((e) => { console.error(e); app.quit(); });
  app.on('window-all-closed', () => { app.quit(); });
  let quitting = false;
  app.on('before-quit', (e) => {
    if (!server) return;
    if (!quitting && server.shouldUnload()) { // preference: free the model's RAM before leaving
      e.preventDefault(); quitting = true; server.unloadModels().finally(() => app.quit());
    } else server.close();
  });
}
