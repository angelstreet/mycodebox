// The New session dialog's free/paid toggle (owner, 2026-12-03): renamed to "free" and unticked by default, so
// every OpenCode model is offered until the box is ticked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the free box reads "free" and starts unticked', () => {
  assert.match(app, /<label class="nsfree" id="nsFree"><input type="checkbox" id="nsFreeBox"> free<\/label>/);
  assert.doesNotMatch(app, /id="nsFreeBox" checked/);
  assert.match(app, /let freeOnly = false;/);
});

test('unticked shows every model; ticked keeps only the free ones', () => {
  assert.match(app, /agent === 'opencode' && freeOnly \? c\.models\.filter\(\(m\) => m\.endsWith\(':free'\)\) : c\.models/);
});
