// The New session dialog's free/paid toggle (owner, 2026-12-03): reads "free" and starts unticked, so only the paid
// OpenCode models are offered; ticking it swaps to the free ones (never every model at once).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the free box reads "free" and starts unticked', () => {
  assert.match(app, /<label class="nsfree" id="nsFree"><input type="checkbox" id="nsFreeBox"> free<\/label>/);
  assert.doesNotMatch(app, /id="nsFreeBox" checked/);
  assert.match(app, /let freeOnly = false;/);
});

test('ticked keeps only the free models; unticked keeps only the paid ones', () => {
  assert.match(app, /agent === 'opencode' \? c\.models\.filter\(\(m\) => m\.endsWith\(':free'\) === freeOnly\) : c\.models/);
});

test('new sessions show OpenRouter and do not expose a priority control', () => {
  assert.match(app, /'openrouter'/);
  assert.match(app, /deepseek\/deepseek-r1-0528:free/);
  assert.match(app, /nvidia\/nemotron-3-nano-30b-a3b:free/);
  assert.match(app, /z-ai\/glm-4.5-air:free/);
  assert.doesNotMatch(app, /id="nsPrio"/);
  assert.match(app, /body: JSON\.stringify\(\{ name, agent, cwd, priority,/);
});
