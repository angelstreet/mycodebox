// Two follow-ups to undelivered Mac approvals (approved suggestions 20 and 21, 2026-11-30): a model's approval from before the owner rule is judged
// once under it, and the manager is reminded of one that stays undelivered. Opus is a fake: no model is called.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tmp } from './helpers-tmp.js';
import { createSuggestions, doneSince, markDone, recallNotice } from '../suggestions.js';
import { parkedRowsHtml } from '../public/parked-view.js';
import { createSuggestionTriage } from '../suggestion-triage.js';

const MAC = 'mac:demo-abc123', HOUR = 3600000;
const BEFORE = Date.parse('2026-11-29T20:00:00Z'), AFTER = Date.parse('2026-11-30T12:00:00Z');
const TURN = ['Suggestions:', 'Worth doing:', '1. add a unit test for two catch-ups at once', '2. put a new shortcut on the phone home screen',
  '3. log every refused lease claim with the name of its holder', 'STATUS: needs-owner: improvement suggestions above, nothing built - should I do 1?'].join('\n');
const yesAll = [1, 2, 3].map((n) => ({ n, decision: 'yes', why: 'cheap' }));
function make(at = BEFORE, name = MAC) {
  const dir = tmp('recheck-'), clock = { t: at };
  const open = () => createSuggestions({ stateDir: dir, now: () => clock.t });
  const l = open();
  l.observe(name, TURN);
  return { dir, l, clock, open };
}
const rig = (l, dir, reply) => {
  const prompts = [], recalled = [];
  const tri = createSuggestionTriage({ stateDir: dir, ledger: l, mode: () => 'live', ask: async (p) => { prompts.push(p); return reply(); },
    onRecalled: async (name, items) => recalled.push(...items.map((i) => `${name}:${i.n}`)) });
  return { tri, prompts, recalled };
};
const ns = (rows) => rows.map((r) => r.n);
const VERDICTS = { ok: true, text: '1: YES - cheap test\n2: OWNER frontend proposed no - adds something on a screen\n3: NO - small value' };

test('only a model\'s undelivered approval from before the rule is rechecked', () => {
  const { l, clock } = make();
  l.triaged(MAC, yesAll.slice(0, 1));
  l.answer(MAC, { 2: 'yes' });                       // the owner's own
  clock.t = AFTER; l.triaged(MAC, yesAll.slice(2));  // approved under the new rule
  assert.deepEqual(l.toRecheck().map((x) => [x.session, ns(x.items)]), [[MAC, [1]]]);
  l.markDelivered(MAC, 1, { how: 'it answered' });
  assert.deepEqual(l.toRecheck(), []);
  const t = make(BEFORE, 'local-session'); t.l.triaged('local-session', yesAll);
  assert.deepEqual(t.l.toRecheck(), []);
});

test('the owner\'s item comes back and stays visible; the other verdicts leave the approval; each is judged once', async () => {
  const { dir, l, clock, open } = make();
  l.triaged(MAC, yesAll); clock.t = AFTER;
  const r = rig(l, dir, () => VERDICTS);
  await r.tri.recheck();
  assert.deepEqual(r.recalled, [`${MAC}:2`]);
  assert.deepEqual(ns(l.undelivered()), [1, 3]);
  // visible although Opus proposes no (it was a yes) and although the Mac session is not listed as running
  assert.deepEqual(ns(l.ownerItems(() => false)), [2]);
  assert.equal(l.get(MAC).items[1].approvedBy, 'opus');
  await r.tri.recheck();
  assert.equal(r.prompts.length, 1);
  const again = open();   // a restart reconciles: the item is not answered 'no' behind the owner's back
  assert.deepEqual(ns(again.ownerItems()), [2]);
  again.answer(MAC, { 2: 'yes' });
  assert.deepEqual(again.undelivered().map((u) => [u.n, u.by]).sort(), [[1, 'opus'], [2, 'owner'], [3, 'opus']]);
  assert.deepEqual(again.toRecheck(), []);
});

test('a failed model call changes nothing and is tried again', async () => {
  const { dir, l } = make();
  l.triaged(MAC, yesAll);
  let up = false;
  const r = rig(l, dir, () => (up ? VERDICTS : { ok: false, error: 'usage limit' }));
  await r.tri.recheck();
  assert.deepEqual([ns(l.undelivered()), r.recalled], [[1, 2, 3], []]);
  up = true; await r.tri.recheck();
  assert.deepEqual(r.recalled, [`${MAC}:2`]);
});

test('an approval whose session is already in the backlog comes back to the owner too', async () => {
  const { dir, l } = make();
  l.triaged(MAC, yesAll); l.drop(MAC);
  const r = rig(l, dir, () => VERDICTS);
  await r.tri.recheck();
  assert.deepEqual(ns(l.ownerItems()), [2]);
  assert.deepEqual(ns(l.undelivered()), [1, 3]);
  assert.deepEqual(ns(l.backlog()).sort(), [1, 3]);
});

