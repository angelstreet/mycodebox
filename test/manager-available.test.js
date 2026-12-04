import { test } from 'node:test';
import assert from 'node:assert/strict';
import { managerAvailable } from '../manager-available.js';

const mk = (panes, paused = []) => managerAvailable({ names: () => ['manager'], panes: async () => new Map(panes), isPaused: (n) => paused.includes(n) });

test('a live, unpaused manager pane is available; paused, dead or missing is not', async () => {
  assert.equal(await mk([['manager', { dead: false }]])(), true);
  assert.equal(await mk([['manager', { dead: false }]], ['manager'])(), false);
  assert.equal(await mk([['manager', { dead: true }]])(), false);
  assert.equal(await mk([['other', { dead: false }]])(), false);
  assert.equal(await mk([])(), false);
});

test('a live manager quiet for longer than idleMs is unavailable; idleMs 0 or no stamp is not judged', async () => {
  const now = () => 10_000_000_000;
  const mkI = (winAct, idleMs) => managerAvailable({ names: ['manager'], panes: async () => new Map([['manager', { dead: false, winAct }]]), isPaused: () => false, idleMs, now });
  assert.equal(await mkI(now() / 1000 - 600, 3_600_000)(), true);
  assert.equal(await mkI(now() / 1000 - 4000, 3_600_000)(), false);
  assert.equal(await mkI(now() / 1000 - 4000, () => 3_600_000)(), false);
  assert.equal(await mkI(now() / 1000 - 4000, 0)(), true);
  assert.equal(await mkI(0, 3_600_000)(), true);
});
