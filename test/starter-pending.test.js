// A stop routed to the session's starter is not lost (starter-pending.js, owner 2026-11-30): no answer in time, a failed delivery or a gone
// starter sends it on to today's route once, and the record survives a dashboard restart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStarterPending, STARTER_TIMEOUT_MS } from '../starter-pending.js';

const dir = mkdtempSync(join(tmpdir(), 'starter-pending-'));
test.after(() => rmSync(dir, { recursive: true, force: true }));
const MIN = 60_000;

test('no answer within the time out: due once, then never again; a new question starts its own clock', () => {
  let t = 1_000_000; const file = join(dir, 'a.json');
  const p = createStarterPending({ file, now: () => t });
  assert.equal(STARTER_TIMEOUT_MS, 30 * MIN);
  assert.equal(p.note('kid', 'lead', 's1').fresh, true);
  assert.equal(p.note('kid', 'lead', 's1').fresh, false, 'the same ask is typed once');
  t += 29 * MIN; assert.deepEqual(p.due(), []);
  t += 1 * MIN; assert.deepEqual(p.due(), [{ child: 'kid', starter: 'lead', why: 'the starter did not answer within 30 min' }]);
  assert.equal(p.markFellBack('kid', 'x'), true); assert.equal(p.markFellBack('kid', 'x'), false, 'recorded once');
  assert.equal(p.fellBack('kid'), true); assert.deepEqual(p.due(), []);
  assert.equal(p.note('kid', 'lead', 's1').fresh, false, 'the same ask never goes back to the starter');
  assert.equal(p.note('kid', 'lead', 's2').fresh, true, 'a new question goes to the starter again');
  assert.equal(p.fellBack('kid'), false); assert.deepEqual(p.due(), []);
});

test('a failed delivery or a gone starter is due at once; an answered child (cleared) is not', () => {
  let t = 5_000; const p = createStarterPending({ file: join(dir, 'b.json'), now: () => t });
  p.note('kid', 'lead', 's1'); p.note('other', 'boss', 's1'); p.note('third', 'lead', 's9');
  p.failed('kid');
  assert.deepEqual(p.due({ live: (n) => n !== 'boss' }).map((d) => [d.child, d.why]), [['kid', 'delivery to the starter failed'], ['other', 'the starter is gone']]);
  p.clear('third'); t += 31 * MIN;
  assert.deepEqual(p.due().map((d) => d.child), ['kid', 'other'], 'the cleared one is never due');
});

test('a restart keeps the record: the ask is not typed again and its clock is not reset', () => {
  let t = 10_000; const file = join(dir, 'c.json');
  createStarterPending({ file, now: () => t }).note('kid', 'lead', 's1');
  t += 20 * MIN;
  const after = createStarterPending({ file, now: () => t });   // the dashboard restarted
  assert.equal(after.note('kid', 'lead', 's1').fresh, false);
  assert.deepEqual(after.due(), []);
  t += 10 * MIN; assert.equal(after.due()[0]?.child, 'kid', '30 min after the first typing, not after the restart');
  after.markFellBack('kid', 'time out');
  assert.equal(createStarterPending({ file, now: () => t }).fellBack('kid'), true, 'fallen back stays fallen back');
});

test('the time out is a setting; a broken file starts empty', () => {
  let t = 0; const p = createStarterPending({ file: join(dir, 'd.json'), now: () => t, timeoutMs: () => 2 * MIN });
  p.note('kid', 'lead', 's'); t = 2 * MIN; assert.equal(p.due().length, 1);
  const bad = join(dir, 'e.json'); writeFileSync(bad, '{not json');
  assert.deepEqual(createStarterPending({ file: bad }).list(), {});
});
