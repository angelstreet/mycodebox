// Phones (owner 2026-12-31): the left Sessions drawer stayed open behind the answer popup (the "needs you"
// card), showing around it. When the popup comes on screen the page closes the drawer; opening the drawer
// while the popup is up tucks the popup into its pill first, so the two never share the phone's screen.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const popup = readFileSync(new URL('../public/ask-popup.js', import.meta.url), 'utf8');

test('the popup tells the page whenever it comes on screen (not the tucked-away pill)', () => {
  assert.match(popup, /export function mountAskPopup\(\{[^}]*onShow \}\)?/);
  assert.match(popup, /if \(now && !wasShown && onShow\)/);
});

test('the page closes the Sessions drawer when the popup shows, except where the list is docked', () => {
  assert.match(app, /onShow: \(\) => \{ if \(!dockMQ\.matches\) closeSide\(\); \}/);
});

test('opening the drawer while the popup is up minimises the popup first', () => {
  assert.match(popup, /minimise: \(\) => setMin\(true\)/);
  assert.match(app, /function openSide\(\) \{\n\s+if \(dockMQ\.matches\)[^\n]*\n\s+if \(popupApi && popupApi\.isOpen\(\)\) popupApi\.minimise\(\);/);
});
