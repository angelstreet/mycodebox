// Discovery 6-stage gate in locked order + daily cap. Synthetic data only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tmp } from './helpers-tmp.js';
import { normalizeConfig, approvalStatsFrom, fingerprintOf } from '../discovery.js';
import {
  runGate, checkProof, checkLinkedGoal, checkNonGoals, checkDuplicate, checkDailyCap,
  recheckPromoteGate, parseGoalBullets, parseNonGoalsSection, readGoalFilesFor, GATE_STAGES,
} from '../discovery-gate.js';

const NOW = Date.parse('2026-12-28T12:00:00Z');
const CFG = normalizeConfig(null);

const GOALS = [{
  file: 'docs/GOALS.md',
  text: [
    '# Goals', '',
    '## G1. Autonomy by default', '- sessions act without asking', '',
    '## G2. Hands-free, voice-first', '',
    '## Non-goals', '',
    '- Rewrite the UI in Vue',
    '- Personal mobile app',
    '',
    '## Other', '',
    '- Not a non-goal',
  ].join('\n'),
}];

const QUOTA = {
  at: NOW,
  plans: [
    { plan: 'minimax', at: NOW, stale: false, windows: [{ name: '5h', usedPercent: 10 }] },
  ],
};

const MOCKUP = { type: 'mockup', mockup: { page: '/p/discovery-demo/', standalone: true } };
const PROOF_CARD = {
  type: 'proof_card',
  proofCard: {
    dryRun: { before: '18.4s', after: '11.2s', deltaPct: -39, isolation: 'isolated worktree', readOnly: true },
    contract: '+1 optional flag --retry-seed; existing CLI unchanged',
    blast: { files: ['runner/retry.py'], schemaChanges: 0 },
    rollback: 'git revert <sha> (stateless)',
    safety: { readOnlyOrIsolated: true, checks: '42/42 tests pass' },
  },
};

function proposal(over = {}) {
  const p = {
    id: 'dsc-test01',
    project: 'mycodebox',
    kind: 'frontend',
    title: 'Topbar polish',
    summary: 'Make the topbar tidy.',
    proposer: { kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' },
    goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy by default' },
    artifact: MOCKUP,
    estimate: { poolPct: 1.5, seat: null, usd: 0 },
    ...over,
  };
  return { ...p, fingerprint: fingerprintOf(p) };
}

function gateFor(over = {}, opts = {}) {
  return runGate({
    proposal: proposal(over),
    config: CFG,
    proposals: opts.proposals || [],
    usedPct: opts.usedPct || 0,
    quota: opts.quota || QUOTA,
    stateDir: null,
    now: opts.now || NOW,
    goalFiles: opts.goalFiles || GOALS,
    approval: opts.approval || approvalStatsFrom([], CFG),
  });
}

test('locked stage order and passing gate shape', () => {
  assert.deepEqual(GATE_STAGES.map((s) => s.code), [
    'MISSING_PROOF', 'UNLINKED_GOAL', 'NON_GOAL_VIOLATION', 'DUPLICATE_PROPOSAL', 'BUDGET_EXCEEDED', 'APPROVAL_THROTTLE',
  ]);
  const res = gateFor();
  assert.equal(res.ok, true);
  assert.equal(res.seat, 'minimax');
  assert.equal(res.poolPct, 1.5);
  assert.equal(res.usd, 0);
  assert.equal(res.fingerprint.length, 16);
  assert.deepEqual(res.gate, [
    { stage: 1, code: 'MISSING_PROOF', pass: true },
    { stage: 2, code: 'UNLINKED_GOAL', pass: true },
    { stage: 3, code: 'NON_GOAL_VIOLATION', pass: true },
    { stage: 4, code: 'DUPLICATE_PROPOSAL', pass: true },
    { stage: 5, code: 'BUDGET_EXCEEDED', pass: true },
    { stage: 6, code: 'APPROVAL_THROTTLE', pass: true },
  ]);
});

test('stage 1 MISSING_PROOF: frontend mockup and backend 5-line Proof Card', () => {
  assert.equal(gateFor({ artifact: null }).code, 'MISSING_PROOF');
  assert.equal(gateFor({ artifact: { type: 'mockup', mockup: { page: 'https://example.test/demo', standalone: true } } }).code, 'MISSING_PROOF');
  assert.equal(gateFor({ artifact: { type: 'mockup', mockup: { page: '/p/demo/', standalone: false } } }).code, 'MISSING_PROOF');
  assert.equal(gateFor({ artifact: { type: 'proof_card', proofCard: PROOF_CARD.proofCard } }).code, 'MISSING_PROOF'); // wrong kind
  const okFront = gateFor();
  assert.equal(okFront.ok, true);

  const back = { kind: 'backend', artifact: PROOF_CARD };
  const okBack = gateFor(back);
  assert.equal(okBack.ok, true);
  const pc = PROOF_CARD.proofCard;
  const broken = [
    { ...pc, dryRun: undefined },
    { ...pc, dryRun: { before: '', after: '1s' } },
    { ...pc, contract: '' },
    { ...pc, blast: { files: [], schemaChanges: 0 } },
    { ...pc, rollback: '   ' },
    { ...pc, safety: { readOnlyOrIsolated: false } },
    { ...pc, safety: { checks: '1/1 pass' } },
  ];
  for (const card of broken) {
    const res = gateFor({ kind: 'backend', artifact: { type: 'proof_card', proofCard: card } });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'MISSING_PROOF');
    assert.equal(res.stage, 1);
    assert.deepEqual(res.gate, [{ stage: 1, code: 'MISSING_PROOF', pass: false }]);
  }
  // minimal Proof Card passes
  assert.equal(checkProof({ kind: 'backend', artifact: { type: 'proof_card', proofCard: { dryRun: { before: '2s', after: '1s' }, contract: 'same API', blast: { files: ['a.js'] }, rollback: 'revert', safety: { readOnlyOrIsolated: true } } } }).ok, true);
});

