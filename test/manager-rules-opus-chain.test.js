// Owner 2026-12-05: with the manager stopped, everything is done automatically or approved by Opus when required, and only what
// Opus (then Fable) cannot answer reaches the owner. manager-rules-exec.js + manager-judgement.js.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createRulesExecutor, APPROVER } from '../manager-rules-exec.js';
import { parseVerdict, nextModel } from '../manager-judgement.js';
import { mayAcceptFinal, acceptedLine, OPUS_APPROVER } from '../final-accept.js';

const usage = { input_tokens: 1, output_tokens: 1 };
const reply = (v) => (typeof v === 'string' ? JSON.stringify({ result: v, usage }) : JSON.stringify({ result: JSON.stringify(v), usage }));
const modelOf = (args) => args[args.indexOf('--model') + 1];

function mk({ verdicts = [], accept = 'ok', facts = { managerStarted: false } } = {}) {
  const actions = [], sends = [], notices = [], models = [], accepted = [];
  const ex = createRulesExecutor({
    config: () => ({ rulesAct: true }),
    appendAction: (r) => actions.push(r),
    send: async (s, text) => sends.push({ s, text }),
    ownerNotice: async (n) => notices.push(n),
    exec: async (args) => { models.push(modelOf(args)); const v = verdicts.shift(); if (v === undefined) throw new Error('no verdict'); return reply(v); },
    facts: async () => facts,
    acceptFinal: accept === null ? null : async (s, note) => { if (accept === 'refuse') throw new Error('a manager can answer'); accepted.push({ s, note }); },
    log: { error: () => {} },
  });
  return { ex, actions, sends, notices, models, accepted };
}
const BODY = 'abd-p4 needs the manager: record the accepted final result (accept_final) for phone audio [final? record it: POST /api/manager/accept-final/abd-p4 {"by":"manager-agent"} or "accept_final":true on your send]';
const ev = (body = BODY) => ({ key: 'abd-p4:needs-manager', kind: 'needs-manager', session: 'abd-p4', title: 'abd-p4: needs the manager', body });

test('parseVerdict: a message quoting a brace no longer fails as bad-json (the 2026-12-05 accept requests)', () => {
  const r = parseVerdict('technical-answer', 'Here: {"verdict":"accept-final","message":"recorded with {\\"by\\":\\"manager-agent\\"}","reason":"done, evidence named"}');
  assert.equal(r.verdict, 'accept-final'); assert.match(r.message, /manager-agent/);
  assert.equal(parseVerdict('technical-answer', 'no json at all').error, 'no-json');
  assert.equal(parseVerdict('technical-answer', '{broken').error, 'no-json');
  assert.equal(parseVerdict('technical-answer', '{"verdict": oops}').error, 'bad-json');
  assert.match(parseVerdict('technical-answer', '{"verdict":"maybe"}').error, /bad-verdict/);
});

test('nextModel: Sonnet/Haiku -> Opus -> Fable -> the owner', () => {
  assert.equal(nextModel('sonnet'), 'opus'); assert.equal(nextModel('haiku'), 'opus');
  assert.equal(nextModel('opus'), 'fable'); assert.equal(nextModel('fable'), null);
});

test('a Sonnet accept climbs to Opus; the Opus accept records the final result as opus-approver', async () => {
  const m = mk({ verdicts: [{ verdict: 'accept-final', reason: 'done' }, { verdict: 'accept-final', reason: 'audio merged, evidence named' }] });
  await m.ex.handle(ev());
  assert.deepEqual(m.models, ['sonnet', 'opus']);
  assert.equal(m.accepted.length, 1); assert.equal(m.accepted[0].s, 'abd-p4'); assert.match(m.accepted[0].note, /^opus: audio merged/);
  assert.match(m.actions[0].action, /escalated to opus/);
  assert.match(m.actions.at(-1).action, new RegExp(`accepted as final by ${APPROVER} \\(opus\\)`));
  assert.equal(m.notices.length, 0); assert.equal(m.sends.length, 0);
});

test('a bad reply climbs instead of dying in the digest', async () => {
  const m = mk({ verdicts: ['not json', { verdict: 'answer', message: 'prune the oldest archives first', reason: 'reversible' }] });
  await m.ex.handle(ev('abd-p4 needs the manager: which archive window?'));
  assert.deepEqual(m.models, ['sonnet', 'opus']);
  assert.equal(m.sends.length, 1); assert.match(m.sends[0].text, /prune the oldest/);
});

test('needs-owner climbs Opus then Fable; only then one owner notice', async () => {
  const no = { verdict: 'needs-owner', message: 'pick A or B', reason: 'unsure' };
  const m = mk({ verdicts: [no, no, no] });
  await m.ex.handle(ev('abd-p4 needs the manager: keep the 24 h archive or the 1 h one?'));
  assert.deepEqual(m.models, ['sonnet', 'opus', 'fable']);
  assert.equal(m.notices.length, 1); assert.match(m.notices[0].title, /abd-p4: a decision is yours/); assert.match(m.notices[0].body, /Opus could not answer/);
  assert.equal(m.sends.length, 0); assert.equal(m.ex.pending().length, 1);
});

