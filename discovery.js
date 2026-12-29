// Discovery Harness store: config <state>/discovery.json, proposals <state>/discovery-proposals.json,
// fingerprints, lifecycle and approval statistics. Pure file store, no quota or HTTP I/O.
import { createHash, randomBytes } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import { effectiveDailyCap, readHolidayBoostFile, normalizeHolidayBoost } from './holiday-boost.js';
import { writeFileAtomic } from './config-write.js';
import { CAP_RANGE_PCT, FILL_ORDER, DEFAULT_CLAUDE_FRESH_MS, DEFAULT_OPENCODE_MONTH_LIMIT_PCT, consumedPoolPct, seatLabel } from './discovery-budget.js';

export const STATUSES = Object.freeze(['submitted', 'boss_review', 'held', 'queued', 'approved', 'handed_off', 'declined', 'boss_rejected', 'gated_out']);
export const ACTIVE_DUPLICATE_STATUSES = Object.freeze(['submitted', 'boss_review', 'held', 'queued', 'approved', 'handed_off']);
export const OPEN_STATUSES = Object.freeze(['submitted', 'boss_review', 'held', 'queued', 'approved']);
export const DUPLICATE_WINDOW_MS = 30 * 86400e3;
export const APPROVAL_MIN_DECISIONS = 5;
export const DAILY_CAP_DEFAULT = 2;
export const MAX_DAILY_CAP = 2;
export const LOCKED_APPROVAL_FLOOR_PCT = 60;
export const LOCKED_APPROVAL_WINDOW = 20;
export const LOCKED_OPENCODE_MONTH_LIMIT_PCT = DEFAULT_OPENCODE_MONTH_LIMIT_PCT;
export const LOCKED_CLAUDE_FRESH_MS = DEFAULT_CLAUDE_FRESH_MS;
export const MAX_TITLE = 200;
export const MAX_SUMMARY = 600;
export const MAX_NOTE = 300;
export const MAX_REASON = 160;

export const DEFAULT_CONFIG = Object.freeze({
  version: 1,
  dailyCap: DAILY_CAP_DEFAULT,
  capPct: 15,
  approvalFloorPct: 60,
  approvalWindow: 20,
  opencodeMonthLimitPct: DEFAULT_OPENCODE_MONTH_LIMIT_PCT,
  claudeFreshMs: DEFAULT_CLAUDE_FRESH_MS,
  fillOrder: [...FILL_ORDER],
  nonGoals: { mycodebox: [], virtualpytest: [] },
});

const CONFIG_PATCH_KEYS = new Set(['capPct', 'dailyCap', 'approvalFloorPct', 'approvalWindow', 'opencodeMonthLimitPct', 'claudeFreshMs', 'nonGoals']);

function badRequest(message) {
  const e = new Error(message);
  e.status = 400;
  e.code = 'BAD_REQUEST';
  return e;
}

export function normText(s) {
  return String(s ?? '').toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

export function fingerprintOf(p) {
  const parts = [normText(p?.project), normText(p?.goal?.bullet), normText(p?.title), normText(p?.summary)];
  return createHash('sha256').update(parts.join('|')).digest('hex').slice(0, 16);
}

// Same proposer identity: idempotency keys are scoped per (kind, id), never shared across bots.
const sameProposer = (a, b) => String(a?.kind || '') === String(b?.kind || '') && String(a?.id || '') === String(b?.id || '');

// Calendar day in Europe/Berlin as YYYY-MM-DD (the daily cap resets at Berlin midnight).
export function berlinDayKey(ms = Date.now()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms));
  const get = (t) => parts.find((p) => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function normalizeStringList(v) {
  if (!Array.isArray(v)) return [];
  const out = [];
  const seen = new Set();
  for (const x of v) {
    if (typeof x !== 'string') continue;
    const s = x.trim().slice(0, 200);
    if (!s) continue;
    const k = s.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(s);
  }
  return out;
}

function normalizeNonGoals(raw) {
  const out = {};
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [project, list] of Object.entries(raw)) {
      if (typeof project !== 'string' || !project.trim()) continue;
      if (!Array.isArray(list)) continue;
      out[project.trim()] = normalizeStringList(list);
    }
  }
  for (const [project, list] of Object.entries(DEFAULT_CONFIG.nonGoals)) {
    if (!(project in out)) out[project] = [...list];
  }
  return out;
}

