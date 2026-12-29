// Where a clicked link goes in the desktop app (owner 2026-12-03: every http(s) link opens in the system browser,
// as a new page; the app never opens a second window of its own for a link).
// Runs desktop/main.cjs itself against a stand-in `electron`, so it checks the handlers the app really installs.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Module, { createRequire } from 'node:module';
import { registerUrlLinks } from '../public/term-links.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const SERVER = 'https://box.example:7443/';
const dir = makeTmp('desktop-links-');
fs.writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ serverUrl: SERVER }));
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const opened = [];
const scripts = [];
const handlers = {};
let reloads = 0;
const wc = { on(ev, fn) { this[ev] = fn; }, setWindowOpenHandler(fn) { this.openHandler = fn; },
  executeJavaScript(js) { scripts.push(js); return Promise.resolve(); },
  reloadIgnoringCache() { reloads++; } };
const winEvents = {};
let loads = 0;
const noop = () => {};
const windows = [];
let made = 0;
let winOpts;
class BrowserWindow {
  constructor(opts) { winOpts = opts; this.webContents = wc; this.n = made++; }
  on(ev, fn) { if (this.n === 0) winEvents[ev] = fn; } maximize() {} loadFile() {} isDestroyed() { return false; }
  loadURL(url) { if (this.n > 0) windows.push(url); else loads++; }   // window 0 is the dashboard itself
  static getAllWindows() { return []; }
}
const electron = {
  app: { name: 'mycodebox', getPath: () => dir, whenReady: () => Promise.resolve(), on: noop, quit: noop, exit: noop,
    requestSingleInstanceLock: () => true },
  crashReporter: { start: noop },
  BrowserWindow,
  Menu: { buildFromTemplate: (t) => t, setApplicationMenu: noop },
  shell: { openExternal: (url) => { opened.push(url); } },
  ipcMain: { handle: (ch, fn) => { handlers[ch] = fn; } },
  session: { defaultSession: { setPermissionRequestHandler: noop, setPermissionCheckHandler: noop } },
  dialog: {},
  nativeTheme: { themeSource: 'system' },
};
const load = Module._load;
Module._load = function (request, ...rest) { return request === 'electron' ? electron : load.call(this, request, ...rest); };
createRequire(import.meta.url)('../desktop/main.cjs');
Module._load = load;
await new Promise((r) => setImmediate(r));   // app.whenReady() -> createWindow()

// window.open, target=_blank, cmd / shift / middle click
function newWindow(url) {
  opened.length = 0; windows.length = 0;
  const { action } = wc.openHandler({ url });
  return { action, opened: [...opened], windows: [...windows] };
}
// a navigation of the app's own window
function navigate(url) {
  opened.length = 0; windows.length = 0;
  let stayed = true;
  wc['will-navigate']({ preventDefault: () => { stayed = false; } }, url);
  return { stayed, opened: [...opened], windows: [...windows] };
}
const toBrowser = (url) => ({ action: 'deny', opened: [url], windows: [] });

test('every clicked http(s) link opens in the system browser', () => {
  for (const url of [
    `${SERVER}p/harness-explained/`, `${SERVER}p/`, `${SERVER}files/home/u/shot.png`, `${SERVER}view.html?s=a&p=docs%2FX.md`,
    `${SERVER}page-preview.html#manager`, `${SERVER}?s=other`,
    'https://other.example/x?y=1#z', 'http://192.0.2.1/a', 'http://box.example:7443/',
  ]) assert.deepEqual(newWindow(url), toBrowser(url), url);
});

