import test from 'node:test';
import assert from 'node:assert/strict';
import { oldestAsk, namesAsk, promptBlockBefore } from '../public/ask-place.js';

test('one Open for several questions starts at the oldest', () => {
  assert.equal(oldestAsk([{ id: 'Q9', at: '2030-01-01T10:00:00Z' }, { id: 'Q8', at: '2030-01-01T09:00:00Z' }]).id, 'Q8');
  assert.equal(oldestAsk(undefined), null);
});

test('a question is found by its whole id only', () => {
  assert.ok(namesAsk('refiled once as Q37, from here', 'Q37'));
  assert.ok(namesAsk('**Q37:** resolved', 'Q37'));
  assert.ok(!namesAsk('Q371 is another one, so is FAQ37', 'Q37'));
});

test('the search starts at the prompt the question came after, loading the older part when it is not on screen', () => {
  const prompts = [{ at: '2030-01-01T12:00:00Z', text: 'and later' }, { at: '2030-01-01T09:00:00Z', text: 'check the usage' }];   // newest first
  assert.equal(promptBlockBefore(prompts, ['check the usage', 'and later'], '2030-01-01T10:00:00Z'), 0);
  assert.equal(promptBlockBefore(prompts, ['and later'], '2030-01-01T10:00:00Z'), null);
  assert.equal(promptBlockBefore(prompts, ['and later'], '2030-01-01T08:00:00Z'), -1);
  assert.equal(promptBlockBefore([], ['x'], '2030-01-01T10:00:00Z'), -1);
});
