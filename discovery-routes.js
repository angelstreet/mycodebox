// Discovery Harness HTTP routes (/api/discovery*) + in-process service for Hermes bot-gate (Session D).
//
// In-process API (bot-gate calls the store directly, proposer comes from the bot, never the payload):
//   routes.proposeAsBot(botId, body) -> {status, body}
//   routes.proposeStatusAsBot(botId, { id?, limit? }) -> {status, body}
//
// Caller auth:
//   - no Authorization header = dashboard (owner): reads all, settings, decide, nothing else
//   - Bearer callbackToken of a webhook bot in <state>/bots.json: propose, read own proposals, Boss-only boss-review
//   - decide with any bearer -> 403 OWNER_ONLY
//   - boss-review without the Boss bot -> 403 NOT_BOSS
import fs from 'node:fs';
import { join } from 'node:path';
import { createDiscoveryStore, newDiscoveryId, fingerprintOf, proposalCard, proposalDetail, proposalResult, MAX_TITLE, MAX_SUMMARY, MAX_NOTE, MAX_REASON } from './discovery.js';
import { FILL_ORDER, RESERVED_FOR_OWNER, budgetView, consumedPoolPct } from './discovery-budget.js';
import { runGate, recheckPromoteGate, readGoalFilesFor } from './discovery-gate.js';
import { parseSecretRef, bearerOk } from './webhook-bots.js';
import { isLoopback } from './reporter.js';
import { createSecretsStore } from './secrets-store.js';
import { aiGatewayStatus, createAiGatewayCreditReader } from './ai-gateway.js';
import { createIntake } from './orchestration/intake.js';
import { createTaskStore } from './orchestration/store.js';
import { BOTS, matchBot } from './bot-scoring.js';

const PROPOSER_KINDS = ['grokbot', 'hermes', 'boss'];
const MAX_BODY = 64 * 1024;
const MAX_IDEMPOTENCY = 200;

function httpError(status, code, message, extra = {}) {
  return Object.assign(new Error(message), { status, code, ...extra });
}

function sendJson(res, status, obj) {
  if (res.writableEnded) return;
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'content-length': Buffer.byteLength(body) });
  res.end(body);
}

async function defaultReadBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw httpError(413, 'PAYLOAD_TOO_LARGE', 'body too large');
    chunks.push(c);
  }
  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) return {};
  try {
    return JSON.parse(text);
  } catch {
    throw httpError(400, 'BAD_REQUEST', 'body is not valid JSON');
  }
}

const nonEmptyStr = (v) => typeof v === 'string' && v.trim().length > 0;

function validateProposer(p) {
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw httpError(400, 'BAD_REQUEST', 'proposer { kind, id } is required');
  if (typeof p.kind !== 'string' || !PROPOSER_KINDS.includes(p.kind)) throw httpError(400, 'BAD_REQUEST', `proposer.kind must be one of: ${PROPOSER_KINDS.join(', ')}`);
  if (!nonEmptyStr(p.id) || p.id.length > 80) throw httpError(400, 'BAD_REQUEST', 'proposer.id is required');
  if (p.label !== undefined && (typeof p.label !== 'string' || p.label.length > 80)) throw httpError(400, 'BAD_REQUEST', 'proposer.label must be a short string');
  return { kind: p.kind, id: p.id.trim(), ...(p.label ? { label: p.label.trim() } : {}) };
}