const finiteIn = (v, lo, hi) => typeof v === 'number' && Number.isFinite(v) && v >= lo && v <= hi;
const intIn = (v, lo, hi) => Number.isInteger(v) && v >= lo && v <= hi;

// Normalize config read from disk or input. Unknown/metered keys (metered spend guard, USD cap...) are dropped:
// the fill order is always the locked subscriptions-only list.
export function normalizeConfig(raw) {
  const c = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  return {
    version: 1,
    dailyCap: intIn(c.dailyCap, 1, MAX_DAILY_CAP) ? c.dailyCap : DAILY_CAP_DEFAULT,
    capPct: finiteIn(c.capPct, CAP_RANGE_PCT[0], CAP_RANGE_PCT[1]) ? c.capPct : DEFAULT_CONFIG.capPct,
    // Locked safeguards: an edited file cannot raise the daily cap or weaken the floor, window,
    // OpenCode month limit or Claude freshness window.
    approvalFloorPct: LOCKED_APPROVAL_FLOOR_PCT,
    approvalWindow: LOCKED_APPROVAL_WINDOW,
    opencodeMonthLimitPct: LOCKED_OPENCODE_MONTH_LIMIT_PCT,
    claudeFreshMs: LOCKED_CLAUDE_FRESH_MS,
    fillOrder: [...FILL_ORDER],
    nonGoals: normalizeNonGoals(c.nonGoals),
  };
}

function validatePatch(patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw badRequest('settings body must be a JSON object');
  const next = {};
  for (const [k, v] of Object.entries(patch)) {
    if (!CONFIG_PATCH_KEYS.has(k)) throw badRequest(`setting "${k}" is not supported: Discovery is subscriptions only`);
    if (k === 'capPct') {
      if (!finiteIn(v, CAP_RANGE_PCT[0], CAP_RANGE_PCT[1])) throw badRequest(`capPct must be between ${CAP_RANGE_PCT[0]} and ${CAP_RANGE_PCT[1]}`);
      next.capPct = v;
    } else if (k === 'dailyCap') {
      if (!intIn(v, 1, MAX_DAILY_CAP)) throw badRequest(`dailyCap must be an integer between 1 and ${MAX_DAILY_CAP}`);
      next.dailyCap = v;
    } else if (k === 'approvalFloorPct') {
      if (v !== LOCKED_APPROVAL_FLOOR_PCT) throw badRequest(`approvalFloorPct is locked at ${LOCKED_APPROVAL_FLOOR_PCT}`);
      next.approvalFloorPct = v;
    } else if (k === 'approvalWindow') {
      if (v !== LOCKED_APPROVAL_WINDOW) throw badRequest(`approvalWindow is locked at ${LOCKED_APPROVAL_WINDOW}`);
      next.approvalWindow = v;
    } else if (k === 'opencodeMonthLimitPct') {
      if (v !== LOCKED_OPENCODE_MONTH_LIMIT_PCT) throw badRequest(`opencodeMonthLimitPct is locked at ${LOCKED_OPENCODE_MONTH_LIMIT_PCT}`);
      next.opencodeMonthLimitPct = v;
    } else if (k === 'claudeFreshMs') {
      if (v !== LOCKED_CLAUDE_FRESH_MS) throw badRequest(`claudeFreshMs is locked at ${LOCKED_CLAUDE_FRESH_MS}`);
      next.claudeFreshMs = v;
    } else if (k === 'nonGoals') {
      if (!v || typeof v !== 'object' || Array.isArray(v)) throw badRequest('nonGoals must be an object of project -> string list');
      const out = {};
      for (const [project, list] of Object.entries(v)) {
        if (typeof project !== 'string' || !project.trim()) throw badRequest('nonGoals project keys must be non-empty strings');
        if (!Array.isArray(list) || list.some((x) => typeof x !== 'string')) throw badRequest(`nonGoals.${project} must be a list of strings`);
        out[project.trim()] = normalizeStringList(list);
      }
      next.nonGoals = out;
    }
  }
  return next;
}

