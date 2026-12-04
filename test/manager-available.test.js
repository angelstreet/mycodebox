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
