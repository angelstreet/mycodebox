// A "Done when" list written on one line is stored as separate lines (2026-11-30). All wordings are fakes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { taskPartsOf, taskLinesOf } from '../goal-check.js';

test('a Done when list written on one line is stored as separate lines (2026-11-30: a tester could only pass or reopen all three at once)', () => {
  const want = ['the ask is accepted (tests for both).', 'the card no longer reads needs manager (tests).', 'merged and live.'];
  for (const p of [
    `Done when: 1. ${want[0]} 2. ${want[1]} 3. ${want[2]}`,
    `**Done when:** 1) ${want[0]} 2) ${want[1]} 3) ${want[2]}`,
    `Done when: (1) ${want[0]} (2) ${want[1]} (3) ${want[2]}`,
    `Done when:\n1. ${want[0]} 2. ${want[1]} 3. ${want[2]}\n\nTime box: 2 h`,
    `Done when: 1. ${want[0]} 2. the card no longer reads\n   needs manager (tests). 3. ${want[2]}`,
  ]) {
    assert.deepEqual(taskLinesOf(p), want, p);
    assert.deepEqual(taskPartsOf(p), want, p);
  }
  assert.deepEqual(taskLinesOf('Done when: 1. one; 2. two | 3. three'), ['one;', 'two', 'three']);
  // numbers that start no next item leave the line whole
  for (const one of [
    '1. the plan moves to phase 2. Then it is live.', '1. version 2.1 is installed.', '1. it passes. 3. is not the next number.',
    '1) it passes. 2. another style is no list.', 'the check returns 1. 2. is quoted.',
  ]) assert.deepEqual(taskLinesOf(`Done when: ${one}`), [one], one);
  // a list already on its own lines is read as before
  assert.deepEqual(taskLinesOf('Done when:\n1. first. 2. stays inside.\n2. second'), ['first. 2. stays inside.', 'second']);
});
