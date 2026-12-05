import test from 'node:test';
import assert from 'node:assert/strict';
import { decideEvent, coverage, JUDGEMENT_KINDS } from '../manager-rules.js';
import { buildPrompt, parseVerdict, modelFor, runJudgement, KIND_SPEC, MAX_PROMPT_CHARS, claudeArgs } from '../manager-judgement.js';
import { createManagerEvents } from '../manager-events.js';

const d = (rec, facts) => decideEvent(rec, facts);

test('wakes that find nothing are dropped', () => {
  assert.equal(d({ kind: 'asks', handled: 'session' }).route, 'drop');
  for (const f of ['alreadyHandled', 'sessionGone', 'timedWait']) assert.equal(d({ kind: 'asks' }, { [f]: true }).route, 'drop', f);
  assert.equal(d({ kind: 'asks' }, { ownerInChat: true }).route, 'drop');
  assert.equal(d({ kind: 'asks' }, { ownerInChat: true, personOnly: true }).route, 'rule', 'a person-only ask is never dropped');
  for (const kind of ['lease', 'told', 'daily', 'session-closed:x', 'share:speed-time', 'token-budget-warn']) assert.equal(d({ kind }).route, 'drop', kind);
});

test('answers and suggestions are relayed by code', () => {
  assert.deepEqual(d({ kind: 'owner-answer' }, { ownerAnswer: { session: 's1' } }).action, { type: 'send', to: 's1', what: 'owner-answer' });
  assert.equal(d({ kind: 'integration', state: 'merged' }).route, 'drop');
  assert.equal(d({ kind: 'external-result', title: 'External result int-1: returned (mac)' }).rule, 'external-result', 'a Mac lane result is not dropped');
  assert.equal(d({ kind: 'suggestion-triaged' }, { triage: { verdict: 'yes', session: 's1', builder: 'b1' } }).action.to, 'b1');
  assert.equal(d({ kind: 'suggestion-triaged' }, { triage: { verdict: 'no', session: 's1', builder: 'b1' } }).action.to, 's1');
});

test('asks: owner rules, limits, allowlist, else the cheap check', () => {
  assert.equal(d({ kind: 'asks' }, { personOnly: true }).rule, 'ask-person-only');
  assert.equal(d({ kind: 'x:asks' }, { ownerChat: true }).rule, 'ask-owner-chat');
  assert.equal(d({ kind: 'asks', title: 'weekly limit reached' }).rule, 'ask-limit');
  assert.equal(d({ kind: 'asks' }, { permission: { ownWorktree: true, destructive: false } }).action.type, 'approve');
  assert.equal(d({ kind: 'asks' }, { permission: { ownWorktree: true, destructive: true } }).action.type, 'owner');
  assert.deepEqual([d({ kind: 'asks', title: 'which port?' }).route, d({ kind: 'asks', title: 'which port?' }).kind], ['ai', 'ask-route']);
});

test('health, CI, timebox, done', () => {
  assert.equal(d({ kind: 'disk' }, { diskPct: 95 }).route, 'rule');
  assert.equal(d({ kind: 'disk' }, { diskPct: 50 }).route, 'drop');
  assert.equal(d({ kind: 'ci' }, { ci: { main: 'red' } }).action.template, 'ci-fixer');
  assert.equal(d({ kind: 'ci' }, { ci: { main: 'red', fixOwner: 'fixer' } }).route, 'drop');
  assert.equal(d({ kind: 'timebox', session: 's' }).rule, 'timebox');
  assert.equal(d({ kind: 'done-check' }, { doneCheck: 'pass', managerStarted: true }).action.type, 'accept-close');
  assert.equal(d({ kind: 'done-check' }, { doneCheck: 'pass', managerStarted: true, suggestionsOpen: true }).action.type, 'keep-open');
  assert.equal(d({ kind: 'done-check' }, { doneCheck: 'pass', managerStarted: false }).action.type, 'keep-open');
  assert.equal(d({ kind: 'done-check' }, { doneCheck: 'fail' }).route, 'drop');
  assert.equal(d({ kind: 'done-check' }, { doneCheck: 'pass', evidenceDoubt: true }).kind, 'done-return');
});

