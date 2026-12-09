// Clicking a session in the left list must close the page shown over the board (owner 2026-12-09).
// The page pane (Integration, Leases, History, ...) is an overlay on the session area: without this, the tap changed
// the card behind it and the dialog stayed in front, so the click looked ignored.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const body = (name) => {
  let i = app.indexOf(`function ${name}(`);
  assert.ok(i >= 0, `${name} exists`);
  // past the parameter list (it may hold a destructured object), to the body's opening brace
  let paren = 0;
  for (i = app.indexOf('(', i); i < app.length; i++) {
    if (app[i] === '(') paren++;
    else if (app[i] === ')' && --paren === 0) break;
  }
  let depth = 0;
  const j = app.indexOf('{', i);
  for (let k = j; k < app.length; k++) {
    if (app[k] === '{') depth++;
    else if (app[k] === '}' && --depth === 0) return app.slice(j, k + 1);
  }
  throw new Error(`unterminated ${name}`);
};

test('picking a session closes the page over the board, on every way a session takes the screen', () => {
  const f = body('focusSession');
  assert.match(f, /closePage\(\)/, 'focusSession (list row, tab, dock chip, grid cell) closes the page pane');
  assert.ok(f.indexOf('closePage()') > f.indexOf('state.active = name'), 'the session is the active one first');
  assert.ok(f.indexOf('closePage()') < f.indexOf('renderCard()'), 'the card paints with the page already gone');
});

test('a sidebar row goes through focusSession, so its click closes the page too', () => {
  const row = body('buildSideRow');
  assert.match(row, /openCard\(s\.name\)/);        // a normal tap: openCard -> focusSession
  assert.match(row, /focusSession\(s\.name\)/);    // docked grid: focus only, still through focusSession
});

test('a bot row picked in the same list closes the page as well', () => {
  assert.match(body('openBotCard'), /closePage\(\)/);
});

test('closePage hides the page pane it closes', () => {
  const f = body('closePage');
  assert.match(f, /#pagePane'\)\.classList\.add\('hidden'\)/);
  assert.match(f, /classList\.remove\('page-open'\)/);
});
