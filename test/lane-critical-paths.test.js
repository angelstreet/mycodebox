// owner 2026-12-04: a change to a critical path (scripts/review/critical_paths.txt on the target) is held for the owner's tap on
// that exact commit. The manager and the agent itself cannot open it; a revert and an unlisted file are not held.
// owner 2026-12-05: with the manager gone, the AI approver chain reads this hold too: a pass merges that commit, a refusal of every
// reviewer comes to the owner.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane } from '../integration-lane.js';
import { integrationText } from '../integration-notify.js';
import { criticalTouched, parseCriticalPaths } from '../merge-policy.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const LIST = '# critical\nbackend_host/scripts/run_ffmpeg.sh\nbackend_host/config/monitor/profiles/\nshared/src/lib/executors/script_executor_*.py\n';
const FF = 'backend_host/scripts/run_ffmpeg.sh';
const mk = (w, o = {}) => {
  const items = [], owner = [];
  const lane = createIntegrationLane({ stateDir: tmp('lane-crit-'), config: { repos: { 'env-a': w.cfg(o.cfg) } }, notify: () => {},
    managerItem: (it) => items.push(it), ownerItem: (it) => owner.push(it), journal: () => {}, managerSessions: () => ['manager'], mergeEval: undefined,
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), ...o.lane });
  lane.start();
  return { lane, items, owner };
};
const go = async (lane, input) => lane.wait(lane.enqueue({ repo: 'env-a', ...input }).id, 30000);

test('criticalTouched: file, dir/, glob; docs and unlisted files do not count; no list = nothing', () => {
  const list = parseCriticalPaths(LIST);
  const files = [FF, 'backend_host/config/monitor/profiles/pc.yaml', 'shared/src/lib/executors/script_executor_paths.py',
    'shared/src/lib/executors/zap_executor.py', 'backend_host/config/monitor/profiles/README.md', 'x.js'];
  assert.deepEqual(criticalTouched({ files, list }).touched, files.slice(0, 3));
  assert.deepEqual(criticalTouched({ files, list: [] }).touched, []);
});

test('a critical change is held for the owner; the manager cannot approve it; the owner tap merges that commit', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const { lane, items, owner } = mk(w); t.after(() => lane.stop());
  const before = w.main();
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  assert.equal(h.state, 'returned'); assert.equal(h.outcome, 'needs_approval', JSON.stringify(h));
  assert.deepEqual(h.criticalPaths, [FF]);
  const ask = items.find((i) => i.kind === 'merge' && i.id === h.id);
  assert.ok(ask?.ownerOnly); assert.match(ask.text, /Only the owner approves a critical-path change/);
  assert.equal(owner.length, 1); assert.match(owner[0].title, /critical files/);
  assert.match(integrationText(h), /Only the owner approves a change to critical files/);
  assert.doesNotMatch(integrationText(h), /--approved-by manager --sha/);
  const m = await go(lane, { branch: 'ff', session: 'manager', approvedBy: 'manager' });
  assert.equal(m.outcome, 'needs_approval'); assert.equal(w.main(), before);
  const q = await lane.ownerApprove(m.id, { sha: m.branchSha });
  const r = await lane.wait(q.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r)); assert.notEqual(w.main(), before);
});

test('unlisted files merge; no list on the target = no gate; criticalGate:false turns it off', async (t) => {
  const w = makeWorld(); w.branch('ff0', { [FF]: 'a\n' });
  const { lane } = mk(w); t.after(() => lane.stop());
  assert.equal((await go(lane, { branch: 'ff0', session: 'worker' })).state, 'merged', 'no list on main');
  w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('plain', { 'x.js': '1\n' });
  assert.equal((await go(lane, { branch: 'plain', session: 'worker' })).state, 'merged');
  const w2 = makeWorld(); w2.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w2.branch('ff', { [FF]: 'b\n' });
  const b = mk(w2, { cfg: { criticalGate: false } }); t.after(() => b.lane.stop());
  { const x = await go(b.lane, { branch: 'ff', session: 'worker' }); assert.equal(x.state, 'merged', x.reason); }
});

