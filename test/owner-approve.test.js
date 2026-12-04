// The owner approves a held request from the dashboard: that commit only, and no agent can use the route.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIntegrationLane } from '../integration-lane.js';
import { createIntegrationRoutes } from '../integration-routes.js';
import { createPeerSession } from '../peer-session.js';
import { hashToken } from '../lease-routes.js';
import { isLoopback } from '../reporter.js';
import { viewHtml, approveRequest } from '../public/integration-view.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const REPORTER = 'rep-token-0123456789abcdef', MANAGER = 'manager-token-0123456789abcdef';
// owner 2026-12-04: an agent's own request merges without a manager, so the requests the owner still holds are the destructive
// migrations (the owner-only floor) and the cloud branches. This file is the first one: the owner alone may release it.
const infra = { 'scripts/update_core.sh': 'echo\n' };
const destructive = { 'db/migrations/004.sql': 'ALTER TABLE tasks DROP COLUMN name;\n' };

async function boot(w, test_, cfg = {}, extra = {}) {
  const stateDir = tmp('lane-owner-');
  mkdirSync(join(stateDir, 'leases'));
  writeFileSync(join(stateDir, 'leases', 'clients.json'), JSON.stringify({ clients: [{ name: 'mgr', sha256: hashToken(MANAGER), exemptAgents: [], integrate: true, manager: true }] }));
  const items = [], decisions = [];
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg(cfg) } }, notify: () => {}, managerItem: (it) => items.push(it), journal: (d) => decisions.push(d),
    managerSessions: () => ['manager'], ...extra, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) }).start();
  const peer = { session: null, fails: false };
  const routes = createIntegrationRoutes({ lane, stateDir, isLoopback, reporterOk: (t) => t === REPORTER, ownAddresses: () => ['192.0.2.7'],
    peerSession: async () => { if (peer.fails) throw new Error('ss failed'); return peer.session; } });
  const server = http.createServer((req, res) => { routes.handle(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  // node's fetch drops Sec-Fetch-* and Origin rules vary, so the browser's headers go through http.request
  const post = (id, body, headers) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: server.address().port, method: 'POST', path: `/api/integration/requests/${id}/owner-approve`,
      headers: { 'content-type': 'application/json', ...headers } }, (res) => {
      let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve({ status: res.statusCode, json: JSON.parse(t) }));
    });
    req.on('error', reject); req.end(JSON.stringify(body));
  });
  // the owner's browser as Tailscale Serve hands it on: local socket, marked as forwarded from another machine
  const browser = { 'sec-fetch-site': 'same-origin', 'user-agent': 'Mozilla/5.0 (iPhone) Safari', 'x-forwarded-for': '192.0.2.50' };
  const held = async (branch = 'infra', files = destructive, more = {}) => {
    w.branch(branch, files);
    const r = await lane.wait(lane.enqueue({ repo: 'env-a', branch, session: 'worker', ...more }).id, 30000);
    assert.equal(r.outcome, 'needs_approval', JSON.stringify(r));
    return r;
  };
  test_.after(() => { lane.stop(); server.close(); });   // a failed assertion must not leave the server holding the run open
  return { lane, post, browser, peer, held, items, decisions };
}

test('agents are refused; the owner approves the held commit, which merges as approved by owner', async (tc) => {
  const w = makeWorld(); const t = await boot(w, tc);
  const h = await t.held();
  assert.equal(h.ownerApprovable, true);
  const body = { sha: h.branchSha }, before = w.main();
  const refused = async (headers, why) => {
    const r = await t.post(h.id, body, headers);
    assert.equal(r.status, 403, `${why}: ${JSON.stringify(r.json)}`);
  };
  await refused({}, 'curl with no browser signal');
  await refused({ authorization: `Bearer ${MANAGER}` }, 'manager client');
  await refused({ ...t.browser, authorization: `Bearer ${MANAGER}` }, 'manager client with browser headers');
  await refused({ ...t.browser, 'x-ghosty-reporter-token': REPORTER }, 'reporter token');
  await refused({ ...t.browser, 'sec-fetch-site': 'cross-site' }, 'another site');
  await refused({ 'sec-fetch-site': 'same-origin', 'user-agent': t.browser['user-agent'] }, 'a local process with no pane above it, forging browser headers');
  await refused({ ...t.browser, 'user-agent': 'Mozilla/5.0 HeadlessChrome/1.0' }, 'headless browser');
  await refused({ ...t.browser, 'x-forwarded-for': '192.0.2.7' }, 'the dashboard host through its own proxy address');
  t.peer.session = 'worker';
  await refused(t.browser, 'a process in a tmux pane forging browser headers');
  t.peer.session = null; t.peer.fails = true;
  await refused(t.browser, 'caller cannot be checked');
  t.peer.fails = false;
  assert.equal((await t.post(h.id, body, { ...t.browser, 'content-type': 'text/plain' })).status, 415);
  assert.equal((await t.post(h.id, {}, t.browser)).status, 400);
  assert.equal(t.lane.list().length, 1, 'nothing was queued by any refused call');
  assert.equal(w.main(), before);

  const ok = await t.post(h.id, body, t.browser);
  assert.equal(ok.status, 200, JSON.stringify(ok.json));
  assert.equal(ok.json.approvedSha, h.branchSha);
  const again = await t.post(h.id, body, t.browser);
  assert.equal(again.status, 409, 'a second tap queues nothing');
  const r = await t.lane.wait(ok.json.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'owner');
  assert.equal(r.approvedSha, h.branchSha);
  assert.equal(r.session, 'worker', 'the result goes to the session that asked');
  const d = t.decisions.find((x) => x.decision_id === `merge-approval-${r.id}`);
  assert.match(d.rationale, /approved by owner/);
  assert.equal(d.approvedBy, 'owner');
  assert.ok(t.items.some((i) => i.key === `lane:owner-approval:${r.id}`), 'the manager is told');
  assert.equal(t.lane.get(h.id).ownerApprovable, undefined);
});

