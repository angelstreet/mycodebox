// 2026-11-29 replay (fake names and ids): the manager moved two leftover bugs to another live session and accepted the rest in words only. The done
// check then told the first session to claim and fix them. Facts only: the other session's found-bug claim, and the recorded accepted final.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { claimedElsewhere } from '../handoff.js';
import { doneWithOpenOf, doneWithOpenMessage, DECIDED_RULE } from '../status-honesty.js';
import { createFoundBugs } from '../found-bugs.js';
import { classifyStall } from '../stall.js';
import { touchedLeftovers, reflectionEligible, fixFirstMessage } from '../goal-check.js';
import { leftoversMessage, closingReviewMessage, createDoneCheck } from '../done-check.js';
import { unrecordedAnswerOf, acceptHint } from '../final-accept.js';
import { tmp } from './helpers-tmp.js';

const A = 'bug-aaaaaaaa', B = 'bug-bbbbbbbb';
const done = (left, unv = 'none') => `STATUS: done — prefs synced · goal: achieved · evidence: commit abc1234 · closing review: docs none needed · leftovers ${left} · unverified ${unv} · bugs: none`;
const both = new Set([A, B]);

test('claimedElsewhere: only another live session\'s claim hands a bug off', () => {
  const claims = new Map([[A, { by: 'other' }], [B, { by: 'me' }], ['bug-cccccccc', { by: 'gone' }]]);
  assert.deepEqual([...claimedElsewhere(claims, ['me', 'other'], 'me')], [A]);
});

test('found-bugs claimsNow reads the live claims; release and expiry end them', async () => {
  let t = Date.parse('2026-01-01T10:00:00Z');
  const store = createFoundBugs({ stateDir: tmp('handoff-'), now: () => t });
  const { bug } = await store.add({ title: 'x', session: 'me', test: true });
  assert.equal(store.claimsNow().size, 0);
  await store.claim(bug.id, { session: 'other' });
  assert.equal(store.claimsNow().get(bug.id).by, 'other');
  t += 3 * 3600 * 1000;
  assert.equal(store.claimsNow().size, 0);
});

test('leftovers all claimed elsewhere do not hold the done line, whatever note follows the ids', () => {
  const line = done(`${A}, ${B} (now owned by other-session)`);
  assert.ok(doneWithOpenOf(line), 'with no claim recorded, the session\'s own words decide nothing');
  assert.equal(doneWithOpenOf(line, { elsewhere: both }), null);
  assert.equal(classifyStall({ plain: [line], state: 'done' }).case, 'needs_manager');
  assert.equal(classifyStall({ plain: [line], state: 'done', elsewhere: both }).case, 'done');
  assert.equal(reflectionEligible(line, { elsewhere: both }), true);
  assert.deepEqual(touchedLeftovers([A, B], { name: 'me', elsewhere: both }), []);
});

test('an undecided leftover, extra work beside a claimed id, or an unverified item still blocks done', () => {
  const one = new Set([A]);
  const od = doneWithOpenOf(done(`${A}, ${B}`), { elsewhere: one });
  assert.equal(od.ids, 1);
  assert.deepEqual(od.theirs, [A]);
  const msg = doneWithOpenMessage(od);
  assert.ok(msg.includes(`${A} is claimed by another live session`) && msg.includes('do not claim or fix it') && msg.includes(DECIDED_RULE));
  assert.ok(doneWithOpenOf(done(`${A}, packaged app not built`), { elsewhere: one }));
  const unv = doneWithOpenOf(done(`${A}, ${B}`, 'desktop app'), { elsewhere: both });
  assert.deepEqual(unv.open, ['unverified: desktop app']);
  assert.equal(classifyStall({ plain: [done(A, 'desktop app')], state: 'done', elsewhere: one }).case, 'needs_manager');
  assert.equal(reflectionEligible(done(`${A}, ${B}`), { elsewhere: one }), false);
});

test('every push that asks for open work names the way out when it was already decided', () => {
  for (const m of [doneWithOpenMessage({ open: ['unverified: x'] }), fixFirstMessage([{ id: A, why: 'large' }]), leftoversMessage(['x']), closingReviewMessage()]) assert.ok(m.includes(DECIDED_RULE), m);
  assert.match(closingReviewMessage(), /leftovers none · unverified none/);
  assert.doesNotMatch(closingReviewMessage(), /filed ids/);
});

test('the manager\'s text to a done-with-open stop must say whether it accepts', () => {
  const ask = { session: 's1', by: 'manager-agent', payload: { keys: 'accepted' }, stop: { doneWithOpen: ['unverified: x'] } };
  assert.match(unrecordedAnswerOf(ask), /accept_final.*Nothing was sent/);
  for (const patch of [{ payload: { keys: 'ok', accept_final: true } }, { payload: { keys: 'finish x', accept_final: false } }, { payload: { key: '1' } }, { by: 'owner' }, { stop: {} }, { stop: null }, { accepted: true }, { suggesting: true }]) {
    assert.equal(unrecordedAnswerOf({ ...ask, ...patch }), '', JSON.stringify(patch));
  }
  // the published status can be one poll behind the manager's record, which already raised the event: that record refuses too
  for (const stop of [null, {}]) assert.match(unrecordedAnswerOf({ ...ask, stop, live: ask.stop }), /accept_final/);
  assert.equal(unrecordedAnswerOf({ ...ask, stop: null, live: {} }), '');
  assert.equal(unrecordedAnswerOf({ ...ask, stop: null, live: ask.stop, payload: { keys: 'ok', accept_final: false } }), '');
  assert.match(acceptHint('s1'), /\/api\/manager\/accept-final\/s1 \{"by":"manager-agent"\}/);
});

test('done-check: no push for claimed-elsewhere leftovers, also after the claim ends; an undecided one is pushed', async () => {
  const sent = [];
  let claimed = both, t = Date.now();
  const text = { 'handed-off': done(`${A}, ${B}`), 'half-decided': done(`${A}, ${B}`) };
  const check = createDoneCheck({
    stateDir: tmp('handoff-check-'), git: async () => { throw new Error('no repo'); }, mode: () => 'live', now: () => t, pressure: () => ({ loadPerCore: 0.1, ramAvailPct: 80 }),
    handedOff: (n) => (n === 'handed-off' ? claimed : new Set([A])),
    listDone: async () => Object.entries(text).map(([name, t]) => ({ name, cwd: '/nowhere', text: t, working: false, draft: false })),
    listBlocked: async () => [], listSessions: async () => [], goalEntryOf: () => null, draftNow: async () => false,
    goalGate: { forget: async () => {}, evaluate: async () => null, sent: async () => {} },
    send: async (name, m) => { sent.push({ name, m }); }, record: async () => {},
  });
  for (let i = 0; i < 4; i++) { await check.tick(); t += 31 * 60e3; }
  claimed = new Set();
  for (let i = 0; i < 4; i++) { await check.tick(); t += 31 * 60e3; }
  assert.deepEqual(sent.filter((x) => x.name === 'handed-off'), []);
  const other = sent.filter((x) => x.name === 'half-decided');
  assert.equal(other.length, 1, JSON.stringify(sent));
  assert.match(other[0].m, /do not claim or fix it/);
});
