// One closing checklist (triage 2026-12-05, suggestions 1+2 from session too-ping-pong-duplicated): the goal check, the closing check and
// the status check all append the same list to a send-back, so the first message a session reads names every missing item and one rewrite
// answers them all. Before this, each check named only its own piece and the session was sent back five times in a row.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CLOSING_ITEMS, closingChecklist, withChecklist } from '../closing-checklist.js';
import { goalQuestion, replyBounceMessage } from '../goal-check.js';
import { closingReviewMessage, summaryMessage, leftoversMessage } from '../done-check.js';
import { doneWithOpenMessage, verificationMessage } from '../status-honesty.js';

test('the goal, closing and status checks all carry the same seven-item checklist', () => {
  const block = closingChecklist();
  const messages = [
    ['goal question', goalQuestion('fix the thing'), block],
    ['goal reply bounce', replyBounceMessage('fix the thing', { missing: ['evidence'] }), block],
    // the closing-review push leaves out the bugs item it knows the done line already carries
    ['closing review', closingReviewMessage(), closingChecklist({ skip: ['bugs'] })],
    ['summary', summaryMessage(), block],
    ['status open items', doneWithOpenMessage({ open: ['unverified: x'] }), block],
    ['verification', verificationMessage({ problems: ['no `Verification:` block'], passed: 0, total: 1 }, ['the thing works']), block],
    ['leftovers', leftoversMessage(['a filed bug']), block],
  ];
  for (const [name, message, expected] of messages) assert.ok(message.includes(expected), `${name} carries the shared checklist`);
  assert.equal(CLOSING_ITEMS.length, 7);
  for (const re of [/STATUS:/, /`Summary:` block/, /`Verification:` block/, /`Suggestions:` block/, /no suggestions/, /closing review:/, /`bugs:/, /restatement of the goal/]) assert.match(block, re);
  assert.match(block, /ONE rewrite/);
});

test('a checklist item the message already knows is satisfied is left out', () => {
  assert.doesNotMatch(closingChecklist({ skip: ['bugs'] }), /`bugs: none \| fixed/);
  assert.match(closingChecklist({ skip: ['bugs'] }), /`Summary:` block/);
  assert.doesNotMatch(closingReviewMessage(), /`bugs: none \| fixed/);
  assert.match(closingReviewMessage({ bugsMissing: true }), /`bugs: none \| fixed <what> \| reported <id>`/);
  assert.equal(withChecklist('x', { skip: CLOSING_ITEMS.map((i) => i.key) }), 'x');
});
