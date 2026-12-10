// A session started without the harness (owner 2026-12-06) keeps the setting when it is parked and resumed, rotated or
// moved (approved suggestion 1, Opus triage 2026-12-06). parking.js owns the command flag; these assertions keep the
// server glue that marks the session again in place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { BARE_FLAGS, BARE_PROMPT_FILE, BARE_SHIP_LINE, BARE_SHIP_LANE_LINE, bareShip } from '../bare-mode.js';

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

test('a light session in any lane repo carries one ship line on its first message: worktree, merge to main, deploy', () => {
  const head = 'when you finish a change, ship it yourself, without asking (no PR, no question): work in this git worktree, never the main checkout; run the tests you touched; commit by path; to sync with main, merge it, never rebase a pushed branch; push the branch';
  const line = `${head}; end STATUS: done (that stop merges the branch into main and deploys it)`;
  const lane = `${head}; merge it into main with \`integrate request <branch>\`, adding \`--deploy frontend|server|host|full\` when the change must be deployed; wait with \`integrate wait <id>\` (in the background); end STATUS: done once it is merged (and deployed)`;
  assert.equal(BARE_SHIP_LINE, line);
  assert.equal(BARE_SHIP_LANE_LINE, lane);
  assert.deepEqual(bareShip({ bare: true, repo: 'mycodebox', repos: ['mycodebox'], prompt: 'fix the row' }), { prompt: `fix the row\n\n${line}` });
  assert.deepEqual(bareShip({ bare: true, repo: 'mycodebox', repos: ['mycodebox'] }), { note: line });
  // owner 2026-12-09: another repo got no line and the session asked "Should I commit and open a PR?"
  assert.deepEqual(bareShip({ bare: true, repo: 'virtualpytest', repos: ['mycodebox'], prompt: 'x' }), { prompt: `x\n\n${lane}` });
  assert.deepEqual(bareShip({ bare: true, repo: 'voicebox', repos: ['mycodebox'] }), { note: lane });
  assert.deepEqual(bareShip({ bare: false, repo: 'mycodebox', repos: ['mycodebox'], prompt: 'x' }), {});
  assert.deepEqual(bareShip({ bare: true, repo: null, repos: ['mycodebox'], prompt: 'x' }), {});
});

test('the server asks the lane which repo the session is in, then appends the line or parks it as a note', () => {
  assert.match(src, /import \{ BARE_FLAGS, bareShip \} from '\.\/bare-mode\.js';/);
  assert.match(src, /repo = await integrationLane\.repoForCwd\(dir\)/);
  assert.match(src, /ship = bareShip\(\{ bare, repo, repos, prompt \}\);/);
  assert.match(src, /if \(ship\.prompt\) prompt = ship\.prompt;/);
  assert.match(src, /if \(ship\.note\) sessionNotes\.put\(real, 'bare-ship', ship\.note\);/);
});