export function proposalCard(p) {
  const poolPct = Number.isFinite(p.poolPct) ? p.poolPct : (Number.isFinite(p.estimate?.poolPct) ? p.estimate.poolPct : 0);
  const seat = p.seat || null;
  return {
    id: p.id,
    project: p.project,
    kind: p.kind,
    title: p.title,
    proposer: p.proposer,
    goal: p.goal,
    artifact: p.artifact,
    cost: { seat, label: p.seatLabel || (seat ? seatLabel(seat) : null), poolPct, usd: Number.isFinite(p.usd) ? p.usd : 0 },
    bossReview: p.bossReview || null,
    status: p.status,
    createdAt: p.createdAt,
    promotedAt: p.promotedAt || null,
    decision: p.decision ? { decision: p.decision.decision, reason: p.decision.reason ?? null, at: p.decision.at } : null,
    ...(p.taskId ? { taskId: p.taskId } : {}),
  };
}

export function proposalDetail(p) {
  return {
    ...proposalCard(p),
    summary: p.summary ?? '',
    gate: Array.isArray(p.gate) ? p.gate : [],
    history: Array.isArray(p.history) ? p.history : [],
    fingerprint: p.fingerprint,
  };
}

export function proposalResult(p) {
  if (p.status === 'gated_out') {
    return {
      ok: false,
      id: p.id,
      status: 'gated_out',
      code: p.rejection?.code,
      stage: p.rejection?.stage,
      error: p.rejection?.error,
      gate: Array.isArray(p.gate) ? p.gate : [],
    };
  }
  return {
    ok: true,
    proposal: {
      id: p.id,
      status: p.status,
      fingerprint: p.fingerprint,
      seat: p.seat,
      poolPct: p.poolPct,
      usd: p.usd,
      gate: Array.isArray(p.gate) ? p.gate : [],
    },
  };
}

export function approvalStatsFrom(proposals, config = normalizeConfig(null)) {
  const list = (Array.isArray(proposals) ? proposals : [])
    .filter((p) => p && p.decision && (p.decision.decision === 'yes' || p.decision.decision === 'no'))
    .map((p) => ({ at: Date.parse(p.decision.at), decision: p.decision.decision }))
    .filter((d) => Number.isFinite(d.at))
    .sort((a, b) => a.at - b.at);
  const window = LOCKED_APPROVAL_WINDOW;
  const recent = list.slice(-window);
  const approved = recent.filter((d) => d.decision === 'yes').length;
  const refused = recent.length - approved;
  const ratePct = recent.length ? Math.round((approved / recent.length) * 1000) / 10 : null;
  const floorPct = LOCKED_APPROVAL_FLOOR_PCT;
  const throttled = recent.length >= APPROVAL_MIN_DECISIONS && ratePct < floorPct;
  return { ratePct, approved, refused, floorPct, window, throttled };
}

export function newDiscoveryId() {
  return `dsc-${randomBytes(3).toString('hex')}`;
}