test('stage 2 UNLINKED_GOAL: bullet must exist in the project goal files', () => {
  const res = gateFor({ goal: { file: 'docs/GOALS.md', bullet: 'G7', text: 'Missing' } });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'UNLINKED_GOAL');
  assert.equal(res.stage, 2);
  assert.match(res.error, /G7/);
  assert.deepEqual(res.gate, [
    { stage: 1, code: 'MISSING_PROOF', pass: true },
    { stage: 2, code: 'UNLINKED_GOAL', pass: false },
  ]);
  assert.equal(gateFor({ goal: { file: 'docs/GOALS.md', bullet: 'g2', text: 'Voice-first' } }).ok, true);
  assert.deepEqual([...parseGoalBullets('## G1. A\n- **G9** B').keys()].sort(), ['g1', 'g9']);
  const none = gateFor({}, { goalFiles: [] });
  assert.equal(none.code, 'UNLINKED_GOAL');
});

test('stage 3 NON_GOAL_VIOLATION: goal-file Non-goals section plus config nonGoals', () => {
  const res = gateFor({ title: 'Rewrite the UI in Vue', summary: 'Fresh look' });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'NON_GOAL_VIOLATION');
  assert.equal(res.stage, 3);
  assert.match(res.error, /Rewrite the UI in Vue/);
  assert.equal(res.gate.length, 3);
  assert.equal(res.gate[2].pass, false);
  // phrase inside summary too; case-insensitive
  assert.equal(gateFor({ title: 'Small thing', summary: 'This is a personal mobile app for the owner' }).code, 'NON_GOAL_VIOLATION');
  // word boundaries: "Vuex" is not "Vue" but the phrase is multi-word; a prefix of a word does not match
  assert.equal(gateFor({ title: 'Rewriting the UI in Vue', summary: 'fine' }).ok, true);
  // headings after Non-goals end the section
  assert.equal(gateFor({ title: 'Not a non-goal', summary: 'fine' }).ok, true);
  assert.deepEqual(parseNonGoalsSection('## Non-goals\n- One.\n* Two\n## Next\n- Three'), ['One', 'Two']);
  // config nonGoals per project
  const cfg = { ...CFG, nonGoals: { ...CFG.nonGoals, mycodebox: ['dark mode toggle'] } };
  const resCfg = runGate({ proposal: proposal({ title: 'Add dark mode toggle' }), config: cfg, quota: QUOTA, goalFiles: GOALS, now: NOW, approval: approvalStatsFrom([], cfg) });
  assert.equal(resCfg.code, 'NON_GOAL_VIOLATION');
  assert.equal(checkNonGoals({ project: 'mycodebox', title: 'Dark mode toggle', summary: '' }, GOALS, cfg).ok, false);
});

