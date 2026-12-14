// The harness's own closing checklist is not the session's Done-when list (owner-approved suggestion 1 of session agents_md, 2026-12-06).
// A check push typed into the pane became the session's prompt file, its numbered list was read as the "Done when" lines, and the
// closing check then sent a plain question back for a closing review and a Verification row per checklist item. A turn with no
// Done-when lines and no commit or integration id ends bare (the answer-only rule, DECISIONS "An answer-only turn ends").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskPartsOf, answerOnlyTurnOf, isChecklistParts, doneWhenParts, stripHarnessChecklist, createGoalStore, createGoalGate } from '../goal-check.js';
import { closingReviewMessage } from '../done-check.js';
import { closingGap } from '../scripts/closing-guard-hook.js';
import { tmp } from './helpers-tmp.js';
import { makeTmp } from '../scripts/tmp-mark.js';

const GOAL = 'obviously if agent return status:done and needto be corrected it meanss our agents.md is not clear enough ?';
// the closing-review push, with the shared checklist it appends (the bugs item is left out: the done line already carries it)
const PUSH = closingReviewMessage();
const ANSWER = 'The rule is not clear enough: the done line owes a closing review the check then asks for again.\n\nSTATUS: done — explained';
// the parts the polluted capture recorded (the labels of the checklist items)
const STORED_PARTS = ['one final STATUS', 'a Summary', 'a Verification', 'if you recommend an improvement, a Suggestions', 'closing review', 'a restatement of the goal in your own words, with the evidence for each part (the goal check reads this)'];

test('the harness checklist is not read as the Done-when lines', () => {
  assert.deepEqual(taskPartsOf(PUSH), [], 'a check push carries no Done-when line');
  assert.equal(stripHarnessChecklist(PUSH).includes('Closing checklist'), false);
  const brief = 'Goal: fix it\n\nDone when:\n1. the lease is released\n2. the test passes';
  assert.deepEqual(taskPartsOf(brief), ['the lease is released', 'the test passes'], 'a real Done-when list is still read');
});

test('the goal store records no Done-when lines for a prompt that carries the checklist', () => {
  const store = createGoalStore({ stateDir: tmp('goals-checklist-') });
  const entry = store.capture('s', `${GOAL}\n\n${PUSH}`, 'dashboard');
  assert.equal(entry.goal, GOAL);
  assert.deepEqual(entry.parts, []);
  assert.deepEqual(entry.lines, []);
});

test('a session whose Done-when lines are the checklist has none: the turn ends bare', () => {
  assert.equal(isChecklistParts(STORED_PARTS), true);
  assert.deepEqual(doneWhenParts(STORED_PARTS), []);
  assert.equal(answerOnlyTurnOf(ANSWER, { goal: GOAL, parts: STORED_PARTS }, null), true, 'no Done-when line, no commit: the closing check skips it');
  assert.equal(answerOnlyTurnOf(ANSWER, { goal: GOAL, parts: [] }, null), true);
  assert.equal(answerOnlyTurnOf(`${ANSWER}\n\nMerged as int-1a24cd3c4a5.`, { goal: GOAL, parts: STORED_PARTS }, null), false, 'an integration id reports work: the full block is owed');
  assert.equal(answerOnlyTurnOf(`${ANSWER}\n\nFixed, commit 3fa1004ab.`, { goal: GOAL, parts: STORED_PARTS }, null), false, 'a commit reports work');
  assert.equal(answerOnlyTurnOf(ANSWER, { goal: 'fix the lease catch-up', parts: [] }, null), false, 'a work goal still owes the closing block');
});

test('the Stop hook owes no Summary for such a turn', () => {
  assert.equal(closingGap(ANSWER, { goal: GOAL, parts: STORED_PARTS }, null), null);
  assert.equal(closingGap(ANSWER, { goal: GOAL, parts: STORED_PARTS }, GOAL), null);
  assert.ok(closingGap('Work.\nSTATUS: done — x', { goal: 'fix the lease catch-up', parts: [] }, null), 'a work turn still owes the Summary');
  assert.ok(closingGap('Work.\nSTATUS: done — x', { goal: GOAL, parts: STORED_PARTS }, 'Goal: fix the lease catch-up\n\nDone when:\n1. the lease is released'), 'a Done-when prompt still owes the Summary');
});

test('the goal check asks no question for such a turn', async () => {
  const gate = createGoalGate({
    stateDir: tmp('goal-checklist-'),
    goalOf: async () => GOAL,
    partsOf: async () => STORED_PARTS,
    touchedOf: async () => [],
  });
  const d = await gate.evaluate({ name: 'q', text: ANSWER, cwd: '/w/q', doneAt: 1 });
  assert.equal(d, null, 'no goal question: the answer is the result');
});

test('a goal entry stored with the checklist as its parts is read back with no Done-when parts (every reader)', async () => {
  const fs = await import('node:fs'); const os = await import('node:os'); const path = await import('node:path');
  const dir = makeTmp('gs-');
  fs.writeFileSync(path.join(dir, 'goals.json'), JSON.stringify({ a: { goal: 'is it clear enough ?', parts: STORED_PARTS, lines: STORED_PARTS } }));
  const store = createGoalStore({ stateDir: dir });
  assert.deepEqual([store.get('a').parts, store.get('a').lines, store.get('a').goal], [[], [], 'is it clear enough ?']);
});

test('a numbered list inside a pasted agent reply (followed by a STATUS line) is not the Done-when list (2026-12-14)', () => {
  const prompt = 'how to avoid our harness to be triggered here\n\nNext step\n1. Baseline: one script measures every platform\n2. Checklist and scoring: two shared lists\n\nSTATUS: done — plan merged';
  assert.deepEqual(taskPartsOf(prompt), []);
  assert.equal(taskPartsOf('fix the page\n1. add the button\n2. test it').length, 2, 'an owner list still counts');
});
