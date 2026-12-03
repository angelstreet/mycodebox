// A text-only agent reads no picture: its attach and voice controls are hidden, in the New session dialog and
// in the send dock, and a dropped or pasted file is ignored (owner, 2026-12-03).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isTextOnlyAgent, allTextOnly, TEXT_ONLY_AGENTS } from '../public/agent-media.js';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('OpenCode is text-only; every other agent can take a picture', () => {
  assert.deepEqual([...TEXT_ONLY_AGENTS], ['opencode']);
  assert.equal(isTextOnlyAgent('opencode'), true);
  for (const a of ['claude', 'codex', 'minimax', 'bash', '']) assert.equal(isTextOnlyAgent(a), false, a);
  assert.equal(isTextOnlyAgent(undefined), false);
});

test('allTextOnly: true only when there is at least one target and none of them reads a picture', () => {
  assert.equal(allTextOnly(['opencode']), true);
  assert.equal(allTextOnly(['opencode', 'opencode']), true);
  assert.equal(allTextOnly('opencode'), true);
  assert.equal(allTextOnly(['opencode', 'claude']), false);
  assert.equal(allTextOnly(['claude']), false);
  assert.equal(allTextOnly([]), false, 'no target yet keeps the controls');
  assert.equal(allTextOnly(undefined), false);
});

test('the dock hides voice and attach for a text-only target and ignores drop and paste', () => {
  assert.match(app, /const noMedia = allTextOnly\(tg\.map\(\(name\) => agentOf\(name\)\)\)/);
  assert.match(app, /els\.micBtn\.classList\.toggle\('hidden', noMedia\)/);
  assert.match(app, /els\.attachBtn\.classList\.toggle\('hidden', noMedia\)/);
  assert.match(app, /const dockRefusesMedia = \(\) => allTextOnly\(dockTargets\(\)\.map\(\(name\) => agentOf\(name\)\)\)/);
  assert.match(app, /async function attachImages\(files\) \{\n  if \(dockRefusesMedia\(\)\) return;/);
});

test('the New session dialog hides the attach control and refuses drop / paste for a text-only agent', () => {
  assert.match(app, /const drawMedia = \(\) => \{/);
  assert.match(app, /clip\.classList\.toggle\('hidden', off\)/);
  assert.match(app, /const attach = async \(files\) => \{\n      if \(isTextOnlyAgent\(agent\)\) return;/);
  assert.match(app, /if \(isTextOnlyAgent\(agent\)\) return; const fs = Array\.from\(e\.clipboardData\?\.files/);
});
