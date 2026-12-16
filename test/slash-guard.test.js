import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { slashSafe } from '../slash-guard.js';

const home = mkdtempSync(join(tmpdir(), 'slash-'));
mkdirSync(join(home, '.claude', 'skills', 'deploy'), { recursive: true });

test('an unknown /word gets a space, so the message is not lost', () => {
  assert.equal(slashSafe('/workspaces\nshow a search bar', { home }), ' /workspaces\nshow a search bar');
  assert.equal(slashSafe('/workspaces', { home }), ' /workspaces');
});

test('real commands, skills, paths and plain text are untouched', () => {
  for (const t of ['/compact', '/code-review high', '/deploy now', '/review:reviewer x', '/home/u/a.png look', 'fix /workspaces', '']) assert.equal(slashSafe(t, { home }), t);
});

test('the server guards both the first prompt and later messages', () => {
  const s = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(s, /if \(agent === 'claude'\) prompt = slashSafe\(prompt, \{ cwd: dir \}\);/);
  assert.match(s, /text = slashSafe\(text, \{ cwd \}\);/);
});
