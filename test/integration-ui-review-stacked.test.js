// UI review while queued, `uiReviewWhileQueued: 'stacked'` (manager 2026-11-29): the queued review merges onto the target plus every
// request ahead, a turn never stops it, a fail returns early only when the requests ahead bring no visual file, and a verdict
// that is voided or stale never lets a merge through. Real throwaway git repos, a stand-in reviewer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const until = async (f, ms = 30000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };
const tsx = (dir) => {
  const out = {};
  const walk = (d) => { for (const n of readdirSync(d)) { const p = join(d, n); if (statSync(p).isDirectory()) walk(p); else if (n.endsWith('.tsx')) out[p.slice(dir.length + 1)] = readFileSync(p, 'utf8'); } };
  if (existsSync(join(dir, 'frontend/src'))) walk(join(dir, 'frontend/src'));
  return out;
};
// fails a tree that holds BROKEN in a visual file; records what each review saw; `slowMs` keeps a review in flight
const fakeReviewer = ({ slowMs = 0, gate = null } = {}) => {
  const calls = [], stops = [], inFlight = new Set();
  return {
    calls, stops,
    review: async (cfg, o) => {
      const files = tsx(o.tree);
      const bad = Object.values(files).some((t) => t.includes('BROKEN'));
      inFlight.add(o.id);
      let stopped = false;
      const t0 = Date.now();
      while (Date.now() - t0 < slowMs && !stopped) { await new Promise((r) => setTimeout(r, 10)); if (!inFlight.has(o.id)) stopped = true; }
      if (gate) await gate;
      inFlight.delete(o.id);
      calls.push({ id: o.id, head: o.head, base: o.base, files: Object.keys(files), stopped });
      if (stopped) return { verdict: 'absent', summary: 'stopped', table: '', dir: '/tmp' };
      return bad ? { verdict: 'fail', summary: '1 of 1 page(s) got worse: incidents', table: '| x | FAIL |', dir: '/tmp' } : { verdict: 'pass', summary: '1 page(s) no worse', table: '', dir: '/tmp' };
    },
    stopLeftover: async (id) => { stops.push({ id, hit: inFlight.has(id) }); inFlight.delete(id); return []; },
  };
};
const world = () => makeWorld({ base: { 'src.js': 'a\n', 'VERSION.txt': '1\n', 'frontend/src/App.tsx': 'ok\n' } });
// `slow` in the tree = a test that runs until the case calls its gate's open(), so the request ahead holds the lane exactly as
// long as needed (a timed 3 s was too short on a busy host, 2026-11-30); the 60 s bound ends it when a case fails early.
// `bad` = a red test
const heldTest = () => {
  const f = join(tmp('lane-gate-'), 'go');
  return { cmd: `if [ -f slow ]; then n=0; while [ ! -e ${f} ] && [ $n -lt 1200 ]; do sleep 0.05; n=$((n+1)); done; fi; test ! -f bad`, open: () => writeFileSync(f, '') };
};
const mk = (w, { mode = 'stacked', reviewer = fakeReviewer(), stateDir = tmp('lane-state-'), test: t, held = heldTest() } = {}) => {
  t ??= held.cmd;
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({ uiReview: { paths: ['^frontend/src/'], from: w.lane }, test: t, uiReviewWhileQueued: mode }) } },
    uiReviewer: reviewer, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  return { lane, reviewer, stateDir, open: held.open };
};
const add = (lane, branch, s = branch) => lane.enqueue({ repo: 'env-a', branch, session: `s-${s}` }).id;
const uiStep = (r) => r.steps?.find((x) => x.name === 'ui-review');

test('config: uiReviewWhileQueued keeps stacked/target/off and drops anything else', () => {
  const v = (x) => validateConfig({ repos: { a: { clone: '/x', target: 'main', uiReviewWhileQueued: x } } }).repos.a.uiReviewWhileQueued;
  assert.equal(v('stacked'), 'stacked'); assert.equal(v('off'), 'off'); assert.equal(v('target'), 'target'); assert.equal(v('yes'), undefined);
});

