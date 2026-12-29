// 2026-12-16: "STATUS: waiting: session table-rows-single-line to confirm it ships the Device Models rows" waits on another session,
// but "confirm" is an owner word, so the dot read blue (done). A wait on a named peer session reads working (green) now; a line that
// names the owner, a manager session or asks a question still goes through the owner-word rule.
import test from 'node:test';
import assert from 'node:assert/strict';
import { displayState } from '../public/state.js';
import { shownState } from '../public/ask-model.js';

const st = (stall) => ({ state: 'done', stall: { case: 'waiting_deploy', status: 'waiting', source: 'rule', no_status: false, ...stall } });

test('waiting: session <peer> to confirm ... reads working, not done', () => {
  assert.equal(displayState(st({ question: 'session table-rows-single-line to confirm it ships the Device Models rows' })), 'working');
  assert.equal(displayState(st({ question: 'on session table-rows-single-line to review its fix' })), 'working');
});

test('the sidebar recognizes a bare peer name without treating its review suffix as an owner request', () => {
  const shown = (question, peers) => shownState('demo', { demo: st({ question }), ...peers }, []);
  const peer = { 'parser-review': { state: 'working' } };
  const wait = 'parser-review to deploy its fix';
  assert.equal(shown(wait, peer), 'working');
  assert.equal(shown(wait, {}), 'waiting', 'an unrecognized wait is not shown as finished');
  assert.notEqual(shown('parser-review needs your approval', peer), 'working');
});

test('a wait that names the owner or asks a question is not a peer wait', () => {
  assert.notEqual(displayState(st({ question: 'your approval to delete the data' })), 'working');
  assert.notEqual(displayState(st({ question: 'session table-rows-single-line to confirm your decision' })), 'working');
  assert.notEqual(displayState(st({ question: 'session table-rows-single-line to confirm it ships?' })), 'working');
});

test('a manager session or a plain word after "session" stays with the owner-word rule', () => {
  assert.notEqual(displayState(st({ question: 'session manager-agent to review the change' })), 'working');
  assert.notEqual(displayState(st({ question: 'session confirm to review it' })), 'working');
});
