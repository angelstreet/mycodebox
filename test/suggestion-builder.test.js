// Approved suggestions are built on OpenCode DeepSeek-v4.1-flash, else MiniMax, Claude Sonnet only as the last resort (owner 2026-12-05).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builderChain, startOnChain, builderHint, DEFAULT_ORDER } from '../suggestion-builder.js';

test('the default chain: OpenCode DeepSeek, then MiniMax, Sonnet last', () => {
  assert.deepEqual(DEFAULT_ORDER, ['opencode-deepseek', 'minimax', 'sonnet']);
  const c = builderChain();
  assert.deepEqual(c.map((b) => b.key), DEFAULT_ORDER);
  assert.deepEqual(c[0].args, ['-p', 'opencode', '-m', 'opencode-go/deepseek-v4.1-flash']);
  assert.deepEqual(c[1].args, ['-p', 'minimax']);
  assert.deepEqual(c[2].args, ['-p', 'claude', '-m', 'sonnet']);
});

test('manager.json may reorder the known builders; unknown keys and junk fall back to the default', () => {
  assert.deepEqual(builderChain(['minimax', 'opencode-deepseek', 'sonnet']).map((b) => b.key), ['minimax', 'opencode-deepseek', 'sonnet']);
  assert.deepEqual(builderChain(['nope', 'minimax', 'minimax']).map((b) => b.key), ['minimax']);
  assert.deepEqual(builderChain(['nope']).map((b) => b.key), DEFAULT_ORDER);
  assert.deepEqual(builderChain('sonnet').map((b) => b.key), DEFAULT_ORDER);
});

test('the first builder that starts wins; Sonnet is reached only when the others fail', async () => {
  const calls = [];
  const ok = await startOnChain({ baseArgs: ['-n', 'x'], run: async (a) => { calls.push(a); } });
  assert.equal(ok.builder.key, 'opencode-deepseek'); assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], ['-n', 'x', '-p', 'opencode', '-m', 'opencode-go/deepseek-v4.1-flash']);

  const seen = [];
  const fb = await startOnChain({ baseArgs: [], run: async (a) => { seen.push(a[1]); if (a[1] !== 'claude') throw Object.assign(new Error('exit 2'), { stderr: 'seat not ready' }); } });
  assert.deepEqual(seen, ['opencode', 'minimax', 'claude']);
  assert.equal(fb.builder.key, 'sonnet');
  assert.deepEqual(fb.tried.map((t) => [t.key, t.error]), [['opencode-deepseek', 'seat not ready'], ['minimax', 'seat not ready']]);
});

test('every builder failing throws with the reasons', async () => {
  await assert.rejects(startOnChain({ baseArgs: [], run: async () => { throw new Error('down'); } }), (e) => e.tried.length === 3 && /no builder started/.test(e.message));
});

test('the manager hint names the order and Sonnet as the last resort', () => {
  const h = builderHint();
  assert.ok(h.indexOf('DeepSeek') < h.indexOf('MiniMax') && h.indexOf('MiniMax') < h.indexOf('Sonnet'));
  assert.match(h, /cbsession -p opencode -m opencode-go\/deepseek-v4\.1-flash/);
  assert.match(h, /last resort/);
});

test('a session on OpenCode or MiniMax builds its own items; Claude or Codex hands them to the chain', async () => {
  const { onCheapBuilder } = await import('../suggestion-builder.js');
  assert.equal(onCheapBuilder({ seat: 'minimax:main' }), true);
  assert.equal(onCheapBuilder({ seat: 'opencode-go:main' }), true);
  assert.equal(onCheapBuilder({ agent: 'opencode' }), true);
  assert.equal(onCheapBuilder({ seat: 'claude:sub-a', agent: 'claude' }), false);
  assert.equal(onCheapBuilder({ seat: 'codex:main' }), false);
  assert.equal(onCheapBuilder({}), false);
});
