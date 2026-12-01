// Owner 2026-12-01: a session stopped on `STATUS: waiting: ... Q373` (a question for the owner) never showed in Needs you: the stop read as a
// lane/deploy wait. stall.js now makes it owner_decision and ask-model.js isOwnersTurn counts it. All names are fakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { isOwnersTurn } from '../public/ask-model.js';
import { waitsOnOwnerQuestion } from '../stall.js';

const stop = (status, c, extra = {}) => ({ state: 'done', stall: { status, case: c, question: 'x', ...extra } });

test('waiting on an owner question is the owner\'s turn; a lane or deploy wait is not', () => {
  assert.equal(isOwnersTurn(stop('waiting', 'owner_decision')), true);
  assert.equal(isOwnersTurn(stop('waiting', 'waiting_deploy')), false);
  assert.equal(isOwnersTurn({ ...stop('waiting', 'owner_decision'), managerStarted: true }), false);   // the manager answers its own sessions
});
test('waitsOnOwnerQuestion', () => {
  assert.equal(waitsOnOwnerQuestion('owner answer on Q373'), true);
  assert.equal(waitsOnOwnerQuestion("owner's decision"), true);
  assert.equal(waitsOnOwnerQuestion('integration int-1a2b for Q373'), false);
  assert.equal(waitsOnOwnerQuestion('the CI run'), false);
});
