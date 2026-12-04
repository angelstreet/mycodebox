// suggestion 4 (2026-11-30): the first reply of `integrate request` says when the lane will return the branch for a manager approval.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { approvalPaths, approvalAheadOf, approvalAheadText } from '../approval-ahead.js';
import { createIntegrationLane } from '../integration-lane.js';
import { createIntegrationRoutes } from '../integration-routes.js';
import { isLoopback } from '../reporter.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

test('approvalPaths keeps only what a manager approval clears, with the lane floor rules', () => {
  assert.deepEqual(approvalPaths(['deploy-live.js', 'README.md', 'test/deploy-live.test.js', '.github/workflows/ci.yml', 'scripts/integrate'], ['mycodebox']),
    [{ file: 'deploy-live.js', why: 'guard-auth' }, { file: '.github/workflows/ci.yml', why: 'deploy' }, { file: 'scripts/integrate', why: 'lane-control' }]);
  assert.deepEqual(approvalPaths(['deploy-live.js', 'scripts/integrate'], ['virtualpytest']), [], 'lane-control files are this product\'s only');
  assert.deepEqual(approvalPaths(['.env', 'db/migrations/001.sql'], ['mycodebox']), [], 'a secret or a migration is not approvable: not this hint');
  assert.equal(approvalAheadText([], { branch: 'b', repo: 'r' }), '');
  assert.equal(approvalAheadText([{ file: 'deploy-live.js', why: 'guard-auth' }], { branch: 'fix/x', repo: 'mycodebox' }),
    'Needs manager approval: it touches deploy-live.js. The lane returns it unless a manager session approves it (integrate request fix/x --repo mycodebox --approved-by manager --sha <commit>, from its own session): ask the manager now with STATUS: needs-manager, do not wait on the lane.');
});

test('approvalAheadOf reads the branch diff in the worktree; no worktree or a git error says nothing', async () => {
  const w = makeWorld();
  w.branch('infra', { '.github/workflows/ci.yml': 'on: push\n', 'lib.js': 'x\n' });
  w.branch('plain', { 'lib.js': 'y\n' });
  assert.deepEqual(await approvalAheadOf({ worktree: w.dev, branch: 'infra', target: 'main' }), [{ file: '.github/workflows/ci.yml', why: 'deploy' }]);
  assert.deepEqual(await approvalAheadOf({ worktree: w.dev, branch: 'plain', target: 'main' }), []);
  assert.deepEqual(await approvalAheadOf({ worktree: null, branch: 'infra', target: 'main' }), []);
  assert.deepEqual(await approvalAheadOf({ worktree: w.dev, branch: 'infra', target: 'no-such-target' }), []);
});

test('POST /requests: the approval line only for a request the lane will still hold (owner 2026-12-04)', async (t) => {
  const w = makeWorld(); w.branch('feat', { 'a.js': 'x\n' }); w.branch('feat-cloud', { 'b.js': 'x\n' });
  const stateDir = tmp('lane-ahead-'); mkdirSync(join(stateDir, 'leases')); writeFileSync(join(stateDir, 'leases', 'clients.json'), JSON.stringify({ clients: [] }));
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({}) } }, notify: () => {}, pollMs: 60_000, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  const asked = [];
  const routes = createIntegrationRoutes({ lane, stateDir, isLoopback, reporterOk: (x) => x === 'rep', approvalAhead: async (a) => { asked.push(a); return a.branch.startsWith('feat') ? [{ file: 'deploy-live.js', why: 'guard-auth' }] : []; } });
  const server = http.createServer((req, res) => { routes.handle(req, res).then((ok) => { if (!ok) { res.writeHead(404); res.end(); } }); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r)); t.after(() => server.close());
  const post = async (body) => (await fetch(`http://127.0.0.1:${server.address().port}/api/integration/requests?format=kv`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-ghosty-reporter-token': 'rep' }, body: JSON.stringify(body) })).text();
  // an agent's own request merges without a manager: the line would send the session to wait for an approval nobody asks for
  assert.doesNotMatch(await post({ repo: 'env-a', branch: 'feat', session: 's1', worktree: w.dev }), /approvalAhead/);
  // a cloud branch keeps the manager's read: the line still fires there
  const kv = await post({ repo: 'env-a', branch: 'feat-cloud', session: 's1', worktree: w.dev, mac: 'cloud-foo' });
  assert.match(kv, /^approvalAhead=Needs manager approval: it touches deploy-live\.js\. .*integrate request feat-cloud --repo env-a --approved-by manager/m);
  assert.deepEqual([asked[0].worktree, asked[0].branch, asked[0].target], [w.dev, 'feat-cloud', 'main']);
  w.branch('other', { 'c.js': 'x\n' });
  assert.doesNotMatch(await post({ repo: 'env-a', branch: 'other', session: 's2', worktree: w.dev, mac: 'cloud-bar' }), /approvalAhead/);
  const n = asked.length;
  assert.doesNotMatch(await post({ repo: 'env-a', branch: 'feat-cloud', session: 's1', worktree: w.dev, mac: 'cloud-foo', approvedBy: 'manager' }), /approvalAhead/);
  assert.equal(asked.length, n, 'an approved request is not checked');
});
