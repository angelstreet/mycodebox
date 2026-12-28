// The brief of a fresh suggestion builder names its work on the dashboard (2026-12-28: cpu-usage-diagnosis-sug3503 showed the owner
// "Build the improvement suggestions approved for ..." and "Built, tested, merged", never the OCR change).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { builderBrief } from '../suggestion-builder.js';
import { handOverOpen } from '../final-accept.js';
import { taskPartsOf } from '../goal-check.js';
import { goalOf } from '../status-honesty.js';

const OCR = 'In VirtualPyTest: use tesserocr with German + English for line reads, and RapidOCR only when a read is uncertain.';
const open = ['leftovers: placer restart after deploy', 'unverified: the live cap, until that restart'];

test('the goal and every progress label say what the work is', () => {
  const text = builderBrief({ name: 'cpu-usage-diagnosis', items: [{ n: 2, text: OCR }], openLines: handOverOpen({ open, fresh: 'x-sug1', taken: 1 }).lines });
  assert.match(goalOf(text), /tesserocr/);
  const parts = taskPartsOf(text);
  assert.equal(parts.length, 3);
  assert.match(parts[0], /tesserocr/);
  assert.match(parts[1], /placer restart/);
  assert.match(parts[2], /live cap/);
  assert.match(text, /^Time box: 2 h$/m);
});

test('several long items stay short in the goal and whole on their own line; no hand-over is fine', () => {
  const items = [1, 2, 3].map((n) => ({ n, text: `item${n} ${'word '.repeat(50)}` }));
  const text = builderBrief({ name: 's', items });
  const goal = goalOf(text);
  for (const n of [1, 2, 3]) assert.match(goal, new RegExp(`item${n}`));
  assert.ok(goal.length < 300, String(goal.length));
  assert.equal(taskPartsOf(text).length, 3);
});