export function createDiscoveryStore({ stateDir = null, file = null, proposalsFile = null, holidayBoost = null, claudeAccountsFile = null, now = () => Date.now() } = {}) {
  if (!stateDir && !file && !proposalsFile) throw new Error('createDiscoveryStore needs stateDir or file paths');
  const cfgFile = file || join(stateDir, 'discovery.json');
  const propFile = proposalsFile || join(stateDir, 'discovery-proposals.json');
  const accountsFile = claudeAccountsFile || (stateDir ? join(stateDir, 'claude-accounts.json') : join(dirname(cfgFile), 'claude-accounts.json'));
  function currentBoost() {
    if (typeof holidayBoost === 'function') return normalizeHolidayBoost(holidayBoost());
    if (holidayBoost && typeof holidayBoost === 'object') return normalizeHolidayBoost(holidayBoost);
    return readHolidayBoostFile(accountsFile);
  }
  function capFor(cfg, atMs) {
    return effectiveDailyCap({ baseCap: cfg.dailyCap, boost: currentBoost(), now: atMs });
  }
  let chain = Promise.resolve();
  const locked = (fn) => {
    const run = chain.then(fn, fn);
    chain = run.then(() => {}, () => {});
    return run;
  };

  async function readJson(f, fallback) {
    let text;
    try { text = await fs.readFile(f, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return fallback; throw err; }
    try { return JSON.parse(text); } catch { return fallback; }
  }

  async function loadConfig() {
    const raw = await readJson(cfgFile, null);
    return normalizeConfig(raw);
  }

  async function loadProposals() {
    // Missing file = empty store; corrupt file must never be treated as empty, or the next write
    // would silently destroy prior proposals and decisions.
    let text;
    try { text = await fs.readFile(propFile, 'utf8'); } catch (err) { if (err.code === 'ENOENT') return []; throw err; }
    let raw;
    try { raw = JSON.parse(text); } catch {
      const e = new Error('discovery-proposals.json is corrupt JSON; refusing to overwrite it'); e.status = 500; e.code = 'STORE_CORRUPT'; throw e;
    }
    if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.proposals)) {
      const e = new Error('discovery-proposals.json is corrupt (missing proposals list); refusing to overwrite it'); e.status = 500; e.code = 'STORE_CORRUPT'; throw e;
    }
    return raw.proposals.filter((p) => p && typeof p === 'object' && typeof p.id === 'string');
  }

  async function writeConfig(cfg) {
    await writeFileAtomic(cfgFile, JSON.stringify(cfg, null, 2) + '\n');
  }

  async function writeProposals(list) {
    await writeFileAtomic(propFile, JSON.stringify({ version: 1, proposals: list }, null, 2) + '\n');
  }

  function nowIso() { return new Date(now()).toISOString(); }

  function countPromoted(proposals, atMs) {
    const day = berlinDayKey(atMs);
    return proposals.filter((p) => {
      const t = Date.parse(p.promotedAt || '');
      return Number.isFinite(t) && berlinDayKey(t) === day;
    }).length;
  }

  function historyEntry(from, to, actor, note, at) {
    const h = { at, actor, from, to };
    if (typeof note === 'string' && note.trim()) h.note = note.trim();
    return h;
  }

  return {
    file: cfgFile,
    proposalsFile: propFile,
    now,

    async config() {
      const cfg = await loadConfig();
      return { ...cfg, effectiveDailyCap: capFor(cfg, now()) };
    },
    async proposals() { return loadProposals(); },

    async getProposal(id) {
      const list = await loadProposals();
      return list.find((p) => p.id === id) || null;
    },

    // An idempotency key is scoped to one proposer: another bot replaying the same key never sees this record.
    async findByIdempotencyKey(key, proposer = null) {
      if (!key) return null;
      const list = await loadProposals();
      return list.find((p) => p.idempotencyKey === key && (!proposer || sameProposer(p.proposer, proposer))) || null;
    },

    // Persist a new proposal record. Serialized: an idempotent replay with the same key returns the
    // earlier record ({created:false}); otherwise the record is appended ({created:true}).
    async createProposal(record) {
      return locked(async () => {
        const list = await loadProposals();
        if (record.idempotencyKey) {
          const existing = list.find((p) => p.idempotencyKey === record.idempotencyKey && sameProposer(p.proposer, record.proposer));
          if (existing) return { proposal: existing, created: false };
        }
        if (list.some((p) => p.id === record.id)) throw Object.assign(new Error(`duplicate proposal id ${record.id}`), { status: 500 });
        // Keep createdAt strictly ordered even on a frozen clock: the list cursor (ISO timestamp) can resume ties.
        let maxCreated = -Infinity;
        for (const p of list) {
          const t = Date.parse(p.createdAt || '');
          if (Number.isFinite(t) && t > maxCreated) maxCreated = t;
        }
        const mine = Date.parse(record.createdAt || '');
        if (Number.isFinite(mine) && mine <= maxCreated) record = { ...record, createdAt: new Date(maxCreated + 1).toISOString() };
        list.push(record);
        await writeProposals(list);
        return { proposal: record, created: true };
      });
    },

    async updateConfig(patch) {
      const next = validatePatch(patch);
      return locked(async () => {
        const current = await loadConfig();
        const merged = normalizeConfig({
          ...current,
          ...next,
          nonGoals: next.nonGoals ? { ...current.nonGoals, ...next.nonGoals } : current.nonGoals,
        });
        await writeConfig(merged);
        return merged;
      });
    },

    async approval() {
      const [list, cfg] = await Promise.all([loadProposals(), loadConfig()]);
      return approvalStatsFrom(list, cfg);
    },

    async usedPoolPct(atMs = now()) {
      return consumedPoolPct(await loadProposals(), atMs);
    },

    async promotedToday(atMs = now()) {
      const [list, cfg] = await Promise.all([loadProposals(), loadConfig()]);
      const cap = capFor(cfg, atMs);
      return { promotedToday: countPromoted(list, atMs), cap, baseCap: cfg.dailyCap };
    },

    // Boss promotes a boss_review/held proposal: atomic status + daily cap check. Gate stages 5-6 are
    // re-checked by the caller before this call; `gate` replaces the stored gate on pass.
    async promote(id, { note = null, actor = 'boss', gate = null, seat = null, seatLabel = null, at = now() } = {}) {
      return locked(async () => {
        const list = await loadProposals();
        const cfg = normalizeConfig(await readJson(cfgFile, null));
        const i = list.findIndex((p) => p.id === id);
        if (i < 0) return { ok: false, status: 404, code: 'NOT_FOUND', error: `unknown proposal ${id}` };
        const p = list[i];
        if (p.status !== 'boss_review' && p.status !== 'held') {
          return { ok: false, status: 409, code: 'CONFLICT', error: `proposal ${id} is ${p.status}, not awaiting boss review` };
        }
        const promotedToday = countPromoted(list, at);
        const dailyCap = capFor(cfg, at);
        if (promotedToday >= dailyCap) {
          return { ok: false, status: 409, code: 'DAILY_CAP_REACHED', error: `daily promotion cap reached (${promotedToday}/${dailyCap} today, Europe/Berlin)`, promotedToday, cap: dailyCap };
        }
        // Pool cap is enforced atomically here too, so two concurrent promotes cannot both reserve
        // budget past the cap. Queued/approved/handed_off proposals count as reserved.
        const poolPct = Number.isFinite(p.poolPct) ? p.poolPct : (Number.isFinite(p.estimate?.poolPct) ? p.estimate.poolPct : 0);
        if (!(poolPct > 0)) {
          return { ok: false, status: 422, code: 'BUDGET_EXCEEDED', error: 'proposal has no positive pool estimate' };
        }
        const usedNow = consumedPoolPct(list, at);
        if (Math.round((usedNow + poolPct) * 100) / 100 > cfg.capPct) {
          return { ok: false, status: 422, code: 'BUDGET_EXCEEDED', error: `proposal would push Discovery over its ${cfg.capPct}% pool cap (${usedNow}% reserved + ${poolPct}% > ${cfg.capPct}%)` };
        }
        const atIso = new Date(at).toISOString();
        const from = p.status;
        const next = {
          ...p,
          status: 'queued',
          bossReview: { by: 'boss', action: 'promote', at: atIso, ...(note ? { note } : {}) },
          promotedAt: atIso,
          updatedAt: atIso,
          ...(gate ? { gate } : {}),
          ...(seat ? { seat, seatLabel: seatLabel || seatLabel(seat) } : {}),
          history: [...(Array.isArray(p.history) ? p.history : []), historyEntry(from, 'queued', actor, note, atIso)],
        };
        list[i] = next;
        await writeProposals(list);
        return { ok: true, proposal: next, queue: { promotedToday: promotedToday + 1, cap: dailyCap } };
      });
    },

    async hold(id, { note = null, actor = 'boss', at = now() } = {}) {
      return locked(async () => {
        const list = await loadProposals();
        const i = list.findIndex((p) => p.id === id);
        if (i < 0) return { ok: false, status: 404, code: 'NOT_FOUND', error: `unknown proposal ${id}` };
        const p = list[i];
        if (p.status !== 'boss_review' && p.status !== 'held') {
          return { ok: false, status: 409, code: 'CONFLICT', error: `proposal ${id} is ${p.status}, not awaiting boss review` };
        }
        if (p.status === 'held') {
          const atIso = new Date(at).toISOString();
          const next = { ...p, bossReview: { by: 'boss', action: 'hold', at: atIso, ...(note ? { note } : {}) }, updatedAt: atIso };
          list[i] = next;
          await writeProposals(list);
          return { ok: true, proposal: next };
        }
        const atIso = new Date(at).toISOString();
        const next = {
          ...p,
          status: 'held',
          bossReview: { by: 'boss', action: 'hold', at: atIso, ...(note ? { note } : {}) },
          updatedAt: atIso,
          history: [...(Array.isArray(p.history) ? p.history : []), historyEntry(p.status, 'held', actor, note, atIso)],
        };
        list[i] = next;
        await writeProposals(list);
        return { ok: true, proposal: next };
      });
    },

    async reject(id, { note = null, actor = 'boss', at = now() } = {}) {
      return locked(async () => {
        const list = await loadProposals();
        const i = list.findIndex((p) => p.id === id);
        if (i < 0) return { ok: false, status: 404, code: 'NOT_FOUND', error: `unknown proposal ${id}` };
        const p = list[i];
        if (p.status !== 'boss_review' && p.status !== 'held') {
          return { ok: false, status: 409, code: 'CONFLICT', error: `proposal ${id} is ${p.status}, not awaiting boss review` };
        }
        const atIso = new Date(at).toISOString();
        const next = {
          ...p,
          status: 'boss_rejected',
          bossReview: { by: 'boss', action: 'reject', at: atIso, ...(note ? { note } : {}) },
          updatedAt: atIso,
          history: [...(Array.isArray(p.history) ? p.history : []), historyEntry(p.status, 'boss_rejected', actor, note, atIso)],
        };
        list[i] = next;
        await writeProposals(list);
        return { ok: true, proposal: next };
      });
    },

    // Owner decision on a queued proposal: yes -> handed_off (with V2 task id), no -> declined.
    async decide(id, { decision, reason = null, taskId = null, actor = 'owner', at = now() } = {}) {
      return locked(async () => {
        const list = await loadProposals();
        const i = list.findIndex((p) => p.id === id);
        if (i < 0) return { ok: false, status: 404, code: 'NOT_FOUND', error: `unknown proposal ${id}` };
        const p = list[i];
        if (p.status !== 'queued') {
          return { ok: false, status: 409, code: 'CONFLICT', error: `proposal ${id} is ${p.status}, not queued for a decision` };
        }
        if (decision !== 'yes' && decision !== 'no') {
          return { ok: false, status: 400, code: 'BAD_REQUEST', error: 'decision must be "yes" or "no"' };
        }
        const atIso = new Date(at).toISOString();
        const to = decision === 'yes' ? 'handed_off' : 'declined';
        const hist = Array.isArray(p.history) ? p.history : [];
        const history = decision === 'yes'
          ? [...hist, historyEntry(p.status, 'approved', actor, reason, atIso), historyEntry('approved', 'handed_off', actor, null, atIso)]
          : [...hist, historyEntry(p.status, 'declined', actor, reason, atIso)];
        const next = {
          ...p,
          status: to,
          decision: { decision, reason: reason ?? null, at: atIso },
          ...(decision === 'yes' ? { taskId: taskId || null } : {}),
          updatedAt: atIso,
          history,
        };
        list[i] = next;
        await writeProposals(list);
        const cfg = normalizeConfig(await readJson(cfgFile, null));
        const approval = approvalStatsFrom(list, cfg);
        const open = list.filter((x) => OPEN_STATUSES.includes(x.status)).length;
        return { ok: true, proposal: next, approval, queue: { open, cap: capFor(cfg, at) } };
      });
    },

    async recentDecisions(limit = 10) {
      const list = await loadProposals();
      return list
        .filter((p) => p.decision && (p.decision.decision === 'yes' || p.decision.decision === 'no'))
        .sort((a, b) => Date.parse(b.decision.at) - Date.parse(a.decision.at))
        .slice(0, limit)
        .map((p) => ({
          id: p.id,
          title: p.title,
          proposer: p.proposer || null,
          decision: p.decision.decision,
          reason: p.decision.reason ?? null,
          at: p.decision.at,
        }));
    },

    async viewSnapshot(atMs = now(), limit = 10) {
      const [list, cfg, recentDecisions] = await Promise.all([loadProposals(), loadConfig(), this.recentDecisions(limit)]);
      const day = berlinDayKey(atMs);
      const promotedToday = countPromoted(list, atMs);
      const cap = capFor(cfg, atMs);
      const openList = list.filter((p) => OPEN_STATUSES.includes(p.status));
      const queued = openList.filter((p) => p.status === 'queued').map(proposalCard);
      return {
        day,
        queue: { cap, promotedToday, open: openList.length, cards: queued },
        approval: approvalStatsFrom(list, cfg),
        boss: {
          awaitingReview: list.filter((p) => p.status === 'boss_review').length,
          held: list.filter((p) => p.status === 'held').length,
        },
        recentDecisions,
        config: { ...cfg, effectiveDailyCap: cap },
        usedPct: consumedPoolPct(list, atMs),
      };
    },
  };
}
