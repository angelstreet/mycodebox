// A "needs manager" card shows why under its header (owner yes 2026-11-30: it only said "needs manager").
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');

test('the card has the reason line for a starter ask only; an AI review card shows none (owner 2026-12-06)', () => {
  assert.match(app, /<div class="mwhy hidden"><\/div>/);
  assert.match(app, /syncManagerWhy\(cell\.querySelector\('\.mwhy'\), n\);/);
  assert.match(app, /const why = listStateOf\(n\) === 'starter' \? managerReasonOf\(state\.status\[n\]\) : '';/);
  assert.doesNotMatch(app, /Not for you \(AI review\)/);
  assert.ok(css.includes('.cell .mwhy.hidden{ display:none; }'));
  assert.ok(css.includes('.cell.doc-on .mwhy'));
});

test('the clamped reason has no bottom padding for a hidden next line to show in (bug-7714284a)', async () => {
  const css = (await import('node:fs')).readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  assert.match(css, /\.cell \.mwhy\{[^}]*padding:3px 10px 0;[^}]*-webkit-line-clamp:2;/);
});
