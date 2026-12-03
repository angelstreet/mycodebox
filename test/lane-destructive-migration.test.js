// suggestion 2 (2026-12-03): a destructive migration is held for the owner's approval on the dashboard, bound to its commit,
// instead of only being returned. suggestion 3: a merged migration is reported as not applied by the lane.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createIntegrationLane } from '../integration-lane.js';
import { integrationText, unappliedText } from '../integration-notify.js';
import { makeWorld } from './helpers-lane.js';
import { tmp } from './helpers-tmp.js';

const mk = (w, o = {}) => {
  const items = [], journal = [];
  const lane = createIntegrationLane({ stateDir: tmp('lane-destr-'), config: { repos: { 'env-a': w.cfg(o.cfg) } }, notify: () => {},
    managerItem: (it) => items.push(it), journal: (j) => journal.push(j), managerSessions: () => ['manager'], mergeEval: undefined,
    pollMs: 1, sleep: () => new Promise((r) => setTimeout(r, 1)), ...o.lane });
  lane.start();
  return { lane, items, journal };
};
const go = async (lane, input) => lane.wait(lane.enqueue({ repo: 'env-a', ...input }).id, 30000);
const DROP = { 'db/migrations/009.sql': 'DROP TABLE old_things;\n' };

test('suggestion 2: a destructive migration is held for the owner; the manager cannot approve it; the owner tap merges that commit', async (t) => {
  const w = makeWorld(); w.branch('drop', DROP);
  const { lane, items, journal } = mk(w); t.after(() => lane.stop());
  const before = w.main();
  const h = await go(lane, { branch: 'drop', session: 'worker' });
  assert.equal(h.state, 'returned'); assert.equal(h.outcome, 'needs_approval', JSON.stringify(h));
  assert.deepEqual(h.destructiveMigrations, ['db/migrations/009.sql']);
  assert.equal(lane.get(h.id).ownerApprovable ?? lane.list().find((x) => x.id === h.id)?.ownerApprovable, true);
  const ask = items.find((i) => i.kind === 'merge' && i.id === h.id);
  assert.ok(ask?.ownerOnly); assert.match(ask.text, /Only the owner approves/);
  assert.match(integrationText(h), /Only the owner approves a destructive migration/);
  assert.doesNotMatch(integrationText(h), /--approved-by manager --sha/, 'no manager command offered');
  // the manager's approval does not cover it: held again
  const m = await go(lane, { branch: 'drop', session: 'manager', approvedBy: 'manager' });
  assert.equal(m.approvedBy, 'manager'); assert.equal(m.outcome, 'needs_approval'); assert.equal(w.main(), before);
  // the owner's tap on the held commit merges it
  const q = await lane.ownerApprove(m.id, { sha: m.branchSha });
  const r = await lane.wait(q.id, 30000);
  assert.equal(r.state, 'merged', JSON.stringify(r)); assert.notEqual(w.main(), before);
  const d = journal.find((j) => j.decision_id === `lane-migration-${r.id}`);
  assert.equal(d.approvedBy, 'owner'); assert.equal(d.migrationAdditive, false); assert.match(d.question, /destructive migration db\/migrations\/009\.sql/);
  // suggestion 3 on the same merge
  assert.deepEqual(r.unappliedMigrations, ['db/migrations/009.sql']);
  assert.match(integrationText(r).split('\n')[0], /Migration db\/migrations\/009\.sql merged but NOT applied/);
  assert.ok(items.some((i) => i.key === `lane:migration-unapplied:${r.id}`));
});

test('suggestion 2: a destructive migration beside another floor reason is still returned, not held', async (t) => {
  const w = makeWorld(); w.branch('mixed', { ...DROP, '.env': 'K=1\n' });
  const { lane } = mk(w); t.after(() => lane.stop());
  const r = await go(lane, { branch: 'mixed', session: 'worker' });
  assert.equal(r.state, 'returned'); assert.notEqual(r.outcome, 'needs_approval'); assert.equal(r.destructiveMigrations, undefined);
});

test('suggestion 3: an additive migration merge says it is not applied, to the session and the manager; plain merges say nothing', async (t) => {
  const w = makeWorld(); w.branch('add', { 'db/migrations/010.sql': 'CREATE TABLE t10 (id int);\n' }); w.branch('plain', { 'x.js': '1\n' });
  const { lane, items } = mk(w); t.after(() => lane.stop());
  const r = await go(lane, { branch: 'add', session: 'worker' });
  assert.equal(r.state, 'merged');
  assert.deepEqual(r.unappliedMigrations, ['db/migrations/010.sql']);
  assert.match(integrationText(r), /NOT applied: the lane never applies migrations/);
  const it = items.find((i) => i.key === `lane:migration-unapplied:${r.id}`);
  assert.match(it.title, /not applied/); assert.match(it.body, /worker/);
  const p = await go(lane, { branch: 'plain', session: 'worker' });
  assert.equal(p.unappliedMigrations, undefined); assert.doesNotMatch(integrationText(p), /NOT applied/);
});

test('suggestion 3: unappliedText stays quiet when attested, already merged, or not merged', () => {
  const base = { id: 'i', state: 'merged', unappliedMigrations: ['a.sql'] };
  assert.match(unappliedText(base), /a\.sql merged but NOT applied/);
  assert.equal(unappliedText({ ...base, migrationApplied: true }), '');
  assert.equal(unappliedText({ ...base, alreadyMerged: true }), '');
  assert.equal(unappliedText({ ...base, state: 'returned' }), '');
});
