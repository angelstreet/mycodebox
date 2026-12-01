// Reader pictures open full screen and zoom (owner 2026-12-01: unreadable on the phone).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = (f) => readFileSync(new URL(`../public/${f}`, import.meta.url), 'utf8');
// the module imports /icons.js by its served path, so load it with that import swapped for a stub
const mod = await import(`data:text/javascript,${encodeURIComponent(src('image-viewer.js').replace("import { icon } from '/icons.js';", "const icon = () => '';"))}`);

test('zoom stays between fit and the maximum', () => {
  assert.equal(mod.clampZoom(0.2), 1);
  assert.equal(mod.clampZoom(99), mod.ZOOM_MAX);
  assert.equal(mod.clampZoom('x'), 1);
});

test('a tap zooms to the picture\'s own pixels (at least 2.5x) and a second tap fits again', () => {
  assert.equal(mod.tapZoom(1, 1400, 400), 3.5);
  assert.equal(mod.tapZoom(1, 300, 400), 2.5);
  assert.equal(mod.tapZoom(3.5, 1400, 400), 1);
});

test('the point under the fingers stays put while zooming', () => {
  assert.equal(mod.keepScroll(0, 100, 2), 100);
  assert.equal(mod.keepScroll(100, 100, 0.5), 0);
});

test('the app wires it, Back closes it first, and it is precached', () => {
  const app = src('app.js');
  assert.match(app, /wireImageViewer\(\)/);
  assert.match(app, /function handleBack\(\) \{\n  if \(closeImageViewer\(\)\) return true;/);
  assert.match(src('sw.js'), /'\/image-viewer\.js'/);
});
