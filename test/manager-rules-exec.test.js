import test from 'node:test';
import assert from 'node:assert/strict';
import { createRulesExecutor, settingsOf, tokensOf } from '../manager-rules-exec.js';
import { createManagerEvents } from '../manager-events.js';

const usage = { input_tokens: 10, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000, output_tokens: 5 };
const reply = (obj) => JSON.stringify({ result: JSON.stringify(obj), total_cost_usd: 0.002, usage });

function mk({ cfg = { rulesAct: true }, verdicts = [], facts = {}, sendFails = false, t0 = Date.parse('2026-12-04T12:00:00Z'), startBuilder = null } = {}) {
  const actions = [], sends = [], notices = [], calls = [];
  let t = t0;
  const ex = createRulesExecutor({
    config: () => cfg,
    appendAction: (r) => actions.push(r),
    send: async (s, text) => { if (sendFails) throw new Error('409 busy'); sends.push({ s, text }); },
    ownerNotice: async (n) => notices.push(n),
    exec: async (args) => { calls.push(args); const v = verdicts.shift(); if (!v) throw new Error('no verdict'); return reply(v); },
    facts: async () => facts,
    now: () => t,
    log: { error: () => {} },
    startBuilder,
  });
  return { ex, actions, sends, notices, calls, tick: (ms) => { t += ms; } };
}

test('off by default: nothing acts, nothing is logged', async () => {
  const m = mk({ cfg: {} });
  assert.equal(await m.ex.handle({ kind: 'lease', key: 'lease:released', title: 'x' }), null);
  assert.equal(m.actions.length, 0);
  assert.equal(settingsOf({}).act, false);
  assert.deepEqual(settingsOf({}).rules, ['*']);
});

test('a drop is logged with by rules, the rule id, the event and the reason', async () => {
  const m = mk();
  await m.ex.handle({ at: '2026-12-04T11:00:00Z', key: 'lease:released', kind: 'lease', title: 'lease released' });
  const a = m.actions[0];
  assert.equal(a.by, 'rules'); assert.equal(a.route, 'drop'); assert.equal(a.rule, 'notice');
  assert.equal(a.event.key, 'lease:released'); assert.match(a.reason, /notice/); assert.match(a.decision, /rule notice/);
});

test('no rule matched: never dropped, goes to the digest, one owner notice per window', async () => {
  const m = mk({ cfg: { rulesAct: true, rulesDigestHours: 3 } });
  await m.ex.handle({ key: 's1:odd-event', kind: 'odd-event', session: 's1', title: 'odd event filed' });
  await m.ex.handle({ key: 's2:orphaned-task', kind: 'orphaned-task', session: 's2', title: 'task open' });
  assert.equal(m.actions[0].route, 'manager'); assert.match(m.actions[0].action, /digest/);
  assert.equal(m.ex.pending().length, 2);
  m.tick(3 * 3600e3);
  const n = await m.ex.digestTick();
  assert.match(n.title, /2 event/); assert.match(n.body, /s1: 1/);
  assert.equal(m.notices.length, 1); assert.equal(m.ex.pending().length, 0);
  assert.equal(m.actions.at(-1).route, 'digest');
  await m.ex.handle({ key: 's3:odd-event', kind: 'odd-event', session: 's3', title: 'again' });
  assert.equal(await m.ex.digestTick(), null, 'not before the window passes');
});

test('own digest notice coming back through the feed is ignored', async () => {
  const m = mk();
  assert.equal(await m.ex.handle({ key: 'manager-rules:digest', kind: 'digest', session: 'manager-rules' }), null);
  assert.equal(m.actions.length, 0);
});

