// A session started without the harness (owner 2026-12-06) keeps the setting when it is parked and resumed, rotated or
// moved (approved suggestion 1, Opus triage 2026-12-06). parking.js owns the command flag; these assertions keep the
// server glue that marks the session again in place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BARE_FLAGS, BARE_PROMPT_FILE } from '../bare-mode.js';

const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('park puts the setting in the record; resume and a move mark the session again', () => {
  assert.match(src, /facts\.noHarness = sessionMeta\.noHarness\(name\);\s+\/\/ the parked record keeps it/);
  assert.match(src, /if \(r\.noHarness\) sessionMeta\.setNoHarness\(n\);/);
  assert.match(src, /if \(parked\.noHarness\) sessionMeta\.setNoHarness\(name\);/);
});

test('a rotation starts its successor without the harness', () => {
  assert.match(src, /const harnessless = sessionMeta\.noHarness\(name\);/);
  assert.match(src, /harnessless && \(provider === 'claude' \|\| seatAgent\) \? \{ harness: false \}/);   // a seat session (Codex, MiniMax, OpenCode, OpenRouter) too
});

test('a move onto a gateway seat and a gateway resume start Claude Code in the light mode', () => {
  assert.match(src, /const claudeCommand = parked\?\.noHarness \? `\$\{AGENT_CMDS\.claude\}\$\{BARE_FLAGS\}` : AGENT_CMDS\.claude;/);
  assert.match(src, /const claudeCommand = rec\.noHarness \? `\$\{AGENT_CMDS\.claude\}\$\{BARE_FLAGS\}` : AGENT_CMDS\.claude;/);
});

test('the light mode: safe mode, Bash only, and a short descriptive system prompt that exists', () => {
  assert.match(BARE_FLAGS, /^ --safe-mode --tools Bash --system-prompt-file '[^']+bare-mode\.md'$/);
  const prompt = readFileSync(BARE_PROMPT_FILE, 'utf8');
  assert.ok(prompt.split(/\s+/).length < 250, 'the prompt stays short');
  assert.match(prompt, /one tool, Bash/);
});
