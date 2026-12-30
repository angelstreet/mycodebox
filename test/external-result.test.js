import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createExternalResult, externalResultText, cloudResultText, SEND_TRIES } from '../external-result.js';
import { classifyKey } from '../manager-events.js';
import { tmp } from './helpers-tmp.js';

const req = (o = {}) => ({ id: 'int-abc1', origin: 'external', externalLabel: 'mac-1', branch: 'claude/x', target: 'main', state: 'deployed', sha: 'a'.repeat(40), deployed: { version: 'v9', env: 'prod', scope: 'frontend' }, ...o });

test('text: id, label, branch, state, sha, deploy version, next step', () => {
  const t = externalResultText(req());
  for (const w of ['int-abc1', 'mac-1', 'claude/x', 'deployed', 'aaaaaaaaaaaa', 'v9', 'Next:']) assert.match(t, new RegExp(w));
  assert.match(externalResultText(req({ state: 'returned', reason: 'tests red' })), /fix it on the branch/);
  assert.equal(externalResultText(req({ state: 'running' })), null);
});

test('relay: file + manager event once per state; internal requests ignored', async () => {
  const stateDir = tmp('extres-'); const events = [];
  const x = createExternalResult({ stateDir, managerEvent: (e) => events.push(e) });
  assert.equal((await x.relay(req({ origin: undefined }))).relayed, false);
  assert.equal((await x.relay(req({ state: 'running' }))).relayed, false);
  assert.equal((await x.relay(req())).relayed, true);
  assert.equal((await x.relay(req())).dup, true);
  assert.equal(events.length, 1);
  assert.equal(classifyKey(events[0].key).kind, 'external-result');
  assert.match(readFileSync(join(stateDir, 'integration', 'external-results', 'int-abc1.txt'), 'utf8'), /deployed/);
  assert.equal((await x.relay(req({ state: 'returned', reason: 'r' }))).relayed, true, 'a later final state is relayed too');
});

test('sweep: owner push after 10 min without ack, once; ack stops it', async () => {
  const stateDir = tmp('extres-'); let t = Date.now(); const pushes = [];
  const x = createExternalResult({ stateDir, now: () => t, ownerPush: (i) => pushes.push(i) });
  await x.relay(req()); await x.relay(req({ id: 'int-abc2' }));
  assert.deepEqual(x.sweep(), [], 'too early');
  assert.equal(x.ack('int-abc2'), true);
  t += 11 * 60000;
  assert.deepEqual(x.sweep(), ['int-abc1']);
  assert.deepEqual(x.sweep(), [], 'pushed once');
  assert.equal(pushes.length, 1); assert.equal(pushes[0].priority, 'high');
  assert.equal(x.ack('nope'), false);
  assert.ok(existsSync(join(x.dir, 'int-abc1.pushed')));
});

const cloudReq = (o = {}) => req({ externalLabel: 'cloud-fix-a', branch: 'claude/fix-a', ...o });

test('cloud text: the state and what to do; a return carries reason and output; none for a Mac or a cancelled request', () => {
  assert.match(cloudResultText(cloudReq()), /claude\/fix-a: deployed at aaaaaaaaaaaa[\s\S]*Nothing left to do/);
  const back = cloudResultText(cloudReq({ state: 'returned', reason: 'tests red', tail: 'not ok 3' }));
  assert.match(back, /tests red[\s\S]*not ok 3[\s\S]*push the same branch/);
  assert.doesNotMatch(back, /integrate request/);
  assert.equal(cloudResultText(req()), null);
  assert.equal(cloudResultText(cloudReq({ state: 'cancelled' })), null);
});

test('a cloud result goes to its session once, also after a restart, and not to the manager', async () => {
  const stateDir = tmp('extres-'); const events = [], sends = [];
  const make = () => createExternalResult({ stateDir, managerEvent: (e) => events.push(e), cloudSend: async (label, text) => { sends.push([label, text]); } });
  await make().relay(cloudReq());
  const x = make();   // the deploy restarted the service before anything was sent
  assert.deepEqual(await x.deliver(), ['int-abc1']);
  assert.deepEqual(await x.deliver(), []);
  assert.equal(sends.length, 1); assert.equal(sends[0][0], 'fix-a');
  assert.equal(events.length, 0);
  await x.relay(req({ id: 'int-mac1' }));
  assert.deepEqual(await x.deliver(), []);
  assert.equal(events.length, 1, 'a Mac result still goes to the manager');
});

test('a cloud send that keeps failing stops after a few tries and the owner is pushed', async () => {
  const stateDir = tmp('extres-'); let t = Date.now(), n = 0; const pushes = [];
  const x = createExternalResult({ stateDir, now: () => t, ownerPush: (i) => pushes.push(i), cloudSend: async () => { n++; throw new Error('no cloud card'); } });
  await x.relay(cloudReq());
  for (let i = 0; i < SEND_TRIES + 2; i++) await x.deliver();
  assert.equal(n, SEND_TRIES);
  t += 11 * 60000;
  assert.deepEqual(x.sweep(), ['int-abc1']);
});

test('a returned cloud request the lane closes as cancelled after its fix merged alerts nobody', async () => {
  const stateDir = tmp('extres-'); let t = Date.now(); const events = [], pushes = [], sends = [];
  const x = createExternalResult({ stateDir, now: () => t, managerEvent: (e) => events.push(e), ownerPush: (i) => pushes.push(i), cloudSend: async (l) => { sends.push(l); } });
  await x.relay(cloudReq({ state: 'returned', reason: 'conflict' }));
  await x.deliver();
  await x.relay(cloudReq({ state: 'cancelled' }));
  await x.deliver();
  t += 11 * 60000;
  assert.deepEqual(x.sweep(), []);
  assert.deepEqual([sends.length, events.length, pushes.length], [1, 0, 0]);
});
