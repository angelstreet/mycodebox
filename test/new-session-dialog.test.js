// The New session dialog's free/paid toggle (owner, 2026-12-03): reads "free" and starts ticked, so only the free
// OpenCode models are offered; unticking it swaps to the paid ones (never every model at once).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the free box reads "free" and starts ticked', () => {
  assert.match(app, /<label class="nsfree" id="nsFree"><input type="checkbox" id="nsFreeBox"> free<\/label>/);
  assert.doesNotMatch(app, /id="nsFreeBox" checked/);
  assert.match(app, /let freeOnly = true;/);
});

test('ticked keeps only the free models; unticked keeps only the paid ones', () => {
  assert.match(app, /agent === 'opencode' \? c\.models\.filter\(\(m\) => m\.endsWith\(':free'\) === freeOnly\) : c\.models/);
});
