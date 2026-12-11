// A window drag must lay the terminal out once it settles, not on every resize event or status tick (owner 2026-11-24: flashing, text size jumping,
// about 25 full repaints in a 5 s drag). app.js touches the DOM, so the source is checked; the measured drag is in the release note.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the card observer and the window resize go through settled(), not a per-frame relayout', () => {
  assert.match(src, /const relayout = settled\(\(\) => relayoutTerm\(session\)\);/);
  assert.match(src, /entry\.ro = new ResizeObserver\(\(\) => \{ keepLiveEnd\(session\); relayout\(\); \}\)/);
  assert.match(src, /window\.addEventListener\('resize', settled\(/);
});

test('layoutTerm keeps the last layout while a drag is going on, but never blocks the first layout', () => {
  assert.match(src, /if \(entry\.laidOut && dragging\(\)\) return false;/);
  assert.match(src, /const dragging = \(\) => Date\.now\(\) - lastSizeEvent < SETTLE_MS;/);
});

// A card height change that keeps the row count clamped xterm's scroll range: xterm read the live end as one row up and the paint kept it
// (bug kmssink-live-frame-stall: the text bounced a row up and down). Measured headless: the viewport stays at the live end now.
test('a host resize re-measures the scroll area at once and keeps the live end unless the reader scrolled away', () => {
  assert.match(src, /e\.term\._core\?\.viewport\?\.syncScrollArea\(true\)/);
  assert.match(src, /if \(!e\.userOff && !e\.keepFromBottom && b\.viewportY < b\.baseY\) e\.term\.scrollToBottom\(\);/);
  assert.match(src, /entry\.userOff = y < term\.buffer\.active\.baseY/);
});