test('the strict session lookup throws when it cannot run, so the owner route refuses', async () => {
  const req = { socket: { remotePort: 40000, localPort: 7777 } };
  for (const opts of [{ exec: async () => null, panes: async () => [] }, { exec: async () => 'users:(("curl",pid=123,fd=3))', panes: async () => { throw new Error('tmux'); } }]) {
    const peer = createPeerSession(opts);
    assert.equal(await peer(req), null);
    await assert.rejects(peer(req, { strict: true }));
  }
});

test('a changed sha voids the approval: before the tap, and between the tap and the merge', async (tc) => {
  const w = makeWorld(); const t = await boot(w, tc);
  const h = await t.held();
  const before = w.main();
  const wrong = await t.post(h.id, { sha: 'a'.repeat(40) }, t.browser);
  assert.equal(wrong.status, 409);
  assert.match(wrong.json.error, /approval void/);
  w.branch('infra', { 'scripts/update_core.sh': 'echo changed\n' });
  const moved = await t.post(h.id, { sha: h.branchSha }, t.browser);
  assert.equal(moved.status, 409, JSON.stringify(moved.json));
  assert.match(moved.json.error, /moved/);
  assert.equal(t.lane.list().length, 1);

  // the tip moves after the approval was accepted: the queued request loses it and is held again
  const h2 = await t.held('infra2', { 'db/migrations/004.sql': 'ALTER TABLE tasks DROP COLUMN name;\n' });
  t.lane.stop();
  const q = await t.lane.ownerApprove(h2.id, { sha: h2.branchSha });
  w.branch('infra2', { 'db/migrations/004.sql': 'ALTER TABLE tasks DROP COLUMN name;\nALTER TABLE tasks DROP COLUMN other;\n' });
  t.lane.start();
  const r = await t.lane.wait(q.id, 30000);
  assert.equal(r.outcome, 'needs_approval', JSON.stringify(r));
  assert.equal(r.approvedBy, undefined);
  assert.equal(r.ownerApproval, undefined);
  assert.equal(r.approvalStale.approvedSha, h2.branchSha);
  assert.equal(w.main(), before);
});

for (const external of ['mac-test', 'cloud-test']) {
  test(`the approved copy of an outside request (${external}) keeps its task and origin`, async (tc) => {
    const w = makeWorld(); const t = await boot(w, tc, {}, { taskOf: () => 'T-261130-0ther0' });
    const h = await t.held('infra', destructive, { external, task: 'T-261130-abc123' });
    t.lane.stop();   // keeps the approved request queued
    const q = await t.lane.ownerApprove(h.id, { sha: h.branchSha });
    const r = t.lane.get(q.id);
    assert.deepEqual([r.task, r.origin, r.externalLabel], ['T-261130-abc123', 'external', external]);
  });
}

test('a repeat request keeps the owner approval unless it carries a claim or changes the deploy', async (tc) => {
  const w = makeWorld(); const t = await boot(w, tc, { deploy: { env: 'env-a', cmd: 'true' } });
  const h = await t.held('infra', destructive, { task: 'T-261130-abc123' });
  t.lane.stop();   // keeps the approved request queued
  const q = await t.lane.ownerApprove(h.id, { sha: h.branchSha });
  assert.equal(t.lane.get(q.id).task, 'T-261130-abc123', 'the approved request keeps the task');
  const ask = (more = {}) => t.lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'worker', ...more });
  assert.equal(ask().id, q.id);
  assert.equal(t.lane.get(q.id).approvedBy, 'owner');
  ask({ deploy: 'host' });
  assert.equal(t.lane.get(q.id).approvedBy, undefined);
  assert.equal(t.lane.get(q.id).ownerApproval, undefined);
});

test('a typed claim can cite the owner but never be recorded as the owner', async (tc) => {
  const w = makeWorld(); const t = await boot(w, tc);
  w.branch('infra', infra);
  const r = await t.lane.wait(t.lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'manager', approvedBy: 'owner' }).id, 30000);
  assert.equal(r.approvedBy, 'manager citing owner', JSON.stringify(r));
  assert.equal(r.ownerApproval, undefined);
  const faked = t.lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'worker', ownerApproval: { sha: r.branchSha } });
  assert.equal(t.lane.get(faked.id).ownerApproval, undefined);
});

test('the view shows a held request with a two-tap approve bound to the commit', () => {
  const sha = 'b'.repeat(40);
  const rows = Array.from({ length: 12 }, (_, i) => ({ id: `int-${i}`, repo: 'env-a', branch: `b${i}`, state: 'merged', endedAt: '2026-01-02T00:00:00Z' }));
  const data = { requests: [...rows, { id: 'int-held', repo: 'env-a', branch: 'infra', target: 'main', state: 'returned', outcome: 'needs_approval', branchSha: sha, ownerApprovable: true, reason: 'needs approval: infra path', tail: '<x>', endedAt: '2026-01-01T00:00:00Z' }] };
  const html = viewHtml(data);
  assert.match(html, new RegExp(`data-iv-approve="int-held" data-iv-sha="${sha}"`));
  assert.match(html, /&lt;x&gt;/);
  assert.equal(html.match(/data-iv-id="int-held"/g).length, 1, 'listed once, above older results');
  assert.match(viewHtml(data, { armed: 'approve:int-held' }), /tap again to approve b{12}/);
  assert.deepEqual(approveRequest('int-held', sha), { url: '/api/integration/requests/int-held/owner-approve', body: { sha } });
  assert.equal(approveRequest('int-held', 'abc'), null);
});
