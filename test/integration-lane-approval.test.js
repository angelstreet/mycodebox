// Approval identity (2026-10-20): a working session approved its own update_core change by passing `--approved-by manager`.
// Only a manager session may approve now: another session's claim is ignored, the request is evaluated as if none was
// given (so a floor still returns it), the attempt is stored as approvalRefused and the manager gets one event.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane } from '../integration-lane.js';
import { integrationText } from '../integration-notify.js';
import { makeWorld } from './helpers-lane.js';
import { git } from './helpers-git.js';
import { tmp } from './helpers-tmp.js';

const MANAGERS = ['manager'];
const CLOUD = 'cloud-fix-foo';   // the label that makes a request a cloud one: the gate that still asks for a manager (owner 2026-12-04)

const mk = (w, o = {}) => {
  const stateDir = o.stateDir || tmp('lane-approval-');
  const events = [], items = [], journal = [];
  const lane = createIntegrationLane({ stateDir, config: { repos: { 'env-a': w.cfg(o.cfg) } }, notify: (r, e) => events.push({ id: r.id, ...e }),
    managerItem: (it) => items.push(it), journal: (j) => journal.push(j),
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), ...o.lane });
  lane.start();
  return { lane, stateDir, events, items, journal, refusals: () => items.filter((i) => String(i.key || '').startsWith('lane:self-approval:')) };
};
const go = async (lane, input, ms = 30000) => { const q = lane.enqueue({ repo: 'env-a', ...input }); return lane.wait(q.id, ms); };

test('a manager session may approve: the approval is honoured and journaled', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const { lane, items, journal } = mk(w, { lane: { managerSessions: () => MANAGERS } });
  const r = await go(lane, { branch: 'infra', session: 'manager', approvedBy: 'manager' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'manager'); assert.ok(r.approvedAt);
  assert.equal(r.approvalRefused, undefined, 'nothing refused');
  const appr = journal.filter((j) => j.approvedBy);
  assert.equal(appr.length, 1, JSON.stringify(journal.map((j) => j.decision_id)));
  assert.equal(appr[0].kind, 'merge'); assert.equal(appr[0].request, r.id);
  assert.equal(items.filter((i) => String(i.key || '').startsWith('lane:self-approval:')).length, 0, 'no refusal event');
  lane.stop();
});

test('a non-manager session is refused: the claim is ignored, and the agent\'s request merges without a manager (owner 2026-12-04)', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const { lane, items, journal, refusals } = mk(w, { lane: { managerSessions: () => MANAGERS } });
  const before = w.main();
  const q = lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'worker', approvedBy: 'manager', migrationApplied: true });
  assert.equal(q.approvalIgnored, true, 'the caller is told the claim was ignored');
  assert.equal(q.approvalRefused.by, 'manager'); assert.equal(q.approvalRefused.session, 'worker');
  const r = await lane.wait(q.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.notEqual(w.main(), before, 'the branch merged: no manager in the path');
  assert.equal(r.approvedBy, undefined, 'the approval was not honoured');
  assert.equal(r.migrationApplied, undefined, 'nor the attestation that goes with it');
  assert.equal(r.approvalRefused.by, 'manager'); assert.equal(r.approvalRefused.session, 'worker'); assert.ok(r.approvalRefused.at);
  assert.equal(journal.filter((j) => j.approvedBy).length, 0, 'no approval decision record');
  const ev = refusals();
  assert.equal(ev.length, 1, JSON.stringify(items.map((i) => i.key)));
  assert.equal(ev[0].key, `lane:self-approval:${r.id}`);
  assert.equal(ev[0].title, 'worker passed --approved-by on infra');
  assert.match(ev[0].body, /ignored/); assert.match(ev[0].body, /an agent session cannot approve/);
  // the owner is told once, as information: nothing waits on it
  const told = items.filter((i) => String(i.key || '').startsWith('lane:self-approved:'));
  assert.equal(told.length, 1, JSON.stringify(items.map((i) => i.key)));
  assert.match(told[0].body, /without a manager approval/);
  lane.stop();
});

