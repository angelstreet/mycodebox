import test from 'node:test';
import assert from 'node:assert/strict';
import { holderOf, labelLease } from '../lease-labels.js';
import { namesFrom, createDeviceNameStore } from '../vpt-device-names.js';
import { shortResource, leaseHolders } from '../public/platforms.js';

test('holder: a session or scheduled run is its agent without the prefix', () => {
  assert.equal(holderOf({ agent: 'codebox:alpha', purpose: 'a run' }), 'alpha');
  assert.equal(holderOf({ agent: 'deployment:Hourly (X)' }), 'Hourly (X)');
});

test('holder: a deploy lease names the session(s) that asked for that deploy', () => {
  const l = { agent: 'manager:deploy', system: true, deploy_id: 'd1', purpose: 'deploy d1' };
  assert.equal(holderOf(l, { laneRequests: [{ id: 'i1', session: 'alpha', deployId: 'd1' }, { id: 'i2', session: 'beta', deployId: 'd1' }] }), 'alpha, beta');
  assert.equal(holderOf(l, { deploys: [{ id: 'd1', agent: 'codebox:gamma' }] }), 'gamma');
  assert.equal(holderOf(l, { deploys: [{ id: 'd1', agent: 'integration:i9' }], laneRequests: [{ id: 'i9', session: 'delta' }] }), 'delta');
  assert.equal(holderOf(l), 'deploy');
});

test('device name: added by host/device and shown instead of the id; unknown keeps the id', () => {
  const names = namesFrom({ hosts: [{ host_name: 'vpt-lab', devices: [{ device_id: 'host', device_name: 'lab_Host' }, { device_id: 'device6', device_name: 'Phone A' }] }] });
  assert.deepEqual(names, { 'vpt-lab/device6': 'Phone A' });
  const l = labelLease({ env: 'e', resource: 'vpt-lab/device6', agent: 'codebox:alpha' }, { names });
  assert.equal(shortResource(l), 'lab/Phone A');
  assert.equal(shortResource({ env: 'e', resource: 'vpt-lab/device7' }), 'lab/device7');
  assert.equal(leaseHolders([l, l, { agent: 'codebox:beta' }]), 'alpha · beta');
});

test('device names store: merges the servers; a failing one keeps its earlier names', async () => {
  let down = false, t = 0;
  const fetchFn = async (url) => {
    const a = url.startsWith('https://a.example');
    if (a && down) throw new Error('down');
    return { ok: true, json: async () => ({ hosts: [{ host_name: a ? 'ha' : 'hb', devices: [{ device_id: 'device1', device_name: a ? 'A' : 'B' }] }] }) };
  };
  const s = createDeviceNameStore({ origins: ['https://a.example', 'https://b.example/x', ''], apiKey: 'fake', fetchFn, now: () => t, ttlMs: 10, errorTtlMs: 10 });
  await s.refresh();
  assert.deepEqual(s.peek(), { 'ha/device1': 'A', 'hb/device1': 'B' });
  down = true; t = 100;
  await s.refresh();
  assert.deepEqual(s.peek(), { 'ha/device1': 'A', 'hb/device1': 'B' });
});

test('question: names its origin session, and writes a recommendation only when no option carries it', async () => {
  const { askSummary, askLine } = await import('../public/manager-ask.js');
  const a = { id: 'Q1', session: 'manager:alpha', source: 'alpha', question: 'q?', options: ['1 yes', '2 no'], recommendation: '1 - safe' };
  assert.equal(askSummary(a).from, 'alpha');
  assert.equal(askSummary(a).what, 'q?');
  assert.equal(askSummary(a).note, '');
  assert.ok(askLine(a).startsWith('alpha \u00b7 Q1'));
  assert.equal(askSummary({ id: 'Q2', session: 'beta', question: 'q?' }).from, 'beta');
  assert.equal(askSummary({ id: 'Q3', session: 'manager', question: 'q?', recommendation: 'wait a day' }).from, '');
  assert.equal(askSummary({ id: 'Q3', session: 'manager', question: 'q?', recommendation: 'wait a day' }).note, 'wait a day');
});
