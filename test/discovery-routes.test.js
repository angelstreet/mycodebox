// Discovery HTTP routes: auth (bearer bots, Boss, owner-only decide), gate responses, lifecycle, V2 hand-off,
// bot-scoring alignment, settings, Hermes in-process API, and the server.js wiring.
// Synthetic data only: wrapper tokens and temp dirs, no live state.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import { createDiscoveryRoutes, scoringBotOf } from '../discovery-routes.js';
import { createBotScoring, BOTS } from '../bot-scoring.js';
import { createSecretsStore } from '../secrets-store.js';
import { readGoalFilesFor } from '../discovery-gate.js';
import { fingerprintOf } from '../discovery.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = Date.parse('2026-12-28T12:00:00Z');

const TOKENS = {
  boss: 'token-boss-synthetic-0001',
  codegrok: 'token-codegrok-synthetic-0001',
  virtualgrok: 'token-virtualgrok-synthetic-0001',
};

function quotaFresh() {
  return {
    at: NOW,
    plans: [
      { plan: 'minimax', at: NOW, stale: false, windows: [{ name: '5h', usedPercent: 12 }] },
      { plan: 'codex', at: NOW, stale: false, windows: [{ name: 'week', usedPercent: 8 }] },
      { plan: 'opencode', at: NOW, stale: false, windows: [{ name: 'month', usedPercent: 40 }] },
    ],
  };
}

function writeEnv({ quota = () => quotaFresh(), aiGatewayCredits = null } = {}) {
  const root = tmp('disc-routes-');
  const stateDir = path.join(root, 'state');
  const goalRoot = path.join(root, 'repo');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(goalRoot, 'docs', 'goals'), { recursive: true });
  fs.writeFileSync(path.join(goalRoot, 'docs', 'GOALS.md'), [
    '# Goals', '',
    '## G1. Autonomy by default', 'Sessions act without asking.', '',
    '## G2. Hands-free, voice-first', '',
    '## Non-goals', '- Rewrite the UI in Vue', '',
  ].join('\n'));
  const secrets = createSecretsStore(stateDir);
  secrets.write('test-webhooks', {
    boss: { url: 'https://example.test/boss', secret: 'synthetic-signing-secret-boss', callbackToken: TOKENS.boss },
    codegrok: { url: 'https://example.test/codegrok', secret: 'synthetic-signing-secret-code', callbackToken: TOKENS.codegrok },
    virtualgrok: { url: 'https://example.test/virtualgrok', secret: 'synthetic-signing-secret-vpt', callbackToken: TOKENS.virtualgrok },
  });
  fs.writeFileSync(path.join(stateDir, 'bots.json'), JSON.stringify({
    version: 1,
    bots: [
      { id: 'grokbot-boss', label: 'Boss', type: 'webhook', secretRef: 'test-webhooks:boss' },
      { id: 'grokbot-mycodebox', label: 'CodeGrok', type: 'webhook', secretRef: 'test-webhooks:codegrok' },
      { id: 'grokbot-virtualpytest', label: 'VirtualGrok', type: 'webhook', secretRef: 'test-webhooks:virtualgrok' },
      { id: 'codebox', label: 'Hermes Codebox', type: 'hermes' },
    ],
  }, null, 2));
  const scoring = createBotScoring({ file: path.join(stateDir, 'bot-scoring.json'), now: () => NOW });
  const handoffs = [];
  const routes = createDiscoveryRoutes({
    stateDir,
    quota,
    claudeAccounts: () => ({ accounts: [] }),
    botScoring: scoring,
    secrets,
    projectRoot: () => goalRoot,
    repoRoot: goalRoot,
    goalFiles: (project, proposal) => readGoalFilesFor(goalRoot, { extraFile: proposal?.goal?.file || null }),
    handoff: async ({ proposal }) => { handoffs.push(proposal); return `task-${proposal.id}`; },
    now: () => NOW,
    aiGatewayCredits,
  });
  return { root, stateDir, goalRoot, scoring, handoffs, routes };
}

