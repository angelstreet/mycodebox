// An approval hold the owner still has to answer stays on the Integration page and in `integrate status`
// after it has fallen outside the latest-N list. The shape is the virtualpytest hold int-1a2462147d4a10006
// (branch cloud-tv-cockpit-live-tv): returned, needs_approval, expired to the owner at 13:45 Europe/Paris
// on 5 Dec 2026. A newer request of the same branch supersedes it; a cancelled one does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIntegrationLane } from '../integration-lane.js';
import { createIntegrationRoutes } from '../integration-routes.js';
import { isLoopback } from '../reporter.js';
import { tmp } from './helpers-tmp.js';
import { viewHtml, actionRequest, tap, awaitingAnswer } from '../public/integration-view.js';

const SHA = 'a'.repeat(40);
const AT = '2026-12-05T12:45:00.000Z'; // 13:45 Europe/Paris
const HOLD_ID = 'int-1a2462147d4a10006';
const NOW = Date.parse('2026-12-05T18:00:00.000Z');

function hold(over = {}) {
  return {
    id: HOLD_ID, seq: 1, repo: 'virtualpytest', branch: 'cloud-tv-cockpit-live-tv', target: 'main',
    state: 'returned', outcome: 'needs_approval', branchSha: SHA, needsOwner: true, ownerApprovable: true,
    ownerEscalated: { at: AT, mins: 30, sha: SHA },
    realert: { n: 1, stop: 'expired to owner', at: AT },
    askedAt: '2026-12-05T12:15:00.000Z', reason: 'needs owner approval: touches critical paths',
    session: 'cloud-session', createdAt: '2026-12-05T12:00:00.000Z', updatedAt: AT, endedAt: AT, steps: [],
    ...over,
  };
}
const managerHold = {
  id: 'int-mgr-hold', seq: 2, repo: 'virtualpytest', branch: 'manager-hold', target: 'main',
  state: 'returned', outcome: 'needs_approval', branchSha: 'c'.repeat(40),
  askedAt: AT, reason: 'needs manager approval: infra paths',
  session: 'agent', createdAt: AT, updatedAt: AT, endedAt: AT, steps: [],
};
function newer(n, over = {}) {
  return {
    id: `int-new-${n}`, seq: 10 + n, repo: 'virtualpytest', branch: `other-${n}`, target: 'main',
    state: 'returned', outcome: 'tests_red', reason: 'tests red',
    createdAt: AT, updatedAt: AT, endedAt: AT, steps: [], ...over,
  };
}
const buried = () => [hold(), managerHold, ...Array.from({ length: 12 }, (_, i) => newer(i))];

function boot(rows) {
  const stateDir = tmp('open-holds-');
  mkdirSync(join(stateDir, 'integration'), { recursive: true });
  writeFileSync(join(stateDir, 'integration', 'requests.jsonl'), `${rows.map((r) => JSON.stringify(r)).join('\n')}\n`);
  const lane = createIntegrationLane({ stateDir, config: { repos: {} }, pollMs: 60_000, log: () => {} }).start();
  return { lane, stop: () => { lane.stop(); } };
}

test('list keeps an expired-to-owner hold and an open manager hold past the latest-10 cutoff', () => {
  const { lane, stop } = boot(buried());
  try {
    const list = lane.list({ limit: 10 });
    const ids = list.map((r) => r.id);
    assert.ok(ids.includes(HOLD_ID), ids.join(','));
    assert.ok(ids.includes('int-mgr-hold'));
    assert.equal(list.length, 12, 'the 10 newest plus the two holds the cutoff dropped');
    const got = list.find((r) => r.id === HOLD_ID);
    assert.equal(got.state, 'returned');
    assert.equal(got.outcome, 'needs_approval');
    assert.equal(got.needsOwner, true);
    assert.equal(got.ownerApprovable, true);
    assert.equal(got.branch, 'cloud-tv-cockpit-live-tv');
    assert.equal(got.realert.stop, 'expired to owner');
    const mgr = list.find((r) => r.id === 'int-mgr-hold');
    assert.equal(mgr.ownerApprovable, true);
    assert.notEqual(mgr.needsOwner, true);
    assert.deepEqual(lane.list({ state: 'queued', limit: 50 }).map((r) => r.id), []);
    assert.deepEqual(lane.list({ state: 'merged', limit: 50 }).map((r) => r.id), []);
    const returned = lane.list({ state: 'returned', limit: 10 }).map((r) => r.id);
    assert.ok(returned.includes(HOLD_ID) && returned.includes('int-mgr-hold'));
  } finally { stop(); }
});

