// 2026-12-15: "STATUS: waiting: approval of <branch>" is the lane's AI reviewer reading the request. The dot read blue (done) because
// "approval" is an owner word; it reads working (green) now, and red only once the stop is needs-owner.
import test from 'node:test';
import assert from 'node:assert/strict';
import { displayState } from '../public/state.js';

const st = (stall) => ({ state: 'done', stall: { case: 'closing_wait', source: 'rule', no_status: false, ...stall } });

test('waiting: approval of <branch> reads working, not done', () => {
  assert.equal(displayState(st({ status: 'waiting', question: 'approval of feat/the-overlay-misalignment' })), 'working');
});

test('a wait that asks the owner for approval or a decision still does not turn green', () => {
  assert.notEqual(displayState(st({ status: 'waiting', question: 'your approval to delete the data' })), 'working');
  assert.notEqual(displayState(st({ status: 'waiting', question: 'approval of feat/x, owner decision needed' })), 'working');
});

test('needs-owner stays out of the green rule', () => {
  assert.notEqual(displayState(st({ status: 'needs-owner', question: 'approval of feat/x' })), 'working');
});
