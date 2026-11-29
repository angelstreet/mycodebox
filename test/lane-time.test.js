// scripts/lane-time.mjs: a request resumed after a restart counts from its last turn (the last run of steps starts with fetch).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { turnStart } from '../scripts/lane-time.mjs';

test('turn start: the first start, or the last run for a resumed request', () => {
  const steps = [{ name: 'fetch', startedAt: 'T01' }, { name: 'test', startedAt: 'T02' }, { name: 'ui-review', startedAt: 'T03' },
    { name: 'fetch', startedAt: 'T12' }, { name: 'fetch', startedAt: 'T13' }, { name: 'push', startedAt: 'T14' }];
  assert.equal(turnStart({ startedAt: 'T00', steps, pushAt: 'T15' }), 'T00');
  assert.equal(turnStart({ startedAt: 'T00', resumed: 1, steps, pushAt: 'T15' }), 'T12');
  assert.equal(turnStart({ startedAt: 'T00', resumed: 1, steps, pushAt: 'T05' }), 'T01');
});