test('the manager is reminded after a few hours, once per item', () => {
  const { l, clock, open } = make(AFTER);
  l.answer(MAC, { 1: 'yes', 2: 'yes' });
  clock.t = AFTER + 3 * HOUR - 1;
  assert.deepEqual(l.toRemind(3 * HOUR), []);
  clock.t = AFTER + 3 * HOUR;
  assert.deepEqual(ns(l.toRemind(3 * HOUR)), [1, 2]);
  l.markDelivered(MAC, 1, { how: 'it answered' });
  assert.deepEqual(ns(l.toRemind(3 * HOUR)), [2]);
  l.reminded(l.toRemind(3 * HOUR));
  assert.deepEqual(l.toRemind(3 * HOUR), []);
  assert.deepEqual(open().toRemind(3 * HOUR), []);   // a restart does not remind again
});

test('an approval still to be rechecked is not one to pass on yet; the owner\'s confirmation restarts its clock', () => {
  const { l, clock } = make();
  l.triaged(MAC, yesAll.slice(0, 1)); clock.t = AFTER;
  assert.deepEqual(l.toRemind(3 * HOUR, { skipOldRule: true }), []);
  assert.deepEqual(ns(l.toRemind(3 * HOUR)), [1]);
  l.rechecked(MAC, [{ n: 1, decision: 'yes' }]);
  assert.deepEqual(ns(l.toRemind(3 * HOUR, { skipOldRule: true })), [1]);
  l.reminded(l.toRemind(3 * HOUR));
  l.ownerReview(MAC, 1, 'yes');
  assert.deepEqual(l.toRemind(3 * HOUR), []);
  clock.t = AFTER + 3 * HOUR;
  assert.deepEqual(ns(l.toRemind(3 * HOUR)), [1]);
});

test('the model is not shown a task written from its own approval; an item checked that way is checked once more', async () => {
  const { dir, l, clock } = make();
  l.triaged(MAC, yesAll.slice(0, 1)); clock.t = AFTER;
  Object.assign(l.get(MAC).items[0], { rule: '2026-11-30' });   // what the first recheck left behind
  const prompts = [];
  let goal = 'build the approved improvement suggestions (1): add a unit test for two catch-ups at once';
  const tri = createSuggestionTriage({ stateDir: dir, ledger: l, mode: () => 'live', goalOf: () => goal, ask: async (p) => { prompts.push(p); return { ok: true, text: '1: YES - cheap test' }; } });
  await tri.recheck();
  assert.equal(prompts.length, 1);
  assert.doesNotMatch(prompts[0], /Its task:|build the approved/);
  assert.deepEqual(l.toRecheck(), []);
  goal = 'speed up the catch-up job';
  const t = make(); t.l.triaged(MAC, yesAll.slice(0, 1));
  await createSuggestionTriage({ stateDir: t.dir, ledger: t.l, mode: () => 'live', goalOf: () => goal, ask: async (p) => { prompts.push(p); return { ok: true, text: '1: YES - cheap test' }; } }).recheck();
  assert.match(prompts[1], /Its task: speed up the catch-up job/);
});

test('a done line after the approval is found for the reminder, an earlier or foreign one is not', () => {
  const row = (at, session = MAC, kind = 'done') => ({ at: new Date(at).toISOString(), session, kind, line: `at ${at}` });
  assert.equal(doneSince([row(BEFORE - HOUR), row(AFTER, 'mac:other-1')], MAC, BEFORE), null);
  assert.equal(doneSince([row(BEFORE + HOUR), row(AFTER), row(AFTER + HOUR, MAC, 'goal')], MAC, BEFORE).line, `at ${AFTER}`);
});

test('a withdrawn approval says its session reported done since: on the owner\'s row, also when that done comes later', async () => {
  const { dir, l, clock } = make();
  l.triaged(MAC, yesAll); clock.t = AFTER;
  await rig(l, dir, () => VERDICTS).tri.recheck();
  const row = (at, session = MAC) => ({ kind: 'done', session, at: new Date(at).toISOString(), line: 'STATUS: done' });
  const marks = (events) => markDone(l.ownerItems(), () => events).map((r) => !!r.doneSince);
  assert.deepEqual(marks([]), [false]);
  assert.deepEqual(marks([row(BEFORE - HOUR), row(AFTER, 'mac:other-1')]), [false]);   // before the approval, or another session's
  assert.deepEqual(marks([row(BEFORE + HOUR)]), [true]);   // since the approval, also before the recall
  assert.deepEqual(marks([row(AFTER + HOUR)]), [true]);
  assert.match(parkedRowsHtml(markDone(l.ownerItems(), () => [row(AFTER)])), /reported done after the first approval/);
  assert.doesNotMatch(parkedRowsHtml(markDone(l.ownerItems(), () => [])), /reported done/);
  // a row merged from two sessions: the twin's done counts; a row that was never an approval reads no ledger
  assert.equal(markDone([{ session: 'a', also: [{ session: MAC, approvedAt: BEFORE }] }], () => [row(AFTER)])[0].doneSince, true);
  markDone([{ session: MAC, n: 1 }], () => assert.fail('ledger read'));
});

test('the manager\'s recall notice says "never delivered" only with no done since', () => {
  const item = { n: 2, approvedBy: 'opus', text: 'x'.repeat(400) };
  const plain = recallNotice(MAC, item, null), done = recallNotice(MAC, item, { line: 'STATUS: done' });
  assert.match(plain.body, /never delivered/);
  assert.doesNotMatch(plain.title, /reported done/);
  assert.match(done.title, /do NOT pass on suggestion 2.*reported done since/);
  assert.match(done.body, /reported done since: check what it built/);
  assert.doesNotMatch(done.body, /never delivered/);
  assert.ok(done.body.length <= 300);
});
