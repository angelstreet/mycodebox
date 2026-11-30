// Five stages (owner 2026-11-29), `uiReviewInTurn: 'never'`: the UI verdict belongs to the branch commit and the lane turn never
// waits for it. A verdict of the same commit that is ready at the turn counts (main moving does not review it again); none ready:
// the merge goes ahead, the pushed merge is reviewed after, and a late fail reopens the request (returned_after_deploy, lateCause).
// Real throwaway git repos, a stand-in reviewer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
import { integrationText } from '../integration-notify.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const until = async (f, ms = 30000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };
const tsx = (dir) => {
  const out = {};
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.tsx')) out[p.slice(dir.length + 1)] = readFileSync(p, 'utf8'); } };
  if (existsSync(join(dir, 'frontend/src'))) walk(join(dir, 'frontend/src'));
  return out;
};
// fails a tree that holds BROKEN in a visual file; `gate` (a promise) keeps a review busy until the test opens it
const fakeReviewer = ({ gate = null } = {}) => {
  const calls = [];
  return {
    calls,
    review: async (cfg, o) => {
      const bad = Object.values(tsx(o.tree)).some((t) => t.includes('BROKEN'));
      if (gate) await gate;
      calls.push({ id: o.id, head: o.head, base: o.base, kind: o.kind });
      return bad ? { verdict: 'fail', summary: '1 of 1 page(s) got worse', table: '| x | FAIL |', dir: '/tmp' } : { verdict: 'pass', summary: '1 page(s) no worse', table: '', dir: '/tmp' };
    },
    stopLeftover: async () => [],
  };
};
const world = () => makeWorld({ base: { 'src.js': 'a\n', 'VERSION.txt': '1\n', 'frontend/src/App.tsx': 'ok\n' } });
const TEST = 'if [ -f slow ]; then sleep 2; fi; true';
const mk = (w, { reviewer = fakeReviewer(), extra = {} } = {}) => {
  const events = [];
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), uiReviewer: reviewer, notify: (r, e) => events.push({ state: e.state, final: e.final, kind: e.kind }),
    config: { repos: { 'env-a': w.cfg({ uiReview: { paths: ['^frontend/src/'], from: w.lane }, test: TEST, uiReviewInTurn: 'never', uiReviewLockOrder: 'priority', ...extra }) } },
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  return { lane, reviewer, events };
};
const add = (lane, branch) => lane.enqueue({ repo: 'env-a', branch, session: `s-${branch}` }).id;
const uiStep = (r) => r.steps?.find((x) => x.name === 'ui-review');

test('config: uiReviewInTurn keeps wait/never and drops anything else', () => {
  const v = (x) => validateConfig({ repos: { a: { clone: '/x', target: 'main', uiReviewInTurn: x } } }).repos.a.uiReviewInTurn;
  assert.equal(v('never'), 'never'); assert.equal(v('wait'), 'wait'); assert.equal(v('yes'), undefined);
});

test('never: no verdict ready at the turn: merged without a review in the turn, the pushed merge is reviewed after and kept on the branch commit', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  let open; const gate = new Promise((r) => { open = r; });   // held: on a busy host the late review ended before the pending state was read
  const { lane, reviewer, events } = mk(w, { reviewer: fakeReviewer({ gate }) });
  const id = add(lane, 'feat');
  await until(() => lane.get(id).state === 'merged');
  assert.equal(uiStep(lane.get(id)).info.verdict, 'pending');
  assert.match(integrationText(lane.get(id)), /not ready at the merge, it runs now on the pushed merge/);
  open();
  await lane.idle();
  const r = lane.get(id);
  assert.equal(r.state, 'merged');
  assert.deepEqual(reviewer.calls.map((c) => [c.id, c.head, c.kind]), [[`${id}-l`, r.mergeSha, 'queued']], 'one review, after the push, at the queued priority');
  assert.equal(r.uiReview.verdict, 'pass'); assert.equal(r.uiReview.late, true);
  assert.equal(r.uiBranch.branchSha, r.branchSha); assert.equal(r.uiLate, undefined);
  assert.deepEqual(events.filter((e) => e.final).map((e) => e.state), ['merged']);
  lane.stop(); await lane.idle();
});

test('never: a late fail reopens the request with its developer once it is final; the merge stays', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'BROKEN\n' });
  const { lane, events } = mk(w);
  const id = add(lane, 'feat');
  await until(() => lane.get(id).state === 'returned_after_deploy');
  await lane.idle();
  const r = lane.get(id);
  assert.equal(r.outcome, 'ui_review'); assert.equal(r.lateCause, 'ui_review_late');
  assert.match(r.reason, /UI review after the merge/);
  assert.equal(w.show('main', 'frontend/src/Page.tsx').trim(), 'BROKEN', 'the merge stays on main');
  assert.deepEqual(events.filter((e) => e.final).map((e) => e.state), ['merged', 'returned_after_deploy']);
  assert.match(integrationText(r), /merged .*, then returned to you: UI review after the merge/);
  assert.doesNotMatch(integrationText(r), /and deployed/);
  lane.stop(); await lane.idle();
});

test('never: a verdict made while queued counts at the turn although main moved with a visual file since; a fail returns it', async () => {
  for (const [content, want] of [['fine\n', 'merged'], ['BROKEN\n', 'returned']]) {
    const w = world();
    w.branch('first', { slow: '1\n', 'frontend/src/First.tsx': 'one\n' });
    w.branch('feat', { 'frontend/src/Page.tsx': content });
    const { lane, reviewer } = mk(w);
    const a = add(lane, 'first'); await until(() => lane.get(a).state === 'running');
    const b = add(lane, 'feat');
    await until(() => lane.get(b).uiPre || lane.get(b).state !== 'queued');
    await lane.idle();
    const r = lane.get(b);
    assert.equal(r.state, want, JSON.stringify(r.steps?.map((s) => [s.name, s.tail])));
    assert.equal(uiStep(r).info.branch, true, 'the branch verdict was used');
    assert.match(uiStep(r).tail, /main moving does not review it again/);
    assert.equal(reviewer.calls.filter((c) => c.id.startsWith(b)).length, 1, 'reviewed once, while queued');
    lane.stop(); await lane.idle();
  }
});

test('never: a review still running when the turn comes is not waited for; its answer is taken after the push', async () => {
  const w = world(); w.branch('first', { slow: '1\n', 'src.js': 'b\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  let open; const gate = new Promise((r) => { open = r; });
  const { lane, reviewer } = mk(w, { reviewer: fakeReviewer({ gate }) });
  const a = add(lane, 'first'); await until(() => lane.get(a).state === 'running');
  const b = add(lane, 'feat');
  await until(() => lane.get(b).state === 'merged');
  assert.equal(uiStep(lane.get(b)).info.verdict, 'pending', 'the turn did not wait for the review in flight');
  assert.equal(reviewer.calls.length, 0, 'the review was still running at the merge');
  open();
  await lane.idle();
  const r = lane.get(b);
  assert.equal(r.uiReview.verdict, 'pass'); assert.equal(r.uiBranch.from, 'queued');
  assert.deepEqual(reviewer.calls.map((c) => c.id), [`${b}-q`], 'no second review after the push');
  lane.stop(); await lane.idle();
});

test('wait (default): the turn still reviews in the turn as before', async () => {
  const w = world(); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const { lane, reviewer } = mk(w, { extra: { uiReviewInTurn: undefined } });
  const id = add(lane, 'feat');
  await lane.idle();
  assert.equal(lane.get(id).state, 'merged');
  assert.deepEqual(reviewer.calls.map((c) => c.id), [id]);
  lane.stop(); await lane.idle();
});
