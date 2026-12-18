import test from 'node:test';
import assert from 'node:assert/strict';
import { desktopVersion, newerThan, desktopBadgeHtml, webBadgeHtml, downloadMenuHtml } from '../public/desktop-version.js';

// Owner 2026-12-13: the desktop app shows its version bottom right, and an update link when a newer build exists.
const UA = (v) => `Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) mycodebox/${v} Chrome/130.0.6723.191 Electron/33.4.11 Safari/537.36`;
const CHROME = 'Mozilla/5.0 (Macintosh) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';

test('the desktop app version is read from its user agent; a browser has none', () => {
  assert.equal(desktopVersion(UA('0.1.2')), '0.1.2');
  assert.equal(desktopVersion(CHROME), null);
  assert.equal(desktopVersion('Mozilla/5.0 Chrome/130 Electron/33.0.0'), '');
});

test('versions compare number by number', () => {
  assert.equal(newerThan('0.1.3', '0.1.2'), true);
  assert.equal(newerThan('0.1.10', '0.1.9'), true);
  assert.equal(newerThan('0.1.3', '0.1.3'), false);
  assert.equal(newerThan('0.1.3', ''), true);
});

test('the corner label: plain version when current, an update link when a newer build can be downloaded', () => {
  const latest = { version: '0.1.3', download: '/downloads/mycodebox-desktop.dmg' };
  assert.equal(desktopBadgeHtml(CHROME, latest), '');
  assert.match(desktopBadgeHtml(UA('0.1.3'), latest), /class="dv-ver".*0\.1\.3</);
  const old = desktopBadgeHtml(UA('0.1.2'), latest);
  assert.match(old, /href="\/downloads\/mycodebox-desktop\.dmg" target="_blank"/);
  assert.match(old, /0\.1\.2 · update to 0\.1\.3/);
  assert.doesNotMatch(desktopBadgeHtml(UA('0.1.2'), { version: '0.1.3', download: null }), /href=/);   // no build to give
});

// Owner 2026-12-18: the web shows its version bottom right too, and the menu offers the apps to download.
test('the web corner shows the app version x.x.x, the commit in its tooltip', () => {
  const html = webBadgeHtml('0.1.0', '84025bb9abcdef');
  assert.match(html, />0\.1\.0</);
  assert.match(html, /title="[^"]*commit 84025bb"/);
  assert.equal(webBadgeHtml('', '84025bb9'), '');
});

test('the menu Download app row offers only the build for the user system', () => {
  const desk = { version: '0.1.3', download: '/downloads/mycodebox-desktop.dmg' };
  const WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
  const LINUX = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36';
  assert.match(downloadMenuHtml(CHROME, desk), /Download app.*href="\/downloads\/mycodebox-desktop\.dmg"[^>]*>Mac 0\.1\.3</);
  assert.equal(downloadMenuHtml(WIN, desk), '');     // no Windows build, and no Android link on a PC
  assert.equal(downloadMenuHtml(LINUX, desk), '');
  assert.equal(downloadMenuHtml(CHROME, { version: '0.1.3', download: null }), '');
  assert.doesNotMatch(downloadMenuHtml(CHROME, desk), /Android/);
});