test('a coalesce carrying a claim from another session is refused the same way, once', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const { lane, journal, refusals } = mk(w, { cfg: { settleMs: 5000 }, lane: { managerSessions: () => MANAGERS, settleQuietMs: 0 } });
  const first = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'worker' });
  assert.equal(lane.get(first.id).state, 'queued');
  const again = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'worker', approvedBy: 'manager' });
  assert.equal(again.id, first.id, 'coalesced into the queued request');
  assert.equal(again.coalesced, true);
  assert.equal(again.approvalIgnored, true);
  const r = lane.get(first.id);
  assert.equal(r.approvedBy, undefined, 'the newest claim did not become an approval');
  assert.equal(r.approvalRefused.by, 'manager'); assert.equal(r.approvalRefused.session, 'worker');
  assert.equal(journal.filter((j) => j.approvedBy).length, 0, 'a refused claim is not journaled');
  // repeating the same claim on the same request must not fill the manager's feed
  lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'worker', approvedBy: 'manager' });
  const ev = refusals();
  assert.equal(ev.length, 1, JSON.stringify(ev.map((e) => e.key)));
  assert.equal(ev[0].key, `lane:self-approval:${r.id}`);
  lane.stop();
});

test('a claim from a caller that names no session is refused, even on a manager session\'s request', async () => {
  const w = makeWorld(); w.branch('feat', { 'new.js': 'x\n' });
  const { lane, journal, refusals } = mk(w, { cfg: { settleMs: 5000 }, lane: { managerSessions: () => MANAGERS, settleQuietMs: 0 } });
  const first = lane.enqueue({ repo: 'env-a', branch: 'feat', session: 'manager' });
  const again = lane.enqueue({ repo: 'env-a', branch: 'feat', approvedBy: 'manager' });   // no session of its own
  assert.equal(again.id, first.id);
  assert.equal(again.approvalIgnored, true, 'the manager\'s own session name does not carry an unnamed caller');
  const r = lane.get(first.id);
  assert.equal(r.approvedBy, undefined);
  assert.equal(r.approvalRefused.session, null);
  assert.equal(journal.filter((j) => j.approvedBy).length, 0);
  assert.equal(refusals().length, 1);
  assert.match(refusals()[0].title, /^an unnamed session passed --approved-by on feat$/);
  lane.stop();
});

test('without the managerSessions option every caller keeps today\'s behaviour', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const { lane, journal, items } = mk(w);   // no managerSessions: an older wiring
  const r = await go(lane, { branch: 'infra', session: 'worker', approvedBy: 'manager' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.approvedBy, 'manager'); assert.ok(r.approvedAt);
  assert.equal(r.approvalRefused, undefined);
  assert.equal(journal.filter((j) => j.approvedBy).length, 1);
  assert.equal(items.filter((i) => String(i.key || '').startsWith('lane:self-approval:')).length, 0);
  lane.stop();
});
// The approval is a new request that inherits no deploy scope: a printed command without it would merge and deploy nothing.
// The vehicle is a cloud branch (owner 2026-12-04): an infra path merges without a manager, so it never prints an approval command.
test('the printed approval command repeats the deploy that was asked, and has none when none was asked', async () => {
  for (const scope of ['server', null]) {
    const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
    const { lane, items } = mk(w, { cfg: { deploy: { env: 'env-a' } }, lane: { managerSessions: () => MANAGERS } });
    const r = await go(lane, { branch: 'infra', session: 'worker', deploy: scope, external: CLOUD });
    assert.equal(r.outcome, 'needs_approval', JSON.stringify(r));
    const asked = items.find((i) => i.kind === 'merge');
    const want = new RegExp(`--approved-by manager --sha ${r.branchSha.slice(0, 12)}${scope ? ' --deploy server' : '$'}`, 'm');
    assert.match(asked.text, want);
    assert.doesNotMatch(integrationText({ ...r }), /--approved-by|needs-manager/);   // the session is given no command: the owner approves
    // a push after the approver's read: the refusal's command keeps the scope too
    const tip = 'a'.repeat(40);
    assert.throws(() => lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'manager', approvedBy: 'manager', approveSha: r.branchSha, sha: tip }),
      (e) => new RegExp(`--sha ${tip.slice(0, 12)}${scope ? ' --deploy server' : '$'}`).test(e.message));
    lane.stop();
  }
});