async function startRoutes(routes) {
  const srv = http.createServer((req, res) => {
    const p = new URL(req.url || '/', 'http://localhost').pathname;
    routes.handle(req, res, p);
  });
  await new Promise((resolve) => srv.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${srv.address().port}`;
  return {
    base,
    close: async () => { try { srv.closeAllConnections?.(); } catch { /* ignore */ } await new Promise((r) => srv.close(r)); },
  };
}

async function call(base, method, p, { token, body, origin } = {}) {
  const headers = {};
  if (token) headers.authorization = `Bearer ${token}`;
  if (origin) headers.origin = origin;
  if (body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${p}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  let json = null;
  try { json = await res.json(); } catch { /* non-JSON */ }
  return { status: res.status, body: json, headers: res.headers };
}

function frontendBody(over = {}) {
  return {
    proposer: { kind: 'grokbot', id: 'codegrok' },
    project: 'mycodebox',
    kind: 'frontend',
    title: 'Topbar polish',
    summary: 'Tidy the topbar spacing.',
    goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy by default' },
    artifact: { type: 'mockup', mockup: { page: '/p/topbar-demo/', standalone: true } },
    estimate: { poolPct: 1.5, seat: null, usd: 0 },
    idempotencyKey: 'idem-1',
    ...over,
  };
}

test('HTTP flow: auth, gate codes, list/detail scoping, boss review, daily cap, decide + V2 handoff + alignment, settings, Hermes', async () => {
  const env = writeEnv();
  const { routes, scoring, handoffs } = env;
  const srv = await startRoutes(routes);
  try {
    const { base } = srv;

    // page payload
    const dash = await call(base, 'GET', '/api/discovery');
    assert.equal(dash.status, 200);
    assert.equal(dash.body.ok, true);
    assert.equal(dash.body.day, '2026-12-28');
    assert.deepEqual(dash.body.fillOrder, ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
    assert.deepEqual(dash.body.reservedForOwner, ['claude:default']);
    assert.deepEqual(dash.body.queue, { cap: 2, promotedToday: 0, open: 0, cards: [] });
    assert.deepEqual(dash.body.budget, { poolPct: 0, capPct: 15 });
    assert.equal(dash.body.approval.ratePct, null);
    assert.equal(dash.body.approval.floorPct, 60);
    assert.equal(dash.body.approval.window, 20);
    assert.equal(dash.body.approval.throttled, false);
    assert.deepEqual(dash.body.boss, { awaitingReview: 0, held: 0 });
    assert.deepEqual(dash.body.recentDecisions, []);
    assert.equal(JSON.stringify(dash.body).includes('meteredSpendGuard'), false);

    // budget endpoint
    const bud = await call(base, 'GET', '/api/discovery/budget');
    assert.equal(bud.status, 200);
    assert.equal(bud.body.ok, true);
    assert.equal(bud.body.capPct, 15);
    assert.deepEqual(bud.body.capRangePct, [10, 15]);
    assert.deepEqual(bud.body.reservedForOwner, ['claude:default']);
    assert.equal(bud.body.nextSeat, 'minimax');
    assert.deepEqual(bud.body.fillOrder.map((s) => s.seat), ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
    assert.equal(bud.body.fillOrder.every((s) => s.kind === 'refreshing'), true);
    assert.equal(JSON.stringify(bud.body).includes('meteredSpendGuard'), false);
    assert.equal(JSON.stringify(bud.body).includes('anthropic-api'), false);
    assert.equal(JSON.stringify(bud.body).includes('openrouter'), false);
    // grok bots read only their own proposals: page and budget are dashboard/Boss only
    const botPage = await call(base, 'GET', '/api/discovery', { token: TOKENS.codegrok });
    assert.equal(botPage.status, 403);
    const botBudget = await call(base, 'GET', '/api/discovery/budget', { token: TOKENS.codegrok });
    assert.equal(botBudget.status, 403);
    assert.equal((await call(base, 'GET', '/api/discovery/budget', { token: TOKENS.boss })).status, 200);

    // propose auth
    assert.equal((await call(base, 'POST', '/api/discovery/propose', { body: frontendBody() })).status, 401);
    assert.equal((await call(base, 'POST', '/api/discovery/propose', { token: 'wrong-token-123456', body: frontendBody() })).status, 401);

    // valid propose -> 201 boss_review with 6 passing stages
    const a = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody() });
    assert.equal(a.status, 201);
    assert.equal(a.body.ok, true);
    assert.equal(a.body.proposal.status, 'boss_review');
    assert.equal(a.body.proposal.seat, 'minimax');
    assert.equal(a.body.proposal.poolPct, 1.5);
    assert.equal(a.body.proposal.usd, 0);
    assert.match(a.body.proposal.id, /^dsc-[0-9a-f]{6}$/);
    assert.equal(a.body.proposal.fingerprint.length, 16);
    assert.deepEqual(a.body.proposal.gate, [
      { stage: 1, code: 'MISSING_PROOF', pass: true },
      { stage: 2, code: 'UNLINKED_GOAL', pass: true },
      { stage: 3, code: 'NON_GOAL_VIOLATION', pass: true },
      { stage: 4, code: 'DUPLICATE_PROPOSAL', pass: true },
      { stage: 5, code: 'BUDGET_EXCEEDED', pass: true },
      { stage: 6, code: 'APPROVAL_THROTTLE', pass: true },
    ]);
    const idA = a.body.proposal.id;

    // idempotent replay -> 200, same id, no second record
    const replay = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody() });
    assert.equal(replay.status, 200);
    assert.equal(replay.body.proposal.id, idA);
    assert.equal((await routes.store.proposals()).length, 1);

    // proposer mismatch -> 403 PROPOSER_MISMATCH
    const mismatch = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-mm', proposer: { kind: 'grokbot', id: 'virtualgrok' } }) });
    assert.equal(mismatch.status, 403);
    assert.equal(mismatch.body.code, 'PROPOSER_MISMATCH');

    // gate rejections (recorded as gated_out, 422)
    const unlinked = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-g9', title: 'Unlinked idea', summary: 'Missing goal.', goal: { file: 'docs/GOALS.md', bullet: 'G9', text: 'Nope' } }) });
    assert.equal(unlinked.status, 422);
    assert.equal(unlinked.body.ok, false);
    assert.equal(unlinked.body.status, 'gated_out');
    assert.equal(unlinked.body.code, 'UNLINKED_GOAL');
    assert.equal(unlinked.body.stage, 2);
    assert.match(unlinked.body.error, /G9/);
    assert.equal(unlinked.body.gate.length, 2);
    assert.equal(unlinked.body.gate[1].pass, false);

    const nonGoal = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-ng', title: 'Rewrite the UI in Vue', summary: 'Fresh framework.' }) });
    assert.equal(nonGoal.status, 422);
    assert.equal(nonGoal.body.code, 'NON_GOAL_VIOLATION');
    assert.equal(nonGoal.body.stage, 3);

    const noProof = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.virtualgrok, body: frontendBody({ idempotencyKey: 'idem-np', title: 'No proof idea', summary: 'Missing artifact.', proposer: { kind: 'grokbot', id: 'virtualgrok' }, artifact: null }) });
    assert.equal(noProof.status, 422);
    assert.equal(noProof.body.code, 'MISSING_PROOF');
    assert.equal(noProof.body.stage, 1);
    assert.equal(noProof.body.gate.length, 1);

    const metered = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-or', title: 'Metered request', summary: 'Ask for openrouter.', estimate: { poolPct: 1, seat: 'openrouter', usd: 0 } }) });
    assert.equal(metered.status, 422);
    assert.equal(metered.body.code, 'BUDGET_EXCEEDED');
    assert.equal(metered.body.stage, 5);
    assert.equal(metered.body.gate.length, 5);
    assert.equal(metered.body.gate[4].pass, false);

    const apiMeter = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-api', title: 'API seat request', summary: 'Ask for anthropic api.', estimate: { poolPct: 1, seat: 'anthropic-api:a', usd: 0 } }) });
    assert.equal(apiMeter.status, 422);
    assert.equal(apiMeter.body.code, 'BUDGET_EXCEEDED');

    // remaining valid proposals: B (virtualgrok), C and D (codegrok)
    const b = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.virtualgrok, body: frontendBody({ idempotencyKey: 'idem-b', proposer: { kind: 'grokbot', id: 'virtualgrok' }, title: 'Voice polish', summary: 'Improve the voice panel.' }) });
    assert.equal(b.status, 201);
    const idB = b.body.proposal.id;
    const c = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-c', title: 'Third valid idea', summary: 'Another small change.' }) });
    assert.equal(c.status, 201);
    const idC = c.body.proposal.id;
    const d = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-d', title: 'Fourth valid idea', summary: 'Yet another change.' }) });
    assert.equal(d.status, 201);
    const idD = d.body.proposal.id;

    // list + filters + cursor; bearer bot reads only its own
    const all = await call(base, 'GET', '/api/discovery/proposals?status=boss_review');
    assert.equal(all.status, 200);
    assert.equal(all.body.proposals.length, 4);
    assert.equal(all.body.next, null);
    assert.equal(all.body.proposals.some((p) => p.status === 'gated_out'), false);
    assert.equal(all.body.proposals[0].summary, undefined); // cards only
    const page1 = await call(base, 'GET', '/api/discovery/proposals?status=boss_review&limit=2');
    assert.equal(page1.body.proposals.length, 2);
    assert.equal(typeof page1.body.next, 'string');
    const page2 = await call(base, 'GET', `/api/discovery/proposals?status=boss_review&limit=2&before=${encodeURIComponent(page1.body.next)}`);
    assert.equal(page2.body.proposals.length, 2);
    assert.equal(page2.body.next, null);
    const ids = new Set([...page1.body.proposals, ...page2.body.proposals].map((p) => p.id));
    assert.equal(ids.size, 4);
    const byProject = await call(base, 'GET', '/api/discovery/proposals?status=boss_review&project=mycodebox&proposer=codegrok');
    assert.equal(byProject.body.proposals.length, 3);
    assert.equal(byProject.body.proposals.every((p) => p.proposer.id === 'codegrok'), true);
    const own = await call(base, 'GET', '/api/discovery/proposals?status=boss_review', { token: TOKENS.codegrok });
    assert.equal(own.status, 200);
    assert.equal(own.body.proposals.length, 3);
    assert.equal(own.body.proposals.some((p) => p.id === idB), false);
    const ownOther = await call(base, 'GET', '/api/discovery/proposals?proposer=virtualgrok', { token: TOKENS.codegrok });
    assert.equal(ownOther.status, 403);

    // detail: summary, gate, history; bearer bot scoping; 404
    const det = await call(base, 'GET', `/api/discovery/proposals/${idA}`);
    assert.equal(det.status, 200);
    assert.equal(det.body.proposal.id, idA);
    assert.equal(det.body.proposal.summary, 'Tidy the topbar spacing.');
    assert.equal(det.body.proposal.gate.length, 6);
    assert.equal(det.body.proposal.history.length, 1);
    assert.equal(det.body.proposal.history[0].to, 'boss_review');
    assert.equal((await call(base, 'GET', '/api/discovery/proposals/dsc-000000')).status, 404);
    assert.equal((await call(base, 'GET', `/api/discovery/proposals/${idA}`, { token: TOKENS.virtualgrok })).status, 403);
    assert.equal((await call(base, 'GET', `/api/discovery/proposals/${idA}`, { token: TOKENS.boss })).status, 200);
    // gated_out detail readable too
    const gatedDetail = await call(base, 'GET', `/api/discovery/proposals/${unlinked.body.id}`);
    assert.equal(gatedDetail.status, 200);
    assert.equal(gatedDetail.body.proposal.status, 'gated_out');

    // boss-review auth
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/${idA}/boss-review`, { body: { action: 'promote' } })).body.code, 'NOT_BOSS');
    const notBoss = await call(base, 'POST', `/api/discovery/proposals/${idA}/boss-review`, { token: TOKENS.codegrok, body: { action: 'promote' } });
    assert.equal(notBoss.status, 403);
    assert.equal(notBoss.body.code, 'NOT_BOSS');
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/${idA}/boss-review`, { token: 'wrong-token-123456', body: { action: 'promote' } })).status, 401);
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/${idA}/boss-review`, { token: TOKENS.boss, body: { action: 'bogus' } })).status, 400);
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/dsc-000000/boss-review`, { token: TOKENS.boss, body: { action: 'hold' } })).status, 404);

    // hold B, reject without note -> 400, promote A and held B -> queued (2/day cap)
    const held = await call(base, 'POST', `/api/discovery/proposals/${idB}/boss-review`, { token: TOKENS.boss, body: { action: 'hold', note: 'later' } });
    assert.equal(held.status, 200);
    assert.equal(held.body.proposal.status, 'held');
    assert.equal(held.body.proposal.bossReview.by, 'boss');
    assert.equal(held.body.proposal.bossReview.action, 'hold');
    assert.equal(held.body.queue.promotedToday, 0);
    assert.equal(held.body.queue.cap, 2);
    const rejectNoNote = await call(base, 'POST', `/api/discovery/proposals/${idB}/boss-review`, { token: TOKENS.boss, body: { action: 'reject' } });
    assert.equal(rejectNoNote.status, 400);
    const promA = await call(base, 'POST', `/api/discovery/proposals/${idA}/boss-review`, { token: TOKENS.boss, body: { action: 'promote', note: 'go ahead' } });
    assert.equal(promA.status, 200);
    assert.equal(promA.body.proposal.status, 'queued');
    assert.equal(promA.body.proposal.bossReview.action, 'promote');
    assert.equal(promA.body.queue.promotedToday, 1);
    assert.equal(promA.body.queue.cap, 2);
    const promB = await call(base, 'POST', `/api/discovery/proposals/${idB}/boss-review`, { token: TOKENS.boss, body: { action: 'promote' } });
    assert.equal(promB.status, 200);
    assert.equal(promB.body.proposal.status, 'queued');
    assert.equal(promB.body.queue.promotedToday, 2);

    // third promote same Europe/Berlin day -> 409 DAILY_CAP_REACHED; card stays boss_review
    const promC = await call(base, 'POST', `/api/discovery/proposals/${idC}/boss-review`, { token: TOKENS.boss, body: { action: 'promote' } });
    assert.equal(promC.status, 409);
    assert.equal(promC.body.code, 'DAILY_CAP_REACHED');
    assert.equal((await call(base, 'GET', `/api/discovery/proposals/${idC}`)).body.proposal.status, 'boss_review');

    // reject D -> boss_rejected; resubmission hits DUPLICATE_PROPOSAL
    const rejD = await call(base, 'POST', `/api/discovery/proposals/${idD}/boss-review`, { token: TOKENS.boss, body: { action: 'reject', note: 'not aligned' } });
    assert.equal(rejD.status, 200);
    assert.equal(rejD.body.proposal.status, 'boss_rejected');
    assert.equal(rejD.body.proposal.bossReview.note, 'not aligned');
    const dupD = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-d2', title: 'Fourth valid idea', summary: 'Yet another change.' }) });
    assert.equal(dupD.status, 422);
    assert.equal(dupD.body.code, 'DUPLICATE_PROPOSAL');
    assert.equal(dupD.body.stage, 4);

    // decide is owner-only
    const bearerDecide = await call(base, 'POST', `/api/discovery/proposals/${idA}/decide`, { token: TOKENS.codegrok, body: { decision: 'yes' } });
    assert.equal(bearerDecide.status, 403);
    assert.equal(bearerDecide.body.code, 'OWNER_ONLY');
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/${idA}/decide`, { token: 'wrong-token-123456', body: { decision: 'yes' } })).body.code, 'OWNER_ONLY');
    assert.equal((await call(base, 'POST', '/api/discovery/proposals/dsc-000000/decide', { body: { decision: 'yes' } })).status, 404);
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/${idC}/decide`, { body: { decision: 'yes' } })).status, 409);
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/${idA}/decide`, { body: { decision: 'maybe' } })).status, 400);

    // owner yes -> V2 hand-off, handed_off, taskId, alignment approved, approval 100%
    const yesA = await call(base, 'POST', `/api/discovery/proposals/${idA}/decide`, { body: { decision: 'yes', reason: 'ship it' } });
    assert.equal(yesA.status, 200);
    assert.equal(yesA.body.ok, true);
    assert.equal(yesA.body.proposal.id, idA);
    assert.equal(yesA.body.proposal.status, 'handed_off');
    assert.equal(yesA.body.proposal.taskId, `task-${idA}`);
    assert.equal(yesA.body.proposal.decision.decision, 'yes');
    assert.equal(yesA.body.proposal.decision.reason, 'ship it');
    assert.deepEqual(yesA.body.approval, { ratePct: 100, floorPct: 60, throttled: false });
    assert.equal(yesA.body.queue.cap, 2);
    assert.equal(yesA.body.queue.open, 2); // B queued, C boss_review
    assert.equal(handoffs.length, 1);
    assert.equal(handoffs[0].id, idA);
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/${idA}/decide`, { body: { decision: 'yes' } })).status, 409);

    // owner no without a reason -> declined, alignment refused with default reason
    const noB = await call(base, 'POST', `/api/discovery/proposals/${idB}/decide`, { body: { decision: 'no' } });
    assert.equal(noB.status, 200);
    assert.equal(noB.body.proposal.status, 'declined');
    assert.equal(noB.body.proposal.decision.decision, 'no');
    assert.equal(noB.body.proposal.decision.reason, null);
    assert.equal(noB.body.approval.ratePct, 50);
    assert.equal(noB.body.approval.throttled, false);
    assert.equal(noB.body.queue.open, 1);

    const align = (await scoring.get()).alignment;
    assert.equal(align.length, 2);
    assert.equal(align[0].bot, 'mycodebox');
    assert.equal(align[0].decision, 'approved');
    assert.equal(align[0].reason, 'ship it');
    assert.equal(align[0].task, `discovery:${idA}`);
    assert.equal(align[1].bot, 'virtualpytest');
    assert.equal(align[1].decision, 'refused');
    assert.equal(align[1].reason, 'declined in Discovery');
    assert.equal(align[1].task, `discovery:${idB}`);

    // settings dashboard only, subscriptions only (no metered guard / USD cap / cap outside 10-15)
    assert.equal((await call(base, 'POST', '/api/discovery/settings', { token: TOKENS.codegrok, body: { capPct: 12 } })).body.code, 'OWNER_ONLY');
    const set = await call(base, 'POST', '/api/discovery/settings', { body: { capPct: 10, dailyCap: 1 } });
    assert.equal(set.status, 200);
    assert.equal(set.body.config.capPct, 10);
    assert.equal(set.body.config.dailyCap, 1);
    assert.equal((await call(base, 'POST', '/api/discovery/settings', { body: { meteredSpendGuard: { dailyUsdCap: 5 } } })).status, 400);
    assert.equal((await call(base, 'POST', '/api/discovery/settings', { body: { usdCap: 5 } })).status, 400);
    assert.equal((await call(base, 'POST', '/api/discovery/settings', { body: { capPct: 20 } })).status, 400);
    for (const bad of [{ dailyCap: 50 }, { dailyCap: 3 }, { approvalFloorPct: 0 }, { approvalWindow: 1 }, { opencodeMonthLimitPct: 100 }, { claudeFreshMs: 86400000 }]) {
      assert.equal((await call(base, 'POST', '/api/discovery/settings', { body: bad })).status, 400);
    }
    const sameLocked = await call(base, 'POST', '/api/discovery/settings', { body: { approvalFloorPct: 60, approvalWindow: 20, opencodeMonthLimitPct: 85, claudeFreshMs: 900000 } });
    assert.equal(sameLocked.status, 200);

    // page payload after decisions/settings
    const dash2 = await call(base, 'GET', '/api/discovery');
    assert.equal(dash2.body.budget.poolPct, 1.5);
    assert.equal(dash2.body.budget.capPct, 10);
    assert.equal(dash2.body.queue.cap, 1);
    assert.equal(dash2.body.queue.promotedToday, 2);
    assert.deepEqual(dash2.body.boss, { awaitingReview: 1, held: 0 });
    assert.equal(dash2.body.recentDecisions.length, 2);
    const recById = Object.fromEntries(dash2.body.recentDecisions.map((r) => [r.id, r]));
    assert.equal(recById[idA].decision, 'yes');
    assert.equal(recById[idA].proposer.id, 'codegrok');
    assert.equal(recById[idB].decision, 'no');
    assert.equal(recById[idB].proposer.id, 'virtualgrok');
    assert.equal(dash2.body.approval.approved, 1);
    assert.equal(dash2.body.approval.refused, 1);

    // Hermes in-process propose (Session D): proposer comes from botId, never the payload
    const hermes = await routes.proposeAsBot('codebox', frontendBody({ idempotencyKey: 'idem-h1', title: 'Hermes idea', summary: 'Served from Hermes.', proposer: { kind: 'grokbot', id: 'evil' } }));
    assert.equal(hermes.status, 201);
    assert.equal(hermes.body.ok, true);
    const idH = hermes.body.proposal.id;
    const hDetail = await call(base, 'GET', `/api/discovery/proposals/${idH}`);
    assert.deepEqual(hDetail.body.proposal.proposer, { kind: 'hermes', id: 'codebox', label: 'Hermes Codebox' });
    const hStatus = await routes.proposeStatusAsBot('codebox', {});
    assert.equal(hStatus.status, 200);
    assert.equal(hStatus.body.proposals.some((p) => p.id === idH && p.status === 'boss_review'), true);
    const otherStatus = await routes.proposeStatusAsBot('otherbot', {});
    assert.equal(otherStatus.body.proposals.length, 0);
    assert.equal((await routes.proposeAsBot('codebox', frontendBody({ idempotencyKey: 'idem-h1' }))).status, 200);
  } finally {
    await srv.close();
  }
});

test('Hermes proposer alignment maps to the hermes bot-scoring row', async () => {
  const env = writeEnv();
  const { routes, scoring } = env;
  const srv = await startRoutes(routes);
  try {
    const h = await routes.proposeAsBot('codebox', frontendBody({ idempotencyKey: 'idem-h2', title: 'Hermes second', summary: 'Another Hermes idea.' }));
    assert.equal(h.status, 201);
    const idH = h.body.proposal.id;
    const prom = await call(srv.base, 'POST', `/api/discovery/proposals/${idH}/boss-review`, { token: TOKENS.boss, body: { action: 'promote' } });
    assert.equal(prom.status, 200);
    // gap: promote succeeded; decide no with an explicit reason -> alignment refused on hermes
    const no = await call(srv.base, 'POST', `/api/discovery/proposals/${idH}/decide`, { body: { decision: 'no', reason: 'not now' } });
    assert.equal(no.status, 200);
    assert.equal(no.body.proposal.status, 'declined');
    const align = (await scoring.get()).alignment;
    assert.equal(align.length, 1);
    assert.equal(align[0].bot, 'hermes');
    assert.equal(align[0].decision, 'refused');
    assert.equal(align[0].reason, 'not now');
    assert.equal(align[0].task, `discovery:${idH}`);
    assert.equal(BOTS.some((b) => b.id === 'hermes'), true);
    assert.equal(scoringBotOf({ kind: 'hermes', id: 'anything' }), 'hermes');
    assert.equal(scoringBotOf({ kind: 'boss', id: 'boss' }), 'boss');
    assert.equal(scoringBotOf({ kind: 'grokbot', id: 'voicegrok' }), 'voicebox');
  } finally {
    await srv.close();
  }
});

test('approval throttle: below 60% after 5 decisions blocks propose and Boss promote', async () => {
  const env = writeEnv();
  const { routes } = env;
  const srv = await startRoutes(routes);
  try {
    const { base } = srv;
    const yesterday = new Date(NOW - 86400e3).toISOString();
    // Seed 5 decisions: 1 yes, 4 no -> 20%
    const baseProp = {
      project: 'mycodebox', kind: 'frontend', proposer: { kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' },
      goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy' }, artifact: { type: 'mockup', mockup: { page: '/p/seeded/', standalone: true } },
      estimate: { poolPct: 0, seat: null, usd: 0 }, seat: 'minimax', seatLabel: 'MiniMax', poolPct: 0, usd: 0,
      gate: [], rejection: null, bossReview: null, promotedAt: yesterday, taskId: null, idempotencyKey: null,
      createdAt: yesterday, updatedAt: yesterday, history: [],
    };
    for (let i = 0; i < 5; i++) {
      const decision = i === 0 ? 'yes' : 'no';
      const p = {
        ...baseProp, id: `dsc-seed${i}`, title: `Seeded ${i}`, summary: `Seeded proposal ${i}`,
        status: decision === 'yes' ? 'handed_off' : 'declined',
        decision: { decision, reason: decision === 'no' ? 'seeded refusal' : null, at: new Date(NOW - (10 - i) * 1000).toISOString() },
      };
      p.fingerprint = fingerprintOf(p);
      await routes.store.createProposal(p);
    }
    const heldProp = {
      ...baseProp, id: 'dsc-held01', title: 'Held idea', summary: 'Waiting for approval rate.',
      estimate: { poolPct: 1.5, seat: null, usd: 0 }, poolPct: 1.5, status: 'held', finger: null,
    };
    heldProp.fingerprint = fingerprintOf(heldProp);
    await routes.store.createProposal(heldProp);

    const dash = await call(base, 'GET', '/api/discovery');
    assert.deepEqual(dash.body.approval, { ratePct: 20, approved: 1, refused: 4, floorPct: 60, window: 20, throttled: true });

    const blocked = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-th', title: 'Throttled idea', summary: 'Should hit stage six.' }) });
    assert.equal(blocked.status, 422);
    assert.equal(blocked.body.code, 'APPROVAL_THROTTLE');
    assert.equal(blocked.body.stage, 6);
    assert.equal(blocked.body.gate.length, 6);
    assert.deepEqual(blocked.body.gate.slice(0, 5).map((s) => s.pass), [true, true, true, true, true]);
    assert.equal(blocked.body.gate[5].pass, false);
    assert.match(blocked.body.error, /20%/);

    const promBlocked = await call(base, 'POST', '/api/discovery/proposals/dsc-held01/boss-review', { token: TOKENS.boss, body: { action: 'promote' } });
    assert.equal(promBlocked.status, 422);
    assert.equal(promBlocked.body.code, 'APPROVAL_THROTTLE');
    assert.equal(promBlocked.body.stage, 6);
    assert.equal((await call(base, 'GET', '/api/discovery/proposals/dsc-held01')).body.proposal.status, 'held');

    // the floor is locked at 60%: lowering it is refused and proposals stay throttled
    assert.equal((await call(base, 'POST', '/api/discovery/settings', { body: { approvalFloorPct: 10 } })).status, 400);
    const stillBlocked = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-th2', title: 'Throttled idea two', summary: 'Still throttled.' }) });
    assert.equal(stillBlocked.status, 422);
    assert.equal(stillBlocked.body.code, 'APPROVAL_THROTTLE');
    const promStillBlocked = await call(base, 'POST', '/api/discovery/proposals/dsc-held01/boss-review', { token: TOKENS.boss, body: { action: 'promote' } });
    assert.equal(promStillBlocked.status, 422);
    assert.equal(promStillBlocked.body.code, 'APPROVAL_THROTTLE');
  } finally {
    await srv.close();
  }
});

test('Boss promote rechecks budget and updates the seat when the original seat became exhausted', async () => {
  const q = quotaFresh();
  const env = writeEnv({ quota: () => q });
  const srv = await startRoutes(env.routes);
  try {
    const { base } = srv;
    const prop = {
      id: 'dsc-seatchg', fingerprint: fingerprintOf({ project: 'mycodebox', title: 'Seat change', summary: 'Seat moved', goal: { bullet: 'G1' } }),
      project: 'mycodebox', kind: 'frontend', title: 'Seat change', summary: 'Seat moved',
      proposer: { kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' }, goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy' },
      artifact: { type: 'mockup', mockup: { page: '/p/seat-change/', standalone: true } },
      estimate: { poolPct: 1.5, seat: 'minimax', usd: 0 }, status: 'boss_review', seat: 'minimax', seatLabel: 'MiniMax',
      poolPct: 1.5, usd: 0, gate: [], rejection: null, bossReview: null, decision: null, promotedAt: null, taskId: null,
      idempotencyKey: 'seat-change', createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), history: [],
    };
    await env.routes.store.createProposal(prop);
    // minimax becomes stale before Boss promotes: Codex is next in fill order
    q.plans[0] = { plan: 'minimax', at: NOW, stale: true, windows: [{ name: '5h', usedPercent: 5 }] };
    const res = await call(base, 'POST', '/api/discovery/proposals/dsc-seatchg/boss-review', { token: TOKENS.boss, body: { action: 'promote' } });
    assert.equal(res.status, 200);
    assert.equal(res.body.proposal.status, 'queued');
    assert.equal(res.body.proposal.cost.seat, 'codex');
    assert.equal(res.body.proposal.cost.label, 'Codex');
    const detail = await call(base, 'GET', '/api/discovery/proposals/dsc-seatchg');
    assert.equal(detail.body.proposal.cost.seat, 'codex');
  } finally {
    await srv.close();
  }
});

test('shared callbackToken fallback never authenticates as Boss; concurrent duplicate proposals are rejected', async () => {
  const root = tmp('disc-auth-');
  const stateDir = path.join(root, 'state');
  const goalRoot = path.join(root, 'repo');
  fs.mkdirSync(stateDir, { recursive: true });
  fs.mkdirSync(path.join(goalRoot, 'docs', 'goals'), { recursive: true });
  fs.writeFileSync(path.join(goalRoot, 'docs', 'GOALS.md'), '## G1. Autonomy by default\n');
  const shared = 'synthetic-shared-fallback-token';
  const secrets = createSecretsStore(stateDir);
  // Top-level shared callbackToken fallback, entries without their own token; Boss is listed first.
  secrets.write('shared-webhooks', {
    callbackToken: shared,
    boss: { url: 'https://example.test/boss', secret: 'synthetic-signing-secret-boss' },
    grok: { url: 'https://example.test/grok', secret: 'synthetic-signing-secret-grok' },
  });
  fs.writeFileSync(path.join(stateDir, 'bots.json'), JSON.stringify({
    version: 1,
    bots: [
      { id: 'grokbot-boss', label: 'Boss', type: 'webhook', secretRef: 'shared-webhooks:boss' },
      { id: 'grokbot-mycodebox', label: 'CodeGrok', type: 'webhook', secretRef: 'shared-webhooks:grok' },
    ],
  }));
  const scoring = createBotScoring({ file: path.join(stateDir, 'bot-scoring.json'), now: () => NOW });
  const routes = createDiscoveryRoutes({
    stateDir,
    quota: () => quotaFresh(),
    claudeAccounts: () => ({ accounts: [] }),
    botScoring: scoring,
    secrets,
    projectRoot: () => goalRoot,
    repoRoot: goalRoot,
    goalFiles: (project, proposal) => readGoalFilesFor(goalRoot, { extraFile: proposal?.goal?.file || null }),
    handoff: async () => 'task-shared',
    now: () => NOW,
  });
  const srv = await startRoutes(routes);
  try {
    const { base } = srv;
    // The shared fallback token cannot post a Boss review, nor propose as any bot
    await routes.store.createProposal({
      id: 'dsc-shared1', fingerprint: 'fp-shared', project: 'mycodebox', kind: 'frontend', title: 'Shared review target', summary: '',
      proposer: { kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' }, goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'x' },
      artifact: null, estimate: { poolPct: 1, seat: null, usd: 0 }, status: 'boss_review', seat: 'minimax', seatLabel: 'MiniMax',
      poolPct: 1, usd: 0, gate: [], rejection: null, bossReview: null, decision: null, promotedAt: null, taskId: null,
      idempotencyKey: 'shared-seed', createdAt: new Date(NOW).toISOString(), updatedAt: new Date(NOW).toISOString(), history: [],
    });
    const review = await call(base, 'POST', '/api/discovery/proposals/dsc-shared1/boss-review', { token: shared, body: { action: 'promote' } });
    assert.equal(review.status, 401);
    assert.equal(review.body.code, 'UNAUTHORIZED');
    const proposeShared = await call(base, 'POST', '/api/discovery/propose', { token: shared, body: frontendBody({ idempotencyKey: 'shared-propose' }) });
    assert.equal(proposeShared.status, 401);
    assert.equal((await call(base, 'GET', '/api/discovery/proposals/dsc-shared1')).body.proposal.status, 'boss_review');

    // Two concurrent identical proposals with different keys: only one passes stage 4
    // Use an env with per-entry tokens (writeEnv) to isolate concurrency from the shared-token case.
    const env2 = writeEnv();
    const srv2 = await startRoutes(env2.routes);
    try {
      const b1 = frontendBody({ idempotencyKey: 'race-a', title: 'Race idea', summary: 'Same card twice at once.' });
      const b2 = frontendBody({ idempotencyKey: 'race-b', title: 'Race idea', summary: 'Same card twice at once.' });
      const [r1, r2] = await Promise.all([
        call(srv2.base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: b1 }),
        call(srv2.base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: b2 }),
      ]);
      const statuses = [r1.status, r2.status].sort();
      assert.deepEqual(statuses, [201, 422]);
      const rejected = r1.status === 422 ? r1 : r2;
      assert.equal(rejected.body.code, 'DUPLICATE_PROPOSAL');
      assert.equal(rejected.body.stage, 4);
    } finally {
      await srv2.close();
    }
  } finally {
    await srv.close();
  }
});

test('queued reservations count toward the 15% pool cap at promote', async () => {
  const env = writeEnv();
  const srv = await startRoutes(env.routes);
  try {
    const { base } = srv;
    const mk = (id, idx) => ({
      id, fingerprint: fingerprintOf({ project: 'mycodebox', title: `Budget card ${idx}`, summary: `Card ${idx}`, goal: { bullet: 'G1' } }),
      project: 'mycodebox', kind: 'frontend', title: `Budget card ${idx}`, summary: `Card ${idx}`,
      proposer: { kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' }, goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy' },
      artifact: { type: 'mockup', mockup: { page: `/p/budget-${idx}/`, standalone: true } },
      estimate: { poolPct: 9, seat: null, usd: 0 }, status: 'boss_review', seat: 'minimax', seatLabel: 'MiniMax',
      poolPct: 9, usd: 0, gate: [], rejection: null, bossReview: null, decision: null, promotedAt: null, taskId: null,
      idempotencyKey: `budget-${idx}`, createdAt: new Date(NOW - idx * 1000).toISOString(), updatedAt: new Date(NOW).toISOString(), history: [],
    });
    await env.routes.store.createProposal(mk('dsc-bud001', 1));
    await env.routes.store.createProposal(mk('dsc-bud002', 2));
    const first = await call(base, 'POST', '/api/discovery/proposals/dsc-bud001/boss-review', { token: TOKENS.boss, body: { action: 'promote' } });
    assert.equal(first.status, 200);
    assert.equal(first.body.proposal.status, 'queued');
    // Second 9% card would make 18% > 15% cap: rejected at promote by stage 5 budget
    const second = await call(base, 'POST', '/api/discovery/proposals/dsc-bud002/boss-review', { token: TOKENS.boss, body: { action: 'promote' } });
    assert.equal(second.status, 422);
    assert.equal(second.body.code, 'BUDGET_EXCEEDED');
    assert.equal(second.body.stage, 5);
    assert.equal((await call(base, 'GET', '/api/discovery/proposals/dsc-bud002')).body.proposal.status, 'boss_review');
    // Proposing another 7% card while 9% is queued also exceeds cap at stage 5
    const prop = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'budget-new', title: 'New card', summary: 'Too much budget.', estimate: { poolPct: 7, seat: null, usd: 0 } }) });
    assert.equal(prop.status, 422);
    assert.equal(prop.body.code, 'BUDGET_EXCEEDED');
    assert.equal(prop.body.stage, 5);
    // zero estimate is rejected at validation
    const zero = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'budget-zero', title: 'Zero card', summary: 'No estimate.', estimate: { poolPct: 0, seat: null, usd: 0 } }) });
    assert.equal(zero.status, 400);
  } finally {
    await srv.close();
  }
});

test('default V2 hand-off: owner yes creates one intake goal task (discovery:<id>) in the temp state dir', async () => {
  const root = tmp('disc-handoff-');
  const stateDir = path.join(root, 'state');
  fs.mkdirSync(stateDir, { recursive: true });
  const secrets = createSecretsStore(stateDir);
  secrets.write('test-webhooks', {
    boss: { url: 'https://example.test/boss', secret: 'synthetic-signing-secret-boss', callbackToken: TOKENS.boss },
    codegrok: { url: 'https://example.test/codegrok', secret: 'synthetic-signing-secret-code', callbackToken: TOKENS.codegrok },
  });
  fs.writeFileSync(path.join(stateDir, 'bots.json'), JSON.stringify({
    version: 1,
    bots: [
      { id: 'grokbot-boss', label: 'Boss', type: 'webhook', secretRef: 'test-webhooks:boss' },
      { id: 'grokbot-mycodebox', label: 'CodeGrok', type: 'webhook', secretRef: 'test-webhooks:codegrok' },
    ],
  }));
  const scoring = createBotScoring({ file: path.join(stateDir, 'bot-scoring.json'), now: () => NOW });
  const routes = createDiscoveryRoutes({
    stateDir,
    quota: () => quotaFresh(),
    claudeAccounts: () => ({ accounts: [] }),
    botScoring: scoring,
    secrets,
    projectRoot: async () => ROOT,
    repoRoot: ROOT,
    now: () => NOW,
  });
  const srv = await startRoutes(routes);
  try {
    const { base } = srv;
    const prop = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-handoff', title: 'Handoff idea', summary: 'Goes to V2 intake.' }) });
    assert.equal(prop.status, 201);
    const id = prop.body.proposal.id;
    assert.equal((await call(base, 'POST', `/api/discovery/proposals/${id}/boss-review`, { token: TOKENS.boss, body: { action: 'promote' } })).status, 200);
    const yes = await call(base, 'POST', `/api/discovery/proposals/${id}/decide`, { body: { decision: 'yes', reason: 'do it' } });
    assert.equal(yes.status, 200);
    assert.equal(yes.body.proposal.status, 'handed_off');
    assert.equal(yes.body.proposal.taskId, `discovery-${id}`);
    const taskDir = path.join(stateDir, 'v2', 'tasks', `discovery-${id}`);
    assert.equal(fs.existsSync(taskDir), true);
    const events = fs.readFileSync(path.join(taskDir, 'events.jsonl'), 'utf8');
    assert.match(events, /task\.created/i);
    assert.match(events, /"kind":"agent"/);
    assert.match(events, /"id":"discovery"/);
    assert.match(events, new RegExp(`discovery:${id}`));
    assert.match(events, /Discovery proposal/);
    const align = (await scoring.get()).alignment;
    assert.equal(align.length, 1);
    assert.equal(align[0].bot, 'mycodebox');
    assert.equal(align[0].task, `discovery:${id}`);
  } finally {
    await srv.close();
  }
});

// --- server.js wiring (spawned server on a temp state dir) ---
const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const SRV_TMP = fs.realpathSync(tmp('disc-routes-srv-'));
const SOCK = `discroutes-${randomBytes(4).toString('hex')}`;
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX = path.join(SRV_TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
let child = null;
after(() => {
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
});
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

test('server.js wiring: /api/discovery* routes, same-origin gate, project goals, auth codes', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort();
  const state = path.join(SRV_TMP, 'state'), home = path.join(SRV_TMP, 'home');
  fs.mkdirSync(state, { recursive: true });
  fs.mkdirSync(home, { recursive: true });
  const secrets = createSecretsStore(state);
  secrets.write('test-webhooks', {
    boss: { url: 'https://example.test/boss', secret: 'synthetic-signing-secret-boss', callbackToken: TOKENS.boss },
    codegrok: { url: 'https://example.test/codegrok', secret: 'synthetic-signing-secret-code', callbackToken: TOKENS.codegrok },
  });
  fs.writeFileSync(path.join(state, 'bots.json'), JSON.stringify({
    version: 1,
    bots: [
      { id: 'grokbot-boss', label: 'Boss', type: 'webhook', secretRef: 'test-webhooks:boss' },
      { id: 'grokbot-mycodebox', label: 'CodeGrok', type: 'webhook', secretRef: 'test-webhooks:codegrok' },
    ],
  }, null, 2));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: { PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
      TMUX_BIN: TMUX, TLS_KEY: path.join(SRV_TMP, 'none.pem'), TLS_CERT: path.join(SRV_TMP, 'none.pem') },
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  await waitServer(base, () => log, { child });

  const page = await call(base, 'GET', '/api/discovery');
  assert.equal(page.status, 200);
  assert.equal(page.body.ok, true);
  assert.deepEqual(page.body.fillOrder, ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
  assert.deepEqual(page.body.reservedForOwner, ['claude:default']);

  const budget = await call(base, 'GET', '/api/discovery/budget');
  assert.equal(budget.status, 200);
  assert.deepEqual(budget.body.fillOrder.map((s) => s.seat), ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
  assert.equal(JSON.stringify(budget.body).includes('meteredSpendGuard'), false);

  // cross-origin write is blocked by server.js originOk before the route
  const cross = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, origin: 'https://evil.example', body: frontendBody({ idempotencyKey: 'srv-1', title: 'Cross origin idea' }) });
  assert.equal(cross.status, 403);

  // missing bearer -> 401
  assert.equal((await call(base, 'POST', '/api/discovery/propose', { body: frontendBody({ idempotencyKey: 'srv-2', title: 'No auth idea' }) })).status, 401);

  // valid bot bearer, real project goal file (docs/GOALS.md G1), no quota reading in temp state -> gate stage 5 POOL_EXHAUSTED
  const gated = await call(base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'srv-3', title: 'No seat idea', summary: 'No seat configured.' }) });
  assert.equal(gated.status, 422);
  assert.equal(gated.body.status, 'gated_out');
  assert.equal(gated.body.code, 'POOL_EXHAUSTED');
  assert.equal(gated.body.stage, 5);
  assert.equal(gated.body.gate.length, 5);
  assert.deepEqual(gated.body.gate.slice(0, 4).map((s) => s.pass), [true, true, true, true]);

  // decide with bearer -> OWNER_ONLY; boss-review without Boss -> NOT_BOSS
  const dec = await call(base, 'POST', '/api/discovery/proposals/dsc-000000/decide', { token: TOKENS.codegrok, body: { decision: 'yes' } });
  assert.equal(dec.status, 403);
  assert.equal(dec.body.code, 'OWNER_ONLY');
  const boss = await call(base, 'POST', '/api/discovery/proposals/dsc-000000/boss-review', { body: { action: 'hold' } });
  assert.equal(boss.status, 403);
  assert.equal(boss.body.code, 'NOT_BOSS');

  // settings dashboard-only write persists to discovery.json in the temp state
  const set = await call(base, 'POST', '/api/discovery/settings', { body: { capPct: 12 } });
  assert.equal(set.status, 200);
  assert.equal(set.body.config.capPct, 12);
  const saved = JSON.parse(fs.readFileSync(path.join(state, 'discovery.json'), 'utf8'));
  assert.equal(saved.capPct, 12);
  assert.deepEqual(saved.fillOrder, ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
  assert.equal('meteredSpendGuard' in saved, false);
});


test('AI Gateway seat: eligible goes first in /api/discovery and the budget; exhausted or unreadable falls back', async () => {
  const resetsAt = '2027-01-29T08:00:00.000Z';
  const good = {
    configured: true, ok: true, at: NOW, granted: 5, remaining: 5, resetsAt, resetsMs: Date.parse(resetsAt),
    balance: 5, totalUsed: 0, overageFlag: false, overage: null,
  };
  const env = writeEnv({ aiGatewayCredits: { read: async () => good } });
  const srv = await startRoutes(env.routes);
  try {
    const dash = await call(srv.base, 'GET', '/api/discovery');
    assert.equal(dash.status, 200);
    assert.deepEqual(dash.body.fillOrder, ['ai-gateway', 'minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
    assert.equal(dash.body.aiGateway.seat, 'ai-gateway');
    assert.equal(dash.body.aiGateway.eligible, true);
    assert.equal(dash.body.aiGateway.remaining, 10, 'top-level remaining is pass + balance');
    assert.equal(dash.body.aiGateway.granted, 10, 'top-level granted is both pools');
    assert.equal(dash.body.aiGateway.resetsAt, resetsAt);
    assert.equal(dash.body.aiGateway.why, null);

    const bud = await call(srv.base, 'GET', '/api/discovery/budget');
    assert.equal(bud.status, 200);
    assert.equal(bud.body.fillOrder[0].seat, 'ai-gateway');
    assert.equal(bud.body.fillOrder[0].kind, 'prepaid');
    assert.equal(bud.body.fillOrder[0].eligible, true);
    assert.equal(bud.body.fillOrder[0].remaining, 10, 'top-level remaining is pass + balance');
    assert.equal(bud.body.fillOrder[0].granted, 10, 'top-level granted is both pools');
    assert.equal(bud.body.fillOrder[0].resetsAt, resetsAt);
    assert.equal(bud.body.fillOrder[0].why, null);
    assert.equal(bud.body.fillOrder[0].pools.pass.remaining, 5);
    assert.equal(bud.body.fillOrder[0].pools.pass.eligible, true);
    assert.equal(bud.body.fillOrder[0].pools.pass.margin, 0.25);
    assert.equal(bud.body.fillOrder[0].pools.balance.remaining, 5);
    assert.equal(bud.body.fillOrder[0].pools.balance.eligible, true);
    assert.equal(bud.body.fillOrder[0].pools.balance.margin, 0.25);
    assert.equal(bud.body.aiGateway.seat, 'ai-gateway');
    assert.equal(bud.body.aiGateway.pools.pass.eligible, true);
    assert.equal(bud.body.aiGateway.pools.balance.eligible, true);
    assert.equal(dash.body.aiGateway.pools.pass.remaining, 5);
    assert.equal(dash.body.aiGateway.pools.balance.remaining, 5);
    assert.equal(bud.body.nextSeat, 'ai-gateway');
    assert.deepEqual(bud.body.reservedForOwner, ['claude:default']);

    const prop = await call(srv.base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-gw1', title: 'Gateway idea', summary: 'Prepaid gateway run.' }) });
    assert.equal(prop.status, 201);
    assert.equal(prop.body.proposal.status, 'boss_review');
    assert.equal(prop.body.proposal.seat, 'ai-gateway');
    assert.deepEqual(prop.body.proposal.gate.map((g) => g.pass), [true, true, true, true, true, true]);
  } finally {
    await srv.close();
  }

  // Exhausted pass: the row shows why, the page order falls back and the next seat is the first normal one.
  // Balance drawn down below the margin while the token pass still reports 5 remaining.
  const low = { ...good, balance: 0.1, totalUsed: 4.9, remaining: 0.1, passRemaining: 5 };
  const env2 = writeEnv({ aiGatewayCredits: { read: async () => low } });
  const srv2 = await startRoutes(env2.routes);
  try {
    const dash = await call(srv2.base, 'GET', '/api/discovery');
    assert.deepEqual(dash.body.fillOrder, ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
    assert.equal(dash.body.aiGateway.eligible, false);
    assert.equal(dash.body.aiGateway.remaining, 0.2, 'combined pass + balance');
    assert.match(dash.body.aiGateway.why, /safety margin/);

    const bud = await call(srv2.base, 'GET', '/api/discovery/budget');
    assert.equal(bud.body.fillOrder[0].seat, 'ai-gateway');
    assert.equal(bud.body.fillOrder[0].eligible, false);
    assert.equal(bud.body.fillOrder[0].pools.pass.eligible, false);
    assert.equal(bud.body.fillOrder[0].pools.balance.eligible, false);
    assert.match(bud.body.fillOrder[0].pools.pass.why, /safety margin/);
    assert.match(bud.body.fillOrder[0].pools.balance.why, /safety margin/);
    assert.match(bud.body.fillOrder[0].why, /safety margin/);
    assert.equal(bud.body.nextSeat, 'minimax');

    const prop = await call(srv2.base, 'POST', '/api/discovery/propose', { token: TOKENS.codegrok, body: frontendBody({ idempotencyKey: 'idem-gw2', title: 'Fallback idea', summary: 'Runs on MiniMax.' }) });
    assert.equal(prop.status, 201);
    assert.equal(prop.body.proposal.seat, 'minimax');
  } finally {
    await srv2.close();
  }

  // Token Pass exhausted but the balance pool still usable: the seat stays eligible (balance serves the run).
  const passEmpty = { ...good, remaining: 0.1, balance: 5, totalUsed: 0, passRemaining: 0.1 };
  const env3 = writeEnv({ aiGatewayCredits: { read: async () => passEmpty } });
  const srv3 = await startRoutes(env3.routes);
  try {
    const bud = await call(srv3.base, 'GET', '/api/discovery/budget');
    assert.equal(bud.body.fillOrder[0].seat, 'ai-gateway');
    assert.equal(bud.body.fillOrder[0].eligible, true);
    assert.equal(bud.body.fillOrder[0].pool, 'balance');
    assert.equal(bud.body.fillOrder[0].model, 'anthropic/claude-sonnet-5.6');
    assert.equal(bud.body.fillOrder[0].pools.pass.eligible, false);
    assert.equal(bud.body.fillOrder[0].pools.balance.eligible, true);
    assert.equal(bud.body.nextSeat, 'ai-gateway');
  } finally {
    await srv3.close();
  }
});
