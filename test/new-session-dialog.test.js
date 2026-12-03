// The New session dialog's free/paid toggle: it starts off on paid models and applies to both OpenCode and OpenRouter.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the free box reads "free" and starts unticked', () => {
  assert.match(app, /<label class="nsfree" id="nsFree"><input type="checkbox" id="nsFreeBox"> free<\/label>/);
  assert.doesNotMatch(app, /id="nsFreeBox" checked/);
  assert.match(app, /let freeOnly = false;/);
});

test('ticked keeps only free models and unticked keeps only paid models for OpenCode and OpenRouter', () => {
  assert.match(app, /\(agent === 'opencode' \|\| agent === 'openrouter'\) \? c\.models\.filter\(\(m\) => m\.endsWith\(':free'\) === freeOnly\) : c\.models/);
  assert.match(app, /<select class="nsmodel" id="nsModel" aria-label="Model"><\/select>/);
});

test('new sessions show OpenRouter and do not expose a priority control', () => {
  assert.match(app, /'openrouter'/);
  assert.match(app, /deepseek\/deepseek-r1-0528:free/);
  assert.match(app, /nvidia\/nemotron-3-nano-30b-a3b:free/);
  assert.match(app, /z-ai\/glm-4.5-air:free/);
  assert.doesNotMatch(app, /id="nsPrio"/);
  assert.doesNotMatch(app, /class="nsmodellabel"/);
  assert.match(app, /class="nsprojectrow"/);
  assert.match(app, /class="nsmodelrow"><select class="nsmodel"[^>]*><\/select>\s*<label class="nsfree"/);
  assert.match(app, /body: JSON\.stringify\(\{ name, agent, cwd, priority,/);
});