test('ask-route: owner verdict goes to the digest; manager verdict chains to a technical answer that is sent', async () => {
  const m = mk({ verdicts: [{ verdict: 'manager', reason: 'technical' }, { verdict: 'answer', message: 'use port 8080', reason: 'r' }], facts: { managerStarted: true } });
  await m.ex.handle({ key: 's1:asks', kind: 'asks', session: 's1', title: 's1 asks you', body: 'which port?' });
  assert.equal(m.calls.length, 2);
  assert.ok(m.calls[0].includes('haiku')); assert.ok(m.calls[1].includes('sonnet'));
  assert.equal(m.sends.length, 1); assert.equal(m.sends[0].s, 's1'); assert.match(m.sends[0].text, /use port 8080/);
  const j = m.actions.filter((a) => a.by === 'judge');
  assert.equal(j.length, 2); assert.equal(j[1].tokens, 1115); assert.equal(j[1].costUsd, 0.002); assert.equal(j[1].verdict, 'answer');
  const o = mk({ verdicts: [{ verdict: 'owner' }] });
  await o.ex.handle({ key: 's1:asks', kind: 'asks', session: 's1', title: 'q', body: 'which?' });
  assert.equal(o.sends.length, 0); assert.equal(o.ex.pending().length, 1);
});

test('a question in the owner\'s own chat is the owner\'s: no judge call', async () => {
  const m = mk({ facts: { ownerChat: true, managerStarted: false } });
  await m.ex.handle({ key: 's1:asks', kind: 'asks', session: 's1', title: 'q', body: 'which design?' });
  assert.equal(m.calls.length, 0); assert.equal(m.actions[0].rule, 'ask-owner-chat'); assert.equal(m.ex.pending().length, 1);
});

test('hourly cap: over it the event goes to the digest', async () => {
  const m = mk({ cfg: { rulesAct: true, rulesJudgePerHour: 1 }, verdicts: [{ verdict: 'answer', message: 'a' }, { verdict: 'answer', message: 'b' }] });
  await m.ex.handle({ key: 's1:needs-manager', kind: 'needs-manager', session: 's1', title: 't', body: 'x' });
  await m.ex.handle({ key: 's2:needs-manager', kind: 'needs-manager', session: 's2', title: 't', body: 'y' });
  assert.equal(m.calls.length, 1); assert.match(m.actions.at(-1).reason, /cap of 1/);
  m.tick(3601e3);
  await m.ex.handle({ key: 's3:needs-manager', kind: 'needs-manager', session: 's3', title: 't', body: 'z' });
  assert.equal(m.calls.length, 2);
});

test('safety: code never accepts, closes or approves', async () => {
  const m = mk({ facts: { doneCheck: 'pass', managerStarted: true }, verdicts: [{ verdict: 'approve', reason: 'ok' }] });
  await m.ex.handle({ key: 's1:done-check', kind: 'done-check', session: 's1', title: 'done' });
  assert.match(m.actions[0].action, /never done by code/);
  await m.ex.handle({ key: 'deploy:x:held', kind: 'deploy', state: 'held', title: 'held merge', body: 'approve int-1' });
  assert.equal(m.actions.at(-1).judge, 'diff-review'); assert.match(m.actions.at(-1).action, /never approves/);
  assert.equal(m.sends.length, 0);
});

test('allowlist: a rule not listed is logged off and goes to the digest', async () => {
  const m = mk({ cfg: { rulesAct: true, rulesActRules: ['notice'] } });
  await m.ex.handle({ key: 'quota:x', kind: 'quota', title: 'quota 96%' });
  assert.match(m.actions[0].reason, /not in rulesActRules/); assert.equal(m.ex.pending().length, 1);
});

test('one judge message per session per 10 minutes; a failed send goes to the digest', async () => {
  const m = mk({ verdicts: [{ verdict: 'answer', message: 'a' }, { verdict: 'answer', message: 'b' }] });
  await m.ex.handle({ key: 's1:needs-manager', kind: 'needs-manager', session: 's1', title: 't', body: 'x' });
  await m.ex.handle({ key: 's1:needs-manager', kind: 'needs-manager', session: 's1', title: 't', body: 'x reworded' });
  assert.equal(m.sends.length, 1); assert.match(m.actions.at(-1).action, /cooldown/);
  const f = mk({ verdicts: [{ verdict: 'answer', message: 'a' }], sendFails: true });
  await f.ex.handle({ key: 's1:needs-manager', kind: 'needs-manager', session: 's1', title: 't', body: 'x' });
  assert.match(f.actions[0].action, /not sent/); assert.equal(f.ex.pending().length, 1);
});

