// The UI review gate of the lane: real throwaway git repos, a stand-in reviewer script committed on main, fake deploys.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
import { createNightlyUiReview, parseUiReview, touchesVisual, addTimings } from '../ui-review-lane.js';
import { createIntegrationNotify, integrationText, reviewCannotEvent } from '../integration-notify.js';
import { createManagerEvents } from '../manager-events.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

// Fails when the reviewed tree holds the word BROKEN under frontend/src (pre-merge) or LIVEONLY (after the deploy); CANNOT = no answer.
const GATE = `import sys, pathlib
a = sys.argv[1:]
get = lambda k: a[a.index(k) + 1] if k in a else None
mode, out = a[0], pathlib.Path(get('--out'))
text = ''.join(p.read_text() for p in pathlib.Path(get('--tree') or '.').rglob('*.tsx'))
bad = 'LIVEONLY' if mode == 'live' else 'BROKEN\\n'
if 'CANNOT' in text:
    print('ui-review-gate: cannot uir-1 the preview did not start'); sys.exit(3)
if 'SIGNIN' in text:
    print('ui-review-gate: partial uir-1 NOT REVIEWED in part: sign-in refused by peer'); sys.exit(4)
if bad in text:
    (out / 'table.md').write_text('### incidents: FAIL\\n| layout.nothing_cut | FAIL | pill cut by td |\\n')
    print('ui-review-gate: fail uir-1 1 of 1 page(s) got worse: incidents'); sys.exit(1)
print('ui-review-gate: pass uir-1 1 page(s) no worse'); sys.exit(0)
`;
// like the product: several exported folders beside the reviewer (a too small tree hid a broken export)
const world = (gate = GATE) => makeWorld({ base: { 'src.js': 'a\n', 'VERSION.txt': '1\n', 'scripts/review/ui_review_gate.py': gate, 'scripts/review/ui_pages.jsonl': '', 'scripts/agent/token.sh': '', 'docs/a.md': 'a\n', 'README.md': 'r\n', 'frontend/src/i18n/en.json': '{}\n', 'frontend/src/App.tsx': 'ok\n' } });
const uiCfg = (w, extra = {}) => ({ paths: ['^frontend/src/'], from: w.lane, ...extra });
const mk = (w, o = {}) => {
  const stateDir = tmp('lane-state-');
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({ uiReview: uiCfg(w, o.ui), ...o.cfg }) } },
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), ...o.lane });
  lane.start();
  return lane;
};
const go = async (lane, input) => { const q = lane.enqueue({ repo: 'env-a', ...input }); return lane.wait(q.id, 60000); };
const steps = (r) => r.steps.map((s) => s.name);

test('config: a good block is kept, a bad one is reported and dropped without losing the repo', () => {
  const good = validateConfig({ repos: { a: { clone: '/tmp/x', uiReview: { paths: ['^frontend/'], from: '/tmp/y' } } } });
  assert.equal(good.repos.a.uiReview.ref, 'origin/main');
  const bad = validateConfig({ repos: { a: { clone: '/tmp/x', uiReview: { paths: ['('], from: '/tmp/y' } } } });
  assert.ok(bad.repos.a && !bad.repos.a.uiReview);
  assert.match(bad.errors.join(), /uiReview: invalid path pattern/);
  assert.match(parseUiReview({ paths: ['x'], from: 'rel' }).error, /absolute/);
});

