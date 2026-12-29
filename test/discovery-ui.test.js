// Discovery page (public/discovery.html + public/discovery.js): mockup structure, subscriptions-only
// strip and cards, text-only rendering, the More menu entry and the live API/files the server serves.
// Synthetic data only: temp state dir, placeholder names, no live proposals.
import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import { spawn, execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { tmp } from './helpers-tmp.js';
import { waitServer } from './helpers/wait-server.js';
import {
  stripModel, cardModel, proofRows, proofPill, proposerLabel, goalLabel, costLabel,
  fillOrderLabels, reservedLabels, aiGatewayModel, decisionBody, decideUrl, decisionView, shortError, safeHref, fmtPct, MAX_REASON,
} from '../public/discovery.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const FRONTEND_CARD = {
  id: 'dsc-ui01',
  project: 'mycodebox',
  kind: 'frontend',
  title: 'Topbar polish',
  proposer: { kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' },
  goal: { file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy by default' },
  artifact: { type: 'mockup', mockup: { page: '/p/topbar-demo/', standalone: true } },
  cost: { seat: 'minimax', label: 'MiniMax', poolPct: 1.8, usd: 0 },
  bossReview: { by: 'boss', action: 'promote', at: '2026-12-28T10:00:00.000Z' },
  status: 'queued',
  createdAt: '2026-12-28T09:00:00.000Z',
  promotedAt: '2026-12-28T10:00:00.000Z',
  decision: null,
};

const BACKEND_CARD = {
  id: 'dsc-ui02',
  project: 'virtualpytest',
  kind: 'backend',
  title: 'Seeded retry order',
  proposer: { kind: 'hermes', id: 'virtualhermes', label: 'VirtualHermes' },
  goal: { file: 'docs/goals/GOAL-03.md', bullet: 'GOAL-03', text: 'Cut flaky retries by 40%' },
  artifact: {
    type: 'proof_card',
    proofCard: {
      dryRun: { before: '18.4s', after: '11.2s', deltaPct: -39 },
      contract: '+1 optional flag --retry-seed; existing CLI unchanged',
      blast: { files: ['runner/retry.py'], schemaChanges: 0 },
      rollback: 'git revert <sha> (stateless)',
      safety: { readOnlyOrIsolated: true },
    },
  },
  cost: { seat: 'codex', label: 'Codex', poolPct: 2.4, usd: 0 },
  bossReview: { by: 'boss', action: 'promote', at: '2026-12-28T10:00:00.000Z' },
  status: 'queued',
  createdAt: '2026-12-28T09:05:00.000Z',
  promotedAt: '2026-12-28T10:00:00.000Z',
  decision: null,
};

const SAMPLE_VIEW = {
  ok: true,
  day: '2026-12-28',
  queue: { cap: 2, promotedToday: 1, open: 3, cards: [FRONTEND_CARD, BACKEND_CARD, { ...FRONTEND_CARD, id: 'dsc-ui03' }] },
  approval: { ratePct: 75, approved: 9, refused: 3, floorPct: 60, window: 20, throttled: false },
  budget: { poolPct: 6.4, capPct: 15 },
  boss: { awaitingReview: 1, held: 0 },
  recentDecisions: [],
  fillOrder: ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go'],
  reservedForOwner: ['claude:default'],
};

test('page: mockup structure, subscriptions-only strip, no example data and text-only rendering', () => {
  const html = fs.readFileSync(path.join(ROOT, 'public/discovery.html'), 'utf8');
  const js = fs.readFileSync(path.join(ROOT, 'public/discovery.js'), 'utf8');
  const app = fs.readFileSync(path.join(ROOT, 'public/app.js'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'public/index.html'), 'utf8');
  const map = JSON.parse(fs.readFileSync(path.join(ROOT, 'scripts/ui-pages.json'), 'utf8'));

  // page shell matching the approved mockup (dark JetBrains Mono)
  assert.match(html, /<body class="disc-page">/);
  assert.match(html, /--mono: "JetBrains Mono"/);
  assert.match(html, /--accent: #f59e0b/);
  for (const id of ['strip', 'queue', 'navCount', 'menuToggle', 'closeNav', 'shell']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /<script type="module" src="\/discovery\.js"><\/script>/);
  assert.match(html, /\.pcard[\s\S]*\.proof[\s\S]*\.actions/);
  // nav drawer: Discovery active right below Bot scoring, separate from Decided for you
  const iDecided = html.indexOf('>Decided for you<');
  const iScoring = html.indexOf('>Bot scoring<');
  const iDiscovery = html.search(/class="nav-item active"[\s\S]*?<span>Discovery<\/span>/);
  assert.ok(iDecided > 0 && iScoring > iDecided && iDiscovery > iScoring, 'Discovery sits below Bot scoring and is separate from Decided for you');

  // no example data or handover paths shipped
  for (const bad of ['d-0001', 'd-0002', 'compact-mobile-bar', '18.4s', 'EXAMPLE DATA', 'mycodebox-mockup', 'discovery-mockup']) {
    assert.doesNotMatch(html, new RegExp(bad));
    assert.doesNotMatch(js, new RegExp(bad));
  }
  // subscriptions only: no metered seats, spend guard or dollar figures in either file
  for (const text of [html, js]) {
    assert.doesNotMatch(text, /spend guard|metered|openrouter|anthropic-api|API A\/B/i);
    assert.doesNotMatch(text, /\busd\b|\$\s*\d/i);
  }
  assert.doesNotMatch(html, /\$/);

  // data is rendered as text, never injected as HTML
  assert.doesNotMatch(js, /innerHTML|outerHTML|insertAdjacentHTML|document\.write/);
  assert.match(js, /textContent/);
  assert.match(js, /createTextNode/);
  assert.match(js, /fetch\('\/api\/discovery'/);
  assert.match(js, /\/api\/discovery\/proposals\//);
  assert.match(js, /method: 'POST'/);
  assert.match(js, /'content-type': 'application\/json'/);
  assert.match(js, /pending\.has\(id\)/);
  assert.match(js, /b\.disabled = busy/);
  assert.match(js, /classList\.add\('decided'\)/);

  // More menu: Discovery directly below Bot scoring; PAGES, boot link and page map
  const iUsage = index.indexOf('id="usageBtn"'), iScore = index.indexOf('id="botScoringBtn"'), iDisc = index.indexOf('id="discoveryBtn"'), iPages = index.indexOf('id="pagesBtn"');
  assert.ok(iUsage > 0 && iScore > iUsage && iDisc > iScore && iPages > iDisc, 'Discovery sits between Bot scoring and Pages');
  assert.match(index, /id="discoveryBtn"[\s\S]{0,300}<span class="ml">Discovery<\/span>/);
  assert.match(app, /\{ id: 'botscoring', label: 'Bot scoring', url: '\/bot-scoring\.html' \},\n\s*\{ id: 'discovery', label: 'Discovery', url: '\/discovery\.html' \}/, 'PAGES lists Discovery right after Bot scoring');
  assert.match(app, /discoveryBtn'\)\.onclick = \(\) => openPageById\('discovery'\)/);
  assert.match(app, /get\('discovery'\)\) openPage\('\/discovery\.html'\)/);
  assert.ok(map.pages.some((p) => p.deep === 'discovery' && p.url === '/discovery.html' && p.wait === '.disc-page'), 'the discovery page is in the page map');
});

test('strip: queue n/2 from visible cards, approval vs floor, pool vs cap, subscriptions-only fill order and reserved seat', () => {
  const m = stripModel(SAMPLE_VIEW);
  assert.equal(m.cards.length, 2, 'at most two cards');
  assert.equal(m.queue.count, 2, 'queue count uses the visible cards');
  assert.equal(m.queue.cap, 2);
  assert.equal(m.queue.text, '2/2');
  assert.deepEqual(m.approval, {
    floorPct: 60, ratePct: 75, text: '75%', counts: '9+ 3-', ok: true, barPct: 75, throttled: false,
  });
  assert.equal(m.pool.text, '6.4%');
  assert.equal(m.pool.capText, '/ 15%');
  assert.equal(Math.round(m.pool.barPct), 43);
  assert.deepEqual(m.fillOrder, ['MiniMax', 'Codex', 'Team1/2', 'OpenCode <85%']);
  assert.deepEqual(m.reserved, ['default']);

  // null approval rate before any decision: no percentage, no ok tone, empty bar
  const fresh = stripModel({ ...SAMPLE_VIEW, approval: { ratePct: null, approved: 0, refused: 0, floorPct: 60, window: 20, throttled: false }, budget: { poolPct: 0, capPct: 15 } });
  assert.equal(fresh.approval.text, '—');
  assert.equal(fresh.approval.ok, false);
  assert.equal(fresh.approval.barPct, 0);
  assert.equal(fresh.approval.counts, '0+ 0-');
  assert.equal(fresh.pool.text, '0%');
  assert.equal(fresh.pool.barPct, 0);

  // below the floor and throttled
  const low = stripModel({ ...SAMPLE_VIEW, approval: { ratePct: 40, approved: 2, refused: 3, floorPct: 60, window: 20, throttled: true } });
  assert.equal(low.approval.text, '40%');
  assert.equal(low.approval.ok, false);
  assert.equal(low.approval.throttled, true);

  // defaults on an empty payload
  const empty = stripModel(null);
  assert.equal(empty.queue.text, '0/2');
  assert.equal(empty.approval.text, '—');
  assert.deepEqual(empty.fillOrder, ['MiniMax', 'Codex', 'Team1/2', 'OpenCode <85%']);
  assert.deepEqual(empty.reserved, ['default']);

  // single team seat and metered entries defensively dropped from the strip
  assert.deepEqual(fillOrderLabels(['minimax', 'claude:team2']), ['MiniMax', 'Team2']);
  assert.deepEqual(fillOrderLabels(['minimax', 'anthropic-api:a', 'openrouter']), ['MiniMax']);
  assert.deepEqual(fillOrderLabels(['ai-gateway', 'minimax', 'codex']), ['AI Gateway', 'MiniMax', 'Codex']);
  assert.deepEqual(reservedLabels(['claude:default', 'opencode-go']), ['default', 'opencode-go']);
  // AI Gateway prepaid seat: Token Pass and credit balance pools shown separately, each with remaining/eligible/why.
  const pools = {
    pass: { remaining: 5, granted: 5, margin: 0.25, eligible: true, why: null, window: { limit: 1, used: 0, exhausted: false } },
    balance: { remaining: 4.91, granted: 5, margin: 0.25, eligible: true, why: null },
  };
  const gw = aiGatewayModel({ eligible: true, remaining: 9.91, granted: 10, resetsAt: '2027-01-29T08:00:00.000Z', why: null, pools });
  assert.equal(gw.available, true);
  assert.equal(gw.eligible, true);
  assert.equal(gw.text, 'Token Pass: 5 / 5 credits · until 2027-01-29 · Balance: 4.91 / 5 credits');
  assert.equal(gw.remaining, 9.91, 'top-level remaining is the combined pass + balance total');
  assert.equal(gw.granted, 10, 'top-level granted is the combined granted total');
  assert.deepEqual(gw.combined, { label: 'Combined', remaining: 9.91, granted: 10, text: '9.91 / 10 credits' });
  assert.equal(gw.expiry, '2027-01-29');
  assert.equal(gw.why, '');
  assert.equal(gw.pass.label, 'Token Pass');
  assert.equal(gw.pass.remaining, 5);
  assert.equal(gw.pass.margin, 0.25);
  assert.equal(gw.pass.eligible, true);
  assert.equal(gw.pass.text, '5 / 5 credits · until 2027-01-29');
  assert.equal(gw.pass.window.limit, 1);
  assert.equal(gw.balance.label, 'Balance');
  assert.equal(gw.balance.remaining, 4.91);
  assert.equal(gw.balance.granted, 5);
  assert.equal(gw.balance.margin, 0.25);
  assert.equal(gw.balance.eligible, true);
  assert.equal(gw.balance.text, '4.91 / 5 credits');

  // One pool excluded, the other still serving: overall eligible, the excluded pool carries its why.
  const mixed = aiGatewayModel({
    eligible: true, remaining: 5.1, granted: 10, resetsAt: '2027-01-29T08:00:00.000Z', why: null,
    pools: {
      pass: { remaining: 0.1, granted: 5, margin: 0.25, eligible: false, why: 'remaining 0.1 is not above the 0.25 credit safety margin' },
      balance: { remaining: 5, granted: 5, margin: 0.25, eligible: true, why: null },
    },
  });
  assert.equal(mixed.eligible, true);
  assert.equal(mixed.pass.eligible, false);
  assert.match(mixed.pass.why, /safety margin/);
  assert.equal(mixed.balance.eligible, true);
  assert.equal(mixed.balance.why, '');
  assert.equal(mixed.combined.text, '5.1 / 10 credits');

  // Both pools excluded: not eligible, each pool keeps its own reason.
  const gwOff = aiGatewayModel({
    eligible: false, remaining: 0.2, granted: 10, resetsAt: '2027-01-29T08:00:00.000Z',
    why: 'pass: remaining 0.1 is not above the 0.25 credit safety margin; balance: remaining 0.1 is not above the 0.25 credit safety margin',
    pools: {
      pass: { remaining: 0.1, granted: 5, margin: 0.25, eligible: false, why: 'remaining 0.1 is not above the 0.25 credit safety margin' },
      balance: { remaining: 0.1, granted: 5, margin: 0.25, eligible: false, why: 'remaining 0.1 is not above the 0.25 credit safety margin' },
    },
  });
  assert.equal(gwOff.available, true);
  assert.equal(gwOff.eligible, false);
  assert.equal(gwOff.pass.text, '0.1 / 5 credits · until 2027-01-29');
  assert.equal(gwOff.balance.text, '0.1 / 5 credits');
  assert.equal(gwOff.combined.text, '0.2 / 10 credits');
  assert.match(gwOff.why, /safety margin/);
  assert.match(gwOff.pass.why, /safety margin/);
  assert.match(gwOff.balance.why, /safety margin/);
  assert.equal(aiGatewayModel(null).available, false);
  const withGw = stripModel({
    ...SAMPLE_VIEW,
    fillOrder: ['ai-gateway', 'minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go'],
    aiGateway: { eligible: true, remaining: 9.91, granted: 10, resetsAt: '2027-01-29T08:00:00.000Z', why: null, pools },
  });
  assert.equal(withGw.aiGateway.available, true);
  assert.equal(withGw.aiGateway.eligible, true);
  assert.equal(withGw.aiGateway.pass.eligible, true);
  assert.equal(withGw.aiGateway.balance.eligible, true);
  assert.equal(withGw.aiGateway.remaining, 9.91);
  assert.deepEqual(withGw.fillOrder, ['AI Gateway', 'MiniMax', 'Codex', 'Team1/2', 'OpenCode <85%']);
  assert.equal(stripModel(SAMPLE_VIEW).aiGateway.available, false);

  assert.equal(fmtPct(1.8), '1.8');
  assert.equal(fmtPct(15), '15');
  assert.equal(fmtPct(null), '—');
});

test('cards: proposer, goal, quota cost, mockup link and 5-line Proof Card', () => {
  assert.equal(proposerLabel({ kind: 'grokbot', id: 'codegrok', label: 'CodeGrok' }), 'GROK BOT · CodeGrok');
  assert.equal(proposerLabel({ kind: 'hermes', id: 'virtualhermes', label: 'VirtualHermes' }), 'HERMES · VirtualHermes');
  assert.equal(proposerLabel({ kind: 'boss', id: 'boss', label: 'Boss' }), 'BOSS · Boss');
  assert.equal(proposerLabel({ kind: 'grokbot', id: 'codegrok' }), 'GROK BOT · codegrok');

  assert.equal(goalLabel({ file: 'docs/GOALS.md', bullet: 'G1', text: 'Autonomy by default' }), 'G1 · Autonomy by default');
  assert.equal(goalLabel({ file: 'docs/GOALS.md', bullet: 'G1', text: '' }), 'G1');
  assert.equal(goalLabel({ file: 'docs/GOALS.md' }), 'docs/GOALS.md');

  assert.equal(costLabel({ seat: 'minimax', label: 'MiniMax', poolPct: 1.8, usd: 0 }), 'MiniMax · 1.8% pool');
  assert.equal(costLabel({ seat: 'codex', label: null, poolPct: 2.4, usd: 0 }), 'Codex · 2.4% pool');
  assert.equal(costLabel({ seat: 'opencode-go', label: null, poolPct: 0.5 }), 'OpenCode Go · 0.5% pool');
  assert.doesNotMatch(costLabel({ seat: 'minimax', poolPct: 1.8, usd: 12.5 }), /\$|12\.5/);

  const fm = cardModel(FRONTEND_CARD);
  assert.equal(fm.title, 'Topbar polish');
  assert.equal(fm.kindLabel, 'FRONTEND');
  assert.equal(fm.project, 'mycodebox');
  assert.equal(fm.proposer, 'GROK BOT · CodeGrok');
  assert.equal(fm.bossOk, true);
  assert.equal(fm.cost, 'MiniMax · 1.8% pool');
  assert.equal(fm.goal, 'G1 · Autonomy by default');
  assert.deepEqual(fm.artifact, { type: 'mockup', page: '/p/topbar-demo/', href: '/p/topbar-demo/' });

  const bm = cardModel(BACKEND_CARD);
  assert.equal(bm.kindLabel, 'BACKEND');
  assert.equal(bm.proposer, 'HERMES · VirtualHermes');
  assert.equal(bm.cost, 'Codex · 2.4% pool');
  assert.equal(bm.artifact.type, 'proof_card');
  assert.equal(bm.artifact.pill, '5/5');
  assert.deepEqual(bm.artifact.rows.map((r) => r.key), ['DRY-RUN', 'CONTRACT', 'BLAST', 'ROLLBACK', 'SAFETY']);
  const textOf = (row) => row.tokens.map((t) => t.text).join('');
  assert.equal(textOf(bm.artifact.rows[0]), 'Before 18.4s · After 11.2s (−39%)');
  assert.equal(bm.artifact.rows[0].tokens.at(-1).type, 'g');
  assert.equal(bm.artifact.rows[0].tokens.at(-1).text, '(−39%)');
  assert.equal(textOf(bm.artifact.rows[1]), '+1 optional flag --retry-seed; existing CLI unchanged');
  assert.equal(textOf(bm.artifact.rows[2]), 'runner/retry.py only (1 file, 0 schema changes)');
  assert.equal(bm.artifact.rows[2].tokens[0].type, 'code');
  assert.equal(textOf(bm.artifact.rows[3]), 'git revert <sha> (stateless)');
  assert.equal(textOf(bm.artifact.rows[4]), 'Read-only or isolated run verified');
  assert.equal(bm.artifact.rows[4].tokens[0].type, 'g');

  // safety false and missing parts: rows shrink, pill counts what is there
  const partial = proofRows({ dryRun: { before: '2s', after: '1s' }, safety: { readOnlyOrIsolated: false } });
  assert.deepEqual(partial.map((r) => r.key), ['DRY-RUN', 'SAFETY']);
  assert.equal(partial[1].tokens[0].type, 'r');
  assert.equal(proofPill({ dryRun: { before: '2s', after: '1s' } }), '1/5');
  const blast2 = proofRows({ blast: { files: ['a.js', 'b.js'], schemaChanges: 2 } });
  assert.equal(blast2[0].tokens.map((t) => t.text).join(''), 'a.js, b.js (2 files, 2 schema changes)');

  // hostile strings stay plain text in the model; unsafe links are not linked
  const hostile = cardModel({ ...FRONTEND_CARD, title: '<img src=x onerror=1>', artifact: { type: 'mockup', mockup: { page: 'javascript:alert(1)' } } });
  assert.equal(hostile.title, '<img src=x onerror=1>');
  assert.equal(hostile.artifact.href, '');
  assert.equal(safeHref('//evil.example/x'), '');
  assert.equal(safeHref('https://example.test/p/x/'), 'https://example.test/p/x/');
  assert.equal(cardModel({ ...FRONTEND_CARD, bossReview: { action: 'hold' } }).bossOk, false);
});

test('decisions: request body, URL and the updated card view', () => {
  assert.deepEqual(decisionBody('yes', '  looks good  '), { decision: 'yes', reason: 'looks good' });
  assert.deepEqual(decisionBody('no', '   '), { decision: 'no' });
  assert.deepEqual(decisionBody('no', null), { decision: 'no' });
  assert.equal(decisionBody('yes', 'x'.repeat(MAX_REASON + 50)).reason.length, MAX_REASON);
  assert.equal(decideUrl('dsc-7f3a1c'), '/api/discovery/proposals/dsc-7f3a1c/decide');
  assert.equal(decideUrl('a/b'), '/api/discovery/proposals/a%2Fb/decide');

  const yes = decisionView({
    ok: true,
    proposal: { id: 'dsc-1', status: 'handed_off', taskId: 't-1', decision: { decision: 'yes', reason: null, at: '2026-12-28T11:00:00.000Z' } },
    approval: { ratePct: 80, floorPct: 60, throttled: false },
    queue: { open: 0, cap: 2 },
  }, 'ship it');
  assert.equal(yes.yes, true);
  assert.equal(yes.stateText, 'YES');
  assert.equal(yes.stateClass, 'pill state g');
  assert.equal(yes.reason, 'ship it');
  assert.equal(yes.status, 'handed_off');
  assert.equal(yes.taskId, 't-1');

  const no = decisionView({ ok: true, proposal: { id: 'dsc-2', status: 'declined', decision: { decision: 'no', reason: 'scope' } } }, '');
  assert.equal(no.yes, false);
  assert.equal(no.stateText, 'NO');
  assert.equal(no.stateClass, 'pill state r');
  assert.equal(no.reason, 'scope');

  assert.equal(shortError(new Error('proposal dsc-1 is declined, not queued for a decision')), 'proposal dsc-1 is declined, not queued for a decision');
  assert.equal(shortError(new Error(''), 'decision failed'), 'decision failed');
  assert.equal(shortError(new Error('x'.repeat(500))).length, 160);
});

// ----- live files and API through server.js (temp state, synthetic queued proposal) -----

const hasTmux = (() => { try { execFileSync('tmux', ['-V']); return true; } catch { return false; } })();
const TMP = fs.realpathSync(tmp('discovery-ui-srv-'));
const SOCK = `discui-${randomBytes(4).toString('hex')}`;
const REAL_TMUX = ['/usr/bin/tmux', '/usr/local/bin/tmux', '/bin/tmux'].find((p) => fs.existsSync(p)) || 'tmux';
const TMUX = path.join(TMP, 'tmux-wrapper.sh');
fs.writeFileSync(TMUX, `#!/bin/sh\nexec ${REAL_TMUX} -L ${SOCK} "$@"\n`, { mode: 0o755 });
let child = null;
after(() => {
  try { child?.kill('SIGKILL'); } catch { /* gone */ }
  try { execFileSync(REAL_TMUX, ['-L', SOCK, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server */ }
});
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.on('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });

test('server: serves /discovery.html and /discovery.js and feeds them the live /api/discovery queue and decide', { skip: !hasTmux && 'no tmux' }, async () => {
  const port = await freePort(), state = path.join(TMP, 'state'), home = path.join(TMP, 'home');
  fs.mkdirSync(state); fs.mkdirSync(home);
  const seeded = {
    version: 1,
    proposals: [{
      ...FRONTEND_CARD,
      fingerprint: 'abcdef0123456789',
      summary: 'Tidy the topbar spacing.',
      estimate: { poolPct: 1.8, seat: null, usd: 0 },
      idempotencyKey: 'ui-seed-1',
      seat: 'minimax', seatLabel: 'MiniMax', poolPct: 1.8, usd: 0,
      gate: [], rejection: null, taskId: null, updatedAt: '2026-12-28T10:00:00.000Z', history: [],
    }],
  };
  fs.writeFileSync(path.join(state, 'discovery-proposals.json'), JSON.stringify(seeded));
  child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH, HOME: home, LANG: 'C.UTF-8', HOST: '127.0.0.1', PORT: String(port), GHOSTY_STATE_DIR: state,
      TMUX_BIN: TMUX, TLS_KEY: path.join(TMP, 'none.pem'), TLS_CERT: path.join(TMP, 'none.pem'),
    },
  });
  let log = '';
  child.stdout.on('data', (d) => { log += d; });
  child.stderr.on('data', (d) => { log += d; });
  const base = `http://127.0.0.1:${port}`;
  await waitServer(base, () => log, { child });

  const htmlRes = await fetch(`${base}/discovery.html`);
  assert.equal(htmlRes.status, 200);
  assert.match(htmlRes.headers.get('content-type') || '', /text\/html/);
  const page = await htmlRes.text();
  assert.match(page, /class="disc-page"/);
  assert.match(page, /id="strip"/);
  assert.match(page, /id="queue"/);
  assert.match(page, /<script type="module" src="\/discovery\.js"><\/script>/);

  const jsRes = await fetch(`${base}/discovery.js`);
  assert.equal(jsRes.status, 200);
  assert.match(jsRes.headers.get('content-type') || '', /javascript/);
  assert.match(await jsRes.text(), /export function stripModel/);

  const apiRes = await fetch(`${base}/api/discovery`);
  assert.equal(apiRes.status, 200);
  const view = await apiRes.json();
  assert.equal(view.ok, true);
  assert.deepEqual(view.fillOrder, ['minimax', 'codex', 'claude:team1', 'claude:team2', 'opencode-go']);
  assert.deepEqual(view.reservedForOwner, ['claude:default']);
  assert.equal('metered' in view.budget, false, 'no metered budget in the live payload');
  assert.equal(view.queue.cards.length, 1);
  const m = stripModel(view);
  assert.equal(m.queue.text, '1/2');
  assert.deepEqual(m.fillOrder, ['MiniMax', 'Codex', 'Team1/2', 'OpenCode <85%']);
  const c = cardModel(view.queue.cards[0]);
  assert.equal(c.title, 'Topbar polish');
  assert.equal(c.proposer, 'GROK BOT · CodeGrok');
  assert.equal(c.cost, 'MiniMax · 1.8% pool');
  assert.equal(c.artifact.type, 'mockup');

  // the UI's own POST shape: no decision on a yes needs a handoff, so 'no' with a reason exercises the live route
  const body = decisionBody('no', 'synthetic ui test');
  const postRes = await fetch(`${base}${decideUrl(FRONTEND_CARD.id)}`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  assert.equal(postRes.status, 200);
  const json = await postRes.json();
  assert.equal(json.ok, true);
  const dv = decisionView(json, body.reason);
  assert.equal(dv.yes, false);
  assert.equal(dv.stateText, 'NO');
  assert.equal(dv.reason, 'synthetic ui test');
  assert.equal(dv.status, 'declined');

  // after the decision the strip (refetched) shows the queue empty and the approval rate from the new decision
  const after = await (await fetch(`${base}/api/discovery`)).json();
  assert.equal(after.queue.cards.length, 0);
  const m2 = stripModel(after);
  assert.equal(m2.queue.text, '0/2');
  assert.equal(m2.approval.text, '0%');
  assert.equal(m2.approval.ok, false);
  assert.equal(m2.approval.counts, '0+ 1-');
});