test('stage 4 DUPLICATE_PROPOSAL: active, declined/boss_rejected < 30 days, older allowed', () => {
  const p = proposal({ title: 'Topbar polish', summary: 'Make the topbar tidy.', goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'x' } });
  const existing = { id: 'dsc-old001', status: 'boss_review', fingerprint: p.fingerprint, createdAt: new Date(NOW - 86400e3).toISOString() };
  for (const status of ['submitted', 'boss_review', 'held', 'queued', 'approved', 'handed_off']) {
    const res = gateFor({}, { proposals: [{ ...existing, status }] });
    assert.equal(res.code, 'DUPLICATE_PROPOSAL', status);
    assert.equal(res.stage, 4);
    assert.equal(res.gate.length, 4);
    assert.match(res.error, /dsc-old001/);
  }
  const declinedRecent = { ...existing, status: 'declined', decision: { decision: 'no', at: new Date(NOW - 10 * 86400e3).toISOString() } };
  assert.equal(gateFor({}, { proposals: [declinedRecent] }).code, 'DUPLICATE_PROPOSAL');
  const rejectedRecent = { ...existing, status: 'boss_rejected', bossReview: { by: 'boss', action: 'reject', at: new Date(NOW - 5 * 86400e3).toISOString() } };
  assert.equal(gateFor({}, { proposals: [rejectedRecent] }).code, 'DUPLICATE_PROPOSAL');
  const declinedOld = { ...existing, status: 'declined', decision: { decision: 'no', at: new Date(NOW - 31 * 86400e3).toISOString() } };
  assert.equal(gateFor({}, { proposals: [declinedOld] }).ok, true);
  const gated = { ...existing, status: 'gated_out', rejection: { code: 'UNLINKED_GOAL' } };
  assert.equal(gateFor({}, { proposals: [gated] }).ok, true);
  const different = { ...existing, fingerprint: 'otherfingerprint' };
  assert.equal(gateFor({}, { proposals: [different] }).ok, true);
  // a duplicate check ignores the candidate's own id (proposal ids differ on submit anyway)
  assert.equal(checkDuplicate({ ...proposal(), id: 'dsc-old001' }, [existing], NOW).ok, true);
});

test('stage 5 budget: BUDGET_EXCEEDED (metered / cap) and POOL_EXHAUSTED, subscriptions only', () => {
  const metered = gateFor({ estimate: { poolPct: 1.5, seat: 'openrouter', usd: 0 } });
  assert.equal(metered.code, 'BUDGET_EXCEEDED');
  assert.equal(metered.stage, 5);
  assert.equal(metered.gate.length, 5);
  assert.equal(metered.gate[4].pass, false);
  const api = gateFor({ estimate: { poolPct: 1.5, seat: 'anthropic-api:a', usd: 0 } });
  assert.equal(api.code, 'BUDGET_EXCEEDED');
  const reserved = gateFor({ estimate: { poolPct: 1.5, seat: 'claude:default', usd: 0 } });
  assert.equal(reserved.code, 'BUDGET_EXCEEDED');
  const usd = gateFor({ estimate: { poolPct: 1.5, seat: null, usd: 2 } });
  assert.equal(usd.code, 'BUDGET_EXCEEDED');
  const overCap = gateFor({ estimate: { poolPct: 3, seat: null, usd: 0 } }, { usedPct: 13 });
  assert.equal(overCap.code, 'BUDGET_EXCEEDED');
  assert.match(overCap.error, /cap/);
  const empty = gateFor({}, { quota: { at: NOW, plans: [] } });
  assert.equal(empty.code, 'POOL_EXHAUSTED');
  assert.equal(empty.stage, 5);
  // room left: 13 + 2 = 15 exactly on a 15% cap passes
  assert.equal(gateFor({ estimate: { poolPct: 2, seat: null, usd: 0 } }, { usedPct: 13 }).ok, true);
});

test('stage 6 APPROVAL_THROTTLE: rolling rate below 60% after 5 decisions', () => {
  const decisions = [0, 1, 2, 3, 4, 5].map((i) => ({ id: `dsc-${i}`, decision: { decision: i < 2 ? 'yes' : 'no', at: new Date(NOW + i * 1000).toISOString() } }));
  const approval = approvalStatsFrom(decisions, CFG);
  assert.equal(approval.ratePct, 33.3);
  assert.equal(approval.throttled, true);
  const res = gateFor({}, { approval });
  assert.equal(res.ok, false);
  assert.equal(res.code, 'APPROVAL_THROTTLE');
  assert.equal(res.stage, 6);
  assert.equal(res.gate.length, 6);
  assert.deepEqual(res.gate.slice(0, 5).map((s) => s.pass), [true, true, true, true, true]);
  assert.equal(res.gate[5].pass, false);
  assert.match(res.error, /33\.3%/);
  // 4 refusals only -> not throttled yet
  const few = [0, 1, 2, 3].map((i) => ({ id: `dsc-f${i}`, decision: { decision: 'no', at: new Date(NOW + i * 1000).toISOString() } }));
  assert.equal(gateFor({}, { approval: approvalStatsFrom(few, CFG) }).ok, true);
  // locked floor cannot be changed by config: 4 yes / 1 no = 80% stays above 60% even if config says 90
  const strict = { ...CFG, approvalFloorPct: 90 };
  const five = [0, 1, 2, 3, 4].map((i) => ({ id: `dsc-s${i}`, decision: { decision: i < 4 ? 'yes' : 'no', at: new Date(NOW + i * 1000).toISOString() } }));
  assert.equal(approvalStatsFrom(five, strict).floorPct, 60);
  assert.equal(approvalStatsFrom(five, strict).throttled, false);
  assert.equal(gateFor({}, { approval: approvalStatsFrom(five, strict) }).ok, true);
});

