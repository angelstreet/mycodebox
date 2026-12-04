// Queue order, approval reminders and approval advice (manager 2026-11-28), against real throwaway git repos.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createIntegrationLane } from '../integration-lane.js';
import { makeWorld } from './helpers-lane.js';
import { git } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const until = async (f, ms = 30000) => { const end = Date.now() + ms; while (Date.now() < end) { if (f()) return true; await new Promise((r) => setTimeout(r, 20)); } return false; };
const infraFiles = { '.github/workflows/ci.yml': 'on: push\n' };
// An hour of settle window: the worker picks nothing until the clock moves, so the order can be read before any merge.
const mk = (w, o = {}, cfg = {}) => {
  const clock = { t: Date.parse('2026-11-28T20:00:00Z') };
  const items = [], events = [];
  const lane = createIntegrationLane({ stateDir: tmp('lane-state-'), config: { repos: { 'env-a': w.cfg({ settleMs: 3_600_000, ...cfg }) } },
    notify: (r, e) => events.push({ id: r.id, state: r.state, ...e }), managerItem: (i) => items.push(i), settleQuietMs: 0, pollMs: 1, now: () => clock.t, ...o });
  lane.start();
  return { lane, items, events, clock };
};
const add = (lane, branch, extra = {}) => lane.enqueue({ repo: 'env-a', branch, session: 's1', ...extra }).id;
const approve = (lane, branch, extra = {}) => add(lane, branch, { approvedBy: 'manager', claimant: 'manager', ...extra });
// owner 2026-12-04: an agent's request merges without a manager, so the gate that still holds a request for a manager's read is
// the cloud one (untrusted code the lane runs on this box). It is the vehicle for every "returned for approval" case here.
const CLOUD = 'cloud-fix-foo';
const hold = (lane, branch, extra = {}) => add(lane, branch, { external: CLOUD, ...extra });

test('an approval at the returned commit puts the request first, once; a new push since the ask loses it', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': 'x\n' }); w.branch('infra', infraFiles);
  const { lane } = mk(w);
  const a = add(lane, 'a');
  const held = hold(lane, 'infra'); await lane.idle();
  assert.equal(lane.get(held).state, 'returned');
  const tip = git(w.remote, 'rev-parse', 'infra').trim();
  const ok = approve(lane, 'infra'); await lane.idle();
  assert.deepEqual(lane.queueOrder('env-a'), [ok, a]);
  assert.equal(lane.get(ok).priority.of, held); assert.equal(lane.get(ok).priority.sha, tip);
  // the branch moves while queued: the priority is for the approved commit only
  w.branch('infra', { '.github/workflows/ci.yml': 'on: [push]\n' });
  add(lane, 'a'); await lane.idle();   // a coalesce of 'a' re-runs the queued check
  assert.ok(lane.get(ok).priority.stale);
  assert.deepEqual(lane.queueOrder('env-a'), [a, ok]);
});

test('no priority: an approval given with a newer tip than the one returned, or a second request for the same return', async () => {
  const w = makeWorld(); w.branch('a', { 'a.js': 'x\n' }); w.branch('infra', infraFiles);
  const { lane } = mk(w);
  const a = add(lane, 'a');
  hold(lane, 'infra'); await lane.idle();
  const ok = approve(lane, 'infra', { sha: 'deadbeef' }); await lane.idle();
  assert.equal(lane.get(ok).priority, undefined);
  assert.deepEqual(lane.queueOrder('env-a'), [a, ok]);
});

