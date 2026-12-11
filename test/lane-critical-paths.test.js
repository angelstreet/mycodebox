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

test('critical path: the chain reads the hold even when a manager is up, and a cloud branch is read the same way', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const calls = [], owner = [];
  const { lane } = mk(w, { lane: { mergeEval: undefined, managerAvailable: () => true, ownerItem: (e) => owner.push(e),
    aiApproverSteps: () => chain({ opus: { ok: true, text: PASS } }, calls), journal: () => {}, log: () => {} } });
  t.after(() => lane.stop());
  const before = w.main();
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval');
  assert.equal(owner.length, 0, 'the owner is not asked before the chain');
  await lane.realertApprovals();
  const [out] = await lane.aiIdle();
  assert.deepEqual(calls.map((c) => c.name), ['opus']);
  const r = await lane.wait(out.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'ai-review:opus');
  assert.notEqual(w.main(), before);
  const w2 = makeWorld(); w2.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w2.branch('ff', { [FF]: 'ffmpeg -cloud\n' });
  const calls2 = [];
  const cloud = withChain(w2, { opus: { ok: true, text: PASS } }, calls2, []); t.after(() => cloud.lane.stop());
  const h2 = await go(cloud.lane, { branch: 'ff', session: 'worker', external: 'cloud-ff' });
  assert.equal(h2.outcome, 'needs_approval'); assert.deepEqual(h2.criticalPaths, [FF]);
  await cloud.lane.realertApprovals();
  const [out2] = await cloud.lane.aiIdle();
  assert.equal(calls2.length, 1, 'a cloud critical path reaches the chain');
  assert.match(calls2[0].prompt, /run_ffmpeg\.sh/);
  const m = await cloud.lane.wait(out2.id, 30000);
  assert.equal(m.state, 'merged', JSON.stringify(m));
  assert.equal(m.approvedBy, 'ai-review:opus');
});

// owner 2026-12-05: the reviewer must read the WHOLE diff. A cut diff fails closed, so a real change of 70k characters was
// refused for a reason that was not about the change ("the diff was cut"). The approver's budget is bigger than the advice read's.
test('critical path: a diff over the advice cap is read whole by the reviewer and a pass merges it', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST });
  w.branch('big', { [FF]: `${'a'.repeat(70000)}\n` });
  const calls = [], owner = [];
  const { lane } = withChain(w, { opus: { ok: true, text: PASS } }, calls, owner); t.after(() => lane.stop());
  const before = w.main();
  const h = await go(lane, { branch: 'big', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval');
  await lane.realertApprovals();
  const [out] = await lane.aiIdle();
  assert.equal(calls.length, 1, 'Opus reads it');
  assert.match(calls[0].prompt, /a{60000}/, 'the reviewer gets the whole diff, not a cut');
  assert.doesNotMatch(calls[0].prompt, /the diff was cut/);
  const r = await lane.wait(out.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'ai-review:opus');
  assert.notEqual(w.main(), before);
});

// owner 2026-12-09: a 273k-character branch touching run_ffmpeg.sh skipped Opus and went to the owner. Opus reads it whole now.
test('critical path: a 280k diff is read whole by Opus and a pass merges it', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST });
  w.branch('mid', { [FF]: `${'c'.repeat(280000)}\n` });
  const calls = [], owner = [];
  const { lane } = withChain(w, { opus: { ok: true, text: PASS } }, calls, owner); t.after(() => lane.stop());
  const h = await go(lane, { branch: 'mid', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval');
  await lane.realertApprovals();
  const [out] = await lane.aiIdle();
  assert.equal(calls.length, 1, 'Opus reads it');
  assert.match(calls[0].prompt, /c{270000}/, 'the whole diff');
  assert.equal(owner.length, 0, 'the owner is not asked');
  const r = await lane.wait(out.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'ai-review:opus');
});

