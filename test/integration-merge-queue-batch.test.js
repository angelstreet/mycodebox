// TASK-276 G2: only the merge holds the repo's turn. `uiReviewOffTurn` (a visual request whose UI verdict is not ready is skipped at
// its turn, keeps its place, and the next ready one merges) and `batchMax` (several ready requests in one tree, one test, one push;
// a red test bisects so only the faulty request returns). Real throwaway git repos, a stand-in reviewer.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync, appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createIntegrationLane, validateConfig } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const until = async (f, ms = 30000) => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 10)); } };
const fakeReviewer = ({ gate = null } = {}) => {
  const calls = [];
  return {
    calls,
    review: async (cfg, o) => { if (gate) await gate; calls.push({ id: o.id, head: o.head }); return { verdict: 'pass', summary: '1 page(s) no worse', table: '', dir: '/tmp' }; },
    stopLeftover: async () => [],
  };
};
const world = () => makeWorld({ base: { 'src.js': 'a\n', 'VERSION.txt': '1\n', 'frontend/src/App.tsx': 'ok\n' } });
// the test command counts its runs in `log` and is red on a tree that holds bad.flag
const countingTest = (log) => `echo "run \${TEST_LANE:-none}" >> '${log}'; if [ -f slow ]; then sleep 1; fi; if [ -f bad.flag ]; then exit 1; fi; true`;
const runs = (log) => (existsSync(log) ? readFileSync(log, 'utf8').split('\n').filter(Boolean).length : 0);
const mk = (w, { reviewer = fakeReviewer(), extra = {}, log = null } = {}) => {
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), uiReviewer: reviewer,
    config: { repos: { 'env-a': w.cfg({ uiReview: { paths: ['^frontend/src/'], from: w.lane }, test: log ? countingTest(log) : 'true', ...extra }) } },
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)) });
  lane.start();
  return { lane, reviewer };
};
const add = (lane, branch) => lane.enqueue({ repo: 'env-a', branch, session: `s-${branch}` }).id;
const uiStep = (r) => r.steps?.find((x) => x.name === 'ui-review');

test('config: the new switches validate', () => {
  const v = (o) => validateConfig({ repos: { a: { clone: '/x', target: 'main', ...o } } }).repos.a;
  assert.equal(v({ uiReviewOffTurn: true }).uiReviewOffTurn, true);
  assert.equal(v({ uiReviewOffTurn: 'yes' }).uiReviewOffTurn, undefined);
  assert.equal(v({ uiReviewMaxSkips: 3 }).uiReviewMaxSkips, 3);
  assert.equal(v({ uiReviewMaxSkips: -1 }).uiReviewMaxSkips, undefined);
  assert.equal(v({ batchMax: 1 }).batchMax, 1);
  assert.equal(v({ batchMax: 0 }).batchMax, undefined);
  assert.equal(v({}).batchMax, undefined, 'absent = the lane default (5)');
});

test('offTurn: a visual request whose review is still running is skipped, keeps its place, and the next one merges', async () => {
  const w = world(); w.branch('vis', { 'frontend/src/Page.tsx': 'fine\n' }); w.branch('plain', { 'src.js': 'b\n' });
  let open; const gate = new Promise((r) => { open = r; });
  const reviewer = fakeReviewer({ gate });
  const { lane } = mk(w, { reviewer, extra: { uiReviewOffTurn: true, batchMax: 1 } });
  const v = add(lane, 'vis'); const p = add(lane, 'plain');
  await until(() => lane.get(p).state === 'merged');
  assert.equal(lane.get(v).state, 'queued', 'the visual request waits for its verdict, queued');
  assert.equal(lane.get(v).position, 1, 'and keeps the head of the queue');
  assert.equal(reviewer.calls.length, 0, 'no review ran in a turn');
  assert.equal(lane.get(v).uiSkips, 1, 'the skip is counted');
  open();
  await until(() => lane.get(v).state === 'merged');
  await lane.idle();
  const r = lane.get(v);
  assert.equal(uiStep(r).info.offTurn, true, 'the queued verdict was used at the turn');
  assert.deepEqual(reviewer.calls.map((c) => c.id), [`${v}-q`], 'one review, made while queued');
  assert.equal(w.show('main', 'frontend/src/Page.tsx').trim(), 'fine');
  lane.stop(); await lane.idle();
});