test('fast: requests whose changed paths are only docs or tests go before code, by the paths not by a label', async () => {
  const w = makeWorld();
  w.branch('code', { 'src.js': 'x\n' });
  w.branch('docs', { 'docs/guide.md': 'hello\n', 'README.md': 'x\n' });
  w.branch('tests', { 'tests/test_x.py': 'def test_x(): pass\n', 'test/y.test.js': 'x\n' });
  w.branch('mixed', { 'docs/a.md': 'x\n', 'src2.js': 'x\n' });
  w.branch('docsver', { 'docs/b.md': 'x\n', 'VERSION.txt': '2\n' });   // a convention file (VERSION.txt) does not make it code
  w.branch('veronly', { 'VERSION.txt': '3\n' });                       // nothing but a convention file: not fast
  const { lane } = mk(w);
  const ids = ['code', 'docs', 'mixed', 'tests', 'docsver', 'veronly'].map((b) => add(lane, b, { note: 'docs only, no deploy' })); await lane.idle();
  const [code, docs, mixed, tests, docsver, veronly] = ids;
  assert.deepEqual(lane.queueOrder('env-a'), [docs, tests, docsver, code, mixed, veronly]);
  assert.ok(lane.get(docsver).fast); assert.equal(lane.get(veronly).fast, undefined);
  assert.ok(lane.get(docs).fast); assert.equal(lane.get(code).fast, undefined); assert.equal(lane.get(mixed).fast, undefined);
  assert.equal(lane.get(code).position, 4);
  const off = mk(w, {}, { fastLane: false });
  const ids2 = ['code', 'docs'].map((b) => add(off.lane, b)); await off.lane.idle();
  assert.deepEqual(off.lane.queueOrder('env-a'), ids2);
});

test('a request whose commit is already in the target goes with the fast ones; it loses that when the branch moves', async () => {
  const w = makeWorld();
  w.branch('code', { 'src.js': 'x\n' });
  git(w.remote, 'branch', 'landed', 'main');   // a deploy of merged code: nothing to merge
  const { lane } = mk(w);
  const code = add(lane, 'code'), landed = add(lane, 'landed'); await lane.idle();
  assert.deepEqual(lane.queueOrder('env-a'), [landed, code]);
  assert.equal(lane.get(landed).inTarget.sha, git(w.remote, 'rev-parse', 'main').trim());
  w.branch('landed', { 'src3.js': 'x\n' });
  add(lane, 'landed'); await lane.idle();   // the coalesce re-runs the queued check
  assert.equal(lane.get(landed).inTarget, undefined);
  assert.deepEqual(lane.queueOrder('env-a'), [code, landed]);
});

test('fast never starves the others: a request passed over 3 times goes next; the order of the real runs', async () => {
  const w = makeWorld();
  w.branch('code', { 'src.js': 'x\n' });
  for (let i = 1; i <= 4; i++) w.branch(`d${i}`, { [`docs/d${i}.md`]: `${i}\n` });
  // no docs side lane: it would run d4 beside code, and which of the two says "running" first is a race (failed 1 run in 4 on a loaded host) Serial order is the point here: batching is off.
  const { lane, events, clock } = mk(w, {}, { docsSide: false, batchMax: 1 });
  const code = add(lane, 'code');
  const d = [1, 2, 3, 4].map((i) => add(lane, `d${i}`)); await lane.idle();
  clock.t += 2 * 3600e3;   // all five settled; a new request (still settling itself) kicks the worker
  w.branch('zz', { 'zz.js': 'x\n' }); add(lane, 'zz');
  assert.ok(await until(() => [code, ...d].every((id) => !['queued', 'running'].includes(lane.get(id).state)), 60000));
  await lane.idle();
  const started = [...new Set(events.filter((e) => e.state === 'running').map((e) => e.id))];
  assert.deepEqual(started, [d[0], d[1], d[2], code, d[3]], JSON.stringify(started));
});

