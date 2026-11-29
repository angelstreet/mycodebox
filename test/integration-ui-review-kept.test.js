// Restart hold and the kept turn verdict (manager 2026-11-29). A refused push (the target moved) re-merges: the UI review this turn
// already passed holds only when the commits that landed on the target are docs only; anything else reviews again. While an
// in-turn review runs (also while it waits for the machine) the lane names it in <state>/integration/restart-hold.json, which
// scripts/safe-restart.sh waits for; self-deploy requests still queued or running are listed there too.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const holdOf = (stateDir) => { try { return JSON.parse(readFileSync(join(stateDir, 'integration', 'restart-hold.json'), 'utf8')); } catch { return null; } };
// the first review moves the target with `land` (someone pushed meanwhile): the lane's push is refused and it re-merges
function setup({ land, cfg = {}, verdict = 'pass' }) {
  const w = makeWorld({ base: { 'src.js': 'a\n', 'VERSION.txt': V1, 'docs/a.md': 'a\n', 'frontend/src/App.tsx': 'ok\n' } });
  w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const stateDir = tmp('lane-state-');
  const calls = [], holds = [];
  const reviewer = {
    review: async (_cfg, o) => {
      await new Promise((r) => setImmediate(r)); await new Promise((r) => setImmediate(r));
      holds.push(holdOf(stateDir));
      calls.push(o.mode);
      if (calls.length === 1 && land) w.moveMain(land);
      return { verdict, summary: `${verdict} uir-1 1 page(s) no worse`, dir: '/x' };
    },
    stopLeftover: async () => {},
  };
  const lane = createIntegrationLane({ stateDir, uiReviewer: reviewer,
    config: { repos: { 'env-a': w.cfg({ uiReview: { paths: ['^frontend/src/'], from: w.lane }, ...cfg }) } },
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  const go = async () => { const q = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 's1' }); return lane.wait(q.id, 60000); };
  return { w, lane, go, calls, holds, stateDir };
}
const V1 = 'current:main-2026.11.29-96950\nprevious:main-2026.11.24-96833-118f53d\n';
const V2 = 'current:docs/x-2026.11.29-96951\nprevious:main-2026.11.29-96950-28c1280\n';
const reviewSteps = (r) => r.steps.filter((s) => s.name === 'ui-review');

test('kept: only docs landed on the target after the review: the verdict holds, one review, merged on the new target', async () => {
  const { w, go, calls } = setup({ land: { 'docs/b.md': 'b\n', 'README.md': 'r\n' } });
  const r = await go();
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(calls.length, 1);
  const [, second] = reviewSteps(r);
  assert.match(second.tail, /reviewed in this turn on main .*only docs landed on main since: (docs\/b\.md, README\.md|README\.md, docs\/b\.md)/);
  assert.equal(r.uiReview.kept.landed.length, 2);
  assert.equal(w.show('main', 'docs/b.md').trim(), 'b');
});

test('kept: code landed (src.js), a visual file landed, or VERSION.txt landed: reviewed again', async () => {
  for (const land of [{ 'src.js': 'b\n' }, { 'frontend/src/Other.tsx': 'x\n' }, { 'VERSION.txt': V2 }, { 'docs/b.md': 'b\n', 'src.js': 'c\n' }]) {
    const { go, calls } = setup({ land });
    const r = await go();
    assert.equal(r.state, 'merged', JSON.stringify(land));
    assert.equal(calls.length, 2, JSON.stringify(land));
    assert.equal(r.uiReview.kept, undefined);
  }
});

test('kept: uiReviewKeepAlso lets a named path count like a doc; uiReviewKeepOnDocs false turns it off', async () => {
  const a = setup({ land: { 'VERSION.txt': V2, 'docs/b.md': 'b\n' }, cfg: { uiReviewKeepAlso: ['VERSION.txt'] } });
  const ra = await a.go();
  assert.equal(ra.state, 'merged'); assert.equal(a.calls.length, 1);
  assert.match(reviewSteps(ra)[1].tail, /VERSION\.txt allowed as the ordinary version line change \(uiReviewKeepAlso\)/);
  assert.deepEqual(ra.uiReview.kept.allowed, ['VERSION.txt']);
  // anything but the ordinary version lines in VERSION.txt: reviewed again
  for (const v of [V2 + 'note: hello\n', 'current:a b\n', 'previous:main-1\n', V2 + V2]) {
    const x = setup({ land: { 'VERSION.txt': v }, cfg: { uiReviewKeepAlso: ['VERSION.txt'] } });
    assert.equal((await x.go()).state, 'merged', v); assert.equal(x.calls.length, 2, v);
  }
  const b = setup({ land: { 'docs/b.md': 'b\n' }, cfg: { uiReviewKeepOnDocs: false } });
  assert.equal((await b.go()).state, 'merged'); assert.equal(b.calls.length, 2);
  const v = validateConfig({ repos: { a: { clone: '/tmp/x', uiReviewKeepOnDocs: false, uiReviewKeepAlso: ['VERSION.txt', 'x*', 3] } } });
  assert.deepEqual([v.repos.a.uiReviewKeepOnDocs, v.repos.a.uiReviewKeepAlso], [false, ['VERSION.txt']]);
});

test('kept: a partial verdict holds too (it let the merge on); a cannot is never kept', async () => {
  const p = setup({ land: { 'docs/b.md': 'b\n' }, verdict: 'partial' });
  const r = await p.go();
  assert.equal(r.state, 'merged'); assert.equal(p.calls.length, 1);
  const c = setup({ land: { 'docs/b.md': 'b\n' }, verdict: 'cannot' });
  const x = await c.go();
  assert.equal(x.state, 'returned'); assert.equal(c.calls.length, 1);
  assert.equal(x.uiTurn, undefined);
});

test('hold: the in-turn review is named in restart-hold.json while it runs, and gone after', async () => {
  const { go, holds, stateDir } = setup({});
  const r = await go();
  assert.equal(r.state, 'merged');
  assert.equal(holds[0].pid, process.pid);
  assert.deepEqual(holds[0].turnReviews.map((x) => [x.id, x.repo]), [[r.id, 'env-a']]);
  await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
  assert.deepEqual(holdOf(stateDir).turnReviews, []);
});

test('hold: self-deploy requests queued or running are listed (they share one restart); others are not', async () => {
  const w = makeWorld();
  const stateDir = tmp('lane-state-');
  const lane = createIntegrationLane({ stateDir, config: { repos: { self: w.cfg({ deploy: { kind: 'self', liveCheckout: w.root } }), other: w.cfg() } },
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  // not started: requests stay queued
  const a = lane.enqueue({ repo: 'self', branch: 'feat-a' }), b = lane.enqueue({ repo: 'other', branch: 'feat-b' });
  await new Promise((res) => setImmediate(res)); await new Promise((res) => setImmediate(res));
  const h = holdOf(stateDir);
  assert.ok(h.selfAhead.includes(a.id)); assert.ok(!h.selfAhead.includes(b.id));
});