test('daily cap and promote re-check (stages 5-6)', () => {
  const promos = [
    { promotedAt: new Date(NOW).toISOString() },
    { promotedAt: new Date(NOW + 1000).toISOString() },
  ];
  assert.equal(checkDailyCap({ proposals: promos, config: CFG, now: NOW + 5000 }).ok, false);
  assert.equal(checkDailyCap({ proposals: promos, config: CFG, now: NOW + 5000 }).promotedToday, 2);
  // Berlin day boundary: 22:59 UTC Dec 28 is still Dec 28 Berlin; 23:00 UTC is Dec 29 Berlin
  assert.equal(checkDailyCap({ proposals: promos, config: CFG, now: Date.parse('2026-12-28T22:59:00Z') }).ok, false);
  assert.equal(checkDailyCap({ proposals: promos, config: CFG, now: Date.parse('2026-12-28T23:00:00Z') }).ok, true);
  assert.equal(checkDailyCap({ proposals: [promos[0]], config: CFG, now: NOW + 5000 }).ok, true);
  // custom dailyCap
  assert.equal(checkDailyCap({ proposals: [promos[0]], config: { ...CFG, dailyCap: 1 }, now: NOW + 5000 }).ok, false);

  const prop = proposal({ id: 'dsc-q1e2w3', seat: 'minimax', poolPct: 1.5 });
  assert.equal(recheckPromoteGate({ proposal: prop, config: CFG, quota: QUOTA, now: NOW, approval: approvalStatsFrom([], CFG) }).ok, true);
  const noBudget = recheckPromoteGate({ proposal: prop, config: CFG, quota: { at: NOW, plans: [] }, now: NOW, approval: approvalStatsFrom([], CFG) });
  assert.equal(noBudget.ok, false);
  assert.equal(noBudget.code, 'POOL_EXHAUSTED');
  assert.equal(noBudget.stage, 5);
  const bad = [0, 1, 2, 3, 4].map((i) => ({ id: `dsc-b${i}`, decision: { decision: 'no', at: new Date(NOW + i).toISOString() } }));
  const throttled = recheckPromoteGate({ proposal: prop, config: CFG, quota: QUOTA, now: NOW, approval: approvalStatsFrom(bad, CFG) });
  assert.equal(throttled.ok, false);
  assert.equal(throttled.code, 'APPROVAL_THROTTLE');
  assert.equal(throttled.stage, 6);
});

test('readGoalFilesFor reads docs/GOALS.md and docs/goals/GOAL-*.md', () => {
  const root = tmp('disc-goals-');
  fs.mkdirSync(path.join(root, 'docs', 'goals'), { recursive: true });
  fs.writeFileSync(path.join(root, 'docs', 'GOALS.md'), '## G1. Autonomy by default\n');
  fs.writeFileSync(path.join(root, 'docs', 'goals', 'GOAL-03-test-lifecycle.md'), '# GOAL-03 Test lifecycle\n\n## Non-goals\n- Keep v1 API\n');
  fs.writeFileSync(path.join(root, 'docs', 'goals', 'README.md'), 'not a goal file');
  const files = readGoalFilesFor(root);
  assert.deepEqual(files.map((f) => f.file), ['docs/GOALS.md', 'docs/goals/GOAL-03-test-lifecycle.md']);
  assert.equal(checkLinkedGoal(proposal({ goal: { file: 'docs/goals/GOAL-03-test-lifecycle.md', bullet: 'GOAL-03', text: 'x' } }), files).ok, true);
  // the bullet must be in the named goal file, not merely in another file
  assert.equal(checkLinkedGoal(proposal({ goal: { file: 'docs/GOALS.md', bullet: 'GOAL-03', text: 'x' } }), files).ok, false);
  // bot-controlled goal.file cannot escape the project root
  fs.writeFileSync(path.join(root, '..', 'outside-goals.md'), '## G9. Outside\n');
  const escaped = readGoalFilesFor(root, { extraFile: '../outside-goals.md' });
  assert.equal(escaped.some((f) => f.file.includes('outside')), false);
  const absEscaped = readGoalFilesFor(root, { extraFile: path.join(root, '..', 'outside-goals.md') });
  assert.equal(absEscaped.some((f) => f.file.includes('outside')), false);
  assert.equal(checkNonGoals({ project: 'virtualpytest', title: 'Keep v1 API around', summary: '' }, files, CFG).ok, false);
});
