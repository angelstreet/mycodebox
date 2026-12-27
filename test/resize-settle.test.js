import test from 'node:test';
import assert from 'node:assert/strict';
import { settlePane, parseSized } from '../resize-settle.js';

const clock = () => { let t = 0; return { now: () => t, sleep: async (ms) => { t += ms; } }; };
const run = (screen, c = clock()) => settlePane({ ...c, capture: async () => ({ pane: screen(c.now()), cols: 88, rows: 30 }) }).then((r) => ({ r, at: c.now() }));

test('the reflowed copy is skipped: the pane the app redrew is returned', async () => {
  const { r, at } = await run((t) => (t < 110 ? 'reflowed' : t < 150 ? 'half' : 'redrawn'));
  assert.equal(r.pane, 'redrawn');
  assert.ok(at < 300);
});
test('an app that never redraws is shown after maxMs', async () => {
  const { r, at } = await run(() => 'shell');
  assert.equal(r.pane, 'shell');
  assert.ok(at >= 700 && at < 800);
});
test('a failed capture keeps the last good one; none at all is null', async () => {
  let n = 0; const c = clock();
  assert.equal((await settlePane({ ...c, capture: async () => { if (n++) throw new Error('x'); return { pane: 'a' }; } })).pane, 'a');
  assert.equal(await settlePane({ ...clock(), capture: async () => { throw new Error('gone'); } }), null);
});
test('the size line is split from the text', () => {
  assert.deepEqual(parseSized('111|46\nline\n\n'), { cols: 111, rows: 46, pane: 'line\n\n' });
  assert.throws(() => parseSized('line\n'));
});