test('how long a review waited for the machine and looked at pages is kept on the request', async () => {
  const w = world(`import json
print('ui-review-gate-timings: ' + json.dumps({'lock_wait_s': 40.5, 'look_s': 25, 'total_s': 70}))
print('ui-review-gate: pass uir-1 1 page(s) no worse')
`);
  w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const r = await go(mk(w), { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.deepEqual(r.uiReview.timings, { lockWaitS: 40.5, lookS: 25, totalS: 70, runs: 1 });
});

test('timings add up over the lock-busy retries; no line or a broken one adds nothing', () => {
  const line = 'ui-review-gate-timings: {"lock_wait_s": 600.1, "look_s": 0, "total_s": 600.2}\n';
  assert.deepEqual(addTimings(addTimings(null, line), line), { lockWaitS: 1200.2, lookS: 0, totalS: 1200.4, runs: 2 });
  for (const out of ['ui-review-gate: pass uir-1 ok', 'ui-review-gate-timings: {nope}', 'ui-review-gate-timings: {"lock_wait_s": "1"}']) assert.equal(addTimings(null, out), null);
});

test('visual paths: tests and docs in them do not count', () => {
  const cfg = { paths: ['^frontend/src/'] };
  assert.equal(touchesVisual(cfg, ['backend_server/a.py', 'frontend/src/x.test.tsx', 'frontend/src/README.md']), false);
  assert.equal(touchesVisual(cfg, ['backend_server/a.py', 'frontend/src/x.tsx']), true);
});

test('a graphical change that gets worse is returned with the table; nothing is merged', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'BROKEN\n' });
  const before = w.main();
  const r = await go(mk(w), { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.outcome, 'ui_review');
  assert.equal(w.main(), before, 'main did not move');
  assert.ok(!steps(r).includes('push'));
  const said = integrationText(r);
  assert.match(said, /UI review before the merge/);
  assert.match(said, /pill cut by td/);
  assert.match(said, /Full table and frames: /);
});

test('the review a merge waits on asks the reviewer to go first on the machine', async () => {
  const w = world(`import os, sys
print('ui-review-gate: pass uir-1 first=' + os.environ.get('UI_REVIEW_FIRST', 'no')); sys.exit(0)
`);
  w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const r = await go(mk(w), { branch: 'feat', session: 's1' });
  assert.equal(r.uiReview.summary, 'first=1', JSON.stringify(r));
});

test('a pass merges; a backend-only change is never reviewed', async () => {
  const w = world();
  w.branch('good', { 'frontend/src/Page.tsx': 'fine\n' });
  w.branch('back', { 'backend/x.py': 'BROKEN\n' });
  const lane = mk(w);
  const a = await go(lane, { branch: 'good', session: 's1' });
  assert.equal(a.state, 'merged'); assert.equal(a.uiReview.verdict, 'pass'); assert.ok(steps(a).indexOf('ui-review') < steps(a).indexOf('push'));
  const b = await go(lane, { branch: 'back', session: 's2' });
  assert.equal(b.state, 'merged'); assert.ok(!steps(b).includes('ui-review'));
});

test('a review that cannot run is not a pass', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'CANNOT\n' });
  const r = await go(mk(w), { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'returned'); assert.match(r.reason, /could not run, so nothing was merged/);
  assert.ok(!r.uiReview.broke, 'the reviewer said cannot itself');
  assert.match(integrationText(r), /judged nothing\. If the reason names your code/);
  assert.doesNotMatch(integrationText(r), /Fix it on your branch/);
});

test('a reviewer that crashes is said to be broken, not the branch, and the manager hears of it once', async () => {
  const w = world('raise ModuleNotFoundError("No module named \'x\'")\n'); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const r = await go(mk(w), { branch: 'feat', session: 's1' });
  assert.equal(r.uiReview.broke, true, JSON.stringify(r.uiReview));
  assert.match(integrationText(r), /The reviewer itself broke: this is not your branch/);
  assert.doesNotMatch(integrationText(r), /Fix it on your branch/);
  const stateDir = tmp('events-'), store = createManagerEvents({ stateDir });
  const notify = createIntegrationNotify({ status: () => ({ state: 'idle' }), canSend: () => true, managerEvent: (e) => store.record(e) });
  await notify(r);
  await notify({ ...r, id: 'int-again', session: 's2' });
  const lines = readFileSync(join(stateDir, 'manager-events.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  const told = lines.filter((e) => e.kind === 'ui-review-cannot');
  assert.equal(told.length, 1, JSON.stringify(lines));
  assert.equal(told[0].title, 'The UI reviewer is broken');
  assert.ok(!told[0].handled, 'it wakes the manager');
});

test('a live review that cannot run reaches the manager although the request is deployed; other verdicts do not', () => {
  assert.match(reviewCannotEvent({ state: 'deployed', uiReviewLive: { verdict: 'cannot', broke: true, summary: 'boom' } }).body, /on the live pages: boom/);
  for (const verdict of ['pass', 'fail', 'partial']) assert.equal(reviewCannotEvent({ state: 'returned', uiReview: { verdict } }), null);
});

test('a part the review cannot sign in to goes on, and every message says it was not reviewed', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'SIGNIN\n' });
  const r = await go(mk(w), { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.uiReview.verdict, 'partial');
  assert.match(integrationText(r), /NOT fully reviewed, not a pass: NOT REVIEWED in part: sign-in refused/);
});