test('owner-notify: one notice per subject per 6 h, listed in the digest', async () => {
  const m = mk();
  await m.ex.handle({ key: 's1:bug', kind: 'bug', session: 's1', title: 's1: bug found: a crash', body: 'error text', url: '/?s=s1' });
  assert.equal(m.notices.length, 1);
  assert.equal(m.notices[0].key, 'manager-rules:bug-drain-dry:s1');
  assert.match(m.notices[0].body, /dry mode/);
  assert.equal(m.actions[0].route, 'rule'); assert.match(m.actions[0].action, /one notice/);
  await m.ex.handle({ key: 's1:bug2', kind: 'bug', session: 's1', title: 's1: bug found: another', body: 'error text' });
  assert.equal(m.notices.length, 1, 'no second notice inside 6 h'); assert.match(m.actions.at(-1).action, /already sent/);
  m.tick(6 * 3600e3 + 1000);
  await m.ex.handle({ key: 's1:bug3', kind: 'bug', session: 's1', title: 's1: bug found: third', body: 'error text' });
  assert.equal(m.notices.length, 2, 'a second notice after the cooldown');
});

test('bug-drain-cannot: one owner notice per bug, keyed by the bug id', async () => {
  const m = mk();
  await m.ex.handle({ key: 'bug-drain-cannot:bug-1', kind: 'bug-drain-cannot', bugId: 'bug-1', session: 'filer-1', title: 'blocking bug-1 not started by the drain: dry mode', body: 'filer-1: x' });
  assert.equal(m.notices.length, 1);
  assert.equal(m.notices[0].key, 'manager-rules:bug-drain-cannot:bug-1');
  assert.match(m.notices[0].body, /could not start a worker/);
  assert.equal(m.actions[0].route, 'rule'); assert.match(m.actions[0].action, /one notice/);
  // a second bug of the same filing session is its own notice; the same bug again inside 6 h is not
  await m.ex.handle({ key: 'bug-drain-cannot:bug-2', kind: 'bug-drain-cannot', bugId: 'bug-2', session: 'filer-1', title: 'blocking bug-2 not started by the drain: dry mode' });
  assert.equal(m.notices.length, 2);
  await m.ex.handle({ key: 'bug-drain-cannot:bug-1', kind: 'bug-drain-cannot', bugId: 'bug-1', session: 'filer-1', title: 'bug-1 again' });
  assert.equal(m.notices.length, 2, 'no second notice for the same bug inside 6 h');
});

test('build-suggestion: the dep starts a builder; a refusal is an owner notice; a running one is only logged', async () => {
  const started = [];
  const ok = mk({ startBuilder: async (s, n) => { started.push([s, n]); return { started: true, name: 'sug-s1-2-1234', builder: 'opencode-deepseek' }; } });
  await ok.ex.handle({ key: 'suggestion-orphan:s1:2', kind: 'suggestion-orphan', session: 's1', n: 2, title: 's1: approved suggestion 2 has no builder' });
  assert.deepEqual(started, [['s1', 2]]);
  assert.match(ok.actions[0].action, /builder \(sug-s1-2-1234\) started for s1 suggestion 2 on opencode-deepseek/);

  const no = mk({ startBuilder: async () => ({ started: false, why: 's1 has no pane: its repo is unknown' }) });
  await no.ex.handle({ key: 'suggestion-orphan:s1:3', kind: 'suggestion-orphan', session: 's1', n: 3, title: 's1: approved suggestion 3 has no builder' });
  assert.equal(no.notices.length, 1); assert.match(no.notices[0].body, /has no pane/);

  const skip = mk({ startBuilder: async () => ({ started: false, skip: true, why: 'builder b already works on its approved items' }) });
  await skip.ex.handle({ key: 'suggestion-orphan:s1:4', kind: 'suggestion-orphan', session: 's1', n: 4, title: 's1: approved suggestion 4 has no builder' });
  assert.equal(skip.notices.length, 0); assert.match(skip.actions[0].action, /^none/);
});