test('the four judgement kinds, and unknown events stay with the manager', () => {
  assert.equal(d({ kind: 'integration', state: 'held' }).kind, 'diff-review');
  assert.equal(d({ kind: 's:needs-manager', title: 'map first?' }).kind, 'technical-answer');
  assert.equal(d({ kind: 'needs-manager', body: 'which approach, design or scope?' }).kind, 'design-scope');
  assert.deepEqual(JUDGEMENT_KINDS.slice().sort(), ['design-scope', 'diff-review', 'done-return', 'over-cap', 'technical-answer']);
  assert.equal(d({ kind: 'something-new' }).route, 'manager');
  assert.equal(d({}).route, 'manager');
});

test('a session over the context cap goes to the judge (owner 2026-12-04)', () => {
  const r = d({ kind: 'over-cap', session: 'intwait', title: 'intwait: over the context cap (62k tokens)' });
  assert.equal(r.route, 'ai');
  assert.equal(r.kind, 'over-cap');
  assert.equal(d({ kind: 'over-cap' }, { sessionGone: true }).route, 'drop', 'a session that is gone is never judged');
  const p = buildPrompt('over-cap', { kind: 'over-cap', title: 'intwait: over the context cap (62k tokens)' }, { lastTurn: 'I read the whole repo again' });
  for (const v of ['waste', 'guidance', 'handover', 'owner']) assert.ok(p.includes(v), v);
  assert.ok(p.includes('I read the whole repo again'), 'the judge sees what the session did');
  assert.equal(modelFor('over-cap', {}), 'opus');
  assert.equal(modelFor('over-cap', { MANAGER_JUDGE_MODEL_OVER_CAP: 'sonnet' }), 'sonnet', 'one kind can be moved to another model');
  assert.equal(modelFor('over-cap', { MANAGER_JUDGE_MODEL: 'haiku' }), 'haiku', 'the global override still wins over the kind');
  assert.deepEqual(parseVerdict('over-cap', '{"verdict":"handover","message":"m","reason":"r"}').verdict, 'handover');
  assert.match(parseVerdict('over-cap', '{"verdict":"other"}').error, /bad-verdict/);
});

test('the four events that waited in the digest (2026-12-05)', () => {
  // a quota hold ends by itself; the owner's Resume is the override
  assert.equal(d({ kind: 'hold', session: 's1' }).rule, 'quota-hold');
  assert.equal(d({ kind: 'resume', session: 's1' }).route, 'drop');
  // a failed deploy already pushed an interrupt; a lease skip is not a failure
  assert.equal(d({ kind: 'deploy', state: 'failed', title: 'deploy node1-vpt server failed' }).rule, 'deploy-failed');
  assert.equal(d({ kind: 'deploy', state: 'failed', body: '# skipped (leased): vpt-pi3' }).rule, 'deploy-covered');
  assert.equal(d({ kind: 'deploy', state: 'done' }).route, 'manager', 'a routine deploy line is unchanged');
  // a bug: the live drain picks it up; a dry drain tells the owner now; a test report is not a bug
  assert.equal(d({ kind: 'bug' }, { bugDrainLive: true }).rule, 'bug-drain');
  assert.equal(d({ kind: 'bug', session: 's1' }, {}).action.type, 'owner-notify');
  assert.equal(d({ kind: 'bug', bug: { test: true } }, {}).rule, 'bug-test');
  // an approved suggestion with nobody to build it starts a builder; an unreadable one reaches the owner
  assert.deepEqual(d({ kind: 'suggestion-orphan', session: 'tester-1', n: 2 }).action, { type: 'build-suggestion', session: 'tester-1', n: 2 });
  assert.equal(d({ kind: 'suggestion-orphan', session: 's1', n: 2 }).rule, 'suggestion-orphan');
  assert.equal(d({ kind: 'suggestion-orphan' }).rule, 'suggestion-orphan-owner');
  // a bug the drain could not start: the owner hears of it now, keyed by the bug, not hours later in the digest
  assert.deepEqual(d({ kind: 'bug-drain-cannot', bugId: 'bug-1', session: 'filer-1' }).action, { type: 'owner-notify', reason: 'bug-drain-cannot', subject: 'bug-1', note: 'The bug drain could not start a worker for it: start one, or give it to a session.' });
  assert.equal(d({ kind: 'bug-drain-cannot' }).rule, 'bug-drain-cannot');
});

