// Where a clicked link goes in the desktop app (owner 2026-12-01: pages and files of the server open in a new app window, other sites in the normal browser).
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
const wc = { on(ev, fn) { this[ev] = fn; }, setWindowOpenHandler(fn) { this.openHandler = fn; } };
const noop = () => {};
const windows = [];
let made = 0;
class BrowserWindow {
  constructor() { this.webContents = wc; this.n = made++; }
  on() {} maximize() {} loadFile() {}
  loadURL(url) { if (this.n > 0) windows.push(url); }   // window 0 is the dashboard itself
  static getAllWindows() { return []; }
}
const electron = {
  app: { name: 'mycodebox', getPath: () => dir, whenReady: () => Promise.resolve(), on: noop, quit: noop },
  BrowserWindow,
  Menu: { buildFromTemplate: (t) => t, setApplicationMenu: noop },
  shell: { openExternal: (url) => { opened.push(url); } },
  ipcMain: { handle: noop },
  session: { defaultSession: { setPermissionRequestHandler: noop, setPermissionCheckHandler: noop } },
  dialog: {},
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
const toWindow = (url) => ({ action: 'deny', opened: [], windows: [url] });

test('a new-window link to the server opens a new app window, any other site the system browser', () => {
  for (const url of [
    `${SERVER}p/harness-explained/`, `${SERVER}p/`, `${SERVER}files/home/u/shot.png`, `${SERVER}view.html?s=a&p=docs%2FX.md`,
    `${SERVER}page-preview.html#manager`, `${SERVER}?s=other`,
  ]) assert.deepEqual(newWindow(url), toWindow(url), url);
  for (const url of ['https://other.example/x?y=1#z', 'http://192.0.2.1/a', 'http://box.example:7443/']) assert.deepEqual(newWindow(url), toBrowser(url), url);
});

test('a link printed in a terminal card opens a new app window', () => {
  const url = `${SERVER}p/harness-explained/`;
  let provider;
  const line = `see ${url} now`;
  const term = { cols: 120, buffer: { active: { length: 1, getLine: () => ({ translateToString: () => line }) } }, registerLinkProvider: (p) => { provider = p; } };
  let result;
  registerUrlLinks(term, (u) => { result = newWindow(u); });   // app.js opens it with window.open
  provider.provideLinks(1, (links) => links[0].activate({}, links[0].text));
  assert.deepEqual(result, toWindow(url));
  assert.match(fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8'), /registerUrlLinks\(term, \(url\) => \{ window\.open\(url, '_blank'/);
});

test('a same-window link to a page or file of the server opens a new app window, another site the system browser', () => {
  for (const url of [
    `${SERVER}p/harness-explained/`, `${SERVER}p`, `${SERVER}files/home/u/report.html`, `${SERVER}files-in/s/out/a.mp4`,
    `${SERVER}view.html?s=a&p=x.md`, `${SERVER}page-preview.html`,
  ]) assert.deepEqual(navigate(url), { stayed: false, opened: [], windows: [url] }, url);
  for (const url of ['https://other.example/', 'http://box.example:7443/']) assert.deepEqual(navigate(url), { stayed: false, opened: [url], windows: [] }, url);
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
