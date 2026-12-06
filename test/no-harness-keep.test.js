// A session started without the harness (owner 2026-12-06) keeps the setting when it is parked and resumed, rotated or
// moved (approved suggestion 1, Opus triage 2026-12-06). parking.js owns the command flag; these assertions keep the
// server glue that marks the session again in place.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');

test('park puts the setting in the record; resume and a move mark the session again', () => {
  assert.match(src, /facts\.noHarness = sessionMeta\.noHarness\(name\);\s+\/\/ the parked record keeps it/);
  assert.match(src, /if \(r\.noHarness\) sessionMeta\.setNoHarness\(n\);/);
  assert.match(src, /if \(parked\.noHarness\) sessionMeta\.setNoHarness\(name\);/);
});

test('a rotation starts its successor without the harness', () => {
  assert.match(src, /const harnessless = sessionMeta\.noHarness\(name\);/);
  assert.match(src, /harnessless && provider === 'claude' \? \{ harness: false \}/);
});

test('a move onto a gateway seat starts Claude Code with --safe-mode', () => {
  assert.match(src, /const claudeCommand = parked\?\.noHarness \? `\$\{AGENT_CMDS\.claude\} --safe-mode` : AGENT_CMDS\.claude;/);
});