test('a link printed in a terminal card opens in the system browser', () => {
  const url = `${SERVER}p/harness-explained/`;
  let provider;
  const line = `see ${url} now`;
  const term = { cols: 120, buffer: { active: { length: 1, getLine: () => ({ translateToString: () => line }) } }, registerLinkProvider: (p) => { provider = p; } };
  let result;
  registerUrlLinks(term, (u) => { result = newWindow(u); });   // app.js opens it with window.open
  provider.provideLinks(1, (links) => links[0].activate({}, links[0].text));
  assert.deepEqual(result, toBrowser(url));
  assert.match(fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), /registerUrlLinks\(term, \(url\) => \{ window\.open\(url, '_blank'/);
});

test('a same-window link opens in the system browser, a page or file of the server too', () => {
  for (const url of [
    `${SERVER}p/harness-explained/`, `${SERVER}p`, `${SERVER}files/home/u/report.html`, `${SERVER}files-in/s/out/a.mp4`,
    `${SERVER}view.html?s=a&p=x.md`, `${SERVER}page-preview.html`,
    'https://other.example/', 'http://box.example:7443/',
  ]) assert.deepEqual(navigate(url), { stayed: false, opened: [url], windows: [] }, url);
});

test('no link opens a second window of the app', () => {
  for (const url of [`${SERVER}p/x/`, `${SERVER}files/home/u/a.png`, `${SERVER}view.html?s=a&p=x.md`, 'https://other.example/']) {
    assert.deepEqual(newWindow(url).windows, [], url);
    assert.deepEqual(navigate(url).windows, [], url);
  }
});

test('the dashboard, a sign-in page of the server and the setup page stay in the app', () => {
  for (const url of [SERVER, `${SERVER}?s=a`, `${SERVER}?deploys=1`, `${SERVER}login?next=%2F`, `${SERVER}parked`, 'file:///Applications/mycodebox.app/pages/setup.html']) {
    assert.deepEqual(navigate(url), { stayed: true, opened: [], windows: [] }, url);
  }
});

test('other schemes are never handed to the system', () => {
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'about:blank', 'blob:https://box.example:7443/1', 'mailto:a@b.example', 'ssh://host', 'smb://host/share', 'vscode://x', '', 'garbage']) {
    assert.deepEqual(newWindow(url), { action: 'deny', opened: [], windows: [] }, url);
    if (!url.startsWith('file:')) assert.deepEqual(navigate(url), { stayed: false, opened: [], windows: [] }, url);
  }
});

test('the window hides the menu bar and uses the dark native theme', () => {
  assert.equal(winOpts.autoHideMenuBar, true);
  assert.equal(electron.nativeTheme.themeSource, 'dark');
});

test('Windows and Linux draw the window controls over the page top bar; Force reload is in the More menu below close', () => {
  if (process.platform === 'darwin') { assert.equal(winOpts.titleBarStyle, undefined); return; }
  assert.equal(winOpts.titleBarStyle, 'hidden');
  assert.deepEqual(winOpts.titleBarOverlay, { color: '#191919', symbolColor: '#aeaca3', height: 44 });
  for (const f of ['../public/index.html', '../public/app.js', '../public/style.css']) {
    assert.match(fs.readFileSync(new URL(f, import.meta.url), 'utf8'), /reloadBtn/, f);
  }
  const html = fs.readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
  const more = html.slice(html.indexOf('id="morePop"'), html.indexOf('id="mgrBtn"'));
  assert.match(more, /id="moreClose"[\s\S]*id="reloadBtn"[\s\S]*Force reload/, 'reload row right below close');
});

test('the Force reload menu entry forces a reload of the app window only', () => {
  assert.equal(handlers['app:reload']({ sender: wc }), true);
  assert.equal(reloads, 1);
  assert.equal(handlers['app:reload']({ sender: {} }), false);
  assert.equal(reloads, 1);
  assert.match(fs.readFileSync(new URL('../desktop/preload.cjs', import.meta.url), 'utf8'), /reload: \(\) => ipcRenderer\.invoke\('app:reload'\)/);
});

test('leaving window fullscreen ends page fullscreen; a page that went away is reloaded and logged', async () => {
  winEvents['leave-full-screen']();
  assert.match(scripts.at(-1), /document\.exitFullscreen\(\)/);
  const before = loads;
  wc['render-process-gone']({}, { reason: 'crashed', exitCode: 1 });
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(loads, before + 1);
  wc['render-process-gone']({}, { reason: 'clean-exit', exitCode: 0 });
  await new Promise((r) => setTimeout(r, 1100));
  assert.equal(loads, before + 1);
  assert.match(fs.readFileSync(path.join(dir, 'desktop.log'), 'utf8'), /leave fullscreen\n.*page gone: crashed exit=1\n/);
});