test('stacked: reviewed on the target plus the request ahead; its turn reuses that verdict although the one ahead changed visual files', async () => {
  const w = world(); w.branch('first', { slow: '1\n', 'frontend/src/First.tsx': 'one\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const { lane, reviewer, open } = mk(w);
  const a = add(lane, 'first'); await until(() => lane.get(a).state === 'running');
  const b = add(lane, 'feat');
  await until(() => lane.get(b).uiPre);
  assert.deepEqual(lane.get(b).uiPre.ahead.map(([id]) => id), [a]);
  open();
  await lane.idle();
  assert.equal(lane.get(a).state, 'merged'); assert.equal(lane.get(b).state, 'merged', JSON.stringify(lane.get(b)));
  assert.equal(uiStep(lane.get(b)).info.reused, true, JSON.stringify(uiStep(lane.get(b))));
  const q = reviewer.calls.find((x) => x.id === `${b}-q` && x.head === lane.get(b).uiReview.reused.sha);
  assert.ok(q.files.includes('frontend/src/First.tsx') && q.files.includes('frontend/src/Page.tsx'), JSON.stringify(q));
  assert.ok(!reviewer.calls.some((x) => x.id === b), 'no second review in the turn');
  lane.stop(); await lane.idle();
});

test('stacked: a fail returns the request while queued when nothing ahead brings a visual file', async () => {
  const w = world(); w.branch('slow', { slow: '1\n', 'src.js': 'b\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'BROKEN\n' });
  const { lane, open } = mk(w);
  const a = add(lane, 'slow'); await until(() => lane.get(a).state === 'running');
  const b = add(lane, 'feat');
  await until(() => lane.get(b).state === 'returned');
  const r = lane.get(b);
  assert.equal(r.outcome, 'ui_review'); assert.ok(r.early); assert.match(r.reason, /UI review before the merge/); assert.match(r.tail, /found while queued/);
  assert.ok(!uiStep(r), 'no turn');
  open(); lane.stop(); await lane.idle();
});

test('stacked: a fail on a tree with visual files from a request ahead is never returned early; the turn reviews it', async () => {
  const w = world(); w.branch('first', { slow: '1\n', 'frontend/src/First.tsx': 'one\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'BROKEN\n' });
  const { lane, reviewer, open } = mk(w);
  const a = add(lane, 'first'); await until(() => lane.get(a).state === 'running');
  const b = add(lane, 'feat');
  await until(() => lane.get(b).uiPre);
  assert.equal(lane.get(b).uiPre.verdict, 'fail'); assert.equal(lane.get(b).uiPre.aheadVisual, true);
  assert.equal(lane.get(b).state, 'queued', 'not returned while queued');
  open();
  await lane.idle();
  const r = lane.get(b);
  assert.equal(r.state, 'returned'); assert.equal(r.outcome, 'ui_review'); assert.ok(!r.early, 'returned by its turn');
  assert.ok(uiStep(r), JSON.stringify(r.steps));
  assert.ok(reviewer.calls.length >= 1);
  lane.stop(); await lane.idle();
});

test('stacked: a request ahead that is returned voids the verdict built on it; the merge is never judged on a tree it does not push', async () => {
  const w = world(); w.branch('first', { slow: '1\n', bad: '1\n', 'frontend/src/First.tsx': 'one\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const { lane, reviewer, open } = mk(w);
  const a = add(lane, 'first'); await until(() => lane.get(a).state === 'running');
  const b = add(lane, 'feat');
  await until(() => lane.get(b).uiPre?.ahead?.length);
  open();
  await lane.idle();
  assert.equal(lane.get(a).state, 'returned'); assert.equal(lane.get(b).state, 'merged', JSON.stringify(lane.get(b)));
  const r = lane.get(b);
  assert.ok(!r.uiPre?.ahead?.some(([id]) => id === a), 'the verdict on the returned request is gone');
  // whichever review served the gate saw the pushed tree: no First.tsx
  const s = uiStep(r);
  const judged = s.info.reused ? reviewer.calls.find((x) => x.head === r.uiReview.reused.sha) : reviewer.calls.find((x) => x.id === b);
  assert.ok(judged && !judged.files.includes('frontend/src/First.tsx'), JSON.stringify({ judged, s }));
  lane.stop(); await lane.idle();
});

test('a stale verdict never passes: the branch moved after a pass while queued, the broken commit is reviewed and returned', async () => {
  for (const mode of ['stacked', 'target']) {
    const w = world(); w.branch('slow', { slow: '1\n', 'src.js': 'b\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
    const { lane, open } = mk(w, { mode });
    const a = add(lane, 'slow', `${mode}a`); await until(() => lane.get(a).state === 'running');
    const b = add(lane, 'feat', `${mode}b`);
    await until(() => lane.get(b).uiPre?.verdict === 'pass');
    w.branch('feat', { 'frontend/src/Page.tsx': 'BROKEN\n' }, 'breaks it');   // same branch, a new commit
    open();   // only now may feat's turn start: before the push it would rightly merge the old commit
    await lane.idle();
    const r = lane.get(b);
    assert.notEqual(r.state, 'merged', `${mode}: ${JSON.stringify(r)}`);
    assert.equal(r.outcome, 'ui_review', mode);
    lane.stop(); await lane.idle();
  }
});

test('stacked: a turn never stops another request\'s queued review in flight', async () => {
  const w = world(); w.branch('first', { 'frontend/src/First.tsx': 'one\n' }); w.branch('second', { 'frontend/src/Second.tsx': 'two\n' }); w.branch('third', { 'frontend/src/Third.tsx': 'three\n' });
  const reviewer = fakeReviewer({ slowMs: 400 });
  const { lane } = mk(w, { reviewer, test: 'sleep 0.3' });
  const ids = ['first', 'second', 'third'].map((b) => add(lane, b));
  await lane.idle();
  for (const id of ids) assert.equal(lane.get(id).state, 'merged', JSON.stringify(lane.get(id)));
  assert.deepEqual(reviewer.stops.filter((x) => x.hit), [], 'no review was stopped mid-flight');
  assert.ok(!reviewer.calls.some((x) => x.stopped));
  lane.stop(); await lane.idle();
});

test('stacked: a queued verdict outlives a restart; the resumed lane reuses it with no new review', async () => {
  const w = world(); w.branch('slow', { slow: '1\n', 'src.js': 'b\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const one = mk(w);
  const a = add(one.lane, 'slow'); await until(() => one.lane.get(a).state === 'running');
  const b = add(one.lane, 'feat');
  await until(() => one.lane.get(b).uiPre?.verdict === 'pass');
  one.lane.stop(); one.open(); await one.lane.idle();
  const two = mk(w, { stateDir: one.stateDir });
  two.open();
  await until(() => ['merged', 'returned'].includes(two.lane.get(b)?.state), 60000);
  await two.lane.idle();
  assert.equal(two.lane.get(b).state, 'merged', JSON.stringify(two.lane.get(b)));
  assert.equal(uiStep(two.lane.get(b)).info.reused, true);
  assert.ok(!two.reviewer.calls.some((x) => x.id.startsWith(b)), JSON.stringify(two.reviewer.calls));
  two.lane.stop(); await two.lane.idle();
});

test('off: no review while queued; the turn reviews', async () => {
  const w = world(); w.branch('slow', { slow: '1\n', 'src.js': 'b\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  const { lane, reviewer, open } = mk(w, { mode: 'off' });
  const a = add(lane, 'slow'); await until(() => lane.get(a).state === 'running');
  const b = add(lane, 'feat');
  await new Promise((r) => setTimeout(r, 300));   // time in which a wrongly started queued review would show
  open();
  await lane.idle();
  assert.equal(lane.get(b).state, 'merged');
  assert.ok(!reviewer.calls.some((x) => x.id === `${b}-q`));
  assert.ok(reviewer.calls.some((x) => x.id === b));
  lane.stop(); await lane.idle();
});

// `uiReviewLockOrder: 'priority'` (manager 2026-11-29): the lane tells the reviewer which kind each review is, and a queued review
// is wanted only while its request is still queued; without the switch nothing is passed (as before)
test('lock order: in-turn and queued reviews are named, and a queued review stops being wanted once its request leaves the queue', async () => {
  for (const order of ['priority', undefined]) {
    const w = world(); w.branch('slow', { slow: '1\n', 'src.js': 'b\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' }); w.branch('solo', { 'frontend/src/Solo.tsx': 'fine\n' });
    const seen = [];
    const inner = fakeReviewer();
    const reviewer = { ...inner, review: async (cfg, o) => { seen.push({ id: o.id, kind: o.kind, wanted: o.wanted, then: o.wanted?.() }); return inner.review(cfg, o); } };
    const stateDir = tmp('lane-state-'), held = heldTest();
    const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg({ uiReview: { paths: ['^frontend/src/'], from: w.lane }, test: held.cmd, uiReviewWhileQueued: 'stacked', ...(order ? { uiReviewLockOrder: order } : {}) }) } },
      uiReviewer: reviewer, pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
    lane.start();
    const s = add(lane, 'solo'); await lane.idle();
    const a = add(lane, 'slow'); await until(() => lane.get(a).state === 'running');
    const b = add(lane, 'feat');
    await until(() => seen.some((x) => x.id === `${b}-q`));
    held.open();
    await lane.idle();
    assert.equal(lane.get(s).state, 'merged'); assert.equal(lane.get(b).state, 'merged');
    const turn = seen.find((x) => x.id === s), queued = seen.find((x) => x.id === `${b}-q`);
    assert.ok(turn && queued, JSON.stringify(seen.map((x) => x.id)));
    if (order) {
      assert.equal(turn.kind, 'turn'); assert.equal(queued.kind, 'queued');
      assert.equal(queued.then, true, 'wanted while queued');
      assert.equal(queued.wanted(), false, 'not wanted once merged');
    } else {
      assert.equal(turn.kind, undefined); assert.equal(queued.kind, undefined); assert.equal(queued.wanted, undefined);
    }
    lane.stop(); await lane.idle();
  }
});

test('config: uiReviewLockOrder keeps priority/off and drops anything else', () => {
  const v = (x) => validateConfig({ repos: { a: { clone: '/x', target: 'main', uiReviewLockOrder: x } } }).repos.a.uiReviewLockOrder;
  assert.equal(v('priority'), 'priority'); assert.equal(v('off'), 'off'); assert.equal(v('yes'), undefined);
});

// 11-29 22:31Z: a restart saw no in-turn review while a turn waited for its own queued verdict, and cut that review
test('restart hold: a turn waiting for its own queued review is named in restart-hold.json', async () => {
  const w = world(); w.branch('first', { slow: '1\n' }); w.branch('feat', { 'frontend/src/Page.tsx': 'fine\n' });
  // held until the turn has been watched waiting: a fixed 8 s review could end before a busy host got the turn there
  let open; const gate = new Promise((r) => { open = r; });
  const reviewer = fakeReviewer({ gate });
  const started = [], inner = reviewer.review;
  reviewer.review = (cfg, o) => { started.push(o.id); return inner(cfg, o); };
  const { lane, stateDir, open: finishFirst } = mk(w, { reviewer });
  const hold = () => { try { return JSON.parse(readFileSync(join(stateDir, 'integration', 'restart-hold.json'), 'utf8')); } catch { return null; } };
  const samples = [];
  const a = add(lane, 'first'); await until(() => lane.get(a).state === 'running');
  const b = add(lane, 'feat');
  const tick = setInterval(() => samples.push([Date.now(), (hold()?.turnReviews || []).map((x) => x.id)]), 5);
  await until(() => started.includes(`${b}-q`), 60000); finishFirst();
  await until(() => uiStep(lane.get(b))?.startedAt, 60000);
  const seen = samples.length; await until(() => samples.length >= seen + 120, 60000); open();
  const r = await lane.wait(b, 60000); clearInterval(tick);
  assert.equal(r.state, 'merged'); assert.match(uiStep(r).tail, /reviewed while queued/);
  assert.deepEqual(reviewer.calls.map((c) => c.id), [`${b}-q`]);   // no review in the turn: it waited for the queued one
  const from = Date.parse(uiStep(r).startedAt) + 100, to = Date.parse(uiStep(r).endedAt) - 100;
  const during = samples.filter(([t]) => t > from && t < to);
  assert.ok(during.length > 20, `the turn waited ${during.length} ticks`);
  assert.ok(during.every(([, ids]) => ids.includes(b)), JSON.stringify(during.slice(0, 3)));
  await until(() => (hold()?.turnReviews || []).length === 0);
  lane.stop(); await lane.idle();
});
