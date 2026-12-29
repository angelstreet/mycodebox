import test from 'node:test';
import assert from 'node:assert/strict';
import { createStrandedResume, isStranded } from '../resume-stranded.js';

const ID = 'af01e6e7-3418-4e84-b1bd-550a5c53ed70';
const DEAD = ['Resume this session with:', 'claude --resume af01e6e7-3', '418-4e84-b1bd-550a5c53ed70', 'u@box:~/x$ ', ''];

test('isStranded: the parked conversation on an empty prompt, wrapped id included', () => {
  assert.equal(isStranded(DEAD, ID), true);
  assert.equal(isStranded([...DEAD, 'u@box:~/x$ claude --res'], ID), false);   // typed, unsent
  assert.equal(isStranded(['u@box:~/x$'], ID), false);
});

test('a parked session left as a bare shell is resumed once it has settled', async () => {
  let t = 0, rec = { sessionId: ID };
  const calls = [];
  const r = createStrandedResume({
    parked: async () => rec, screen: async () => DEAD, childless: async () => true, account: async () => 'default',
    resume: async (n, a) => calls.push(['resume', n, a]), sendContinue: async (n) => calls.push(['continue', n]),
    isPaused: () => false, record: async () => {}, now: () => t,
  });
  assert.equal(await r.tick('S', { agent: 'bash' }), 'wait');
  t = 100_000;
  assert.equal(await r.tick('S', { agent: 'bash' }), 'resumed');
  assert.deepEqual(calls, [['resume', 'S', 'default'], ['continue', 'S']]);
  assert.equal(await r.tick('S', { agent: 'claude' }), 'none');
  rec = null;
  assert.equal(await r.tick('S', { agent: 'bash' }), 'none');   // a plain shell session is never touched
});

// 2026-12-30: a 40 min old timer from an earlier move made the helper kill a session that a move had just restored.
test('an agent seen in between restarts the settle time', async () => {
  let t = 0;
  const r = createStrandedResume({
    parked: async () => ({ sessionId: ID }), screen: async () => DEAD, childless: async () => true, account: async () => 'default',
    resume: async () => assert.fail('resumed at once'), sendContinue: async () => {}, isPaused: () => false, record: async () => {}, now: () => t,
  });
  assert.equal(await r.tick('S', { agent: 'bash' }), 'wait');
  r.forget('S');
  t = 40 * 60_000;
  assert.equal(await r.tick('S', { agent: 'bash' }), 'wait');
});
