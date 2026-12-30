import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pickableProject, startModel, launchArgs, codexModels, projectFromCwd, MINIMAX_MODELS, DEFAULT_MODELS, OPENROUTER_FREE_MODELS, OPENROUTER_PAID_MODELS, OPENROUTER_MODELS } from '../new-session.js';

const H = '/home/u';

test('picker keeps repos under home and drops tmp, scratchpad, lane and hidden-folder ones', () => {
  for (const p of ['/home/u/voicebox', '/home/u/voicebox-core', '/home/u/src/app', '/home/u/template', '/home/u/esp-player']) assert.equal(pickableProject(p, H), true, p);
  for (const p of ['/home/u', '/tmp/claude-1000/x/scratchpad/wt', '/home/u/tmp-tests/lane-1/dev', '/home/u/tmp/x', '/home/u/temp',
    '/home/u/.local/state/ghosty/integration/wt/int-1', '/home/u/.local/share/game-dispatch/repo', '/home/u/.claude/worktrees/a', '/home/u/integration-lane/mycodebox', '/home/uv/x',
    '/home/u/bot-work/vpt/repo', '/home/u/esp/esp-idf-v6.1.1', '/home/u/rg-minimax-test'])
    assert.equal(pickableProject(p, H), false, p);
});

test('start model: a new Claude session defaults to sonnet; a chosen model and an AGENT_CMD_CLAUDE override win', () => {
  assert.equal(startModel('claude', undefined, undefined), 'sonnet');
  assert.equal(startModel('claude', '', undefined), 'sonnet');
  assert.equal(startModel('claude', 'opus', undefined), 'opus');
  assert.equal(startModel('claude', undefined, 'claude --model haiku'), null);
  assert.equal(startModel('codex', undefined, undefined), null);
});

test('launch args carry the model per CLI and read the prompt from a file', () => {
  assert.equal(launchArgs('claude', { model: 'sonnet' }), " --model 'sonnet'");
  assert.equal(launchArgs('codex', { model: 'gpt-6.1-sol' }), " -m 'gpt-6.1-sol'");
  assert.equal(launchArgs('minimax', { model: 'MiniMax-M3' }), " -m 'minimax/MiniMax-M3'");
  assert.equal(launchArgs('claude', { model: 'opus', promptFile: "/s/p/a'b.txt" }), ` --model 'opus' "$(cat '/s/p/a'\\''b.txt')"`);
  assert.equal(launchArgs('bash', { promptFile: '/s/p.txt' }), '');
  assert.equal(launchArgs('claude', {}), '');
  assert.throws(() => launchArgs('claude', { model: 'opus; rm -rf ~' }), /invalid model/);
});

test('the MiniMax picker offers M4 too, with M3 still first and the default (owner 2026-12-05)', () => {
  assert.deepEqual(MINIMAX_MODELS, ['MiniMax-M3', 'MiniMax-M4', 'DeepSeek-Flash']);   // M3.1-Flash removed (owner 2026-12-17)
  assert.ok(OPENROUTER_PAID_MODELS.includes('deepseek/deepseek-v4.1-flash-1214'));
  assert.equal(DEFAULT_MODELS.minimax, 'MiniMax-M3', 'picking nothing must start M3, not M4');
  assert.equal(launchArgs('minimax', { model: 'MiniMax-M4' }), " -m 'minimax/MiniMax-M4'");
});

test('OpenRouter exposes four free and three paid coding models and rejects anything else', () => {
  assert.equal(OPENROUTER_FREE_MODELS.length, 4);
  assert.equal(OPENROUTER_PAID_MODELS.length, 3);
  assert.equal(OPENROUTER_MODELS.length, 7);
  assert.deepEqual(OPENROUTER_FREE_MODELS, ['google/gemma-4-26b-a4b-it:free', 'google/gemma-4-31b-it:free', 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free', 'nvidia/nemotron-3.5-embed-8b:free']);
  assert.ok(!OPENROUTER_PAID_MODELS.includes('deepseek/deepseek-v4.1-flash'), 'the older flash is gone (owner 2026-12-17)');
  assert.ok(OPENROUTER_PAID_MODELS.includes('deepseek/deepseek-v4.1-flash-1214'));
  assert.ok(OPENROUTER_PAID_MODELS.includes('z-ai/glm-5.3-flash'));
  assert.ok(OPENROUTER_PAID_MODELS.includes('moonshotai/kimi-k2.6'));
  assert.match(launchArgs('openrouter', { model: OPENROUTER_MODELS[0] }), /-m/);
  assert.throws(() => launchArgs('openrouter', { model: 'not-free/model' }), /OpenRouter/);
});

test('codex models: listed ones only, configured default first', () => {
  const cache = { models: [{ slug: 'gpt-6.1-sol', visibility: 'list' }, { slug: 'gpt-reserve', visibility: 'hide' }, { slug: 'gpt-5.6-luna', visibility: 'list' }] };
  assert.deepEqual(codexModels(cache, 'model = "gpt-5.6-luna"\n'), { models: ['gpt-6.1-sol', 'gpt-6-luna', 'gpt-5.6-luna'], default: 'gpt-6.1-sol' });
  // gpt-6.1-sol is the preselected one when the CLI lists it, and at most 5 models are offered
  const many = { models: ['gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6.1-sol', 'gpt-5.6-sol', 'gpt-reserve'].map((slug) => ({ slug, visibility: 'list' })) };
  assert.deepEqual(codexModels(many, 'model = "gpt-5.6-luna"\n'), { models: ['gpt-6.1-sol', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-5.6-sol', 'gpt-reserve'], default: 'gpt-6.1-sol' });
  assert.deepEqual(codexModels(null, ''), { models: ['gpt-6.1-sol', 'gpt-6-luna'], default: 'gpt-6.1-sol' });
  const listed = { models: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra', 'gpt-6.1-sol'].map((slug) => ({ slug, visibility: 'list' })) };
  assert.deepEqual(codexModels(listed, ''), { models: ['gpt-6.1-sol', 'gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6.1-terra'], default: 'gpt-6.1-sol' });
});

test('a Mac Claude worktree reports its repo as the project', () => {
  assert.equal(projectFromCwd('/Users/x/virtualpytest/.claude/worktrees/vpt-mf1-agent-investigation-1ebf0f'), 'virtualpytest');
  assert.equal(projectFromCwd('/Users/x/virtualpytest/.claude/worktrees/a/sub'), 'virtualpytest');
  assert.equal(projectFromCwd('/Users/x/virtualpytest'), null);
});

import { aiNamePrompt, cleanAiName, nameFromWords } from '../new-session.js';
test('session name from the prompt: a model answer is cleaned, a sentence is refused, the words are the fallback', () => {
  assert.equal(cleanAiName('vpt-stream-device-quality\n\nSTATUS: done — x'), 'vpt-stream-device-quality');
  assert.equal(cleanAiName('`Default Stream Quality`'), '');
  assert.equal(cleanAiName('"stream-quality."'), 'stream-quality');
  assert.equal(cleanAiName("I haven't started on this yet."), '');
  assert.equal(cleanAiName('a-very-long-name-that-keeps-going-and-going'), '');
  assert.ok(cleanAiName('alpha-bravo-charlie-delta-echo').length <= 28);
  assert.equal(nameFromWords('i need a new .env optionnal argument in host so that we can for vpt-stream define a stream quality'), 'env-optionnal-argument-host');
  assert.equal(nameFromWords('@/home/u/.ghosty/uploads/x.png https://x.example/a'), '');
  assert.match(aiNamePrompt('x'.repeat(5000)), /<request>\nx{1500}\n<\/request>/);
});
