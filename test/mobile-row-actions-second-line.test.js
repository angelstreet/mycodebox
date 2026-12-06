// Session row actions on a phone: the buttons sit on their own line, so the session name keeps the
// full row width instead of being cut beside them (owner 2026-12-05).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

const block = (opener) => {
  const i = css.indexOf(opener);
  assert.ok(i >= 0, `the ${opener} block exists`);
  let depth = 0;
  const j = css.indexOf('{', i);
  for (let k = j; k < css.length; k++) {
    if (css[k] === '{') depth++;
    else if (css[k] === '}' && --depth === 0) return css.slice(j, k + 1);
  }
  throw new Error('unterminated media block');
};

const phone = block('@media (hover: none) and (max-width: 720px){');

test('a phone session row wraps so the actions can take a second line', () => {
  assert.match(phone, /\.session-list li\s*\{[^}]*flex-wrap\s*:\s*wrap/i, 'the row wraps');
});

test('the action bar is a full-width row of its own', () => {
  assert.match(phone, /\.session-list \.acts\s*\{[^}]*flex\s*:\s*1 0 100%/i, 'the actions take the whole second line');
});

test('the phone rule comes after the touch rule that puts the actions inline', () => {
  const touch = css.indexOf('@media (hover: none){');
  assert.ok(touch >= 0, 'the touch media block exists');
  assert.ok(css.indexOf('@media (hover: none) and (max-width: 720px){') > touch,
    'the wrap rule overrides the inline action bar from the touch block');
});

// owner 2026-12-06: two lines, not three: the time and tokens sit top right beside the name, the actions share line two
test('a phone session row is two lines: time and tokens beside the name, actions beside the model', () => {
  assert.match(phone, /li\[data-session\]\s*\{[^}]*display\s*:\s*grid/i, 'the row is a grid');
  assert.match(phone, /li\[data-session\] \.sub \.tok\s*\{[^}]*grid-row\s*:\s*1;/i, 'the tokens are on the name line');
  assert.match(phone, /li\[data-session\] \.sub \.sst\s*\{[^}]*grid-row\s*:\s*1;/i, 'the time is on the name line');
  assert.match(phone, /li\[data-session\] \.acts\s*\{[^}]*grid-row\s*:\s*2;/i, 'the actions are on line two');
  assert.match(phone, /li\[data-session\] \.sub \.ag\s*\{[^}]*grid-row\s*:\s*2;/i, 'the model is on line two');
});
