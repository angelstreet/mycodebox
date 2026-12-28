// Discovery store: config, proposals lifecycle, fingerprints, idempotency, approval stats, Berlin daily cap.
// Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers-tmp.js';
import {
  createDiscoveryStore, normalizeConfig, fingerprintOf, berlinDayKey, approvalStatsFrom,
  proposalCard, proposalDetail, proposalResult, DEFAULT_CONFIG, APPROVAL_MIN_DECISIONS,
} from '../discovery.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');

function baseRecord(over = {}) {
  const p = {
    project: 'mycodebox', kind: 'frontend', title: 'Tidy the topbar', summary: 'Small layout polish.',
    proposer: { kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' },
    goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy by default' },
    artifact: { type: 'mockup', mockup: { page: '/p/topbar/', standalone: true } },
  };
  return {
    id: 'dsc-abc123', fingerprint: fingerprintOf(p), ...p,
    estimate: { poolPct: 1.5, seat: null, usd: 0 },
    status: 'boss_review', seat: 'minimax', seatLabel: 'MiniMax', poolPct: 1.5, usd: 0,
    gate: [], rejection: null, bossReview: null, decision: null, promotedAt: null, taskId: null,
    createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(),
    history: [{ at: new Date(NOW).toISOString(), actor: 'codegrok', from: 'new', to: 'boss_review' }],
    ...over,
  };
}

test('config: subscriptions-only defaults, metered fields dropped, capPct clamped to 10-15', async () => {
  const dir = tmp('disc-store-');
  const store = createDiscoveryStore({ stateDir: dir, now: () => NOW });
  const cfg = await store.config();
  assert.equal(cfg.capPct, 15);
  assert.equal(cfg.dailyCap, 2);
  assert.equal(cfg.approvalFloorPct, 60);
  assert.deepEqual(cfg.fillOrder, ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
  assert.equal('meteredSpendGuard' in cfg, false);

  // A file with metered fields / metered fill order is normalized to the locked subscriptions-only config
  fs.writeFileSync(path.join(dir, 'discovery.json'), JSON.stringify({
    capPct: 99, dailyCap: 50, approvalFloorPct: 0, approvalWindow: 1, opencodeMonthLimitPct: 100, claudeFreshMs: 86400000,
    fillOrder: ['openrouter', 'anthropic-api:a'], meteredSpendGuard: { dailyUsdCap: 5 }, usdCap: 10,
  }));
  const normalized = await store.config();
  assert.equal(normalized.capPct, 15);
  assert.equal(normalized.dailyCap, 2);
  assert.equal(normalized.approvalFloorPct, 60);
  assert.equal(normalized.approvalWindow, 20);
  assert.equal(normalized.opencodeMonthLimitPct, 85);
  assert.equal(normalized.claudeFreshMs, 900000);
  assert.deepEqual(normalized.fillOrder, ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
  assert.equal('meteredSpendGuard' in normalized, false);
  assert.equal('usdCap' in normalized, false);

  const updated = await store.updateConfig({ capPct: 10, dailyCap: 1, nonGoals: { mycodebox: ['rewrite the UI in Vue'] } });
  assert.equal(updated.capPct, 10);
  assert.equal(updated.dailyCap, 1);
  assert.equal(updated.approvalFloorPct, 60);
  assert.deepEqual(updated.nonGoals.mycodebox, ['rewrite the UI in Vue']);
  assert.deepEqual(updated.nonGoals.virtualpytest, []);
  await assert.rejects(() => store.updateConfig({ meteredSpendGuard: { dailyUsdCap: 5 } }), (e) => e.status === 400);
  await assert.rejects(() => store.updateConfig({ usdCap: 5 }), (e) => e.status === 400);
  await assert.rejects(() => store.updateConfig({ capPct: 16 }), (e) => e.status === 400);
  await assert.rejects(() => store.updateConfig({ capPct: 9 }), (e) => e.status === 400);
  // locked safeguards cannot be weakened or raised
  for (const bad of [{ dailyCap: 3 }, { dailyCap: 0 }, { dailyCap: 50 }, { approvalFloorPct: 0 }, { approvalWindow: 1 }, { opencodeMonthLimitPct: 100 }, { claudeFreshMs: 86400000 }]) {
    await assert.rejects(() => store.updateConfig(bad), (e) => e.status === 400);
  }
  assert.equal(normalizeConfig({ approvalFloorPct: 150 }).approvalFloorPct, 60);
  assert.equal(DEFAULT_CONFIG.dailyCap, 2);
});

test('store: corrupt discovery-proposals.json is refused and never overwritten', async () => {
  const dir = tmp('disc-store-');
  const propFile = path.join(dir, 'discovery-proposals.json');
  const corrupt = '{ not valid json ]';
  fs.writeFileSync(propFile, corrupt);
  const store = createDiscoveryStore({ stateDir: dir, now: () => NOW });
  await assert.rejects(() => store.proposals(), (e) => e.code === 'STORE_CORRUPT');
  await assert.rejects(() => store.createProposal(baseRecord({ idempotencyKey: 'corrupt-write' })), (e) => e.code === 'STORE_CORRUPT');
  assert.equal(fs.readFileSync(propFile, 'utf8'), corrupt);
  assert.equal(fs.existsSync(path.join(dir, 'discovery.json')), false);
});

test('fingerprint: stable across whitespace/case/punctuation, differs on project/goal/title/summary', () => {
  const a = { project: 'MyCodebox', title: 'Tidy the topbar!', summary: 'Small  layout polish.', goal: { bullet: 'G1' } };
  const b = { project: 'mycodebox', title: ' tidy the topbar ', summary: 'small layout polish', goal: { bullet: 'g1' } };
  assert.equal(fingerprintOf(a), fingerprintOf(b));
  assert.equal(fingerprintOf(a).length, 16);
  assert.notEqual(fingerprintOf(a), fingerprintOf({ ...a, title: 'Other title' }));
  assert.notEqual(fingerprintOf(a), fingerprintOf({ ...a, goal: { bullet: 'G2' } }));
  assert.notEqual(fingerprintOf(a), fingerprintOf({ ...a, project: 'virtualpytest' }));
});

test('proposals: create, idempotent create, cards, detail, result shapes', async () => {
  const dir = tmp('disc-store-');
  const store = createDiscoveryStore({ stateDir: dir, now: () => NOW });
  const rec = baseRecord({ idempotencyKey: 'k1' });
  const first = await store.createProposal(rec);
  assert.equal(first.created, true);
  assert.deepEqual(await store.proposals().then((l) => l.length), 1);
  const replay = await store.createProposal({ ...rec, id: 'dsc-different' });
  assert.equal(replay.created, false);
  assert.equal(replay.proposal.id, 'dsc-abc123');
  assert.equal((await store.findByIdempotencyKey('k1')).id, 'dsc-abc123');
  assert.equal(await store.findByIdempotencyKey('nope'), null);
  assert.equal((await store.proposals()).length, 1);

  const card = proposalCard(rec);
  assert.deepEqual(Object.keys(card).sort(), ['artifact', 'bossReview', 'cost', 'createdAt', 'decision', 'goal', 'id', 'kind', 'project', 'proposer', 'promotedAt', 'status', 'title'].sort());
  assert.deepEqual(card.cost, { seat: 'minimax', label: 'MiniMax', poolPct: 1.5, usd: 0 });
  const detail = proposalDetail({ ...rec, summary: 'Small layout polish.' });
  assert.equal(detail.summary, 'Small layout polish.');
  assert.deepEqual(detail.history, rec.history);
  const okResult = proposalResult(rec);
  assert.equal(okResult.ok, true);
  assert.equal(okResult.proposal.status, 'boss_review');
  assert.equal(okResult.proposal.seat, 'minimax');
  const gated = { ...rec, status: 'gated_out', seat: null, rejection: { code: 'UNLINKED_GOAL', stage: 2, error: 'goal bullet G7 not found' }, gate: [{ stage: 1, code: 'MISSING_PROOF', pass: true }, { stage: 2, code: 'UNLINKED_GOAL', pass: false }] };
  const bad = proposalResult(gated);
  assert.deepEqual(bad, { ok: false, id: 'dsc-abc123', status: 'gated_out', code: 'UNLINKED_GOAL', stage: 2, error: 'goal bullet G7 not found', gate: gated.gate });
});

test('approval stats: rolling last 20, floor 60%, not throttled before 5 decisions', () => {
  const cfg = normalizeConfig(null);
  const mk = (decision, i) => ({ id: `dsc-${i}`, decision: { decision, reason: decision === 'no' ? 'no' : null, at: new Date(NOW + i * 1000).toISOString() } });
  assert.deepEqual(approvalStatsFrom([], cfg), { ratePct: null, approved: 0, refused: 0, floorPct: 60, window: 20, throttled: false });
  // 4 refusals: fewer than 5 decisions -> not throttled
  const four = [0, 1, 2, 3].map((i) => mk('no', i));
  assert.equal(approvalStatsFrom(four, cfg).throttled, false);
  assert.equal(approvalStatsFrom(four, cfg).ratePct, 0);
  // 5th decision with only 2 approvals (40%) -> throttled
  const low = [...four, mk('yes', 4), mk('yes', 5)];
  const lowStats = approvalStatsFrom(low, cfg);
  assert.equal(lowStats.approved, 2);
  assert.equal(lowStats.refused, 4);
  assert.equal(lowStats.ratePct, 33.3);
  assert.equal(lowStats.throttled, true);
  assert.equal(APPROVAL_MIN_DECISIONS, 5);
  // 60% is exactly at the floor -> not throttled
  const atFloor = [0, 1, 2, 3, 4].map((i) => mk(i < 3 ? 'yes' : 'no', i));
  assert.equal(approvalStatsFrom(atFloor, cfg).ratePct, 60);
  assert.equal(approvalStatsFrom(atFloor, cfg).throttled, false);
  // last 20 window: 20 recent yes after old refusals -> 100%
  const many = [...Array.from({ length: 10 }, (_, i) => mk('no', i)), ...Array.from({ length: 20 }, (_, i) => mk('yes', 10 + i))];
  const st = approvalStatsFrom(many, cfg);
  assert.equal(st.approved, 20);
  assert.equal(st.refused, 0);
  assert.equal(st.ratePct, 100);
  assert.equal(st.window, 20);
  assert.equal(st.throttled, false);
});

test('lifecycle: boss promote/hold/reject, daily cap per Europe/Berlin day, decide yes/no', async () => {
  const dir = tmp('disc-store-');
  let clock = NOW;
  const store = createDiscoveryStore({ stateDir: dir, now: () => clock });
  await store.createProposal(baseRecord({ id: 'dsc-a1b2c3', idempotencyKey: 'a' }));
  await store.createProposal(baseRecord({ id: 'dsc-d4e5f6', idempotencyKey: 'b', fingerprint: 'fp-second' }));
  await store.createProposal(baseRecord({ id: 'dsc-000003', idempotencyKey: 'c', fingerprint: 'fp-third' }));

  // hold -> held, reject needs note at route, store accepts note
  const held = await store.hold('dsc-a1b2c3', { note: 'wait for tomorrow', at: clock });
  assert.equal(held.ok, true);
  assert.equal(held.proposal.status, 'held');
  assert.equal(held.proposal.bossReview.action, 'hold');

  // promote held card
  const p1 = await store.promote('dsc-a1b2c3', { note: 'go', at: clock + 1000 });
  assert.equal(p1.ok, true);
  assert.equal(p1.proposal.status, 'queued');
  assert.equal(p1.queue.promotedToday, 1);
  assert.equal(p1.queue.cap, 2);
  assert.equal(p1.proposal.promotedAt, new Date(clock + 1000).toISOString());

  // second promote same Berlin day is ok
  const p2 = await store.promote('dsc-d4e5f6', { at: clock + 2000 });
  assert.equal(p2.ok, true);
  assert.equal(p2.queue.promotedToday, 2);

  // third promote same day hits DAILY_CAP_REACHED
  const p3 = await store.promote('dsc-000003', { at: clock + 3000 });
  assert.equal(p3.ok, false);
  assert.equal(p3.status, 409);
  assert.equal(p3.code, 'DAILY_CAP_REACHED');

  // still same Berlin day at 22:59 UTC? 2026-12-28 23:00 UTC = 2026-12-29 00:00 Berlin (UTC+1)
  const berlinMidnightUtc = Date.parse('2026-12-28T23:00:00Z');
  assert.equal(berlinDayKey(berlinMidnightUtc), '2026-12-29');
  assert.equal(berlinDayKey(berlinMidnightUtc - 1), '2026-12-28');
  const beforeMidnight = await store.promote('dsc-000003', { at: Date.parse('2026-12-28T22:59:59Z') });
  assert.equal(beforeMidnight.code, 'DAILY_CAP_REACHED');
  const nextDay = await store.promote('dsc-000003', { at: berlinMidnightUtc });
  assert.equal(nextDay.ok, true);
  assert.equal(nextDay.queue.promotedToday, 1);

  // rejection + not-awaiting-review conflict
  const rejected = await store.reject('dsc-a1b2c3', { note: 'already queued' });
  assert.equal(rejected.ok, false);
  assert.equal(rejected.status, 409);

  // decide yes -> handed_off with taskId
  const yes = await store.decide('dsc-a1b2c3', { decision: 'yes', reason: 'looks good', taskId: 'discovery-dsc-a1b2c3', at: clock + 5000 });
  assert.equal(yes.ok, true);
  assert.equal(yes.proposal.status, 'handed_off');
  assert.equal(yes.proposal.taskId, 'discovery-dsc-a1b2c3');
  assert.equal(yes.proposal.decision.decision, 'yes');
  assert.equal(yes.approval.approved, 1);
  assert.equal(yes.approval.ratePct, 100);
  const again = await store.decide('dsc-a1b2c3', { decision: 'no' });
  assert.equal(again.ok, false);
  assert.equal(again.status, 409);

  // decide no -> declined, fingerprint kept, reason defaults null in store
  const no = await store.decide('dsc-d4e5f6', { decision: 'no', reason: 'not now', at: clock + 6000 });
  assert.equal(no.ok, true);
  assert.equal(no.proposal.status, 'declined');
  assert.equal(no.proposal.fingerprint, 'fp-second');
  assert.equal(no.approval.refused, 1);
  assert.equal(no.approval.ratePct, 50);

  const snap = await store.viewSnapshot(clock + 7000);
  assert.equal(snap.queue.cap, 2);
  assert.equal(snap.queue.promotedToday, 2);
  assert.equal(snap.recentDecisions.length, 2);
  assert.equal(snap.recentDecisions[0].id, 'dsc-d4e5f6');
  assert.equal(snap.recentDecisions[0].proposer.id, 'codegrok');
  assert.equal(snap.usedPct, 3); // 1 queued + 1 handed off; declined does not count

  // unknown ids
  assert.equal((await store.promote('nope')).status, 404);
  assert.equal((await store.decide('nope', { decision: 'yes' })).status, 404);
});
