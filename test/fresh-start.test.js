import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createFreshStart, FRESH_START_CMD, FRESH_START_MIN_TOKENS } from '../fresh-start.js';

const quiet = { info() {}, error() {} };
test('an accepted done compacts a Claude session once per done turn, and not again after a restart', async () => {
  const dir = tmp('fresh-start'), sent = [];
  const mk = () => createFreshStart({ stateDir: dir, agentOf: async () => 'claude', contextOf: async () => 150000, send: async (n, t) => sent.push([n, t]), log: quiet });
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
  const flaky = createFreshStart({ agentOf: async () => 'claude', contextOf: async () => 150000, send: async (n, t) => { if (fail) throw new Error('pane gone'); sent.push([n, t]); }, log: quiet });
  assert.equal(await flaky('f', 1), false);
  fail = false;
  assert.equal(await flaky('f', 1), true);
});
test('only a context over 100k tokens is compacted; an unknown size is retried on the next tick', async () => {
  const sent = [];
  let size = FRESH_START_MIN_TOKENS;
  const accepted = createFreshStart({ agentOf: async () => 'claude', contextOf: async () => size, send: async (n, t) => sent.push([n, t]), log: quiet });
  assert.equal(await accepted('small', 1), false);
  size = 55000;
  assert.equal(await accepted('small', 2), false);
  size = null;
  assert.equal(await accepted('unknown', 1), false);
  size = FRESH_START_MIN_TOKENS + 1;
  assert.equal(await accepted('unknown', 1), true);    // size known now: same done turn compacts
  assert.equal(await accepted('small', 2), false);     // a done already judged small stays as it is
  assert.deepEqual(sent, [['unknown', FRESH_START_CMD]]);
});
