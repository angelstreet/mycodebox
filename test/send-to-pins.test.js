// The "Send to" list shows pinned sessions first (owner 2026-12-01).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const picker = app.slice(app.indexOf('function openPicker()'), app.indexOf('dk.tchip.onclick = openPicker;'));

test('the Send to list leads with a Pinned group, in the side panel order; the others stay sorted by need', () => {
  assert.match(picker, /const pins = state\.sessions\.filter\(\(s\) => hit\.has\(s\.name\) && state\.layout\.pins\.includes\(s\.name\)\)/);
  assert.match(picker, /const rest = found\.filter\(\(s\) => !state\.layout\.pins\.includes\(s\.name\)\)/);
  assert.match(picker, /head\('Pinned', pins\) \+ pins\.map\(row\)\.join\(''\) \+ head\('Other', rest\)/);
  assert.match(app, /function sortedByNeed\(\)/);
});

test('touch screens get no remove-group button in the side list', () => {
  const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /@media \(hover:none\)\{ \.session-list li\.grp \.gx\{ display:none; \} \}/);
});

test('the open Cloud list redraws when a status brings or drops a card', () => {
  assert.match(app, /if \(data && cardsNow\(\) !== shownCards\) paint\(\)|else if \(data && cardsNow\(\) !== shownCards\) paint\(\)/);
  assert.match(app, /state\.statusAt = Date\.now\(\);\n  state\.cloudViewSync\?\.\(\);/);
});