// 2026-11-30 int-1a22c293324637a25: a session's plain repeat 16 s after the manager's approval dropped it.
const queuedApproved = (extra = {}) => {
  const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const m = mk(w, { cfg: { settleMs: 60000, deploy: { env: 'env-a' } }, lane: { managerSessions: () => MANAGERS, settleQuietMs: 0 } });
  const tip = git(w.dev, 'rev-parse', 'origin/infra').trim();
  const first = m.lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'manager', approvedBy: 'manager', approveSha: tip, sha: tip, deploy: 'server', note: 'one', ...extra });
  const repeat = (o = {}) => { m.lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'worker', sha: tip, ...o }); return m.lane.get(first.id); };
  return { w, ...m, tip, id: first.id, repeat };
};

test('a plain repeat of the same tip and deploy scope keeps the manager approval, from any session', () => {
  const q = queuedApproved();
  const at = q.lane.get(q.id).approvedAt;
  for (const o of [{}, { deploy: 'server' }, { note: 'two' }, { session: 'manager' }]) {
    const r = q.repeat(o);
    assert.deepEqual([r.id, r.state, r.approvedBy, r.approvedSha, r.approvedAt], [q.id, 'queued', 'manager', q.tip, at], JSON.stringify(o));
  }
  assert.equal(q.journal.filter((j) => j.approvedBy).length, 1, 'kept, not approved again');
  q.lane.stop();
});

test('a repeat with another tip, no tip, another deploy scope or a newly named retest report drops the manager approval', () => {
  for (const o of [{ sha: 'b'.repeat(40) }, { sha: undefined }, { deploy: 'host' }, { note: 'see docs/agent/navigation/retest-reports/old.md' }]) {
    const q = queuedApproved();
    const r = q.repeat(o);
    assert.deepEqual([r.approvedBy, r.approvedSha], [undefined, undefined], JSON.stringify(o));
    q.lane.stop();
  }
  const named = queuedApproved({ note: 'docs/agent/navigation/retest-reports/r.md' });
  assert.equal(named.repeat({ note: 'docs/agent/navigation/retest-reports/r.md' }).approvedBy, 'manager', 'the report the approval came with stays');
  named.lane.stop();
});

// the dashboard's merge handoff (manager.js) sends no tip
test('the automatic merge handoff keeps the manager approval; with a claim, a deploy scope or a new report it does not', () => {
  const q = queuedApproved();
  assert.equal(q.repeat({ sha: undefined, by: 'manager', handoff: true }).approvedBy, 'manager');
  q.lane.stop();
  for (const o of [{ approvedBy: 'manager' }, { deploy: 'host' }, { note: 'docs/agent/navigation/retest-reports/new.md' }, { sha: 'b'.repeat(40), handoff: 'yes' }]) {
    const p = queuedApproved();
    assert.equal(p.repeat({ sha: undefined, handoff: true, ...o }).approvedBy, undefined, JSON.stringify(o));
    p.lane.stop();
  }
});

test('a repeat that claims an approval is judged as a claim: a non-manager one drops the manager approval', () => {
  for (const o of [{ approvedBy: 'manager' }, { migrationApplied: true }]) {
    const q = queuedApproved();
    const r = q.repeat(o);
    assert.equal(r.approvedBy, undefined, JSON.stringify(o));
    assert.equal(r.approvalRefused.session, 'worker');
    q.lane.stop();
  }
});

test('the approved request still merges after a plain repeat', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const { lane } = mk(w, { cfg: { settleMs: 300 }, lane: { managerSessions: () => MANAGERS, settleQuietMs: 0 } });
  const tip = git(w.dev, 'rev-parse', 'origin/infra').trim();
  const q = lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'manager', approvedBy: 'manager', approveSha: tip, sha: tip });
  assert.equal(lane.enqueue({ repo: 'env-a', branch: 'infra', session: 'worker', sha: tip }).id, q.id);
  const r = await lane.wait(q.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r));
  lane.stop();
});