test('tokensOf sums every token field', () => {
  assert.equal(tokensOf(usage), 1115); assert.equal(tokensOf(null), null);
});

test('over-cap: the judge names the class and the code acts on it (owner 2026-12-04)', async () => {
  const cap = { kind: 'over-cap', session: 'intwait', title: 'intwait: over the context cap (62k tokens)', body: 'its last call carried 62k context tokens' };
  const waste = mk({ verdicts: [{ verdict: 'waste', reason: 'it re-reads everything' }] });
  await waste.ex.handle({ key: 'intwait:over-cap', ...cap });
  assert.equal(waste.calls.length, 1);
  assert.equal(waste.sends.length, 1); assert.equal(waste.sends[0].s, 'intwait');
  assert.match(waste.sends[0].text, /over the cap/);
  assert.match(waste.sends[0].text, /short steps/);
  assert.equal(waste.notices.length, 0, 'the owner is not asked for a waste');
  assert.equal(waste.actions.at(-1).verdict, 'waste');

  const guidance = mk({ verdicts: [{ verdict: 'guidance', message: 'read only the two failing files, not the suite', reason: 'drifting' }] });
  await guidance.ex.handle({ key: 'intwait:over-cap', ...cap });
  assert.match(guidance.sends[0].text, /read only the two failing files/);

  const handover = mk({ verdicts: [{ verdict: 'handover', reason: 'too scattered' }] });
  await handover.ex.handle({ key: 'intwait:over-cap', ...cap });
  assert.match(handover.sends[0].text, /handover note/);
  assert.match(handover.sends[0].text, /~\/handovers\//);
  assert.match(handover.sends[0].text, /docs\/tasks\/TASK-/);
  assert.match(handover.sends[0].text, /fresh session/);
});

test('over-cap: the owner verdict asks the owner once and touches nothing', async () => {
  const cap = { kind: 'over-cap', session: 'intwait', title: 'intwait: over the context cap (62k tokens)', body: 'its last call carried 62k context tokens' };
  const m = mk({ verdicts: [{ verdict: 'owner', message: 'the budget for this repo is the owner\'s call', reason: 'money' }] });
  await m.ex.handle({ key: 'intwait:over-cap', ...cap });
  assert.equal(m.sends.length, 0, 'the session is left alone');
  assert.equal(m.notices.length, 1);
  assert.match(m.notices[0].body, /budget for this repo/);
  assert.match(m.notices[0].title, /intwait/);
  assert.match(m.actions.at(-1).action, /owner/);
  assert.equal(m.ex.pending().length, 1, 'and it is in the digest');
  // the same session again: no second notice for 6 h
  const m2 = mk({ verdicts: [{ verdict: 'owner', message: 'again' }, { verdict: 'owner', message: 'again' }] });
  await m2.ex.handle({ key: 'intwait:over-cap', ...cap });
  m2.tick(6 * 3600e3 + 1000);
  await m2.ex.handle({ key: 'intwait:over-cap', ...cap });
  assert.equal(m2.notices.length, 2, 'a second notice after the cooldown');
});

test('manager-events: onRecord fires for written lines only; shadow can be a function', async () => {
  const lines = [], seen = [];
  const fs = { mkdir: async () => {}, stat: async () => { throw new Error('x'); }, rename: async () => {}, appendFile: async (_f, l) => lines.push(JSON.parse(l)), readFile: async () => '', writeFile: async () => {} };
  const ev = createManagerEvents({ stateDir: '/x', fs, rulesShadow: () => true, onRecord: (r) => seen.push(r) });
  const e = { at: '2026-12-04T10:00:00Z', key: 'lease:released', title: 'lease released', body: 'b' };
  await ev.record(e); await ev.record({ ...e, at: '2026-12-04T10:01:00Z' });
  assert.equal(lines.length, 1); assert.equal(seen.length, 1, 'a deduped re-fire is not a new event');
  assert.deepEqual(lines[0].rules, { route: 'drop', rule: 'notice' });
});
