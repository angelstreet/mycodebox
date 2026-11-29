// The lane's order for the machine lock (manager 2026-11-29): in-turn, then queued, then live; a live review waits at most
// LIVE_WAIT_MAX; a queued review keeps asking while its request waits and stops cleanly once it does not; nothing running is
// interrupted; nothing is skipped or turned into a pass.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createUiReview, createReviewOrder, BUSY_TRIES, GATE, LIVE_WAIT_MAX } from '../ui-review-lane.js';
import { tmp } from './helpers-tmp.js';

const BUSY = { code: 3, out: 'ui-review-gate: cannot uir-1 another UI review held this machine for 10 min: request again\n' };
const say = (code, word, text) => ({ code, out: `ui-review-gate: ${word} uir-2 ${text}\n` });
const tick = () => new Promise((r) => setImmediate(r));

test('the slot goes to in-turn, then queued, then live, first come first served within a kind', async () => {
  const o = createReviewOrder();
  const first = await o.take('queued');   // holds the slot
  const got = [];
  const ask = (kind, name) => o.take(kind).then((rel) => { got.push(name); rel(); });
  const p = [ask('live', 'live1'), ask('queued', 'q1'), ask('turn', 'turn1'), ask('queued', 'q2'), ask('turn', 'turn2')];
  await tick();
  assert.deepEqual(got, [], 'nothing runs while the slot is held: the running review is never interrupted');
  first();
  await Promise.all(p);
  assert.deepEqual(got, ['turn1', 'turn2', 'q1', 'q2', 'live1']);
});

test(`a live review that waited ${LIVE_WAIT_MAX / 60000} min goes next, ahead of a turn`, async () => {
  let t = 0;
  const o = createReviewOrder({ now: () => t });
  const hold = await o.take('turn');
  const got = [];
  const live = o.take('live').then((rel) => { got.push('live'); return rel; });
  t = LIVE_WAIT_MAX - 1;
  const turn = o.take('turn').then((rel) => { got.push('turn'); return rel; });
  t = LIVE_WAIT_MAX;
  hold();
  (await live)();
  (await turn)();
  assert.deepEqual(got, ['live', 'turn']);
  // one minute short of the limit, the turn still goes first
  t = 0;
  const o2 = createReviewOrder({ now: () => t });
  const h2 = await o2.take('turn');
  const got2 = [];
  const l2 = o2.take('live').then((rel) => { got2.push('live'); return rel; });
  const t2 = o2.take('turn').then((rel) => { got2.push('turn'); return rel; });
  t = LIVE_WAIT_MAX - 60_000;
  h2(); (await t2)(); (await l2)();
  assert.deepEqual(got2, ['turn', 'live']);
});

test('a waiting review whose request left the queue stops without the slot ever freeing', async () => {
  const o = createReviewOrder({ pollMs: 10 });
  const hold = await o.take('turn');
  let wanted = true;
  const q = o.take('queued', () => wanted);
  wanted = false;
  assert.equal(await q, null, 'stops while the slot is still held');
  hold();
  assert.deepEqual(o.state(), { holder: null, waiting: [] });
  const again = await o.take('live');   // the slot is free, not leaked to the stopped review
  assert.equal(typeof again, 'function');
  again();
});

// createUiReview with a fake shell: only the reviewer's answers vary, in order (the last one repeats)
function reviewer(answers) {
  let asked = 0;
  const run = async (cmd, { cwd }) => {
    if (cmd.includes('ui-review-closure.py')) { writeFileSync(join(cwd, '.imports'), ''); return { code: 0, out: '' }; }
    if (cmd.startsWith('tar ')) { mkdirSync(dirname(join(cwd, GATE)), { recursive: true }); writeFileSync(join(cwd, GATE), ''); return { code: 0, out: '' }; }
    return answers[Math.min(asked++, answers.length - 1)];
  };
  const stateDir = tmp('uiorder-');
  const ui = createUiReview({ stateDir, git: async () => ({ code: 0, out: '', err: '' }), run });
  const cfg = { from: stateDir, ref: 'origin/main', repo: 'virtualpytest', timeoutMin: 1 };
  return { ui, cfg, stateDir, asked: () => asked };
}

