// The answer popup keeps one fixed y (owner 2026-12-06): centring it made the card jump between questions,
// because its height changes with the content. The y comes from #main, measured in ask-popup.js, and the
// slide-in animates only the horizontal centring transform, never a vertical -50% (a height change would move it).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../public/ask-popup.js', import.meta.url), 'utf8');

test('the answer popup is anchored at a fixed y, not centred vertically', () => {
  const m = css.match(/#askPopup\s*\{[^}]*\}/);
  assert.ok(m, 'the #askPopup rule exists');
  assert.match(m[0], /top:\s*var\(--ask-top/);
  assert.doesNotMatch(m[0], /top:\s*50%/);
  assert.match(m[0], /transform:\s*translateX\(-50%\)/);
  assert.doesNotMatch(m[0], /translate\(-50%,\s*-50%\)/);
});

test('the popup y follows the content top, measured in JS', () => {
  assert.match(js, /getElementById\('main'\)/);
  assert.match(js, /setProperty\('--ask-top'/);
});

test('the slide-in never uses the vertical centring transform', () => {
  const at = css.indexOf('@keyframes apSlideIn');
  assert.ok(at >= 0, 'the apSlideIn keyframes exist');
  const k = css.slice(at, at + 220);
  assert.match(k, /translate\(-50%,\s*12px\)/);
  assert.ok(!k.includes('-50%, -50%'), 'no vertical centring in the animation');
});
