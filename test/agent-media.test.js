// A text-only model reads no picture: its attach and voice controls are hidden, in the New session dialog and
// in the send dock, and a dropped or pasted file is ignored (owner, 2026-12-03). OpenCode runs models with
// different abilities, so the choice is per model, not per agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isTextOnlyModel, modelName, allTextOnly, TEXT_ONLY_MODELS } from '../public/agent-media.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('the config id and the resolved provider id normalize to the same bare model name', () => {
  assert.equal(modelName('opencode-go/deepseek-v4.1-flash:free'), 'deepseek-v4.1-flash');
  assert.equal(modelName('opencode-go/deepseek-v4.1-flash'), 'deepseek-v4.1-flash');
  assert.equal(modelName('opencode-go/glm-5.3-flash:free'), 'glm-5.3-flash');
  assert.equal(modelName(undefined), '');
});

test('OpenCode vision models read a picture; only its text-only models do not', () => {
  // the models the picker offers read a picture; deepseek-v4-pro of the plan reads none
  for (const m of ['deepseek/deepseek-v4.1-flash-1214:free', 'deepseek/deepseek-v4.1-flash-1214', 'z-ai/glm-5.3-flash:free', 'z-ai/glm-5.3-flash', 'z-ai/glm-5.4']) {
    assert.equal(isTextOnlyModel('opencode', m), false, m);
    assert.equal(isTextOnlyModel('opencode', m.replace(':free', '-free')), false, m);
  }
  assert.deepEqual([...TEXT_ONLY_MODELS], ['glm-5.3', 'nemotron-3.5-lightning', 'deepseek-v4-pro']);
  assert.equal(isTextOnlyModel('opencode', 'z-ai/glm-5.3'), true);
  assert.equal(isTextOnlyModel('opencode', 'openrouter/nvidia/nemotron-3.5-lightning'), true);
  assert.equal(isTextOnlyModel('opencode', 'opencode-go/deepseek-v4-pro'), true);
  // every other agent keeps its picture controls
  for (const a of ['claude', 'codex', 'minimax', 'bash', '']) assert.equal(isTextOnlyModel(a, 'glm-5.3'), false, a);
  assert.equal(isTextOnlyModel(undefined, undefined), false);
});

test('allTextOnly: true only when there is at least one target and none of them reads a picture', () => {
  assert.equal(allTextOnly([['opencode', 'z-ai/glm-5.3']]), true);
  assert.equal(allTextOnly([['opencode', 'z-ai/glm-5.3'], ['opencode', 'openrouter/nvidia/nemotron-3.5-lightning']]), true);
  assert.equal(allTextOnly([['opencode', 'opencode-go/deepseek-v4.1-flash:free']]), false);
  assert.equal(allTextOnly([['opencode', 'z-ai/glm-5.3'], ['opencode', 'opencode-go/deepseek-v4.1-flash:free']]), false);
  assert.equal(allTextOnly([['claude', 'sonnet']]), false);
  assert.equal(allTextOnly([]), false, 'no target yet keeps the controls');
  assert.equal(allTextOnly(undefined), false);
});

test('the dock hides voice and attach for a text-only target and ignores drop and paste', () => {
  assert.match(app, /const noMedia = allTextOnly\(tg\.map\(\(name\) => \[agentOf\(name\), state\.status\[name\]\?\.model\]\)\)/);
  assert.match(app, /els\.micBtn\.classList\.toggle\('hidden', noMedia\)/);
  assert.match(app, /els\.attachBtn\.classList\.toggle\('hidden', noMedia\)/);
  assert.match(app, /const dockRefusesMedia = \(\) => \{ const bb = barBot\(\); return bb \? !botReadsFiles\(bb\) : allTextOnly\(dockTargets\(\)\.map\(\(name\) => \[agentOf\(name\), state\.status\[name\]\?\.model\]\)\); \}/);
  assert.match(app, /async function attachImages\(files\) \{\n  if \(dockRefusesMedia\(\)\) return;/);
});

test('the New session dialog hides the attach control and refuses drop / paste for a text-only model', () => {
  assert.match(app, /const drawMedia = \(\) => \{/);
  assert.match(app, /const off = isTextOnlyModel\(agent, models\[agent\]\);/);
  assert.match(app, /clip\.classList\.toggle\('hidden', off\)/);
  assert.match(app, /const attach = async \(files\) => \{\n      if \(isTextOnlyModel\(agent, models\[agent\]\)\) return;/);
  assert.match(app, /if \(isTextOnlyModel\(agent, models\[agent\]\)\) return; const fs = Array\.from\(e\.clipboardData\?\.files/);
});
