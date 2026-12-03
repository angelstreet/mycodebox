// The pin action on a phone. The touch branch of style.css used to hide the pin button on every
// row that was not pinned yet (`.session-list li:not(.pinned) .edit.pin{ display:none !important; }`),
// so a phone user could unpin a session but never pin one: the icon was missing from the MYCODEBOX
// rows (owner 2026-12-03). The pin is an action, not a hover reveal - a touch device has no hover
// to bring it out, so it stays on the row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

// The body of the `@media (hover: none)` block (the touch branch).
const touch = (() => {
  const i = css.indexOf('@media (hover: none){');
  assert.ok(i >= 0, 'the touch media block exists');
  let depth = 0;
  const j = css.indexOf('{', i);
  for (let k = j; k < css.length; k++) {
    if (css[k] === '{') depth++;
    else if (css[k] === '}' && --depth === 0) return css.slice(j, k + 1);
  }
  throw new Error('unterminated media block');
})();

test('the touch branch never hides the pin button', () => {
  // a rule that hides it on a row that is not pinned yet is what made the icon vanish
  assert.doesNotMatch(touch, /\.edit\.pin[^{]*\{[^}]*display\s*:\s*none/i,
    'the touch branch must not hide the pin on a non-pinned row');
});

test('the touch branch shows the pin (the base rule fades it out until hover)', () => {
  // the base rule is `.session-list li .edit.pin{ opacity:0; }` and a touch device never hovers
  assert.match(touch, /\.session-list li \.edit\.pin\s*\{[^}]*opacity\s*:\s*1/i,
    'the pin must stay visible on a touch row');
  assert.match(css, /\.session-list li \.edit\.pin\s*\{\s*opacity\s*:\s*0/i,
    'the base (hover) rule is still there for a mouse');
});

test('the desktop hover behaviour is untouched: a mouse still reveals the pin on hover', () => {
  const hover = css.slice(css.indexOf('@media (hover: hover){'), css.indexOf('@media (hover: hover){') + 4000);
  assert.match(hover, /\.session-list li:not\(:hover\):not\(\.pinned\) \.edit\.pin\s*\{[^}]*display\s*:\s*none/i,
    'on a mouse the pin is still revealed by hovering the row');
});

test('the row carries a pin button and the click pins the session', () => {
  assert.match(app, /<button class="edit pin" aria-label="Pin"/,
    'every session row has a pin button');
  const handler = app.slice(app.indexOf("li.querySelector('.pin').onclick"));
  assert.match(handler, /L\.pins\s*=\s*L\.pins\.includes\(s\.name\)/,
    'the pin click adds the session to the pins');
  assert.match(handler, /saveLayout\(\)/,
    'the pin click saves the layout');
});