test('a queued review asks again past BUSY_TRIES while its request waits, and the real verdict counts', async () => {
  const answers = [...Array(BUSY_TRIES + 3).fill(BUSY), say(1, 'fail', 'got worse')];
  const { ui, cfg, stateDir, asked } = reviewer(answers);
  const u = await ui.review(cfg, { id: 'int-1-q', mode: 'pre-merge', tree: stateDir, base: 'abc', kind: 'queued' });
  assert.equal(u.verdict, 'fail');
  assert.equal(asked(), BUSY_TRIES + 4);
});

test('a queued review whose request left stops between tries as `cannot`, never a pass', async () => {
  let left = false;
  const { ui, cfg, stateDir, asked } = reviewer([BUSY, BUSY, say(0, 'pass', 'fine')]);
  const wanted = () => { if (asked() >= 2) left = true; return !left; };
  const u = await ui.review(cfg, { id: 'int-2-q', mode: 'pre-merge', tree: stateDir, base: 'abc', kind: 'queued', wanted });
  assert.equal(u.verdict, 'cannot');
  assert.equal(u.stopped, true);
  assert.equal(asked(), 2);
});

test('turn and live keep BUSY_TRIES: a lock that stays busy is `cannot`, never a pass', async () => {
  for (const kind of ['turn', 'live']) {
    const { ui, cfg, stateDir, asked } = reviewer([BUSY]);
    const u = await ui.review(cfg, { id: `int-3-${kind}`, mode: kind === 'live' ? 'live' : 'pre-merge', tree: stateDir, base: 'abc', kind });
    assert.equal(u.verdict, 'cannot', kind);
    assert.equal(asked(), BUSY_TRIES, kind);
    assert.match(u.summary, /\(3 tries\)/);
  }
});

test('a failed live review comes back as fail, with how long it waited for the slot', async () => {
  const { ui, cfg, stateDir } = reviewer([say(1, 'fail', 'got worse')]);
  const u = await ui.review(cfg, { id: 'int-4', mode: 'live', tree: stateDir, base: 'abc', kind: 'live' });
  assert.equal(u.verdict, 'fail');
  assert.equal(typeof u.orderWaitS, 'number');
});

test('between busy tries the slot is given back: a turn that came meanwhile goes before the queued retry', async () => {
  const order = [];
  let asked = 0;
  let release;
  const gate = new Promise((r) => { release = r; });
  const run = async (cmd, { cwd }) => {
    if (cmd.includes('ui-review-closure.py')) { writeFileSync(join(cwd, '.imports'), ''); return { code: 0, out: '' }; }
    if (cmd.startsWith('tar ')) { mkdirSync(dirname(join(cwd, GATE)), { recursive: true }); writeFileSync(join(cwd, GATE), ''); return { code: 0, out: '' }; }
    const who = /int-(\w+)/.exec(cwd)?.[1];
    order.push(who);
    if (who === 'q' && asked++ === 0) { await gate; return BUSY; }
    return say(0, 'pass', 'fine');
  };
  const stateDir = tmp('uiorder-');
  const ui = createUiReview({ stateDir, git: async () => ({ code: 0, out: '', err: '' }), run });
  const cfg = { from: stateDir, ref: 'origin/main', repo: 'virtualpytest', timeoutMin: 1 };
  const q = ui.review(cfg, { id: 'int-q', mode: 'pre-merge', tree: stateDir, base: 'abc', kind: 'queued' });
  while (!order.length) await tick();
  const t = ui.review(cfg, { id: 'int-t', mode: 'pre-merge', tree: stateDir, base: 'abc', kind: 'turn' });
  await tick();
  release();
  assert.equal((await t).verdict, 'pass');
  assert.equal((await q).verdict, 'pass');
  assert.deepEqual(order, ['q', 't', 'q']);
});

test('no kind: straight to the lock as before (the off switch)', async () => {
  const { ui, cfg, stateDir, asked } = reviewer([BUSY]);
  const u = await ui.review(cfg, { id: 'int-5', mode: 'pre-merge', tree: stateDir, base: 'abc' });
  assert.equal(u.verdict, 'cannot');
  assert.equal(asked(), BUSY_TRIES);
  assert.equal(u.orderWaitS, undefined);
});