test('a branch that empties the list in its own diff is still held (the list is read from the target)', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST });
  w.branch('sneak', { 'scripts/review/critical_paths.txt': '# none\n', [FF]: 'c\n' });
  const { lane } = mk(w); t.after(() => lane.stop());
  const h = await go(lane, { branch: 'sneak', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval'); assert.deepEqual(h.criticalPaths, [FF]);
});

// owner 2026-12-05: with the manager gone, the AI approver chain reads a critical-path hold too: the first reviewer that passes the diff
// of that exact commit merges it; only when every reviewer refuses does it come to the owner. The chain is injected: a test calls no model.
const PASS = 'VERDICT: pass\nFLAGS: none\nSUMMARY: the stream keeps running';
const chain = (answers, calls) => ['opus', 'sonnet'].map((name) => ({ name, model: `m-${name}`, ask: async (prompt) => { calls.push({ name, prompt }); return answers[name] || { ok: false, error: `${name} gave no answer` }; } }));
const withChain = (w, answers, calls, owner) => mk(w, { lane: { mergeEval: undefined, managerAvailable: () => false, ownerItem: (e) => owner.push(e),
  aiApproverSteps: () => chain(answers, calls), journal: () => {}, log: () => {} } });

test('critical path: the chain reads the hold and a pass merges that commit; the owner is not asked first', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const calls = [], owner = [];
  const { lane } = withChain(w, { opus: { ok: true, text: PASS } }, calls, owner); t.after(() => lane.stop());
  const before = w.main();
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval'); assert.deepEqual(h.criticalPaths, [FF]);
  assert.equal(owner.length, 0, 'the owner is not asked before the reviewers read it');
  await lane.realertApprovals();
  const [out] = await lane.aiIdle();
  assert.deepEqual(calls.map((c) => c.name), ['opus'], 'Opus reads it first');
  assert.match(calls[0].prompt, /run_ffmpeg\.sh/, 'the reviewer reads the diff');
  const r = await lane.wait(out.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'ai-review:opus'); assert.equal(r.approvedSha, h.branchSha);
  assert.notEqual(w.main(), before, 'the branch landed');
  assert.equal(owner.length, 0, 'no owner item on a pass');
});

test('critical path: every reviewer refuses -> the owner gets it with their reasons; nothing is merged', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const calls = [], owner = [];
  const answers = { opus: { ok: true, text: 'VERDICT: return\nFLAGS: weakens-gate\nSUMMARY: drops the log check' }, sonnet: { ok: true, text: 'VERDICT: return\nFLAGS: none\nSUMMARY: unclear' } };
  const { lane } = withChain(w, answers, calls, owner); t.after(() => lane.stop());
  const before = w.main();
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval');
  await lane.realertApprovals(); await lane.aiIdle();
  assert.deepEqual(calls.map((c) => c.name), ['opus', 'sonnet'], 'the chain reads it in order');
  assert.equal(owner.length, 1, JSON.stringify(owner));
  assert.match(owner[0].title, /no AI reviewer passed it/);
  assert.match(owner[0].body, /opus: flags: weakens-gate/); assert.match(owner[0].body, /sonnet: the reviewer returned it/);
  assert.equal(w.main(), before, 'nothing merged');
  assert.equal(lane.get(h.id).aiReview.pass, false);
});

test('critical path: with the chain off the owner\'s tap is still the only way in', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const { lane, items, owner } = mk(w, { lane: { mergeEval: undefined, aiApproverMode: () => 'off', log: () => {} } }); t.after(() => lane.stop());
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval');
  assert.equal(owner.length, 1); assert.match(owner[0].title, /critical files/);
  assert.ok(items.find((i) => i.kind === 'merge' && i.id === h.id)?.ownerOnly);
});

test('critical path: a manager that can answer keeps the ask and the owner keeps the item (the chain does not read it)', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const calls = [], owner = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerAvailable: () => true, ownerItem: (e) => owner.push(e),
    aiApproverSteps: () => chain({ opus: { ok: true, text: PASS } }, calls), journal: () => {}, log: () => {} } });
  t.after(() => lane.stop());
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval');
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 0, 'a manager that can answer keeps the ask');
  assert.equal(owner.length, 1, 'the owner still has it'); assert.match(owner[0].title, /critical files/);
});
