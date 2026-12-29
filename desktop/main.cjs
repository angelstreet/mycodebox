'use strict';
// Electron wrapper for the mycodebox dashboard. The server address is never in the repo: it is asked for on first run.
const { app, BrowserWindow, Menu, shell, ipcMain, session, dialog, crashReporter, nativeTheme } = require('electron');
const path = require('node:path');
const { parseServerUrl, sameOrigin, loadConfig, saveConfig, sanitizeBounds } = require('./lib/config.cjs');
const { newWindowRoute, navigationRoute } = require('./lib/links.cjs');
const { appendLog } = require('./lib/log.cjs');

// A crash leaves a minidump in <userData>/Crashpad and a line in <userData>/desktop.log (nothing is uploaded).
crashReporter.start({ uploadToServer: false });
const log = (line) => appendLog(path.join(app.getPath('userData'), 'desktop.log'), line);
process.on('uncaughtExceptionMonitor', (err) => log(`main error: ${err?.stack || err}`));   // logs only: behaviour unchanged
app.on('child-process-gone', (_e, d) => log(`child process gone: ${d.type} ${d.reason} exit=${d.exitCode}`));

// One app at a time: a second launch (the Start menu shortcut while the window is open) brings that window back
// instead of starting a second app on the same profile.
if (!app.requestSingleInstanceLock()) app.exit(0);
app.on('second-instance', () => {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
});

let win = null;
let cfgFile;
let cfg = {};
// A failed write (Windows can refuse the rename while another program holds the file) must not take the app down.
const save = () => { try { saveConfig(cfgFile, cfg); } catch (err) { log(`config not saved: ${err.message}`); } };

function showSetup() { win?.loadFile(path.join(__dirname, 'pages', 'setup.html')); }
function loadDashboard() { return cfg.serverUrl ? win.loadURL(cfg.serverUrl) : showSetup(); }

// Every link goes to the computer's normal browser, as a new page (owner 2026-12-03): the app opens no second window
// of its own for a link, a page or file of the server included. The dashboard's own navigation stays in this window.
function openInBrowser(url) {
  try {
    const p = shell.openExternal(url);
    if (p && typeof p.catch === 'function') p.catch(() => {});   // no browser took it
  } catch { /* the system refused the URL */ }
}
function guardLinks(wc) {
  wc.setWindowOpenHandler(({ url }) => {
    if (newWindowRoute(url) === 'browser') openInBrowser(url);
    return { action: 'deny' };
  });
  wc.on('will-navigate', (e, url) => {
    const route = navigationRoute(url, cfg.serverUrl);
    if (route === 'app') return;
    e.preventDefault();
    if (route === 'browser') openInBrowser(url);
  });
}

// Windows/Linux: the window controls are drawn over the page's top bar (owner 2026-12-29), so the dashboard's
// top bar is the title bar and its reload button sits right next to the minimize button. The colour matches --bg.
const titleOverlay = process.platform === 'darwin' ? {}
  : { titleBarStyle: 'hidden', titleBarOverlay: { color: '#191919', symbolColor: '#aeaca3', height: 44 } };

