// Harness v2 step 2: a deploy counts only when the restarted process runs the merged commit (live-version.js, restart-check.js).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { liveFromLog, readCommit } from '../live-version.js';
import { verdict } from '../restart-check.js';
import { createTasks } from '../tasks.js';
import { createIntegrationLane } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const line = (host, state, detail, role = 'host') => `[12:00] VPT_PROGRESS ${JSON.stringify({ host, role, phase: 'live', state, ts: '2026-11-29T12:00:00Z', detail })}`;

test('liveFromLog: match, mismatch and unknown per host + service; the last line wins; no line is none', () => {
  assert.equal(liveFromLog('no progress here\n').verdict, 'none');
  const all = [line('pi4', 'ok', `vpt-host: match ${A} (deployed aaaaaaaaaaaa)`), line('srv', 'ok', `vpt-server: match ${A}`, 'server'),
    'VPT_PROGRESS {"host":"pi4","phase":"health","state":"ok"}'].join('\n');
  const m = liveFromLog(all);
  assert.equal(m.verdict, 'match'); assert.equal(m.match.length, 2); assert.equal(m.match[0].running, A);
  const bad = liveFromLog(all + '\n' + line('pi1', 'failed', `vpt-host: mismatch ${B} (deployed aaaaaaaaaaaa)`));
  assert.equal(bad.verdict, 'mismatch'); assert.deepEqual(bad.mismatch, [{ host: 'pi1', role: 'host', service: 'vpt-host', running: B }]);
  assert.equal(liveFromLog(line('pi1', 'skipped', 'vpt-host: unknown not reported')).verdict, 'unknown');
  assert.equal(liveFromLog(all + '\n' + line('pi1', 'skipped', 'vpt-host: unknown not reported')).verdict, 'unknown', 'one host not reporting: not proven');
  // a retried restart: its second answer replaces the first
  assert.equal(liveFromLog(line('pi1', 'failed', `vpt-host: mismatch ${B}`) + '\n' + line('pi1', 'ok', `vpt-host: match ${A}`)).verdict, 'match');
});

test('readCommit: the checkout commit, null outside a git tree', () => {
  assert.match(readCommit(process.cwd()), /^[0-9a-f]{40}$/);
  assert.equal(readCommit(tmp('lv-nogit-')), null);
});

test('restart-check verdict: a process whose commit does not contain the merge is not live; unknown never fails', () => {
  const base = { exitCode: 0, starts: { 'ghosty-sessions': 2000 }, restartAt: 1000 };
  assert.equal(verdict({ ...base, live: { running: A, expected: A, contains: true } }).ok, true);
  const v = verdict({ ...base, live: { running: B, expected: A, contains: false } });
  assert.equal(v.ok, false); assert.match(v.reason, /runs bbbbbbbbbbbb, which does not contain the merged aaaaaaaaaaaa/);
  assert.equal(verdict({ ...base, live: { running: B, expected: A, contains: null } }).ok, true);
  assert.equal(verdict(base).ok, true, 'no live answer: the unit check alone, as before');
});

test('tasks: a deployed lane notice with a live answer records a live event', () => {
  const t = createTasks({ stateDir: tmp('tasks-live-') });
  const r = { id: 'int-1', task: 'T-261129-abcdef', session: 's', repo: 'virtualpytest', branch: 'b', deployed: { id: 'd1', sha: A,
    live: { verdict: 'mismatch', match: [{ host: 'srv', service: 'vpt-server' }], mismatch: [{ host: 'pi1', service: 'vpt-host', running: B }], unknown: [] } } };
  t.lane(r, { kind: 'state', state: 'deployed', final: true });
  const live = t.history('T-261129-abcdef').find((e) => e.kind === 'live');
  assert.equal(live.verdict, 'mismatch'); assert.deepEqual(live.hosts, { match: 1, mismatch: ['pi1/vpt-host'], unknown: [] }); assert.equal(live.sha, A);
  assert.equal(t.summary('T-261129-abcdef').live.verdict, 'mismatch');
  t.live({ id: 'int-2', task: 'T-261129-abcdef', repo: 'mycodebox', selfDeploy: { newSha: A } }, { verdict: 'match', running: A });
  assert.equal(t.summary('T-261129-abcdef').live.request, 'int-2');
});

test('lane: a deployed request keeps what the deploy log says is running', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const l = createIntegrationLane({ stateDir: tmp('lane-live-'), config: { repos: { r: w.cfg({ deploy: { env: 'env-a', defaultScope: 'full' } }) } }, notify: () => {}, pollMs: 1,
    sleep: () => new Promise((r) => setTimeout(r, 1)),
    deploys: { request: async () => ({ id: 'd1' }), wait: async () => ({ ok: true, version: 'v1' }), live: async (id) => (id === 'd1' ? liveFromLog(line('srv', 'ok', `vpt-server: match ${A}`, 'server')) : null) } });
  l.start();
  const r = await l.wait(l.enqueue({ repo: 'r', branch: 'feat', deploy: 'server' }).id, 60000);
  assert.equal(r.state, 'deployed', JSON.stringify(r));
  assert.equal(r.deployed.live.verdict, 'match');
});