test('an exit code without the reviewer saying so is never a skip or a pass', async () => {
  for (const gate of ['import sys; sys.exit(2)\n', 'print("hello")\n', 'import sys; print("ui-review-gate: pass uir-1 ok"); sys.exit(2)\n']) {
    const w = world(gate); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
    const r = await go(mk(w), { branch: 'feat', session: 's1' });
    assert.equal(r.state, 'returned', `${gate}: ${JSON.stringify(r.uiReview)}`);
    assert.equal(r.uiReview.verdict, 'cannot');
  }
});

test('the branch under review cannot rewrite the reviewer', async () => {
  const w = world();
  w.branch('cheat', { 'scripts/review/ui_review_gate.py': 'print("ui-review-gate: pass uir-0 ok")\n', 'frontend/src/Page.tsx': 'BROKEN\n' });
  const r = await go(mk(w), { branch: 'cheat', session: 's1' });
  assert.equal(r.state, 'returned', JSON.stringify(r.uiReview));
});

test('only the manager waives it, and the request says so', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'BROKEN\n' }); w.branch('feat2', { 'frontend/src/Other.tsx': 'BROKEN\n' });
  const lane = mk(w, { lane: { managerSessions: () => ['manager'] } });
  const no = await go(lane, { branch: 'feat', session: 's1', approvedBy: 'manager' });
  assert.equal(no.state, 'returned');
  const yes = await go(lane, { branch: 'feat2', session: 'manager', approvedBy: 'manager' });
  assert.equal(yes.state, 'merged', JSON.stringify(yes)); assert.equal(yes.uiReview.verdict, 'waived');
});

test('before the reviewer is on main the gate stays out of the way', async () => {
  const w = makeWorld({ base: { 'VERSION.txt': '1\n', 'frontend/src/App.tsx': 'ok\n' } });
  w.branch('feat', { 'frontend/src/Page.tsx': 'BROKEN\n' });
  const r = await go(mk(w), { branch: 'feat', session: 's1' });
  assert.equal(r.state, 'merged'); assert.equal(r.uiReview.verdict, 'absent');
});

test('after a frontend deploy a worse live page hands the request back, and the merge stays', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'LIVEONLY\n' });
  const deploys = { request: async () => ({ id: 'd1' }), wait: async () => ({ ok: true, version: 'v1' }) };
  const lane = mk(w, { ui: { liveScopes: ['frontend'] }, cfg: { deploy: { env: 'env-a', defaultScope: 'frontend' } }, lane: { deploys, journal: () => {} } });
  const told = await go(lane, { branch: 'feat', session: 's1', deploy: 'frontend' });
  assert.equal(told.state, 'deployed', 'the requester is told at the deploy');
  await lane.idle();
  const r = await lane.wait(told.id);
  assert.equal(r.state, 'returned_after_deploy', JSON.stringify(r));
  assert.equal(w.main(), r.sha);
  assert.match(integrationText(r), /merged .* and deployed, then returned to you[\s\S]*pill cut by td/);
  assert.equal(existsSync(join(w.root, 'nothing')), false);
});

test('a tree left by an interrupted post-deploy review does not stop the resumed one', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'LIVEONLY\n' });
  let stateDir;
  const deploys = { request: async () => ({ id: 'd1' }), wait: async () => {
    const wt = join(stateDir, 'integration', 'wt');
    mkdirSync(join(wt, `${current}-live`, 'left'), { recursive: true });
    return { ok: true, version: 'v1' };
  } };
  let current = null;
  stateDir = tmp('lane-state-');
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({ uiReview: uiCfg(w, { liveScopes: ['frontend'] }), deploy: { env: 'env-a', defaultScope: 'frontend' } }) } },
    deploys, journal: () => {}, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  const q = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1', deploy: 'frontend' }); current = q.id;
  await lane.wait(q.id, 60000);
  await lane.idle();
  const r = await lane.wait(q.id);
  assert.equal(r.state, 'returned_after_deploy', JSON.stringify(r.uiReviewLive));
});

