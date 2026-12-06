// The closing check appends the shared seven-item list (closing review, Summary, leftovers); the status, bugs and goal checks name only
// their own missing field (owner-approved suggestion 1 of session harness, 2026-12-06: one turn went through the bug record and the goal
// check in a row, each pasting the whole list again). Before 2026-12-05 each check named only its piece and a session was sent back five
// times in a row, so the closing check keeps the whole list: one rewrite there answers every later check.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLOSING_ITEMS, closingChecklist, withChecklist } from '../closing-checklist.js';
import { goalQuestion, replyBounceMessage, fixFirstMessage } from '../goal-check.js';
import { closingReviewMessage, summaryMessage, leftoversMessage, evidenceGapMessage } from '../done-check.js';
import { doneWithOpenMessage, verificationMessage, doneButFailedMessage, proofWithoutEvidenceMessage, doneWithoutGoalMessage } from '../status-honesty.js';

test('the closing check carries the same seven-item checklist', () => {
  const block = closingChecklist();
  const messages = [
    // the closing-review push leaves out the bugs item it knows the done line already carries
    ['closing review', closingReviewMessage(), closingChecklist({ skip: ['bugs'] })],
    ['summary', summaryMessage(), block],
    ['leftovers', leftoversMessage(['a filed bug']), block],
  ];
  for (const [name, message, expected] of messages) assert.ok(message.includes(expected), `${name} carries the shared checklist`);
  assert.equal(CLOSING_ITEMS.length, 7);
  for (const re of [/STATUS:/, /`Summary:` block/, /`Verification:` block/, /`Suggestions:` block/, /closing review:/, /`bugs:/, /restatement of the goal/]) assert.match(block, re);
  assert.doesNotMatch(block, /no suggestions/);   // optional since 2026-12-06 (approved suggestion 3)
  assert.match(block, /ONE rewrite/);
  assert.doesNotMatch(block, /goal, closing and status checks/);   // the list is the closing check's alone since 2026-12-06
});

test('the status, bugs and goal checks name only their own missing field', () => {
  const block = closingChecklist();
  const messages = [
    ['goal question', goalQuestion('fix the thing')],
    ['goal reply bounce', replyBounceMessage('fix the thing', { missing: ['evidence'] })],
    ['goal fix-first', fixFirstMessage([{ id: 'bug-298c8750', why: 'other-area' }])],
    ['bug record', evidenceGapMessage({ releaseNote: [], bug: { ids: ['int-1a24b373e6901e90b'] } })],
    ['status open items', doneWithOpenMessage({ open: ['unverified: x'] })],
    ['status done but failed', doneButFailedMessage({ hits: [{ clause: 'the goal is not reached' }] })],
    ['status proof without evidence', proofWithoutEvidenceMessage({ claim: 'all green' })],
    ['status done without goal', doneWithoutGoalMessage({ missing: ['goal: achieved'] })],
    ['verification', verificationMessage({ problems: ['no `Verification:` block'], passed: 0, total: 1 }, ['the thing works'])],
  ];
  for (const [name, message] of messages) {
    assert.doesNotMatch(message, /Closing checklist/, `${name} does not paste the shared checklist`);
    assert.doesNotMatch(message, /ONE rewrite/, `${name} does not carry the closing checklist rule`);
  }
  assert.match(evidenceGapMessage({ releaseNote: [], bug: { ids: ['int-1a24b373e6901e90b'] } }), /Bug record: .*bugs: fixed/);
  assert.match(goalQuestion('fix the thing'), /Goal check:/);
  assert.match(doneWithOpenMessage({ open: ['unverified: x'] }), /Status check: done is only for a task with nothing open/);
});

test('the checklist leaves out the optional bugs field and says it is optional otherwise', () => {
  assert.doesNotMatch(closingChecklist({ skip: ['bugs'] }), /`bugs: fixed/);
  assert.match(closingChecklist({ skip: ['bugs'] }), /`Summary:` block/);
  assert.doesNotMatch(closingReviewMessage(), /`bugs: fixed/);
  assert.doesNotMatch(closingReviewMessage({ bugsMissing: true }), /`bugs: fixed/);
  assert.match(closingChecklist(), /`bugs: fixed <what> \| reported <id>` .*only when a bug was fixed or filed/);
  assert.equal(withChecklist('x', { skip: CLOSING_ITEMS.map((i) => i.key) }), 'x');
});