test('offTurn: the target moved under the verdict: a new review while queued, never inline', async () => {
  const w = world(); w.branch('first', { slow: '1\n', 'src.js': 'b\n' }); w.branch('vis', { 'frontend/src/Page.tsx': 'fine\n' });
  const reviewer = fakeReviewer();
  const { lane } = mk(w, { reviewer, extra: { uiReviewOffTurn: true, batchMax: 1, test: 'if [ -f slow ]; then sleep 1; fi; true' } });
  const a = add(lane, 'first'); await until(() => lane.get(a).state === 'running');
  const v = add(lane, 'vis');
  await until(() => lane.get(v).uiPre);
  w.moveMain({ 'frontend/src/Other.tsx': 'moved\n' }, 'main moves a visual file');   // the reviewed tree no longer matches the real merge
  await until(() => lane.get(v).state === 'merged');
  await lane.idle();
  assert.ok(reviewer.calls.every((c) => c.id === `${v}-q`), `no inline review: ${JSON.stringify(reviewer.calls)}`);
  lane.stop(); await lane.idle();
});

test('offTurn: a request skipped uiReviewMaxSkips times reviews inline as before', async () => {
  const w = world(); w.branch('vis', { 'frontend/src/Page.tsx': 'fine\n' });
  const reviewer = fakeReviewer();
  const { lane } = mk(w, { reviewer, extra: { uiReviewOffTurn: true, uiReviewMaxSkips: 0, batchMax: 1, uiReviewWhileQueued: 'off' } });
  const v = add(lane, 'vis');
  await until(() => lane.get(v).state === 'merged');
  await lane.idle();
  assert.deepEqual(reviewer.calls.map((c) => c.id), [v], 'reviewed in its own turn');
  lane.stop(); await lane.idle();
});

test('switch off (no uiReviewOffTurn): the visual request reviews in its turn and the one behind it waits', async () => {
  const w = world(); w.branch('vis', { 'frontend/src/Page.tsx': 'fine\n' }); w.branch('plain', { 'src.js': 'b\n' });
  const order = [];
  const reviewer = { calls: [], review: async (cfg, o) => { order.push(`review:${o.id}`); reviewer.calls.push({ id: o.id }); return { verdict: 'pass', summary: 'ok', table: '', dir: '/tmp' }; }, stopLeftover: async () => [] };
  const { lane } = mk(w, { reviewer, extra: { batchMax: 1, uiReviewWhileQueued: 'off' } });
  const v = add(lane, 'vis'); const p = add(lane, 'plain');
  await lane.idle();
  assert.equal(lane.get(v).state, 'merged'); assert.equal(lane.get(p).state, 'merged');
  assert.ok(Date.parse(lane.get(v).times.mergedAt) <= Date.parse(lane.get(p).times.mergedAt), 'FIFO: the visual one merged first');
  assert.deepEqual(reviewer.calls.map((c) => c.id), [v], 'in-turn review, as today');
  assert.equal(lane.get(v).uiSkips, undefined);
  lane.stop(); await lane.idle();
});

test('batch: three ready requests, one tree, one test, one push', async () => {
  const w = world(); w.branch('a', { 'a.txt': '1\n' }); w.branch('b', { 'b.txt': '1\n' }); w.branch('c', { 'c.txt': '1\n' });
  const log = join(tmp('runs-'), 'runs.log');
  const { lane } = mk(w, { log, extra: {} });
  w.branch('hold', { slow: '1\n' }); const h = add(lane, 'hold'); await until(() => lane.get(h).state === 'running');   // the three arrive while it holds the turn
  const ids = ['a', 'b', 'c'].map((b) => add(lane, b));
  await lane.idle();
  for (const id of ids) assert.equal(lane.get(id).state, 'merged', JSON.stringify(lane.get(id).steps?.map((s) => [s.name, s.tail])));
  assert.equal(runs(log), 2, 'the blocker, then one test on the combined tree');
  assert.equal(readFileSync(log, 'utf8'), 'run 1\nrun 1\n', 'a turn and a batch both take the lane\'s test ticket');
  assert.equal(new Set(ids.map((i) => lane.get(i).sha)).size, 1, 'one pushed tip');
  assert.equal(w.main(), lane.get(ids[0]).sha);
  assert.equal(new Set(ids.map((i) => lane.get(i).mergeSha)).size, 3, 'each request has its own merge commit');
  for (const f of ['a.txt', 'b.txt', 'c.txt']) assert.equal(w.show('main', f).trim(), '1');
  assert.deepEqual(lane.get(ids[1]).batch.ids, ids);
  for (const id of ids) assert.ok(lane.get(id).steps.some((s) => s.name === 'test' && s.ok), 'every record holds the test step');
  lane.stop(); await lane.idle();
});

