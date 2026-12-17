// One model, one name (owner 2026-12-16): DeepSeek V4.1 Flash 1214 shows as deepseek-v4.1-flash-1214 on MiniMax,
// OpenCode and OpenRouter. The raw ids stay in place for the CLIs and usage records; only the display is unified.
import test from 'node:test';
import assert from 'node:assert/strict';
import { displayModelName, DEEPSEEK_1214_NAME } from '../public/model-names.js';
import { listBadgeLabel } from '../public/state.js';

test('MiniMax, OpenCode and OpenRouter 1214 ids show the same name', () => {
  assert.equal(DEEPSEEK_1214_NAME, 'deepseek-v4.1-flash-1214');
  for (const [model, agent] of [
    ['DeepSeek-Flash', 'minimax'],
    ['minimax/DeepSeek-Flash', 'minimax'],
    ['DeepSeek-Flash-1214', 'minimax'],
    ['opencode-go/deepseek-v4.1-flash', 'opencode'],
    ['deepseek/deepseek-v4.1-flash:free', 'opencode'],
    ['deepseek/deepseek-v4.1-flash', 'opencode'],
    ['opencode/deepseek-v4.1-flash-free', ''],
    ['deepseek/deepseek-v4.1-flash-1214', 'opencode'],
    ['deepseek/deepseek-v4.1-flash-1214:free', 'opencode'],
    ['openrouter/deepseek/deepseek-v4.1-flash-1214', 'opencode'],
  ]) assert.equal(displayModelName(model, agent), DEEPSEEK_1214_NAME, `${model} (${agent})`);
});

test('OpenRouter older deepseek-v4.1-flash and other models keep their id', () => {
  assert.equal(displayModelName('deepseek/deepseek-v4.1-flash', 'openrouter'), 'deepseek/deepseek-v4.1-flash');
  assert.equal(displayModelName('deepseek/deepseek-v4.1-flash'), 'deepseek/deepseek-v4.1-flash');
  assert.equal(displayModelName('openrouter/deepseek/deepseek-v4.1-flash', 'opencode'), 'openrouter/deepseek/deepseek-v4.1-flash');
  assert.equal(displayModelName('z-ai/glm-5.4', 'opencode'), 'z-ai/glm-5.4');
  assert.equal(displayModelName('opencode-go/glm-5.4', 'opencode'), 'opencode-go/glm-5.4');
  assert.equal(displayModelName('gpt-6.1-terra', 'codex'), 'gpt-6.1-terra');
  assert.equal(displayModelName('MiniMax-M3', 'minimax'), 'MiniMax-M3');
  assert.equal(displayModelName(''), '');
  assert.equal(displayModelName(null), '');
});

test('the left-list badge is coherent for the 1214 model', () => {
  for (const [model, agent] of [
    ['minimax/DeepSeek-Flash', 'minimax'],
    ['opencode-go/deepseek-v4.1-flash', 'claude'],
    ['deepseek/deepseek-v4.1-flash-1214', 'openrouter'],
    ['openrouter/deepseek/deepseek-v4.1-flash-1214', 'opencode'],
  ]) assert.equal(listBadgeLabel(model, agent), 'deepseek-v4…', `${model} (${agent})`);
  assert.equal(listBadgeLabel('deepseek/deepseek-v4.1-flash', 'openrouter'), 'deepseek-v4…');
});
