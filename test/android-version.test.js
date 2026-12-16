import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateRawSync } from 'node:zlib';
import { apkReader, withRelatedApp } from '../android-apk.js';
import { androidVersionHtml, installedAndroidVersion } from '../public/android-version.js';

// Owner 2026-12-16: the phone app shows its version at the bottom of the ⋮ menu, with an Update button when a newer APK is served.
const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };
function axml(pkg, name, code) {
  const strs = ['package', 'versionName', 'versionCode', 'manifest', pkg, name];
  const datas = strs.map((s) => Buffer.concat([u16(s.length), Buffer.from(s, 'utf16le'), u16(0)]));
  let off = 0; const offs = datas.map((d) => { const o = off; off += d.length; return u32(o); });
  const body = Buffer.concat([u32(strs.length), u32(0), u32(0), u32(28 + strs.length * 4), u32(0), ...offs, ...datas]);
  const pool = Buffer.concat([u16(1), u16(28), u32(8 + body.length), body]);
  const attr = (n, type, data) => Buffer.concat([u32(0xffffffff), u32(n), u32(0xffffffff), u16(8), Buffer.from([0, type]), u32(data)]);
  const attrs = [attr(2, 0x10, code), attr(1, 3, 5), attr(0, 3, 4)];
  const ext = Buffer.concat([u32(0xffffffff), u32(3), u16(20), u16(20), u16(attrs.length), u16(0), u16(0), u16(0), ...attrs]);
  const el = Buffer.concat([u16(0x102), u16(16), u32(16 + ext.length), u32(1), u32(0xffffffff), ext]);
  return Buffer.concat([u16(3), u16(8), u32(8 + pool.length + el.length), pool, el]);
}
function zip(name, data) {
  const c = deflateRawSync(data), n = Buffer.from(name);
  const sizes = [u32(0), u32(c.length), u32(data.length), u16(n.length), u16(0)];
  const local = Buffer.concat([u32(0x04034b50), u16(20), u16(0), u16(8), u32(0), ...sizes, n, c]);
  const dir = Buffer.concat([u32(0x02014b50), u16(20), u16(20), u16(0), u16(8), u32(0), ...sizes, u16(0), u16(0), u16(0), u32(0), u32(0), n]);
  return Buffer.concat([local, dir, u32(0x06054b50), u32(0), u16(1), u16(1), u32(dir.length), u32(local.length), u16(0)]);
}

test('the version is read from the APK, and again when the file is replaced; none or a broken file gives null', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'apk-')), file = join(dir, 'codebox.apk'), read = apkReader(file);
  try {
    assert.equal(await read(), null);
    writeFileSync(file, zip('AndroidManifest.xml', axml('com.example.app', '5', 5)));
    assert.deepEqual(await read(), { package: 'com.example.app', version: '5', versionCode: 5 });
    writeFileSync(file, zip('AndroidManifest.xml', axml('com.example.app', '6.10', 6)));
    assert.deepEqual(await read(), { package: 'com.example.app', version: '6.10', versionCode: 6 });
    writeFileSync(file, 'not an apk, only some text that is long enough');
    assert.equal(await read(), null);
  } finally { rmSync(dir, { recursive: true }); }
});

test('the web manifest names the app only when an APK is served', () => {
  assert.deepEqual(withRelatedApp({ name: 'x' }, 'com.example.app').related_applications, [{ platform: 'play', id: 'com.example.app' }]);
  assert.deepEqual(withRelatedApp({ name: 'x' }, undefined), { name: 'x' });
});

test('the row: version alone when current, an Update button when the server has a newer one, nothing without the app', () => {
  const latest = { version: '6', download: '/codebox.apk?v=6' };
  assert.equal(androidVersionHtml(null, latest), '');
  assert.doesNotMatch(androidVersionHtml('6', latest), /button/);
  assert.match(androidVersionHtml('5', latest), /Version 5\.0\.0<.*>-<.*data-href="\/codebox\.apk\?v=6".*Update 6\.0\.0</);
  assert.match(androidVersionHtml('', latest), /Version unknown<.*Update 6\.0\.0</);
  assert.doesNotMatch(androidVersionHtml('5', null), /button/);
  assert.match(androidVersionHtml('6.1', null), /Version 6\.1\.0</);
  assert.match(androidVersionHtml('6.1.2', null), /Version 6\.1\.2</);
});

test('the installed version comes from the browser, on Android only', async () => {
  const win = (ua, apps, standalone = false) => ({ navigator: { userAgent: ua, getInstalledRelatedApps: async () => apps }, matchMedia: () => ({ matches: standalone }), document: { referrer: '' } });
  const app = [{ platform: 'play', id: 'com.example.app', version: '5' }];
  assert.equal(await installedAndroidVersion(win('Linux; Android 15', app), 'com.example.app'), '5');
  assert.equal(await installedAndroidVersion(win('Linux; Android 15', []), 'com.example.app'), null);
  assert.equal(await installedAndroidVersion(win('Linux; Android 15', [], true), 'com.example.app'), '');
  assert.equal(await installedAndroidVersion(win('Macintosh', app), 'com.example.app'), null);
});