function createWindow() {
  win = new BrowserWindow({
    ...sanitizeBounds(cfg.bounds),
    backgroundColor: '#0f1014',
    autoHideMenuBar: true,   // the Edit/View/Window bar stays hidden, Alt shows it
    ...titleOverlay,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });
  if (cfg.maximized) win.maximize();
  let t;
  const remember = () => {
    clearTimeout(t);
    t = setTimeout(() => {
      if (!win || win.isDestroyed()) return;
      cfg.maximized = win.isMaximized();
      if (!cfg.maximized && !win.isFullScreen()) cfg.bounds = win.getBounds();
      save();
    }, 400);
  };
  for (const ev of ['resize', 'move', 'maximize', 'unmaximize']) win.on(ev, remember);
  win.on('closed', () => { win = null; });
  win.on('enter-full-screen', () => log('enter fullscreen'));
  // F11 or View > Toggle Full Screen while a card is in page fullscreen left the page thinking it was still fullscreen:
  // the card stayed in reading mode. Leaving window fullscreen now ends page fullscreen too.
  win.on('leave-full-screen', () => {
    log('leave fullscreen');
    if (win && !win.isDestroyed()) {
      win.webContents.executeJavaScript('document.fullscreenElement && document.exitFullscreen().catch(() => {})', true).catch(() => {});
    }
  });
  // The page went away (crash, out of memory, killed): reload it rather than leave a blank window.
  win.webContents.on('render-process-gone', (_e, d) => {
    log(`page gone: ${d.reason} exit=${d.exitCode}`);
    if (d.reason !== 'clean-exit' && win && !win.isDestroyed()) setTimeout(() => { if (win && !win.isDestroyed()) loadDashboard(); }, 1000);
  });
  win.on('unresponsive', () => log('window unresponsive'));
  win.on('responsive', () => log('window responsive again'));

  guardLinks(win.webContents);
  win.webContents.on('did-fail-load', (_e, code, desc, url, isMain) => {
    if (!isMain || code === -3) return;
    const msg = `Could not load ${url}\n${desc}\n\nCheck that Tailscale is connected and the address is right.`;
    dialog.showMessageBox(win, { type: 'warning', message: 'Cannot reach the server', detail: msg, buttons: ['Retry', 'Change address…'] })
      .then((r) => (r.response === 0 ? loadDashboard() : showSetup()));
  });
  loadDashboard();
}

ipcMain.handle('server:get', (e) => (e.senderFrame.url.startsWith('file:') ? cfg.serverUrl || '' : ''));
ipcMain.handle('server:set', (e, address) => {
  if (!e.senderFrame.url.startsWith('file:')) return { error: 'not allowed' };
  const p = parseServerUrl(address);
  if (!p) return { error: 'Enter a valid address, for example https://host:7443' };
  cfg.serverUrl = p.url;
  save();
  loadDashboard();
  return { ok: true };
});

// The reload button in the page's top bar (Windows/Linux overlay): force reload, cache ignored, the window that asks only.
ipcMain.handle('app:reload', (e) => {
  if (!win || win.isDestroyed() || e.sender !== win.webContents) return false;
  win.webContents.reloadIgnoringCache();
  return true;
});

// Trust a self-signed / tailnet certificate for the stored server's origin only.
app.on('certificate-error', (e, _wc, url, _err, _cert, callback) => {
  if (cfg.serverUrl && sameOrigin(url, cfg.serverUrl)) { e.preventDefault(); callback(true); } else callback(false);
});

function wirePermissions() {
  const ok = new Set(['notifications', 'clipboard-sanitized-write', 'media', 'fullscreen']);
  const fromServer = (wc) => cfg.serverUrl && wc && sameOrigin(wc.getURL(), cfg.serverUrl);
  session.defaultSession.setPermissionRequestHandler((wc, perm, cb) => cb(ok.has(perm) && fromServer(wc)));
  session.defaultSession.setPermissionCheckHandler((wc, perm) => ok.has(perm) && !!fromServer(wc));
}

function buildMenu() {
  const t = [
    { label: app.name, submenu: [
      { role: 'about' }, { type: 'separator' },
      { label: 'Change server address…', accelerator: 'CmdOrCtrl+,', click: showSetup },
      // hide / hide others / show all are Mac-only roles (Windows and Linux builds, owner 2026-12-19)
      ...(process.platform === 'darwin' ? [{ type: 'separator' }, { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }] : []),
      { type: 'separator' }, { role: 'quit' } ] },
    { role: 'editMenu' },
    { label: 'View', submenu: [
      { label: 'Reload', accelerator: 'CmdOrCtrl+R', click: () => win?.webContents.reload() },
      { label: 'Force Reload', accelerator: 'CmdOrCtrl+Shift+R', click: () => win?.webContents.reloadIgnoringCache() },
      { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
      { type: 'separator' }, { role: 'togglefullscreen' }, { role: 'toggleDevTools' } ] },
    { role: 'windowMenu' },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(t));
}

app.whenReady().then(() => {
  cfgFile = path.join(app.getPath('userData'), 'config.json');
  cfg = loadConfig(cfgFile);
  nativeTheme.themeSource = 'dark';   // the dashboard is dark: menu bar, title bar and dialogs follow
  wirePermissions();
  buildMenu();
  createWindow();
  app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
});
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