// suggestion 1 (aubreview-integration, owner 2026-12-05): a diff no reviewer can fit is not sent to the chain at all (a cut diff
// fails closed), so no model is paid for a verdict that cannot pass. The owner gets it once, with the action that restores a read.
test('critical path: a diff over the approver budget asks no reviewer and tells the owner to split the branch', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST });
  w.branch('huge', { [FF]: `${'b'.repeat(610000)}\n` });
  const calls = [], owner = [];
  const { lane } = withChain(w, { opus: { ok: true, text: PASS }, sonnet: { ok: true, text: PASS } }, calls, owner); t.after(() => lane.stop());
  const before = w.main();
  const h = await go(lane, { branch: 'huge', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval');
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 0, 'no reviewer is asked: a cut diff cannot pass');
  assert.equal(owner.length, 1, 'the owner gets it once');
  assert.match(owner[0].title, /the diff is over the reviewer budget, split the branch/);
  assert.match(owner[0].body, /over the 600000-character reviewer budget: split the branch into smaller ones/);
  const r = lane.get(h.id);
  assert.equal(r.aiReview.pass, false); assert.equal(r.aiReview.cut, true); assert.ok(r.aiReview.size > 600000);
  assert.notEqual(r.aiReading, true, 'the board does not say a reviewer is reading it');
  assert.equal(w.main(), before, 'nothing merged');
});

test('critical path: a verdict on a cut diff is void and the commit is read again', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const calls = [], owner = [];
  const { lane } = withChain(w, { opus: { ok: true, text: PASS } }, calls, owner); t.after(() => lane.stop());
  const before = w.main();
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  assert.equal(h.outcome, 'needs_approval');
  // a read that could not read the whole diff, at an older budget: the verdict is void, the commit is read again (the stop that
  // the refusal left behind does not hold it)
  const r0 = lane.get(h.id);
  r0.aiReview = { sha: h.branchSha, pass: false, by: null, steps: [], at: new Date().toISOString(), cut: true, cap: 1000 };
  r0.realert = { n: 0, stop: 'ai review failed: owner', at: new Date().toISOString() };
  await lane.realertApprovals();
  const [out] = await lane.aiIdle();
  assert.equal(calls.length, 1, 'the commit is read again');
  const r = await lane.wait(out.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'ai-review:opus');
  assert.notEqual(w.main(), before);
});

test('critical path: a verdict from before the cut field (unknown) is read again once, and a refusal on a whole diff is not', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const calls = [], owner = [];
  const { lane } = withChain(w, { opus: { ok: true, text: PASS } }, calls, owner); t.after(() => lane.stop());
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  const r0 = lane.get(h.id);
  r0.aiReview = { sha: h.branchSha, pass: false, by: null, steps: [], at: new Date().toISOString() };   // no cut, no cap: an old verdict
  r0.realert = { n: 0, stop: 'ai review failed: owner', at: new Date().toISOString() };
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 1, 'an old verdict is read again once');
  const r1 = lane.get(h.id);
  r1.aiReview = { sha: h.branchSha, pass: false, by: null, steps: [], at: new Date().toISOString(), cut: false, cap: 200000 };  // a refusal on a whole diff
  r1.realert = { n: 0, stop: 'ai review failed: owner', at: new Date().toISOString() };
  await lane.realertApprovals(); await lane.aiIdle();
  assert.equal(calls.length, 1, 'a refusal on a whole diff is not read again');
});

test('a refusal made only by the removed dependency-file rule is read again once (owner 2026-12-11)', async (t) => {
  const w = makeWorld(); w.moveMain({ 'scripts/review/critical_paths.txt': LIST }); w.branch('ff', { [FF]: 'ffmpeg -new\n' });
  const calls = [], owner = [];
  const { lane } = withChain(w, { opus: { ok: true, text: PASS } }, calls, owner); t.after(() => lane.stop());
  const h = await go(lane, { branch: 'ff', session: 'worker' });
  const r0 = lane.get(h.id);
  const dep = (name) => ({ name, pass: false, ran: true, why: 'dependency or lock file changed: tools/package.json' });
  r0.aiReview = { sha: h.branchSha, pass: false, by: null, steps: [dep('opus'), dep('sonnet'), { name: 'minimax', pass: false, ran: false, why: 'no answer from the reviewer' }], at: new Date().toISOString(), cut: false, cap: 600000 };
  r0.realert = { n: 0, stop: 'ai review failed: owner', at: new Date().toISOString() };
  await lane.realertApprovals();
  const [out] = await lane.aiIdle();
  assert.equal(calls.length, 1, 'the commit is read again');
  const r = await lane.wait(out.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'ai-review:opus');
});
