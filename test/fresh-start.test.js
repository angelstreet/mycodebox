import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmp } from './helpers-tmp.js';
import { createFreshStart, isNewRequest, FRESH_START_CMD, FRESH_START_MIN_TOKENS } from '../fresh-start.js';

const quiet = { info() {}, error() {} };
const ASK = { by: 'owner', text: 'now do the radio wall' };
function make(over = {}) {
  const sent = [];
  const f = createFreshStart({ agentOf: async () => 'claude', contextOf: async () => 150000, send: async (n, t) => { sent.push([n, t]); }, log: quiet, ...over });
  return { f, sent };
}
test('an accepted done types nothing; the owner\'s next request compacts once, before it', async () => {
  const { f, sent } = make();
  assert.equal(f.accepted('s1', 1000), true);
  assert.equal(f.accepted('s1', 1000), false);   // the next tick, same done
  assert.deepEqual(sent, []);
  assert.equal(await f.beforeRequest('s1', ASK), true);
  assert.equal(await f.beforeRequest('s1', ASK), false);
  assert.equal(f.accepted('s1', 1000), false);   // the same done is not marked again
  assert.equal(f.accepted('s1', 2000), true);    // a later done turn is
  assert.equal(await f.beforeRequest('s1', ASK), true);
  assert.deepEqual(sent, [['s1', FRESH_START_CMD], ['s1', FRESH_START_CMD]]);
});
test('harness, lane and agent messages, slash commands and unmarked sessions never compact, and keep the mark', async () => {
  const { f, sent } = make();
  assert.equal(await f.beforeRequest('s', ASK), false);
  f.accepted('s', 1);
  for (const by of ['harness', 'integration', 'manager-agent', 'other-session', null]) assert.equal(await f.beforeRequest('s', { by, text: 'x' }), false);
  assert.equal(await f.beforeRequest('s', { by: 'owner', text: '/model' }), false);
  assert.deepEqual(sent, []);
  assert.equal(await f.beforeRequest('s', ASK), true);
  assert.equal(isNewRequest('owner', ' '), false);
});
test('the mark survives a restart; the older file format counts as handled', async () => {
  const stateDir = tmp('fresh-start');
  make({ stateDir }).f.accepted('s', 1);
  assert.equal(await make({ stateDir }).f.beforeRequest('s', ASK), true);
  assert.equal(await make({ stateDir }).f.beforeRequest('s', ASK), false);
  writeFileSync(join(stateDir, 'fresh-start.json'), JSON.stringify({ old: '5' }));
  const { f } = make({ stateDir });
  assert.equal(f.accepted('old', 5), false);
  assert.equal(await f.beforeRequest('old', ASK), false);
  assert.equal(f.accepted('old', 6), true);
});
test('small or unknown context, another agent, a busy session, dry and off type nothing; a failed send does not stop the request', async () => {
  for (const over of [{ contextOf: async () => FRESH_START_MIN_TOKENS }, { contextOf: async () => null }, { agentOf: async () => 'codex' }, { idleDone: () => false }, { mode: () => 'dry' }, { mode: () => 'off' }]) {
    const { f, sent } = make(over);
    f.accepted('s', 1);
    assert.equal(await f.beforeRequest('s', ASK), false);
    assert.deepEqual(sent, []);
  }
  const { f } = make({ send: async () => { throw new Error('pane gone'); } });
  f.accepted('s', 1);
  assert.equal(await f.beforeRequest('s', ASK), false);
});