test('an unanswered approval is asked again at 2 min, then every 5 min, until it is answered', async () => {
  const w = makeWorld(); w.branch('infra', infraFiles);
  const { lane, items, clock } = mk(w);
  const held = hold(lane, 'infra'); await lane.idle();
  assert.equal(items.length, 1);
  const tick = async (min) => { clock.t += min * 60e3; await lane.realertApprovals(); };
  await tick(1.5); assert.equal(items.length, 1);
  await tick(0.6); assert.equal(items.length, 2);
  assert.equal(items[1].key, `lane:approval-wait:${held}:1`); assert.equal(items[1].priority, 'high');
  assert.match(items[1].body, /Reminder 1 of 8/); assert.match(items[1].body, /--approved-by manager/);
  await tick(4); assert.equal(items.length, 2);
  await tick(1.1); assert.equal(items.length, 3); assert.equal(items[2].key, `lane:approval-wait:${held}:2`);
  approve(lane, 'infra'); await lane.idle();
  await tick(30); assert.equal(items.filter((i) => /approval-wait/.test(i.key || '')).length, 2, 'answered: no more reminders');
});

test('a hold that no manager can approve expires into the owner after 30 min; with a manager it only reminds (owner 2026-12-04)', async () => {
  const owner = [];
  const w = makeWorld(); w.branch('infra', infraFiles);
  const up = { v: false };
  const { lane, items, clock } = mk(w, { managerAvailable: () => up.v, ownerItem: (e) => owner.push(e), log: () => {} });
  const id = hold(lane, 'infra'); await lane.idle();
  clock.t += 29 * 60e3; await lane.realertApprovals();
  assert.equal(owner.length, 0, 'not yet 30 min');
  up.v = true; clock.t += 2 * 60e3; await lane.realertApprovals();
  assert.equal(owner.length, 0, 'a live manager keeps the hold');
  up.v = false; clock.t += 60e3; await lane.realertApprovals();
  assert.equal(owner.length, 1); assert.equal(owner[0].key, `lane:approval-expired:${id}`); assert.match(owner[0].title, /needs you/);
  assert.equal(lane.get(id).ownerEscalated.sha, lane.get(id).branchSha);
  const before = items.length;
  clock.t += 20 * 60e3; await lane.realertApprovals();
  assert.equal(owner.length, 1, 'once'); assert.equal(items.length, before, 'no manager reminders after the expiry');
});

test('the hold expiry is a setting: a function holdExpireMs is read at each round (manager.json holdExpireMinutes)', async () => {
  const owner = [];
  const w = makeWorld(); w.branch('infra', infraFiles);
  const exp = { m: 10 };
  const { lane, clock } = mk(w, { managerAvailable: () => false, holdExpireMs: () => exp.m * 60e3, ownerItem: (e) => owner.push(e), log: () => {} });
  hold(lane, 'infra'); await lane.idle();
  clock.t += 12 * 60e3; await lane.realertApprovals();
  assert.equal(owner.length, 1, 'expired at 10 min, not 30');
});

test('reminders stop after 8 and never start for an ask older than a day', async () => {
  const w = makeWorld(); w.branch('infra', infraFiles);
  const { lane, items, clock } = mk(w);
  hold(lane, 'infra'); await lane.idle();
  for (let i = 0; i < 20; i++) { clock.t += 6 * 60e3; await lane.realertApprovals(); }
  assert.equal(items.filter((i) => /approval-wait/.test(i.key || '')).length, 8);
  const w2 = makeWorld(); w2.branch('infra', infraFiles);
  const old = mk(w2);
  hold(old.lane, 'infra'); await old.lane.idle();
  old.clock.t += 25 * 3600e3; await old.lane.realertApprovals();
  assert.equal(old.items.length, 1);
});

