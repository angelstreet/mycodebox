// The session list shows each session's token count (owner 2026-12-03: "token usage here per session").
// The chip is fed by the live per-session usage of the status payload; no figure = nothing shown.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('the sidebar row and the board row carry the token chip', () => {
  assert.match(app, /<span class="tok"><\/span>/);            // the sidebar row's chip slot
  assert.match(app, /<span class="tok"><\/span><span class="stw">/);   // the board row's chip slot
  assert.match(app, /syncTokenChip\(li\.querySelector\('\.tok'\), n\)/);   // the sidebar row is filled
  assert.match(app, /syncTokenChip\(row\.querySelector\('\.tok'\), n\)/); // the board row is filled
});

test('the chip is empty but stays in the layout (space reserved) when the session has no figure to show', () => {
  assert.match(app, /const html = chip \? `<b>\$\{chip\.text\}<\/b><span class="tk-u">tok<\/span>` : '';/);
  assert.match(app, /reserving its space keeps/);   // the empty chip still occupies its layout slot
  assert.match(app, /paintTokenChip\(el, \(state\.status\[n\] \|\| \{\}\)\.usage\)/);   // the live per-session usage
});

test('the chip is styled as a dim number, and its slot keeps its width so the columns line up', () => {
  assert.ok(css.includes('.session-list .sub .tok, .row-item .l1 .tok{'));
  assert.ok(css.includes('.session-list .sub .tok b, .row-item .l1 .tok b{'));
  assert.ok(css.includes('width:56px; justify-content:flex-start;'), 'the slot reserves its space, empty or not');
  assert.ok(css.includes('body.side-docked .session-list .sub .tok{ justify-content:flex-end;'), 'the docked token column lines up');
  assert.ok(css.includes('.row-item .l1 .tok{ justify-content:flex-end; }'), 'the board token column lines up too');
});