function validateProposalBody(body, { requireProposer = true } = {}) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'BAD_REQUEST', 'body must be a JSON object');
  const out = {};
  if (requireProposer) out.proposer = validateProposer(body.proposer);
  if (!nonEmptyStr(body.project) || body.project.length > 80) throw httpError(400, 'BAD_REQUEST', 'project is required');
  out.project = body.project.trim();
  if (body.kind !== 'frontend' && body.kind !== 'backend') throw httpError(400, 'BAD_REQUEST', 'kind must be "frontend" or "backend"');
  out.kind = body.kind;
  if (!nonEmptyStr(body.title) || body.title.length > MAX_TITLE) throw httpError(400, 'BAD_REQUEST', `title is required (max ${MAX_TITLE} chars)`);
  out.title = body.title.trim();
  if (typeof body.summary !== 'string' || body.summary.length > MAX_SUMMARY) throw httpError(400, 'BAD_REQUEST', `summary must be a string (max ${MAX_SUMMARY} chars)`);
  out.summary = body.summary.trim();
  const g = body.goal;
  if (!g || typeof g !== 'object' || Array.isArray(g)) throw httpError(400, 'BAD_REQUEST', 'goal { file, bullet, text } is required');
  if (!nonEmptyStr(g.file) || g.file.length > 200) throw httpError(400, 'BAD_REQUEST', 'goal.file is required');
  if (!nonEmptyStr(g.bullet) || g.bullet.length > 64) throw httpError(400, 'BAD_REQUEST', 'goal.bullet is required');
  if (g.text !== undefined && typeof g.text !== 'string') throw httpError(400, 'BAD_REQUEST', 'goal.text must be a string');
  out.goal = { file: g.file.trim(), bullet: g.bullet.trim(), text: typeof g.text === 'string' ? g.text.trim() : '' };
  out.artifact = body.artifact && typeof body.artifact === 'object' && !Array.isArray(body.artifact) ? structuredClone(body.artifact) : null;
  const e = body.estimate;
  if (!e || typeof e !== 'object' || Array.isArray(e)) throw httpError(400, 'BAD_REQUEST', 'estimate { poolPct, seat, usd } is required');
  if (!(typeof e.poolPct === 'number' && Number.isFinite(e.poolPct) && e.poolPct > 0 && e.poolPct <= 100)) {
    throw httpError(400, 'BAD_REQUEST', 'estimate.poolPct must be a number greater than 0 and at most 100');
  }
  if (e.seat !== undefined && e.seat !== null && typeof e.seat !== 'string') throw httpError(400, 'BAD_REQUEST', 'estimate.seat must be a string');
  if (e.usd !== undefined && !(typeof e.usd === 'number' && Number.isFinite(e.usd) && e.usd >= 0)) throw httpError(400, 'BAD_REQUEST', 'estimate.usd must be a non-negative number');
  out.estimate = {
    poolPct: e.poolPct,
    seat: typeof e.seat === 'string' && e.seat.trim() ? e.seat.trim() : null,
    usd: typeof e.usd === 'number' ? e.usd : 0,
  };
  if (!nonEmptyStr(body.idempotencyKey) || body.idempotencyKey.length > MAX_IDEMPOTENCY) {
    throw httpError(400, 'BAD_REQUEST', `idempotencyKey is required (max ${MAX_IDEMPOTENCY} chars)`);
  }
  out.idempotencyKey = body.idempotencyKey.trim();
  return out;
}

// Scoring row for a proposer: hermes -> hermes, Boss -> boss, Grok bots map by id/label to the bot-scoring rows.
export function scoringBotOf(proposer) {
  const kind = String(proposer?.kind || '').toLowerCase();
  if (kind === 'hermes') return 'hermes';
  if (kind === 'boss') return 'boss';
  const raw = `${proposer?.id || ''} ${proposer?.label || ''}`.toLowerCase();
  if (/voicegrok|voicebox/.test(raw)) return 'voicebox';
  if (/virtualgrok|virtualpytest/.test(raw)) return 'virtualpytest';
  if (/codegrok|mycodebox|ghosty/.test(raw)) return 'mycodebox';
  const m = matchBot(raw);
  if (m) return m;
  const direct = BOTS.find((b) => b.id === String(proposer?.id || '').toLowerCase());
  return direct ? direct.id : 'mycodebox';
}

function buildGoalText(p) {
  const lines = [`Discovery proposal ${p.id}: ${p.title}`, ''];
  if (p.goal?.text) lines.push(`Goal (${p.goal.file} ${p.goal.bullet}): ${p.goal.text}`);
  else lines.push(`Goal bullet: ${p.goal?.file || 'docs/GOALS.md'} ${p.goal?.bullet || ''}`);
  lines.push(`Project: ${p.project}`, `Kind: ${p.kind}`);
  if (p.summary) lines.push('', p.summary);
  if (p.kind === 'frontend' && p.artifact?.mockup?.page) lines.push('', `Mockup artifact: ${p.artifact.mockup.page} (standalone)`);
  if (p.artifact?.proofCard) lines.push('', `Proof Card: ${JSON.stringify(p.artifact.proofCard)}`);
  return lines.join('\n');
}

