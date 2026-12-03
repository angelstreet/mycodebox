// A newer Codex ends a turn with "  Worked for 7s • 17:33" (no rule) under an input box that is not drawn between rules. link2 (2026-12-03)
// wrote STATUS: needs-manager, stayed "idle" and the manager was never woken: no stop was recorded.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { classifyStall, endsHandedOver } from '../stall.js';
import { codexBoxStart } from '../codex-pane.js';

const PANE = ['• Verification:', '', '  1. pass — merge recorded at 0f7154a664c4.', '  2. not checked — running revision contains that merge.', '',
  '  STATUS: needs-manager: Verify the running revision contains the latest merge and reconcile integration int-1a23cf626d06d8276.', '',
  '  Worked for 7s • 17:33', '                                       ⚠ 5h limit: 15% left · resets at 17:47', '', '› Ask Codex to do anything', '',
  '  GPT-6.1-Sol low · ~/ghosty-sessions · Open links in new tabs', '  ← for agents · ? for shortcuts'];

test('the Codex box is cut before the hand-over check, and the stop is a needs-manager', () => {
  const end = codexBoxStart(PANE);
  assert.ok(end > 0);
  assert.equal(endsHandedOver(PANE), false, 'the whole pane ends on the box');
  assert.equal(endsHandedOver(PANE.slice(0, end)), true);
  assert.equal(classifyStall({ plain: PANE.slice(0, end), state: 'done' }).case, 'needs_manager');
});

test('server.js reads the rule-less Codex turn marker and cuts the box for codex panes', () => {
  const src = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  const re = new RegExp(src.match(/const TURN_DONE_RE = \/(.*)\/;/)[1]);
  assert.ok(re.test('  Worked for 7s • 17:33'));
  assert.ok(re.test('─ Worked for 1m 23s ───'));
  assert.match(src, /endsHandedOver\(agent === 'codex' \? plain\.slice\(0, end\) : plain\)/);
});