test('what the review sends back goes to the digest and the session, not to the owner', async () => {
  for (const state of ['returned', 'returned_after_deploy']) {
    const fed = [], digested = [], events = [];
    const notify = createIntegrationNotify({ feed: (i) => fed.push(i), digest: (i) => digested.push(i), managerEvent: async (e) => events.push(e),
      status: () => ({ state: 'idle' }), canSend: () => true });
    await notify({ id: `int-${state}`, state, outcome: 'ui_review', session: 's1', branch: 'b', target: 'main', reason: 'UI review' });
    assert.equal(fed.length, 0); assert.equal(digested.length, 1);
    assert.equal(events[0].handled, 'session');
  }
});

test('nightly: once a day after the hour, only a change or a broken run is reported', async () => {
  const stateDir = tmp('nightly-'), told = [], ran = [];
  let verdict = 'pass', now = Date.parse('2026-01-02T02:00:00Z');
  const n = createNightlyUiReview({ stateDir, config: () => ({ repos: { v: { uiReview: { repo: 'virtualpytest' } } } }),
    review: async (cfg, o) => { ran.push(o.mode); return { verdict, summary: 'x', table: '' }; }, event: (e) => told.push(e), now: () => now });
  assert.equal(await n.tick(), null, 'too early');
  now = Date.parse('2026-01-02T03:05:00Z'); await n.tick(); await n.tick();
  assert.deepEqual(ran, ['nightly']); assert.equal(told.length, 0);
  now = Date.parse('2026-01-03T04:00:00Z'); verdict = 'fail'; await n.tick();
  assert.equal(told.length, 1); assert.match(told[0].title, /new problems on key pages/);
  assert.equal(readFileSync(join(stateDir, 'integration', 'ui-review', 'nightly.day'), 'utf8'), '2026-01-03');
});

// 2026-11-29: the pre-merge review of a queued request runs beside the worker, and its turn reuses it when the merge's visual
// files are the reviewed ones; the slot no longer spends ~4 min per UI request while everyone behind waits.
test('a request queued behind a busy slot is reviewed while it waits; its turn reuses that verdict', async () => {
  const w = world(); w.branch('slow', { 'src.js': 'b\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const lane = mk(w, { cfg: { test: 'sleep 4' } });
  const a = lane.enqueue({ repo: 'env-a', branch: 'slow', session: 's1' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's2' });
  assert.equal((await lane.wait(a.id, 60000)).state, 'merged');
  const r = await lane.wait(b.id, 60000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  const s = r.steps.find((x) => x.name === 'ui-review');
  assert.equal(s.info.reused, true, JSON.stringify(s));
  assert.match(s.tail, /reviewed while queued/);
  assert.equal(r.uiReview.verdict, 'pass');
  await lane.idle();
});

test('a queued review that failed returns the request at its turn without a second review', async () => {
  const w = world(); w.branch('slow', { 'src.js': 'b\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'BROKEN\n' });
  const before = w.main();
  const lane = mk(w, { cfg: { test: 'sleep 4' } });
  lane.enqueue({ repo: 'env-a', branch: 'slow', session: 's1' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's2' });
  const r = await lane.wait(b.id, 60000);
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.outcome, 'ui_review');
  assert.equal(r.steps.find((x) => x.name === 'ui-review').info.reused, true);
  assert.notEqual(w.main(), before);   // only the slow one merged
  await lane.idle();
});

test('a queued review is not reused once the merge brings other visual files', async () => {
  const w = world(); w.branch('first', { 'frontend/src/First.tsx': 'one\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const calls = [];
  const stateDir = tmp('lane-state-');
  const reviewer = {
    review: async (cfg, o) => { calls.push({ id: o.id, head: o.head }); return { verdict: 'pass', summary: 'ok', table: '', dir: '/tmp' }; },
    stopLeftover: async () => [],
  };
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({ uiReview: uiCfg(w), test: 'sleep 3' }) } }, uiReviewer: reviewer,
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  const a = lane.enqueue({ repo: 'env-a', branch: 'first', session: 's1' });
  const b = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's2' });
  await lane.wait(a.id, 60000);
  const r = await lane.wait(b.id, 60000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  // whichever review served the gate, it saw First.tsx: either a fresh one in the slot or a queued one on the new target
  const s = r.steps.find((x) => x.name === 'ui-review');
  if (s.info.reused) assert.equal(r.uiReview.reused.base, r.targetBase);
  else assert.ok(calls.some((x) => x.id === b.id));
  await lane.idle();
});

test('the requester is told deployed before the live pages are reviewed; a fail still returns it after', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'LIVEONLY\n' });
  const seen = [];
  const deploys = { request: async () => ({ id: 'd1' }), wait: async () => ({ ok: true, version: 'v1' }) };
  const lane = mk(w, { ui: { liveScopes: ['frontend'] }, cfg: { deploy: { env: 'env-a', defaultScope: 'frontend' } },
    lane: { deploys, journal: () => {}, notify: (r, e) => { if (e.final) seen.push([r.state, !!r.uiReviewLive]); } } });
  const q = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1', deploy: 'frontend' });
  const first = await lane.wait(q.id, 60000);
  assert.equal(first.state, 'deployed', 'wait returns at the deploy');
  await lane.idle();
  assert.deepEqual(seen.map((x) => x[0]), ['deployed', 'returned_after_deploy']);
  assert.equal(seen[0][1], false, 'deployed was told before the live review ran');
});

