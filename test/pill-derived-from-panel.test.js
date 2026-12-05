// The ask pill's right offset derives from the side panel widths, so a panel-width change cannot put it back over the scroll bar or buttons.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
test('the ask pill offset derives from the side panel widths', () => {
  assert.match(css, /#askPopupPill\{ right:calc\(var\(--sp-w\) \+ var\(--pill-gap\)\); \}/);
  assert.match(css, /#askPopupPill\{ right:calc\(var\(--sp-strip-w\) \+ var\(--pill-gap-strip\)\); \}/);
  assert.match(css, /#sidePanel\{[^}]*width:var\(--sp-w\)/);
  assert.match(css, /#sidePanel\.closed\{ width:var\(--sp-strip-w\); \}/);
  assert.doesNotMatch(css, /#askPopupPill\{ right:\d+px/);
});
test('panel width variables keep the 320 / 46 / 30 / 24 values', () => {
  assert.match(css, /:root\{ --sp-w:320px; --sp-strip-w:46px; --pill-gap:30px; --pill-gap-strip:24px; \}/);
});
// The bot card's own settings panel carries the dock and the ask pill too, at its own width (owner 2026-12-06).
test('the bot card panel moves the dock and the ask pill left of its 360px', () => {
  assert.match(css, /\.bots-view\.as-card \.bt-panel\{[^}]*width:min\(360px, 100%\)/);
  assert.match(css, /body:has\(\.bots-view\.as-card\.panel-open\) #dock\{ margin-right:min\(360px, 100vw\); \}/);
  assert.match(css, /body:has\(\.bots-view\.as-card\.panel-open\) #askPopupPill\{ right:calc\(min\(360px, 100vw\) \+ var\(--pill-gap\)\); \}/);
});