test('a newer request of the branch supersedes the hold; a cancelled one does not', () => {
  const replaced = boot([hold(), newer(0, { branch: 'cloud-tv-cockpit-live-tv', state: 'merged', outcome: null }), ...Array.from({ length: 12 }, (_, i) => newer(i + 1))]);
  try {
    assert.equal(replaced.lane.list({ limit: 10 }).some((r) => r.id === HOLD_ID), false);
    const gone = replaced.lane.get(HOLD_ID);
    assert.equal(gone.ownerApprovable, false);
    assert.equal(gone.needsOwner, false);
  } finally { replaced.stop(); }
  const cancelled = boot([hold(), newer(0, { branch: 'cloud-tv-cockpit-live-tv', state: 'cancelled', outcome: 'superseded' }), ...Array.from({ length: 12 }, (_, i) => newer(i + 1))]);
  try {
    const got = cancelled.lane.list({ limit: 10 }).find((r) => r.id === HOLD_ID);
    assert.ok(got);
    assert.equal(got.needsOwner, true);
    assert.equal(got.ownerApprovable, true);
  } finally { cancelled.stop(); }
});

test('integrate status (the list route) prints the hold past limit=10', async () => {
  const { lane, stop } = boot(buried());
  const routes = createIntegrationRoutes({ lane, stateDir: tmp('open-holds-routes-'), isLoopback, reporterOk: () => true });
  const server = http.createServer((req, res) => { routes.handle(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const headers = { 'x-ghosty-reporter-token': 'rep-token-0123456789abcdef' };
    const json = await (await fetch(`${base}/api/integration/requests?limit=10`, { headers })).json();
    assert.equal(json.requests.find((r) => r.id === HOLD_ID).needsOwner, true);
    const kv = await (await fetch(`${base}/api/integration/requests?limit=10&format=kv`, { headers })).text();
    assert.match(kv, new RegExp(`${HOLD_ID} returned virtualpytest cloud-tv-cockpit-live-tv \\(cloud-session\\) · needs you`));
    assert.match(kv, /int-mgr-hold returned virtualpytest manager-hold \(agent\) · waiting for approval/);
  } finally { server.close(); stop(); }
});

test('the Integration page keeps the exact record in needs you, with approve, past the results limit', () => {
  const fresh = Array.from({ length: 12 }, (_, i) => ({
    id: `int-new-${i}`, repo: 'virtualpytest', branch: `other-${i}`, target: 'main', state: 'returned', outcome: 'tests_red',
    reason: 'tests red', endedAt: new Date(Date.parse(AT) + (i + 1) * 60_000).toISOString(), updatedAt: AT,
  }));
  const html = viewHtml({ requests: [...fresh, hold()] }, { now: NOW, limit: 8 });
  const [waiting, results] = html.split('recent results');
  assert.match(waiting, /needs you \(1\)/);
  assert.match(waiting, new RegExp(`data-iv-approve="${HOLD_ID}"`));
  assert.match(waiting, /data-iv-sha="a{40}"/);
  assert.match(waiting, /cloud-tv-cockpit-live-tv/);
  assert.doesNotMatch(results, new RegExp(HOLD_ID), 'the results limit does not carry the hold');
  const focused = viewHtml({ requests: [hold()] }, { now: NOW, focus: HOLD_ID });
  assert.match(focused, /needs you/);
  assert.match(focused, new RegExp(`data-iv-approve="${HOLD_ID}"`));
  const mgr = viewHtml({ requests: [...fresh, managerHold] }, { now: NOW, limit: 8 });
  assert.match(mgr, /waiting for approval \(1\)/);
  assert.match(mgr, /data-iv-approve="int-mgr-hold"/);
  assert.doesNotMatch(mgr, /needs you/);
  const raw = { id: 'int-raw', repo: 'virtualpytest', branch: 'raw-b', target: 'main', state: 'returned', outcome: 'needs_approval', branchSha: SHA, endedAt: '2026-12-01T00:00:00.000Z' };
  assert.match(viewHtml({ requests: [...fresh, raw] }, { now: NOW, limit: 8 }), /data-iv-approve="int-raw"/);
  const expired = { id: 'int-exp', repo: 'virtualpytest', branch: 'exp-b', target: 'main', state: 'returned', outcome: 'needs_approval', branchSha: SHA, ownerEscalated: { at: AT }, realert: { stop: 'expired to owner', at: AT }, endedAt: AT };
  assert.match(viewHtml({ requests: [...fresh, expired] }, { now: NOW, limit: 8 }), /needs you \(1\)[\s\S]*data-iv-approve="int-exp"/);
  const superseded = { ...hold(), ownerApprovable: false, needsOwner: false };
  assert.doesNotMatch(viewHtml({ requests: [...fresh, superseded] }, { now: NOW, limit: 8 }), /data-iv-approve/);
});

test('held requests offer a two-tap decline in the list and focused view', () => {
  const data = { requests: [hold(), managerHold] };
  for (const focus of [null, HOLD_ID, managerHold.id]) {
    const id = focus || HOLD_ID;
    const html = viewHtml(data, { now: NOW, focus });
    assert.match(html, new RegExp(`data-iv-cancel="${id}">[\\s\\S]*? decline</button>`));
    assert.match(html, new RegExp(`data-iv-approve="${id}"`));
    const armed = viewHtml(data, { now: NOW, focus, armed: id });
    assert.match(armed, /tap again to decline/);
    assert.doesNotMatch(armed, /tap again to approve/);
  }
  assert.deepEqual(tap(null, HOLD_ID), { arm: HOLD_ID, fire: null });
  assert.deepEqual(tap(HOLD_ID, HOLD_ID), { arm: null, fire: HOLD_ID });
  assert.deepEqual(actionRequest(HOLD_ID), { url: `/api/integration/requests/${HOLD_ID}/cancel`, body: {} });
  for (const state of ['running', 'merged', 'deployed', 'returned_after_deploy', 'cancelled']) {
    const html = viewHtml({ requests: [hold({ state, needsOwner: false, ownerApprovable: false })] }, { now: NOW, focus: HOLD_ID });
    assert.doesNotMatch(html, /data-iv-cancel/);
  }
});

test('dashboard decline cancels a held return and removes its approval controls', async () => {
  const { lane, stop } = boot([hold()]);
  const routes = createIntegrationRoutes({ lane, stateDir: tmp('decline-hold-routes-'), isLoopback, reporterOk: () => false });
  const server = http.createServer((req, res) => { routes.handle(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = actionRequest(HOLD_ID);
    const send = (origin) => fetch(`${base}${request.url}`, {
      method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(request.body),
    });
    assert.equal((await send('https://other.invalid')).status, 403);
    assert.equal(lane.get(HOLD_ID).state, 'returned');
    const response = await send(base);
    assert.equal(response.status, 200);
    const { request: declined } = await response.json();
    assert.equal(declined.state, 'cancelled');
    assert.equal(awaitingAnswer(declined), false);
    const html = viewHtml({ requests: lane.list() }, { now: NOW, focus: HOLD_ID });
    assert.doesNotMatch(html, /data-iv-approve|data-iv-cancel/);
    assert.match(html, /nothing was merged/);
  } finally { server.close(); stop(); }
});
