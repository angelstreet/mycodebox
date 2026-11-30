// A message that sends an approved suggestion back quotes the round's own "Done when" lines (2026-11-30: a session stated three lines where the
// stored round had one, and its done was refused).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sessionMessage, reconsideredMessage, roundStartedMessage, linesNote } from '../suggestion-triage.js';
import { createGoalStore, approvedRound, roundLinesOf } from '../goal-check.js';
import { verificationOf } from '../status-honesty.js';

const round = async (t, approved) => {
  const dir = mkdtempSync(join(tmpdir(), 'round-lines-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return approvedRound({ goals: createGoalStore({ stateDir: dir }), gate: { closedAt: async () => null, drop: async () => {} }, ledger: { newRound() {} }, name: 'zz-s', approved });
};

test('the quoted lines are the ones the done is checked against, an older unbuilt item included', async (t) => {
  const entry = await round(t, [{ n: 1, text: 'Add a switch: off by default.' }, { n: 3, text: 'List the exact lines.\nWith "Done when" words.' }]);
  const lines = roundLinesOf(entry);
  assert.equal(lines.length, 2);
  const note = linesNote(lines);
  assert.match(note, /exactly these 2 lines: 1\. suggestion 1 - Add a switch - off by default\./);
  assert.match(note, / 2\. suggestion 3 - List the exact lines\./);
  const done = (n) => `Verification:\n${Array.from({ length: n }, (_, k) => `${k + 1}. pass — test run`).join('\n')}\nSTATUS: done — built`;
  assert.equal(verificationOf(done(lines.length), entry.parts).ok, true);
  assert.equal(verificationOf(done(3), entry.parts).ok, false);
});

test('every approval message quotes them; none is added without a yes or without a round', async (t) => {
  const lines = roundLinesOf(await round(t, [{ n: 4, text: 'List the exact lines.' }]));
  const want = /"Done when" list of this round is exactly this line: 1\. suggestion 4 - List the exact lines\..*add, split or merge none/;
  assert.match(sessionMessage([{ n: 4, text: 'List the exact lines.', decision: 'yes' }], lines), want);
  assert.match(reconsideredMessage([{ n: 4, text: 'List the exact lines.' }], lines), want);
  assert.match(roundStartedMessage(lines), want);
  assert.doesNotMatch(sessionMessage([{ n: 4, text: 'a', decision: 'no' }], lines), /Done when/);
  assert.equal(linesNote([]), '');
  assert.deepEqual(roundLinesOf({ source: 'prompt', parts: ['a task line'] }), []);
  assert.deepEqual(roundLinesOf(null), []);
});
