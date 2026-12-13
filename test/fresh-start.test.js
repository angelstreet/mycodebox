import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createFreshStart, FRESH_START_CMD } from '../fresh-start.js';

const quiet = { info() {}, error() {} };
test('an accepted done compacts a Claude session once per done turn, and not again after a restart', async () => {
  const dir = tmp('fresh-start'), sent = [];
  const mk = () => createFreshStart({ stateDir: dir, agentOf: async () => 'claude', send: async (n, t) => sent.push([n, t]), log: quiet });
  const accepted = mk();
  assert.equal(await accepted('s1', 1000), true);
  assert.equal(await accepted('s1', 1000), false);   // the next tick, same done
  assert.equal(await mk()('s1', 1000), false);       // a restarted server remembers it
  assert.equal(await accepted('s1', 2000), true);    // a later done turn
  assert.deepEqual(sent, [['s1', FRESH_START_CMD], ['s1', FRESH_START_CMD]]);
});
test('other agents, dry and off modes type nothing; a failed send is retried on the next tick', async () => {
  const sent = [];
  const send = async (n, t) => sent.push([n, t]);
  assert.equal(await createFreshStart({ agentOf: async () => 'codex', send, log: quiet })('c', 1), false);
  assert.equal(await createFreshStart({ agentOf: async () => 'claude', send, mode: () => 'dry', log: quiet })('d', 1), false);
  assert.equal(await createFreshStart({ agentOf: async () => 'claude', send, mode: () => 'off', log: quiet })('o', 1), false);
  assert.deepEqual(sent, []);
  let fail = true;
  const flaky = createFreshStart({ agentOf: async () => 'claude', send: async (n, t) => { if (fail) throw new Error('pane gone'); sent.push([n, t]); }, log: quiet });
  assert.equal(await flaky('f', 1), false);
  fail = false;
  assert.equal(await flaky('f', 1), true);
});