test('coverage counts what needs no model', () => {
  const c = coverage([{ rec: { kind: 'lease' } }, { rec: { kind: 'told' } }, { rec: { kind: 'needs-manager' } }, { rec: { kind: 'weird' } }]);
  assert.equal(c.total, 4); assert.equal(c.drop, 2); assert.equal(c.ai, 1); assert.equal(c.manager, 1); assert.equal(c.noModelShare, 0.5);
});

test('judgement prompt: only event + facts, trimmed, small; models Haiku first', () => {
  const p = buildPrompt('diff-review', { kind: 'integration', title: 't', body: 'x'.repeat(5000), junk: 'no' }, { diffStat: 'y'.repeat(9000), note: null });
  assert.ok(p.length <= MAX_PROMPT_CHARS + 20); assert.ok(!p.includes('junk')); assert.ok(!/null/.test(p.split('FACTS:')[1]));
  assert.equal(modelFor('ask-route', {}), 'haiku'); assert.equal(modelFor('diff-review', {}), 'sonnet');
  assert.equal(modelFor('diff-review', { MANAGER_JUDGE_MODEL: 'haiku' }), 'haiku');
  assert.throws(() => buildPrompt('nope', {}, {}));
  assert.ok(claudeArgs('ask-route', 'q', {}).includes('--disallowedTools'));
  for (const k of Object.keys(KIND_SPEC)) assert.ok(buildPrompt(k, {}, {}).includes(KIND_SPEC[k].verdicts[0]));
});

test('verdict parsing and the runner (injected exec)', async () => {
  assert.deepEqual(parseVerdict('ask-route', 'ok {"verdict":"owner","message":"m","reason":"r"}'), { verdict: 'owner', message: 'm', reason: 'r' });
  assert.match(parseVerdict('ask-route', '{"verdict":"maybe"}').error, /bad-verdict/);
  assert.equal(parseVerdict('ask-route', 'text').error, 'no-json');
  const r = await runJudgement({ kind: 'done-return', event: { kind: 'done-check' }, facts: {}, env: {}, exec: async () => JSON.stringify({ result: '{"verdict":"send-back","message":"prove it","reason":"no frame"}', total_cost_usd: 0.004 }) });
  assert.equal(r.verdict, 'send-back'); assert.equal(r.costUsd, 0.004); assert.equal(r.model, 'sonnet');
  assert.ok((await runJudgement({ kind: 'done-return', env: {}, exec: async () => { throw new Error('boom'); } })).error);
  assert.equal((await runJudgement({ kind: 'ask-route', env: {} })).dryRun, true);
});

test('shadow: the feed line carries rules only when switched on', async () => {
  const mk = (rulesShadow) => { const lines = []; const fs = { mkdir: async () => {}, stat: async () => { throw new Error('x'); }, rename: async () => {}, appendFile: async (_f, l) => lines.push(JSON.parse(l)), readFile: async () => '', writeFile: async () => {} }; return { lines, ev: createManagerEvents({ stateDir: '/x', fs, rulesShadow }) }; };
  const on = mk(true), off = mk(false);
  for (const m of [on, off]) await m.ev.record({ key: 'lease:released', title: 't', body: 'b' });
  assert.deepEqual(on.lines[0].rules, { route: 'drop', rule: 'notice' });
  assert.equal(off.lines[0].rules, undefined);
});

test('decideEvent (owner 2026-12-06): done with open items -> Opus once; an owner ask -> owner, never the judge', async () => {
  const { decideEvent } = await import('../manager-rules.js');
  const d = decideEvent({ kind: 'needs-manager', session: 'a', body: 'a needs the manager: said done, not fully confirmed: unverified: x [final? record it]' });
  assert.equal(d.route, 'ai'); assert.equal(d.kind, 'technical-answer'); assert.equal(d.model, 'opus'); assert.equal(d.once, 'done-open:unverified: x');
  const o = decideEvent({ kind: 'needs-manager', session: 'a', ownerAsk: true, body: 'a asked the owner: should I?' });
  assert.equal(o.route, 'rule'); assert.equal(o.rule, 'owner-ask'); assert.equal(o.action.type, 'owner-notify');
  assert.equal(decideEvent({ kind: 'needs-manager', session: 'a', body: 'a needs the manager: which port?' }).model, undefined);
});
