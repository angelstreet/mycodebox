// A session the owner opens (or one that just started) is never left hidden in the list by a folded project group,
// and parking opens the Parked fold so its Resume row is in reach (owner 2026-12-08).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const app = fs.readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the focused session opens the folded section it sits in and leaves the bots-only filter', () => {
  const start = app.indexOf('function revealInSide(');
  const end = app.indexOf('\n}\n', start);
  assert.ok(start > 0 && end > start);
  const fn = app.slice(start, end);
  assert.match(fn, /state\.layout\.collapsed = state\.layout\.collapsed\.filter/);
  assert.match(fn, /setBotsFilter\(false, \{ layout: false \}\)/);
  assert.match(fn, /const key = secOfName\(name\)/);
  const focus = app.slice(app.indexOf('function focusSession('), app.indexOf('function focusSession(') + 1200);
  assert.match(focus, /revealInSide\(name, \{ filter: true \}\)/);
});

test('a card restored on reload and a session that just appeared are revealed too', () => {
  const boot = app.slice(app.indexOf('async function fetchInitial()'), app.indexOf('// ----- session cap + parked sessions -----'));
  const wait = boot.indexOf('await layoutReady;');
  const reveal = boot.indexOf('if (state.active) revealInSide(state.active, { filter: true })');
  assert.ok(wait > 0 && wait < reveal, 'the saved folds are loaded before the open card is revealed');
  assert.match(app, /const layoutReady = loadLayout\(\);/);
  const onStatus = app.slice(app.indexOf('function onStatus()'), app.indexOf('// ---------- deploy banner'));
  assert.match(onStatus, /const added = known\.length \? names\.filter\(\(n\) => !known\.includes\(n\)\) : \[\]/);
  assert.match(onStatus, /for \(const n of added\) revealInSide\(n\)/);
});

test('parking opens the Parked fold, so the Resume row is visible at once', () => {
  const park = app.slice(app.indexOf('async function parkSession('), app.indexOf('// Rotate a long session'));
  assert.match(park, /if \(r\.ok\) \{ state\.parkedClosed = false;/);
  assert.match(park, /else if \(gone\) \{ state\.parkedClosed = false;/);
});