test('an owner floor (money) goes straight to the owner, no climb', async () => {
  const m = mk({ verdicts: [{ verdict: 'needs-owner', reason: 'spending' }] });
  await m.ex.handle(ev('abd-p4 needs the manager: should we buy a bigger SD card, about 30 EUR?'));
  assert.deepEqual(m.models, ['sonnet']);
  assert.equal(m.notices.length, 1); assert.match(m.actions.at(-1).reason, /owner floor/);
});

test('a refused record (a manager is up again) reaches the owner instead of a silent accept', async () => {
  const r = mk({ verdicts: [{ verdict: 'accept-final' }, { verdict: 'accept-final', reason: 'done' }], accept: 'refuse' });
  await r.ex.handle(ev());
  assert.equal(r.accepted.length, 0); assert.equal(r.notices.length, 1); assert.match(r.actions.at(-1).reason, /refused/);
});

test('final-accept: opus-approver accepts only through the approver path, and the card says Opus', () => {
  assert.equal(mayAcceptFinal(OPUS_APPROVER), false);
  assert.equal(mayAcceptFinal(OPUS_APPROVER, { approver: true }), true);
  assert.equal(mayAcceptFinal('some-session', { approver: true }), false);
  assert.match(acceptedLine({ by: OPUS_APPROVER }), /accepted as final by Opus/);
});

// Owner 2026-12-06: a done with open items goes straight to Opus, once per closing text; a question put to the owner is never judged.
const DONE_OPEN = 'switch-failed needs the manager: said done, not fully confirmed: unverified: notice copy [final? record it: POST /api/manager/accept-final/switch-failed or "accept_final":true on your send]';
const evDone = (body = DONE_OPEN) => ({ key: 'switch-failed:needs-manager', kind: 'needs-manager', session: 'switch-failed', title: 'switch-failed: needs the manager', body });

test('a done with open items skips Sonnet: Opus records it', async () => {
  const m = mk({ verdicts: [{ verdict: 'accept-final', reason: 'cosmetic, tested, pushed' }] });
  await m.ex.handle(evDone());
  assert.deepEqual(m.models, ['opus']);
  assert.equal(m.accepted.length, 1); assert.match(m.accepted[0].note, /^opus:/);
});

test('one closing text is judged once: a re-sent block is dropped, new open items are judged', async () => {
  const m = mk({ verdicts: [{ verdict: 'answer', message: 'check the notice on a phone', reason: 'not checked' }, { verdict: 'accept-final', reason: 'checked' }] });
  await m.ex.handle(evDone());
  await m.ex.handle(evDone());
  assert.deepEqual(m.models, ['opus']);
  assert.equal(m.actions.at(-1).rule, 'judged-once');
  await m.ex.handle(evDone(DONE_OPEN.replace('notice copy', 'phone layout')));
  assert.deepEqual(m.models, ['opus', 'opus']);
});

test('a done already accepted as final is not judged again', async () => {
  const m = mk({ verdicts: [], facts: { managerStarted: false, acceptedFinal: true } });
  await m.ex.handle(evDone());
  assert.deepEqual(m.models, []); assert.equal(m.actions.at(-1).rule, 'already-accepted');
});

test('a question put to the owner (owner-stop check sent it on as technical) is never answered by the judge', async () => {
  const m = mk({ verdicts: [{ verdict: 'answer', message: 'yes, do 1, 2 and 3' }] });
  await m.ex.handle({ ...ev('manager-owner asked the owner: should I do 1, 2 and 3? [model check: technical]'), key: 'manager-owner:needs-manager', session: 'manager-owner', ownerAsk: true });
  assert.deepEqual(m.models, []); assert.equal(m.sends.length, 0);
  assert.equal(m.notices.length, 1); assert.equal(m.actions.at(-1).rule, 'owner-ask');
});

test('the same open items after 15 min (new work, same words) are judged again', async () => {
  let t = 1_000_000;
  const models = [];
  const ex = createRulesExecutor({ config: () => ({ rulesAct: true }), appendAction: () => {}, send: async () => {}, ownerNotice: async () => {},
    exec: async (args) => { models.push(modelOf(args)); return reply({ verdict: 'answer', message: 'verify it', reason: 'open' }); },
    facts: async () => ({ managerStarted: false }), now: () => t, log: { error: () => {} } });
  await ex.handle(evDone()); t += 60_000; await ex.handle(evDone());
  assert.deepEqual(models, ['opus']);
  t += 16 * 60_000; await ex.handle(evDone());
  assert.deepEqual(models, ['opus', 'opus']);
});