test('a branch whose content is already in the target is closed as merged: no approval, nothing to merge (owner 2026-12-03)', async () => {
  const w = makeWorld();
  w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });   // an infra path: the floor asks for an approval
  // someone else merged that content into the target
  git(w.dev, 'checkout', '-q', 'main');
  git(w.dev, 'merge', '-q', '--no-ff', '-m', 'merge infra', 'origin/infra');
  git(w.dev, 'push', '-q', 'origin', 'main');
  // the branch takes the target into itself: its tip is not an ancestor of the target, but its content is there
  git(w.dev, 'checkout', '-q', 'infra');
  git(w.dev, 'merge', '-q', '--no-ff', '-m', 'merge main', 'origin/main');
  git(w.dev, 'push', '-q', '-f', 'origin', 'infra');
  const before = w.main();
  const { lane, items } = mk(w);
  const r = await go(lane, { branch: 'infra', session: 'worker' });
  assert.equal(r.state, 'merged', JSON.stringify(r));
  assert.equal(r.alreadyMerged, true, 'the request is closed as already merged');
  assert.equal(r.outcome, undefined, 'no approval asked');
  assert.equal(items.filter((i) => i.kind === 'merge').length, 0, 'no approval item for code that is already live');
  assert.equal(w.main(), before, 'nothing merged again');
  lane.stop();
});

test('a branch that brings something the target does not have still asks for its approval', async () => {
  const w = makeWorld();
  w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  // the target moved on: the branch still brings its own file, so the floor still holds
  w.moveMain({ 'other.txt': 'x\n' });
  const { lane, items } = mk(w);
  const r = await go(lane, { branch: 'infra', session: 'worker', external: CLOUD });
  assert.equal(r.state, 'returned', JSON.stringify(r));
  assert.equal(r.outcome, 'needs_approval', 'the floor still holds');
  assert.equal(items.filter((i) => i.kind === 'merge').length, 1, 'one approval item');
  lane.stop();
});

// suggestion 11 (2026-12-03): a request returned for approval whose commit later merges through another request of the branch
// is closed by the lane, so its status no longer says "needs manager approval" for code that is live.
test('a returned request whose commit merges through a later request of the branch is closed as superseded', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' });
  const { lane } = mk(w, { lane: { managerSessions: () => MANAGERS } });
  const first = await go(lane, { branch: 'infra', session: 'worker', external: CLOUD });
  assert.equal(first.state, 'returned'); assert.equal(first.outcome, 'needs_approval');
  const second = await go(lane, { branch: 'infra', session: 'manager', approvedBy: 'manager', external: CLOUD });
  assert.equal(second.state, 'merged', JSON.stringify(second));
  const end = Date.now() + 5000;
  while (lane.get(first.id).state === 'returned' && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
  const x = lane.get(first.id);
  assert.equal(x.state, 'cancelled', JSON.stringify(x));
  assert.equal(x.outcome, 'superseded'); assert.equal(x.supersededBy, second.id);
  assert.match(x.reason, /nothing left to approve/);
  lane.stop();
});

test('a returned request of another branch, or one whose commit is not in the merge, stays returned', async () => {
  const w = makeWorld(); w.branch('infra', { 'scripts/update_core.sh': 'echo\n' }); w.branch('other', { 'o.js': 'o\n' });
  const { lane } = mk(w, { lane: { managerSessions: () => MANAGERS } });
  const first = await go(lane, { branch: 'infra', session: 'worker', external: CLOUD });
  assert.equal(first.state, 'returned');
  const other = await go(lane, { branch: 'other', session: 's2' });
  assert.equal(other.state, 'merged', JSON.stringify(other));
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(lane.get(first.id).state, 'returned', 'another branch merging closes nothing');
  lane.stop();
});