test('batch: one red request of three is returned, the other two merge', async () => {
  const w = world(); w.branch('a', { 'a.txt': '1\n' }); w.branch('b', { 'bad.flag': 'x\n' }); w.branch('c', { 'c.txt': '1\n' });
  const log = join(tmp('runs-'), 'runs.log');
  const { lane } = mk(w, { log, extra: {} });
  w.branch('hold', { slow: '1\n' }); const h = add(lane, 'hold'); await until(() => lane.get(h).state === 'running');   // the three arrive while it holds the turn
  const [a, b, c] = ['a', 'b', 'c'].map((x) => add(lane, x));
  await lane.idle();
  assert.equal(lane.get(a).state, 'merged'); assert.equal(lane.get(c).state, 'merged');
  assert.equal(lane.get(b).state, 'returned'); assert.match(lane.get(b).reason, /tests red/);
  assert.equal(w.show('main', 'a.txt').trim(), '1'); assert.equal(w.show('main', 'c.txt').trim(), '1');
  assert.throws(() => w.show('main', 'bad.flag'), 'the faulty request never reached main');
  assert.equal(lane.get(a).sha, lane.get(c).sha, 'the two landed in one push');
  assert.equal(w.main(), lane.get(a).sha);
  assert.ok(runs(log) - 1 < 9, 'bisecting, not one run per request per level');
  lane.stop(); await lane.idle();
});

test('batchMax: 1 = off: one at a time, one test and one push each', async () => {
  const w = world(); w.branch('a', { 'a.txt': '1\n' }); w.branch('b', { 'b.txt': '1\n' }); w.branch('c', { 'c.txt': '1\n' });
  const log = join(tmp('runs-'), 'runs.log');
  const { lane } = mk(w, { log, extra: { batchMax: 1 } });
  const ids = ['a', 'b', 'c'].map((b) => add(lane, b));
  await lane.idle();
  for (const id of ids) { assert.equal(lane.get(id).state, 'merged'); assert.equal(lane.get(id).batch, undefined); }
  assert.equal(runs(log), 3);
  assert.equal(new Set(ids.map((i) => lane.get(i).sha)).size, 3, 'three pushes');
  lane.stop(); await lane.idle();
});

test('batchMax caps the batch: 3 ready with batchMax 2 = a batch of 2 then the third alone', async () => {
  const w = world(); w.branch('a', { 'a.txt': '1\n' }); w.branch('b', { 'b.txt': '1\n' }); w.branch('c', { 'c.txt': '1\n' });
  const log = join(tmp('runs-'), 'runs.log');
  const { lane } = mk(w, { log, extra: { batchMax: 2 } });
  w.branch('hold', { slow: '1\n' }); const h = add(lane, 'hold'); await until(() => lane.get(h).state === 'running');   // the three arrive while it holds the turn
  const ids = ['a', 'b', 'c'].map((b) => add(lane, b));
  await lane.idle();
  for (const id of ids) assert.equal(lane.get(id).state, 'merged');
  assert.equal(runs(log), 3, 'blocker, the batch of 2, the third');
  assert.equal(lane.get(ids[0]).sha, lane.get(ids[1]).sha); assert.notEqual(lane.get(ids[1]).sha, lane.get(ids[2]).sha);
  lane.stop(); await lane.idle();
});
