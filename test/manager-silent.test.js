// A needs-manager request stays open until the session sees an answer; after 5 minutes without one it reaches the owner (manager-silent.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import { statusOfText, needsManagerText, managerSilent, managerAnswered, silentReason, SILENT_MS } from '../manager-silent.js';
import { isOwnersTurn } from '../public/ask-model.js';

test('the last STATUS line of a reply is read; only needs-manager counts', () => {
  const t = 'Summary.\n\n  STATUS: needs-manager: run integrate request ccr-1 (docs + scripts) and the Atlas check\n';
  assert.deepEqual(statusOfText(t), { kind: 'needs-manager', text: 'run integrate request ccr-1 (docs + scripts) and the Atlas check' });
  assert.equal(needsManagerText(t), 'run integrate request ccr-1 (docs + scripts) and the Atlas check');
  assert.equal(needsManagerText('STATUS: needs-manager: a\nSTATUS: done — x'), null, 'the last STATUS wins');
  assert.equal(needsManagerText('no status here'), null);
  assert.equal(statusOfText('STATUS: waiting').kind, 'waiting');
});

test('silent: past 5 min, no manager message after the stop, no accepted final', () => {
  const stopAt = 1_000_000;
  assert.equal(managerSilent({ stopAt, now: stopAt + SILENT_MS - 1 }), false, 'inside the window');
  assert.equal(managerSilent({ stopAt, now: stopAt + SILENT_MS }), true);
  assert.equal(managerSilent({ stopAt, now: stopAt + SILENT_MS, answeredAt: stopAt + 1000 }), false, 'the manager typed to the session');
  assert.equal(managerSilent({ stopAt, now: stopAt + SILENT_MS, answeredAt: stopAt - 1000 }), true, 'an older message answers an older stop');
  assert.equal(managerSilent({ stopAt, now: stopAt + SILENT_MS, accepted: true }), false, 'an accepted final answers it');
  assert.equal(managerAnswered({ stopAt, answeredAt: 0 }), false);
  assert.match(silentReason('do the thing'), /^manager has not answered \(5 min\): do the thing$/);
});

test('the dashboard lists a silent needs-manager stop for the owner, and not one still inside the window', () => {
  const base = { state: 'done', managerStarted: true, stall: { case: 'needs_manager', status: 'needs-manager', escalatedTo: 'manager', question: 'run it' } };
  assert.equal(isOwnersTurn(base), false, 'the manager has it');
  assert.equal(isOwnersTurn({ ...base, stall: { ...base.stall, escalatedTo: 'owner', managerSilent: true } }), true, 'the manager was silent: NEEDS YOU');
  assert.equal(isOwnersTurn({ ...base, acceptedFinal: true, stall: { ...base.stall, escalatedTo: 'owner', managerSilent: true } }), false, 'a recorded final is not asked again');
});

import { readFileSync } from 'node:fs';
test('wiring: the manager view and the cloud cards use the silent rule, the cloud needs-manager event is recorded', () => {
  const man = readFileSync(new URL('../manager.js', import.meta.url), 'utf8'), srv = readFileSync(new URL('../server.js', import.meta.url), 'utf8');
  assert.match(man, /managerSilent\(\{ stopAt, now: Date\.now\(\), answeredAt: ans && ans\.by === 'manager' \? ans\.at : 0, accepted: finalAccepted\(name\) \}\)/);
  assert.match(man, /escalatedTo: 'owner', managerSilent: true/);
  assert.match(srv, /onNeedsManager: \(\{ session, text \}\) => managerEvents\.record\(\{ key: `\$\{session\}:needs-manager`/);
});