// A deployed change whose live review gave no verdict is told to the manager, per request (manager 2026-11-29); notice only
test('a live review that gives no verdict tells the manager which deployed request is unchecked; a verdict tells nothing', async () => {
  const gate = GATE.replace("if 'CANNOT' in text:", "if 'CANNOT' in text or (mode == 'live' and 'LIVENOANSWER' in text):");
  for (const [page, unchecked] of [['LIVENOANSWER\n', true], ['fine\n', false], ['LIVEONLY\n', false]]) {
    const w = world(gate); w.branch('feat', { 'frontend/src/Page.tsx': page });
    const items = [];
    const deploys = { request: async () => ({ id: 'd1' }), wait: async () => ({ ok: true, version: 'v1' }) };
    const lane = mk(w, { ui: { liveScopes: ['frontend'] }, cfg: { deploy: { env: 'env-a', defaultScope: 'frontend' } }, lane: { deploys, journal: () => {}, managerItem: (it) => items.push(it) } });
    const told = await go(lane, { branch: 'feat', session: 's1', deploy: 'frontend' });
    await lane.idle();
    const r = await lane.wait(told.id);
    const notice = items.filter((x) => /live-review-unchecked/.test(x.key));
    if (unchecked) {
      assert.equal(r.state, 'deployed', 'notice only: the request keeps its state');
      assert.equal(notice.length, 1, JSON.stringify(items));
      assert.equal(notice[0].key, `integration:${r.id}:live-review-unchecked`);
      assert.match(notice[0].body, new RegExp(`${r.id}[\\s\\S]*cannot: the preview did not start`));
    } else assert.equal(notice.length, 0, `${page}: ${JSON.stringify(items)}`);
    lane.stop(); await lane.idle();
  }
});

test('a live review cut by a restart more than 2 h after the deploy is dropped with a notice to the manager', async () => {
  const w = world();
  const stateDir = tmp('lane-state-');
  mkdirSync(join(stateDir, 'integration'), { recursive: true });
  const old = new Date(Date.now() - 3 * 3600e3).toISOString();
  const rec = { id: 'int-old1', repo: 'env-a', branch: 'feat', session: 's1', state: 'deployed', uiLive: 'pending', sha: 'a'.repeat(40), createdAt: old, updatedAt: old, endedAt: old, steps: [] };
  writeFileSync(join(stateDir, 'integration', 'requests.jsonl'), JSON.stringify(rec) + '\n');
  const items = [];
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({ uiReview: uiCfg(w, { liveScopes: ['frontend'] }) }) } },
    managerItem: (it) => items.push(it), pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start(); await lane.idle();
  assert.equal(lane.get('int-old1').uiLive, undefined);
  assert.equal(lane.get('int-old1').state, 'deployed');
  const notice = items.filter((x) => x.key === 'integration:int-old1:live-review-unchecked');
  assert.equal(notice.length, 1, JSON.stringify(items));
  assert.match(notice[0].body, /more than 2 h after the deploy/);
  lane.stop(); await lane.idle();
});