test('advice: one model read of the held diff goes to the manager after the ask; the gate is unchanged', async () => {
  const w = makeWorld(); w.branch('infra', infraFiles);
  const calls = [];
  const advise = async (a) => { calls.push(a); return { ok: true, text: 'SUMMARY: adds a CI trigger. FLAGS: ci' }; };
  const { lane, items } = mk(w, { advise });
  const held = hold(lane, 'infra'); await lane.idle();
  assert.ok(await until(() => items.length === 2));
  const tip = git(w.remote, 'rev-parse', 'infra').trim();
  assert.equal(calls.length, 1); assert.equal(calls[0].sha, tip); assert.match(calls[0].diff, /ci\.yml/); assert.equal(calls[0].truncated, false);
  assert.match(items[0].text, /needs manager approval/, 'the ask went first');
  assert.match(items[1].key, new RegExp(`^lane:approval-advice:${held}:${tip.slice(0, 12)}$`));
  assert.match(items[1].body, /still yours/);
  const r = lane.get(held);
  assert.equal(r.state, 'returned'); assert.equal(r.approvedBy, undefined);
  assert.deepEqual([r.advice.sha, r.advice.text], [tip, 'SUMMARY: adds a CI trigger. FLAGS: ci']);
  // a failing model: the ask stands alone
  const w2 = makeWorld(); w2.branch('infra', infraFiles);
  const f = mk(w2, { advise: async () => ({ ok: false, error: 'limit' }), log: () => {} });
  hold(f.lane, 'infra'); await f.lane.idle(); await new Promise((res) => setTimeout(res, 200));
  assert.equal(f.items.length, 1);
});

// manager 2026-11-28: a 223 min old ask whose commit had already reached main was re-sent.
test('no reminder when the asked commit is already in the target, the branch moved or is gone, or the ask predates reminders', async () => {
  const waits = (items) => items.filter((i) => /approval-wait/.test(i.key || '')).length;
  const merged = makeWorld(); merged.branch('infra', infraFiles);
  const m = mk(merged, { log: () => {} });
  const id = hold(m.lane, 'infra'); await m.lane.idle();
  assert.ok(m.lane.get(id).askedAt);
  git(merged.remote, 'update-ref', 'refs/heads/main', git(merged.remote, 'rev-parse', 'infra').trim());   // reached main another way
  m.clock.t += 6 * 60e3; await m.lane.realertApprovals();
  assert.equal(waits(m.items), 0); assert.equal(m.lane.get(id).realert.stop, 'already in main');
  m.clock.t += 60 * 60e3; await m.lane.realertApprovals(); assert.equal(waits(m.items), 0, 'stopped for good');

  const moved = makeWorld(); moved.branch('infra', infraFiles);
  const v = mk(moved, { log: () => {} });
  const id2 = hold(v.lane, 'infra'); await v.lane.idle();
  moved.branch('infra', { '.github/workflows/ci.yml': 'on: [push]\n' });
  v.clock.t += 6 * 60e3; await v.lane.realertApprovals();
  assert.equal(waits(v.items), 0); assert.match(v.lane.get(id2).realert.stop, /^branch moved to /);

  const gone = makeWorld(); gone.branch('infra', infraFiles);
  const g = mk(gone, { log: () => {} });
  const id3 = hold(g.lane, 'infra'); await g.lane.idle();
  git(gone.remote, 'branch', '-D', 'infra');
  g.clock.t += 6 * 60e3; await g.lane.realertApprovals();
  assert.equal(waits(g.items), 0); assert.equal(g.lane.get(id3).realert.stop, 'branch deleted');

  // a return recorded before the reminders existed has no askedAt: never reminded, also after a restart
  const old = makeWorld(); old.branch('infra', infraFiles);
  const dir = tmp('lane-state-');
  const o1 = mk(old, { stateDir: dir });
  const id4 = hold(o1.lane, 'infra'); await o1.lane.idle(); o1.lane.stop();
  const file = path.join(dir, 'integration', 'requests.jsonl');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(/"askedAt":"[^"]*",?/g, ''));
  const o = mk(old, { stateDir: dir });
  assert.equal(o.lane.get(id4).outcome, 'needs_approval'); assert.equal(o.lane.get(id4).askedAt, undefined);
  o.clock.t += 6 * 60e3; await o.lane.realertApprovals();
  assert.equal(waits(o.items), 0);
});