export function createDiscoveryRoutes({
  stateDir = null,
  store = null,
  quota = () => ({ at: 0, plans: [] }),
  claudeAccounts = () => null,
  botScoring = null,
  secrets = null,
  botsFile = null,
  projectRoot = null,
  repoRoot = null,
  taskStore = () => null,
  goalFiles = null,
  readBody = defaultReadBody,
  now = () => Date.now(),
  claudeSeatReader = null,
  handoff = null,
  v2StoreFallback = null,
  holidayBoost = undefined,
  aiGatewayCredits = null,
} = {}) {
  if (!store && !stateDir) throw new Error('createDiscoveryRoutes needs stateDir or store');
  const dstore = store || createDiscoveryStore({ stateDir, now, holidayBoost });
  // Gateway credit is read live (cached a few minutes); no key configured means no gateway seat row.
  const gatewayCredits = aiGatewayCredits || (stateDir
    ? createAiGatewayCreditReader({ stateDir, now })
    : { read: async () => ({ configured: false, ok: false, at: null, error: 'no gateway key configured' }) });
  const readGatewayCredit = async () => {
    try {
      return await gatewayCredits.read();
    } catch {
      return { configured: true, ok: false, at: null, error: 'credit read failed' };
    }
  };
  const secretsStore = secrets || createSecretsStore(stateDir);
  let fallbackTaskStore = v2StoreFallback;

  function botRecords() {
    try {
      const file = botsFile || join(stateDir, 'bots.json');
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      return Array.isArray(j?.bots) ? j.bots.filter((b) => b && typeof b === 'object' && typeof b.id === 'string') : [];
    } catch {
      return [];
    }
  }

  function canonicalOf(bot) {
    const label = typeof bot.label === 'string' && bot.label.trim() ? bot.label.trim() : bot.id;
    const labelKey = label.replace(/[^A-Za-z0-9]/g, '').toLowerCase();
    if (bot.id === 'grokbot-boss' || /^boss(grok|bot)?$/i.test(labelKey)) {
      return { kind: 'boss', id: 'boss', label, botId: bot.id };
    }
    if (bot.type === 'webhook') {
      return { kind: 'grokbot', id: labelKey || bot.id, label, botId: bot.id };
    }
    return { kind: 'hermes', id: bot.id, label, botId: bot.id };
  }

  // Per-entry callbackToken only: a top-level shared callbackToken fallback cannot identify which
  // webhook bot is calling, so it must never grant Boss identity (or any bot identity). Ambiguous
  // shared tokens are rejected as unauthorized.
  function ownCallbackToken(b) {
    try {
      const ref = parseSecretRef(b.secretRef);
      if (!ref) return '';
      const file = secretsStore.read(ref.file);
      const entry = file && typeof file === 'object' ? file[ref.entry] : null;
      return entry && typeof entry === 'object' && typeof entry.callbackToken === 'string' ? entry.callbackToken : '';
    } catch {
      return '';
    }
  }

  function callerOf(req) {
    const raw = req.headers?.authorization;
    const authHeader = Array.isArray(raw) ? raw[0] : raw;
    if (!authHeader || !String(authHeader).trim()) return { type: 'dashboard' };
    for (const b of botRecords()) {
      if (b.type !== 'webhook') continue;
      const tok = ownCallbackToken(b);
      if (tok && bearerOk(authHeader, tok)) {
        const bot = canonicalOf(b);
        return { type: 'bot', bot, isBoss: bot.kind === 'boss', authHeader };
      }
    }
    return { type: 'invalid', authHeader };
  }

  function ownIdOf(caller) {
    return caller?.type === 'bot' ? caller.bot.id.toLowerCase() : null;
  }

  async function readQuota() {
    return typeof quota === 'function' ? quota() : quota;
  }

  async function filesFor(project, proposal = null) {
    if (typeof goalFiles === 'function') {
      const r = await goalFiles(project, proposal);
      return Array.isArray(r) ? r : [];
    }
    if (Array.isArray(goalFiles)) return goalFiles;
    if (typeof projectRoot !== 'function') return [];
    let root = null;
    try { root = await projectRoot(project); } catch { root = null; }
    if (!root) return [];
    return readGoalFilesFor(root, { extraFile: proposal?.goal?.file || null });
  }

  async function defaultHandoff(proposal) {
    let root = null;
    if (typeof projectRoot === 'function') {
      try { root = await projectRoot(proposal.project); } catch { root = null; }
    }
    if (!root) root = repoRoot;
    if (!root) throw httpError(500, 'HANDOFF_FAILED', `no repository root for project ${proposal.project}`);
    let ts = null;
    try { ts = typeof taskStore === 'function' ? taskStore() : taskStore; } catch { ts = null; }
    if (!ts) {
      if (!fallbackTaskStore) fallbackTaskStore = createTaskStore({ dir: join(stateDir, 'v2') });
      ts = fallbackTaskStore;
    }
    const intake = createIntake({ store: ts });
    const page = proposal.artifact?.mockup?.page || null;
    const refs = [`discovery:${proposal.id}`];
    if (page) refs.push(page);
    const input = {
      task_id: `discovery-${proposal.id}`,
      title: proposal.title.slice(0, 140),
      project_id: proposal.project,
      goal: buildGoalText(proposal),
      scope: { project: proposal.project, kind: proposal.kind, goal: proposal.goal, artifact: proposal.artifact },
      repository: root,
      handoff_refs: refs,
      context_summary: JSON.stringify({
        source: 'discovery',
        proposal_id: proposal.id,
        proposer: proposal.proposer,
        artifact: proposal.artifact,
        proof_card: proposal.artifact?.proofCard || null,
        estimate: proposal.estimate,
      }),
    };
    const { task } = await intake.createTask(input, { source: 'agent', actor_id: 'discovery', idempotencyKey: `discovery:${proposal.id}` });
    return task.task_id;
  }

  let proposeChain = Promise.resolve();
  function proposeCore(caller, rawBody, opts = {}) {
    const run = proposeChain.then(() => proposeCoreInner(caller, rawBody, opts), () => proposeCoreInner(caller, rawBody, opts));
    proposeChain = run.then(() => {}, () => {});
    return run;
  }

  async function proposeCoreInner(caller, rawBody, { requireProposer = true } = {}) {
    const body = validateProposalBody(rawBody, { requireProposer });
    let proposer;
    if (requireProposer) {
      const p = body.proposer;
      const bot = caller.bot;
      const acceptedIds = new Set([
        bot.id.toLowerCase(),
        String(bot.botId || '').toLowerCase(),
        String(bot.label || '').toLowerCase(),
        String(bot.label || '').replace(/[^A-Za-z0-9]/g, '').toLowerCase(),
      ].filter(Boolean));
      if (p.kind !== bot.kind || !acceptedIds.has(p.id.toLowerCase())) {
        throw httpError(403, 'PROPOSER_MISMATCH', `proposer ${p.kind}:${p.id} does not match the authenticated bot ${bot.kind}:${bot.id}`);
      }
      proposer = { kind: bot.kind, id: bot.id, label: bot.label || p.label || bot.id };
    } else {
      proposer = { kind: caller.bot.kind, id: caller.bot.id, label: caller.bot.label || caller.bot.id };
    }

    // Idempotent replay: same key and same proposer returns the stored result with HTTP 200, no second record.
    const existing = await dstore.findByIdempotencyKey(body.idempotencyKey, proposer);
    if (existing) return { status: 200, body: proposalResult(existing) };

    const config = await dstore.config();
    const proposals = await dstore.proposals();
    const approval = await dstore.approval();
    const at = now();
    const usedPct = consumedPoolPct(proposals, at);
    const atIso = new Date(at).toISOString();
    const fingerprint = fingerprintOf({ ...body, proposer });
    const files = await filesFor(body.project, body);
    const id = newDiscoveryId();
    const candidate = {
      id,
      fingerprint,
      project: body.project,
      kind: body.kind,
      title: body.title,
      summary: body.summary,
      proposer,
      goal: body.goal,
      artifact: body.artifact,
      estimate: body.estimate,
      idempotencyKey: body.idempotencyKey,
    };
    const q = await readQuota();
    const aiGatewayCredit = await readGatewayCredit();
    const result = runGate({
      proposal: candidate,
      config,
      proposals,
      usedPct,
      quota: q,
      claudeAccounts,
      stateDir,
      now: at,
      goalFiles: files,
      approval,
      claudeSeatReader,
      holidayBoost,
      aiGatewayCredit,
    });
    const status = result.ok ? 'boss_review' : 'gated_out';
    const record = {
      ...candidate,
      status,
      seat: result.ok ? result.seat : null,
      seatLabel: result.ok ? result.seatLabel : null,
      poolPct: result.ok ? result.poolPct : body.estimate.poolPct,
      usd: result.ok ? result.usd : 0,
      gate: result.gate,
      rejection: result.ok ? null : { code: result.code, stage: result.stage, error: result.error },
      bossReview: null,
      decision: null,
      promotedAt: null,
      taskId: null,
      createdAt: atIso,
      updatedAt: atIso,
      history: [{ at: atIso, actor: proposer.id, from: 'new', to: status }],
    };
    const saved = await dstore.createProposal(record);
    if (!saved.created) return { status: 200, body: proposalResult(saved.proposal) };
    return { status: result.ok ? 201 : 422, body: proposalResult(saved.proposal) };
  }

  async function handle(req, res, p) {
    const method = String(req.method || 'GET').toUpperCase();
    const url = new URL(req.url || '/', 'http://localhost');
    try {
      // Loopback bridge for scripts/bot-gate.js (Session D): the same two in-process methods, no token.
      // Local-caller check as in server.js (/api/history/started): loopback peer, never through a reverse proxy
      // (Tailscale Serve connects from 127.0.0.1 too, so a proxied request is not a local caller).
      if (p === '/api/discovery/bot/propose' || p === '/api/discovery/bot/propose-status') {
        if (!isLoopback(req.socket?.remoteAddress)) return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', error: 'loopback only' });
        if (['x-forwarded-for', 'forwarded', 'tailscale-user-login'].some((h) => req.headers?.[h] !== undefined)) {
          return sendJson(res, 403, { ok: false, code: 'FORBIDDEN', error: 'proxied requests refused' });
        }
        if (method !== 'POST') return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: `${method} not allowed on ${p}` });
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'BAD_REQUEST', 'body must be a JSON object');
        if (!nonEmptyStr(body.bot) || body.bot.length > 40) throw httpError(400, 'BAD_REQUEST', 'bot is required');
        const out = p === '/api/discovery/bot/propose-status'
          ? await proposeStatusAsBot(body.bot, { id: body.id ?? null, limit: body.limit })
          : await proposeAsBot(body.bot, (({ bot: _bot, proposer: _proposer, ...rest }) => rest)(body));
        return sendJson(res, out.status, out.body);
      }

      if (p === '/api/discovery' && method === 'GET') {
        const caller = callerOf(req);
        if (caller.type === 'invalid') throw httpError(401, 'UNAUTHORIZED', 'invalid bearer token');
        if (caller.type === 'bot' && !caller.isBoss) throw httpError(403, 'FORBIDDEN', 'the Discovery page is for the dashboard and Boss; a bearer bot reads only its own proposals');
        const [snap, gatewayCredit] = await Promise.all([dstore.viewSnapshot(now()), readGatewayCredit()]);
        const gatewayAt = now();
        const aiGateway = aiGatewayStatus(gatewayCredit, { now: gatewayAt });
        return sendJson(res, 200, {
          ok: true,
          day: snap.day,
          queue: snap.queue,
          approval: snap.approval,
          budget: { poolPct: snap.usedPct, capPct: snap.config.capPct },
          boss: snap.boss,
          recentDecisions: snap.recentDecisions,
          fillOrder: aiGateway?.eligible ? ['ai-gateway', ...FILL_ORDER] : [...FILL_ORDER],
          reservedForOwner: [...RESERVED_FOR_OWNER],
          aiGateway,
        });
      }

      if (p === '/api/discovery/propose' && method === 'POST') {
        const caller = callerOf(req);
        if (caller.type === 'dashboard') throw httpError(401, 'UNAUTHORIZED', 'bearer token required');
        if (caller.type === 'invalid') throw httpError(401, 'UNAUTHORIZED', 'invalid bearer token');
        const body = await readBody(req);
        const out = await proposeCore(caller, body, { requireProposer: true });
        return sendJson(res, out.status, out.body);
      }

      if (p === '/api/discovery/proposals' && method === 'GET') {
        const caller = callerOf(req);
        if (caller.type === 'invalid') throw httpError(401, 'UNAUTHORIZED', 'invalid bearer token');
        const own = caller.type === 'bot' && !caller.isBoss ? ownIdOf(caller) : null;
        const qProposer = url.searchParams.get('proposer');
        if (own && qProposer && qProposer.trim().toLowerCase() !== own) {
          throw httpError(403, 'FORBIDDEN', 'a bearer bot may read only its own proposals');
        }
        const statusFilter = (url.searchParams.get('status') || '').split(',').map((s) => s.trim()).filter(Boolean);
        const projectFilter = url.searchParams.get('project');
        const limitRaw = Number(url.searchParams.get('limit'));
        const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(200, limitRaw) : 50;
        const before = Date.parse(url.searchParams.get('before') || '');
        let list = await dstore.proposals();
        if (own) list = list.filter((x) => String(x.proposer?.id || '').toLowerCase() === own);
        if (qProposer && !own) list = list.filter((x) => String(x.proposer?.id || '').toLowerCase() === qProposer.trim().toLowerCase());
        if (statusFilter.length) list = list.filter((x) => statusFilter.includes(x.status));
        if (projectFilter) list = list.filter((x) => x.project === projectFilter);
        list.sort((a, b) => (Date.parse(b.createdAt) - Date.parse(a.createdAt)) || String(b.id).localeCompare(String(a.id)));
        if (Number.isFinite(before)) list = list.filter((x) => Date.parse(x.createdAt) < before);
        const pageItems = list.slice(0, limit);
        const next = list.length > limit ? pageItems[pageItems.length - 1].createdAt : null;
        return sendJson(res, 200, { ok: true, proposals: pageItems.map(proposalCard), next });
      }

      const detail = /^\/api\/discovery\/proposals\/([^/]+)$/.exec(p);
      if (detail && method === 'GET') {
        const caller = callerOf(req);
        if (caller.type === 'invalid') throw httpError(401, 'UNAUTHORIZED', 'invalid bearer token');
        const id = decodeURIComponent(detail[1]);
        const prop = await dstore.getProposal(id);
        if (!prop) throw httpError(404, 'NOT_FOUND', `unknown proposal ${id}`);
        if (caller.type === 'bot' && !caller.isBoss && String(prop.proposer?.id || '').toLowerCase() !== ownIdOf(caller)) {
          throw httpError(403, 'FORBIDDEN', 'a bearer bot may read only its own proposals');
        }
        return sendJson(res, 200, { ok: true, proposal: proposalDetail(prop) });
      }

      if (p === '/api/discovery/budget' && method === 'GET') {
        const caller = callerOf(req);
        if (caller.type === 'invalid') throw httpError(401, 'UNAUTHORIZED', 'invalid bearer token');
        if (caller.type === 'bot' && !caller.isBoss) throw httpError(403, 'FORBIDDEN', 'the Discovery budget is for the dashboard and Boss; a bearer bot reads only its own proposals');
        const config = await dstore.config();
        const [aiGatewayCredit, quota] = await Promise.all([readGatewayCredit(), readQuota()]);
        const usedAt = now();
        const usedPct = await dstore.usedPoolPct(usedAt);
        const view = budgetView({ config, quota, claudeAccounts, stateDir, now: usedAt, usedPct, claudeSeatReader, holidayBoost, aiGatewayCredit });
        return sendJson(res, 200, { ok: true, ...view });
      }

      const bossReview = /^\/api\/discovery\/proposals\/([^/]+)\/boss-review$/.exec(p);
      if (bossReview && method === 'POST') {
        const caller = callerOf(req);
        if (caller.type === 'invalid') throw httpError(401, 'UNAUTHORIZED', 'invalid bearer token');
        if (caller.type !== 'bot' || !caller.isBoss) throw httpError(403, 'NOT_BOSS', 'only the Boss bot may review proposals');
        const id = decodeURIComponent(bossReview[1]);
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'BAD_REQUEST', 'body must be a JSON object');
        const action = body.action;
        if (!['promote', 'hold', 'reject'].includes(action)) throw httpError(400, 'BAD_REQUEST', 'action must be "promote", "hold" or "reject"');
        if (body.note !== undefined && body.note !== null && (typeof body.note !== 'string' || body.note.length > MAX_NOTE)) {
          throw httpError(400, 'BAD_REQUEST', `note must be a string of at most ${MAX_NOTE} chars`);
        }
        const note = typeof body.note === 'string' && body.note.trim() ? body.note.trim() : null;
        if (action === 'reject' && !note) throw httpError(400, 'BAD_REQUEST', 'note is required for reject');
        const prop = await dstore.getProposal(id);
        if (!prop) throw httpError(404, 'NOT_FOUND', `unknown proposal ${id}`);
        if (prop.status !== 'boss_review' && prop.status !== 'held') {
          throw httpError(409, 'CONFLICT', `proposal ${id} is ${prop.status}, not awaiting boss review`);
        }
        const at = now();
        if (action === 'promote') {
          const capCheck = await dstore.promotedToday(at);
          if (capCheck.promotedToday >= capCheck.cap) {
            throw httpError(409, 'DAILY_CAP_REACHED', `daily promotion cap reached (${capCheck.promotedToday}/${capCheck.cap} today, Europe/Berlin)`, { promotedToday: capCheck.promotedToday, cap: capCheck.cap });
          }
          const config = await dstore.config();
          const proposals = await dstore.proposals();
          const approval = await dstore.approval();
          const recheck = recheckPromoteGate({
            proposal: prop,
            config,
            proposals,
            usedPct: consumedPoolPct(proposals, at),
            quota: await readQuota(),
            claudeAccounts,
            stateDir,
            now: at,
            approval,
            claudeSeatReader,
            holidayBoost,
            aiGatewayCredit: await readGatewayCredit(),
          });
          if (!recheck.ok) throw httpError(422, recheck.code, recheck.error, { stage: recheck.stage });
          const out = await dstore.promote(id, { note, gate: prop.gate, seat: recheck.seat, seatLabel: recheck.seatLabel, at });
          if (!out.ok) throw httpError(out.status || 400, out.code || 'CONFLICT', out.error, out.promotedToday !== undefined ? { promotedToday: out.promotedToday, cap: out.cap } : {});
          return sendJson(res, 200, { ok: true, proposal: proposalCard(out.proposal), queue: out.queue });
        }
        const out = action === 'hold' ? await dstore.hold(id, { note, at }) : await dstore.reject(id, { note, at });
        if (!out.ok) throw httpError(out.status || 400, out.code || 'CONFLICT', out.error);
        const q = await dstore.promotedToday(at);
        return sendJson(res, 200, { ok: true, proposal: proposalCard(out.proposal), queue: q });
      }

      const decide = /^\/api\/discovery\/proposals\/([^/]+)\/decide$/.exec(p);
      if (decide && method === 'POST') {
        const rawAuth = req.headers?.authorization;
        if (rawAuth && String(Array.isArray(rawAuth) ? rawAuth[0] : rawAuth).trim()) {
          throw httpError(403, 'OWNER_ONLY', 'only the owner (dashboard) may decide a Discovery proposal');
        }
        const id = decodeURIComponent(decide[1]);
        const body = await readBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)) throw httpError(400, 'BAD_REQUEST', 'body must be a JSON object');
        if (body.decision !== 'yes' && body.decision !== 'no') throw httpError(400, 'BAD_REQUEST', 'decision must be "yes" or "no"');
        if (body.reason !== undefined && body.reason !== null && (typeof body.reason !== 'string' || body.reason.length > MAX_REASON)) {
          throw httpError(400, 'BAD_REQUEST', `reason must be a string of at most ${MAX_REASON} chars`);
        }
        const reason = typeof body.reason === 'string' && body.reason.trim() ? body.reason.trim() : null;
        const prop = await dstore.getProposal(id);
        if (!prop) throw httpError(404, 'NOT_FOUND', `unknown proposal ${id}`);
        if (prop.status !== 'queued') throw httpError(409, 'CONFLICT', `proposal ${id} is ${prop.status}, not queued for a decision`);
        const at = now();
        let taskId = null;
        if (body.decision === 'yes') {
          try {
            const fn = handoff || (({ proposal }) => defaultHandoff(proposal));
            const out = await fn({ proposal: prop });
            taskId = typeof out === 'string' ? out : (out?.task_id || out?.id || null);
          } catch (err) {
            throw httpError(err.status || 500, err.code || 'HANDOFF_FAILED', `V2 hand-off failed: ${err.message}`);
          }
          if (!taskId) throw httpError(500, 'HANDOFF_FAILED', 'V2 hand-off returned no task id');
        }
        const out = await dstore.decide(id, { decision: body.decision, reason, taskId, at });
        if (!out.ok) throw httpError(out.status || 400, out.code || 'CONFLICT', out.error);
        // Alignment event for the proposer: approved on yes, refused on no (refusal always needs a reason).
        if (botScoring && typeof botScoring.addAlignment === 'function') {
          const scoringBot = scoringBotOf(out.proposal.proposer);
          const aligned = body.decision === 'yes'
            ? { bot: scoringBot, decision: 'approved', ...(reason ? { reason } : {}), task: `discovery:${id}`, at: new Date(at).toISOString() }
            : { bot: scoringBot, decision: 'refused', reason: reason || 'declined in Discovery', task: `discovery:${id}`, at: new Date(at).toISOString() };
          try { await botScoring.addAlignment(aligned); } catch { /* alignment feed is best-effort after a recorded decision */ }
        }
        const decided = out.proposal;
        return sendJson(res, 200, {
          ok: true,
          proposal: {
            id: decided.id,
            status: decided.status,
            ...(decided.taskId ? { taskId: decided.taskId } : {}),
            decision: decided.decision,
          },
          approval: { ratePct: out.approval.ratePct, floorPct: out.approval.floorPct, throttled: out.approval.throttled },
          queue: { open: out.queue.open, cap: out.queue.cap },
        });
      }

      if (p === '/api/discovery/settings' && method === 'POST') {
        const caller = callerOf(req);
        if (caller.type === 'invalid') throw httpError(401, 'UNAUTHORIZED', 'invalid bearer token');
        if (caller.type !== 'dashboard') throw httpError(403, 'OWNER_ONLY', 'settings are dashboard only');
        const body = await readBody(req);
        let config;
        try {
          config = await dstore.updateConfig(body);
        } catch (err) {
          throw httpError(err.status || 400, err.code || 'BAD_REQUEST', err.message);
        }
        return sendJson(res, 200, { ok: true, config, capRangePct: [10, 15], fillOrder: [...FILL_ORDER], reservedForOwner: [...RESERVED_FOR_OWNER] });
      }

      // Known discovery path with the wrong method.
      if (p.startsWith('/api/discovery')) return sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED', error: `${method} not allowed on ${p}` });
      return sendJson(res, 404, { ok: false, code: 'NOT_FOUND', error: 'not found' });
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500;
      const code = err?.code || (status === 500 ? 'INTERNAL' : 'ERROR');
      const extra = {};
      if (err?.stage !== undefined) extra.stage = err.stage;
      if (err?.promotedToday !== undefined) { extra.promotedToday = err.promotedToday; extra.cap = err.cap; }
      if (status >= 500 && !err?.code) console.error('discovery route error:', err?.message || err);
      return sendJson(res, status, { ok: false, code, error: String(err?.message || 'error'), ...extra });
    }
  }

  // In-process API for the Hermes bot-gate (Session D): proposer comes from botId, never the payload.
  async function proposeAsBot(botId, body) {
    if (!nonEmptyStr(botId)) return { status: 400, body: { ok: false, code: 'BAD_REQUEST', error: 'botId is required' } };
    const rec = botRecords().find((b) => b.id === botId);
    const label = rec && typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : botId;
    const caller = { type: 'bot', bot: { kind: 'hermes', id: botId, label, botId }, isBoss: false };
    try {
      return await proposeCore(caller, body, { requireProposer: false });
    } catch (err) {
      const status = Number.isInteger(err?.status) ? err.status : 500;
      return { status, body: { ok: false, code: err?.code || (status === 500 ? 'INTERNAL' : 'ERROR'), error: String(err?.message || 'error'), ...(err?.stage !== undefined ? { stage: err.stage } : {}) } };
    }
  }

  async function proposeStatusAsBot(botId, { id = null, limit = 50, status = null } = {}) {
    if (!nonEmptyStr(botId)) return { status: 400, body: { ok: false, code: 'BAD_REQUEST', error: 'botId is required' } };
    let list = await dstore.proposals();
    list = list.filter((x) => x.proposer?.kind === 'hermes' && x.proposer?.id === botId);
    if (id) list = list.filter((x) => x.id === id);
    if (status) {
      const allowed = String(status).split(',').map((s) => s.trim()).filter(Boolean);
      if (allowed.length) list = list.filter((x) => allowed.includes(x.status));
    }
    list.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
    const n = Number.isInteger(limit) && limit > 0 ? Math.min(200, limit) : 50;
    return {
      status: 200,
      body: {
        ok: true,
        proposals: list.slice(0, n).map((x) => ({
          id: x.id,
          status: x.status,
          gate: x.gate,
          rejection: x.rejection || null,
          bossReview: x.bossReview || null,
          decision: x.decision || null,
          ...(x.taskId ? { taskId: x.taskId } : {}),
        })),
      },
    };
  }

  return {
    handle,
    proposeAsBot,
    proposeStatusAsBot,
    store: dstore,
    // exposed for tests/other in-process users
    _internal: { callerOf, filesFor, defaultHandoff, buildGoalText },
  };
}
