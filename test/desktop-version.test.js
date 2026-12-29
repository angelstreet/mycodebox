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

test('the menu Download app row lists every system in a fixed order; no build = greyed, no link', () => {
  const desk = { version: '0.1.3', download: '/downloads/mycodebox-desktop.dmg' };
  const apk = { version: '5', download: '/codebox.apk?v=5' };
  const row = downloadMenuHtml({ version: '0.1.3', download: null }, apk);
  assert.match(row, /Download app/);
  assert.match(row, /Download app<\/span><a class="dl-gh" href="https:\/\/github\.com\/angelstreet\/mycodebox" target="_blank" rel="noopener"/);
  assert.match(row, /dl-list"><span class="dl-none"[^>]*>Mac<.*>Windows<.*>Linux<.*href="\/codebox\.apk\?v=5"[^>]*>Android</);
  assert.match(downloadMenuHtml(desk, null), /href="\/downloads\/mycodebox-desktop\.dmg"[^>]*>Mac<.*dl-none"[^>]*>Android</);
});

// Owner 2026-12-19: Windows and Linux builds. The menu links every build the server has; the app updates to its own.
test('the menu links the Windows and Linux builds; the desktop app updates to the build of its own system', () => {
  const desk = { version: '0.1.4', download: '/downloads/mycodebox-desktop.dmg', downloads: { mac: '/downloads/mycodebox-desktop.dmg',
    windows: '/downloads/mycodebox-desktop-setup.exe', linux: '/downloads/mycodebox-desktop.AppImage' } };
  const row = downloadMenuHtml(desk, null);
  assert.match(row, /href="\/downloads\/mycodebox-desktop-setup\.exe"[^>]*>Windows</);
  assert.match(row, /href="\/downloads\/mycodebox-desktop\.AppImage"[^>]*>Linux</);
  assert.match(downloadMenuHtml({ ...desk, downloads: { ...desk.downloads, linux: null } }, null), /dl-none"[^>]*>Linux</);
  const WINAPP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) mycodebox/0.1.3 Chrome/130.0.6723.191 Electron/33.4.11 Safari/537.36';
  const LINAPP = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) mycodebox/0.1.3 Chrome/130.0.6723.191 Electron/33.4.11 Safari/537.36';
  assert.match(desktopBadgeHtml(WINAPP, desk), /href="\/downloads\/mycodebox-desktop-setup\.exe"/);
  assert.match(desktopBadgeHtml(LINAPP, desk), /href="\/downloads\/mycodebox-desktop\.AppImage"/);
  assert.match(desktopBadgeHtml(UA('0.1.3'), desk), /href="\/downloads\/mycodebox-desktop\.dmg"/);
});

test('each system uses its own build version, so an older build still offers a link', () => {
  const desk = { version: '0.1.4', download: '/downloads/mycodebox-desktop.dmg',
    downloads: { mac: '/downloads/mycodebox-desktop.dmg', windows: '/downloads/mycodebox-desktop-setup.exe', linux: '/downloads/mycodebox-desktop.AppImage' },
    versions: { mac: '0.1.4', windows: '0.1.5', linux: '0.1.4' } };
  const row = downloadMenuHtml(desk, null);
  assert.match(row, /href="\/downloads\/mycodebox-desktop-setup\.exe"[^>]*title="Windows app 0\.1\.5"/);
  assert.match(row, /href="\/downloads\/mycodebox-desktop\.dmg"[^>]*title="Mac app 0\.1\.4"/);
  const WINAPP = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) mycodebox/0.1.4 Chrome/130.0.6723.191 Electron/33.4.11 Safari/537.36';
  assert.match(desktopBadgeHtml(WINAPP, desk), /0\.1\.4 · update to 0\.1\.5/);
  assert.doesNotMatch(desktopBadgeHtml(UA('0.1.4'), desk), /href=/);   // mac build is 0.1.4: nothing newer
});
