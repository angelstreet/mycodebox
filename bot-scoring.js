// Bot scoring: the fleet scoreboard behind the Bot scoring page (public/bot-scoring.html).
// Bots push their daily snapshots, weekly pillar scores, monthly trends, bg-pausable completions and alignment
// decisions here (POST /api/bot-scoring/<kind>); the page reads one computed view (GET /api/bot-scoring) that
// merges those feeds with what mycodebox already knows: live quota windows, session history, archived vs
// unarchived done sessions and user-opened bug sessions. Missing data stays missing (null), never invented.
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { writeFileAtomic } from './config-write.js';
import { cloudShare } from './cloud-first.js';

export const BOTS = [
  { id: 'boss', name: 'Boss' },
  { id: 'mycodebox', name: 'mycodebox' },
  { id: 'virtualpytest', name: 'virtualpytest' },
  { id: 'konto', name: 'konto' },
  { id: 'voicebox', name: 'voicebox' },
  { id: 'kozy', name: 'kozy' },
  { id: 'qualiai', name: 'qualiai' },
  { id: 'losingqueue', name: 'losingqueue' },
  { id: 'hermes', name: 'Hermes' },
];
export const BOT_IDS = BOTS.map((b) => b.id);
const BOT_BY_KEY = new Map([...BOTS.map((b) => [b.id.toLowerCase(), b.id]), ...BOTS.map((b) => [b.name.toLowerCase(), b.id])]);

export const PULSES = ['ok', 'watch', 'alert'];
export const PROVIDERS = ['minimax', 'claude', 'codex', 'weekly', 'opencode', 'grokbot'];
// One Claude account beyond the default seat (claude-accounts.js ids: team1, team2, ...) is its own provider key `claude:<id>`.
const CLAUDE_ACCOUNT_PROVIDER_RE = /^claude:[a-z0-9][a-z0-9_-]{0,23}$/;
export const isProvider = (v) => PROVIDERS.includes(v) || (typeof v === 'string' && CLAUDE_ACCOUNT_PROVIDER_RE.test(v));
export const DECISIONS = ['approved', 'refused'];
export const MAX_EVENTS = 2000;

const fail = (message) => { throw Object.assign(new Error(message), { status: 400 }); };
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

function only(o, allowed, where) {
  for (const k of Object.keys(o)) if (!allowed.includes(k)) fail(`${where}: unknown field "${k}"`);
}

function botOf(v, where) {
  if (typeof v !== 'string' || !v.trim()) fail(`${where}.bot must be a bot id or name`);
  const id = BOT_BY_KEY.get(v.trim().toLowerCase());
  if (!id) fail(`${where}.bot must be one of: ${BOT_IDS.join(', ')}`);
  return id;
}

const intVal = (v, where, min = 0, max = 1e9) => {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) fail(`${where} must be an integer ${min}..${max}`);
  return v;
};
const numVal = (v, where, min = 0, max = Infinity) => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) fail(`${where} must be a number ${Number.isFinite(max) ? `${min}..${max}` : `>= ${min}`}`);
  return v;
};
const boolVal = (v, where) => { if (typeof v !== 'boolean') fail(`${where} must be a boolean`); return v; };
const textVal = (v, where, max, { required = true } = {}) => {
  if (typeof v !== 'string') fail(`${where} must be a string`);
  const t = v.trim();
  if (required && !t) fail(`${where} must not be empty`);
  if (t.length > max) fail(`${where} must be at most ${max} characters`);
  if (/[\x00-\x1f\x7f]/.test(t)) fail(`${where} must not contain control characters`);
  return t;
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;
const WEEK_RE = /^(\d{4})-W(\d{2})$/;

function dateStr(v, where) {
  if (typeof v !== 'string' || !DATE_RE.test(v)) fail(`${where} must be YYYY-MM-DD`);
  const t = Date.parse(`${v}T00:00:00Z`);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== v) fail(`${where} is not a real date`);
  return v;
}
function monthStr(v, where) {
  if (typeof v !== 'string' || !MONTH_RE.test(v)) fail(`${where} must be YYYY-MM`);
  return v;
}
export function isoWeekOf(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const day = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  return { year: d.getUTCFullYear(), week: Math.ceil((((d - yearStart) / 86400000) + 1) / 7) };
}
function weekStr(v, where) {
  const m = typeof v === 'string' ? v.match(WEEK_RE) : null;
  if (!m) fail(`${where} must be YYYY-Www`);
  const year = Number(m[1]), week = Number(m[2]);
  if (week < 1 || week > isoWeekOf(new Date(Date.UTC(year, 11, 28))).week) fail(`${where} is not a real ISO week`);
  return v;
}
function isoAt(v, where, now) {
  if (v == null) return new Date(now).toISOString();
  if (typeof v !== 'string' || !v.trim() || !Number.isFinite(Date.parse(v))) fail(`${where} must be an ISO date string`);
  return new Date(Date.parse(v)).toISOString();
}

export function dayKey(ms) { return new Date(ms).toISOString().slice(0, 10); }
export function monthKey(ms) { return new Date(ms).toISOString().slice(0, 7); }
export function weekKey(ms) { const { year, week } = isoWeekOf(new Date(ms)); return `${year}-W${String(week).padStart(2, '0')}`; }
const startOfDay = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()); };
const startOfWeek = (ms) => { const day = startOfDay(ms), dow = new Date(day).getUTCDay() || 7; return day - (dow - 1) * 86400000; };
const startOfMonth = (ms) => { const d = new Date(ms); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1); };

export function emptyState() {
  return { version: 1, updatedAt: null, daily: {}, weekly: {}, monthly: {}, pausable: [], alignment: [] };
}
export function normalizeState(raw) {
  const state = emptyState();
  if (!isObj(raw)) return state;
  if (typeof raw.updatedAt === 'string') state.updatedAt = raw.updatedAt;
  if (isObj(raw.daily)) state.daily = raw.daily;
  if (isObj(raw.weekly)) state.weekly = raw.weekly;
  if (isObj(raw.monthly)) state.monthly = raw.monthly;
  if (Array.isArray(raw.pausable)) state.pausable = raw.pausable;
  if (Array.isArray(raw.alignment)) state.alignment = raw.alignment;
  return state;
}

// --- validation of the five feeds ---
const DAILY_KEYS = ['bot', 'date', 'goals', 'postBugs', 'userBugs', 'quota', 'bg', 'archivedPct', 'pulse', 'score'];
export function validateDaily(body, { now = Date.now() } = {}) {
  if (!isObj(body)) fail('daily snapshot must be a JSON object');
  only(body, DAILY_KEYS, 'daily snapshot');
  const bot = botOf(body.bot, 'daily snapshot');
  const date = body.date == null ? dayKey(now) : dateStr(body.date, 'date');
  const snap = {};
  if (body.goals !== undefined) snap.goals = intVal(body.goals, 'goals');
  if (body.postBugs !== undefined) snap.postBugs = intVal(body.postBugs, 'postBugs');
  if (body.userBugs !== undefined) snap.userBugs = intVal(body.userBugs, 'userBugs');
  if (body.quota !== undefined) snap.quota = numVal(body.quota, 'quota', 0, 100);
  if (body.bg !== undefined) snap.bg = intVal(body.bg, 'bg');
  if (body.archivedPct !== undefined) snap.archivedPct = numVal(body.archivedPct, 'archivedPct', 0, 100);
  if (body.pulse !== undefined) { if (!PULSES.includes(body.pulse)) fail(`pulse must be one of: ${PULSES.join(', ')}`); snap.pulse = body.pulse; }
  if (body.score !== undefined) snap.score = numVal(body.score, 'score', 0, 100);
  if (!Object.keys(snap).length) fail('daily snapshot needs at least one field besides bot');
  return { bot, date, snapshot: snap };
}

const WEEKLY_KEYS = ['bot', 'week', 'delivery', 'usage', 'autonomy', 'alignment', 'delta', 'goals', 'postBugs', 'userBugs', 'perTask', 'quota', 'bg', 'overrides', 'archivedPct', 'cloudFirst', 'approved', 'refused', 'refusalReason'];
export function validateWeekly(body, { now = Date.now() } = {}) {
  if (!isObj(body)) fail('weekly score must be a JSON object');
  only(body, WEEKLY_KEYS, 'weekly score');
  const bot = botOf(body.bot, 'weekly score');
  const week = body.week == null ? weekKey(now) : weekStr(body.week, 'week');
  const out = {};
  if (body.delivery !== undefined) out.delivery = numVal(body.delivery, 'delivery', 0, 35);
  if (body.usage !== undefined) out.usage = numVal(body.usage, 'usage', 0, 25);
  if (body.autonomy !== undefined) out.autonomy = numVal(body.autonomy, 'autonomy', 0, 20);
  if (body.alignment !== undefined) out.alignment = numVal(body.alignment, 'alignment', 0, 20);
  if (body.delta !== undefined) out.delta = numVal(body.delta, 'delta', -1000, 1000);
  if (body.goals !== undefined) out.goals = intVal(body.goals, 'goals');
  if (body.postBugs !== undefined) out.postBugs = intVal(body.postBugs, 'postBugs');
  if (body.userBugs !== undefined) out.userBugs = intVal(body.userBugs, 'userBugs');
  if (body.perTask !== undefined) out.perTask = numVal(body.perTask, 'perTask', 0, 1000);
  if (body.quota !== undefined) out.quota = numVal(body.quota, 'quota', 0, 100);
  if (body.bg !== undefined) out.bg = intVal(body.bg, 'bg');
  if (body.overrides !== undefined) out.overrides = intVal(body.overrides, 'overrides');
  if (body.archivedPct !== undefined) out.archivedPct = numVal(body.archivedPct, 'archivedPct', 0, 100);
  if (body.cloudFirst !== undefined) out.cloudFirst = boolVal(body.cloudFirst, 'cloudFirst');
  if (body.approved !== undefined) out.approved = intVal(body.approved, 'approved');
  if (body.refused !== undefined) out.refused = intVal(body.refused, 'refused');
  if (body.refusalReason !== undefined) out.refusalReason = textVal(body.refusalReason, 'refusalReason', 80);
  if (!Object.keys(out).length) fail('weekly score needs at least one field besides bot');
  return { bot, week, fields: out };
}

const MONTHLY_KEYS = ['bot', 'month', 'weeks'];
export function validateMonthly(body, { now = Date.now() } = {}) {
  if (!isObj(body)) fail('monthly trend must be a JSON object');
  only(body, MONTHLY_KEYS, 'monthly trend');
  const bot = botOf(body.bot, 'monthly trend');
  const month = body.month == null ? monthKey(now) : monthStr(body.month, 'month');
  if (!Array.isArray(body.weeks) || body.weeks.length !== 4) fail('weeks must be an array of 4 entries (number 0..100 or null)');
  const weeks = body.weeks.map((v, i) => (v === null ? null : numVal(v, `weeks[${i}]`, 0, 100)));
  if (!weeks.some((v) => v !== null)) fail('weeks needs at least one number');
  return { bot, month, weeks };
}

const PAUSABLE_KEYS = ['bot', 'at', 'provider', 'note'];
export function validatePausable(body, { now = Date.now() } = {}) {
  if (!isObj(body)) fail('pausable event must be a JSON object');
  only(body, PAUSABLE_KEYS, 'pausable event');
  const bot = botOf(body.bot, 'pausable event');
  const at = isoAt(body.at, 'at', now);
  const event = { bot, at };
  if (body.provider !== undefined) { if (!isProvider(body.provider)) fail(`provider must be one of: ${PROVIDERS.join(', ')} or claude:<account>`); event.provider = body.provider; }
  if (body.note !== undefined) event.note = textVal(body.note, 'note', 200);
  return event;
}

const ALIGNMENT_KEYS = ['bot', 'decision', 'reason', 'at', 'task'];
export function validateAlignment(body, { now = Date.now() } = {}) {
  if (!isObj(body)) fail('alignment event must be a JSON object');
  only(body, ALIGNMENT_KEYS, 'alignment event');
  const bot = botOf(body.bot, 'alignment event');
  if (!DECISIONS.includes(body.decision)) fail(`decision must be one of: ${DECISIONS.join(', ')}`);
  const event = { bot, decision: body.decision, at: isoAt(body.at, 'at', now) };
  if (body.reason !== undefined) event.reason = textVal(body.reason, 'reason', 160, { required: body.decision === 'refused' });
  if (body.decision === 'refused' && !event.reason) fail('a refusal needs a reason');
  if (body.task !== undefined) event.task = textVal(body.task, 'task', 160);
  if (event.reason === '') delete event.reason;
  return event;
}

// A stored entry minus the Hermes job's stamp: a POST on top of it makes it the poster's (source boss) again.
const unstamped = (v) => { if (!isObj(v)) return {}; const { source, computedAt, deliveryBase, ...rest } = v; return rest; };

export function createBotScoring({ file, now = () => Date.now() } = {}) {
  if (!file) throw new Error('bot-scoring: file required');
  let queue = Promise.resolve();
  const serial = (fn) => { const run = queue.then(fn, fn); queue = run.catch(() => {}); return run; };
  async function load() {
    let text;
    try { text = await readFile(file, 'utf8'); } catch { return emptyState(); }
    try { return normalizeState(JSON.parse(text)); } catch { return emptyState(); }
  }
  async function save(state) {
    state.updatedAt = new Date(now()).toISOString();
    await mkdir(dirname(file), { recursive: true });
    await writeFileAtomic(file, `${JSON.stringify(state, null, 2)}\n`);
  }
  async function mutate(fn) {
    return serial(async () => {
      const state = await load();
      const result = await fn(state);
      await save(state);
      return result;
    });
  }

  return {
    get: load,
    update: mutate,   // read-modify-write for server-side jobs (hermes-scoring.js)
    async putDaily(body) {
      const { bot, date, snapshot } = validateDaily(body, { now: now() });
      return mutate((state) => {
        if (!isObj(state.daily[date])) state.daily[date] = {};
        state.daily[date][bot] = { ...unstamped(state.daily[date][bot]), ...snapshot };
        return { bot, date, snapshot: state.daily[date][bot] };
      });
    },
    async putWeekly(body) {
      const { bot, week, fields } = validateWeekly(body, { now: now() });
      return mutate((state) => {
        if (!isObj(state.weekly[week])) state.weekly[week] = {};
        state.weekly[week][bot] = { ...unstamped(state.weekly[week][bot]), ...fields };
        return { bot, week, snapshot: state.weekly[week][bot] };
      });
    },
    async putMonthly(body) {
      const { bot, month, weeks } = validateMonthly(body, { now: now() });
      return mutate((state) => {
        if (!isObj(state.monthly[month])) state.monthly[month] = {};
        state.monthly[month][bot] = { weeks };
        return { bot, month, weeks };
      });
    },
    async addPausable(body) {
      const event = validatePausable(body, { now: now() });
      return mutate((state) => {
        state.pausable.push(event);
        if (state.pausable.length > MAX_EVENTS) state.pausable = state.pausable.slice(-MAX_EVENTS);
        return { event, count: state.pausable.filter((e) => e && e.bot === event.bot).length };
      });
    },
    async addAlignment(body) {
      const event = validateAlignment(body, { now: now() });
      return mutate((state) => {
        state.alignment.push(event);
        if (state.alignment.length > MAX_EVENTS) state.alignment = state.alignment.slice(-MAX_EVENTS);
        const mine = state.alignment.filter((e) => e && e.bot === event.bot);
        return { event, counts: { approved: mine.filter((e) => e.decision === 'approved').length, refused: mine.filter((e) => e.decision === 'refused').length } };
      });
    },
  };
}

// --- real mycodebox data: attribution, quota windows, sessions, archived %, user-opened bug sessions ---
const ALIASES = {
  boss: ['boss', 'grokbot-boss', 'manager'],
  mycodebox: ['mycodebox', 'ghosty', 'ghosty-sessions'],
  virtualpytest: ['virtualpytest', 'virtualpytest-internal', 'vpt'],
  konto: ['konto'],
  voicebox: ['voicebox'],
  kozy: ['kozy'],
  qualiai: ['qualiai'],
  losingqueue: ['losingqueue'],
  hermes: ['hermes'],
};
const aliasRe = (alias) => new RegExp(`(^|[^a-z0-9])${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}([^a-z0-9]|$)`);
const ALIAS_RES = BOT_IDS.flatMap((id) => ALIASES[id].map((alias) => ({ id, re: aliasRe(alias) })));
export function matchBot(...parts) {
  const s = parts.filter((v) => typeof v === 'string' && v).join(' ').toLowerCase();
  if (!s) return null;
  for (const { id, re } of ALIAS_RES) if (re.test(s)) return id;
  return null;
}

const BUG_RE = /\bbug\b|bug[-_ ]?fix|found-bug/i;
const finiteNum = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const finiteAt = (v) => { const t = typeof v === 'string' ? Date.parse(v) : NaN; return Number.isFinite(t) ? t : null; };

function realStats(instances, liveStatus, now) {
  const bins = { today: startOfDay(now), week: startOfWeek(now), month: startOfMonth(now) };
  const out = {};
  for (const id of BOT_IDS) out[id] = {
    sessions: { today: 0, week: 0, month: 0 },
    archived: { today: { archived: 0, unarchivedDone: 0, pct: null }, week: { archived: 0, unarchivedDone: 0, pct: null }, month: { archived: 0, unarchivedDone: 0, pct: null } },
    userBugSessions: { today: 0, week: 0, month: 0 },
  };
  const live = isObj(liveStatus) ? liveStatus : {};
  for (const inst of Array.isArray(instances) ? instances : []) {
    if (!isObj(inst)) continue;
    const start = finiteNum(Number(inst.start));
    if (start == null) continue;
    const id = matchBot(inst.name, inst.cwd);
    if (!id) continue;
    const st = live[inst.name];
    const ended = inst.end != null;
    const liveDone = !ended && isObj(st) && st.state === 'done';
    const bug = inst.started_by === 'dashboard' && BUG_RE.test(`${inst.name || ''} ${inst.prompt_ref || ''}`);
    const r = out[id];
    for (const k of ['today', 'week', 'month']) {
      if (start < bins[k]) continue;
      r.sessions[k]++;
      if (bug) r.userBugSessions[k]++;
      if (ended) r.archived[k].archived++;
      else if (liveDone) r.archived[k].unarchivedDone++;
    }
  }
  for (const id of BOT_IDS) for (const k of ['today', 'week', 'month']) {
    const a = out[id].archived[k], total = a.archived + a.unarchivedDone;
    a.pct = total > 0 ? Math.round((a.archived / total) * 100) : null;
  }
  return out;
}

const fmt5h = (resetMs, now) => {
  const rem = Math.max(0, resetMs - now);
  return `${Math.floor(rem / 3600000)}h${String(Math.floor((rem % 3600000) / 60000)).padStart(2, '0')}m`;
};
const fmtWeek = (resetMs, now) => {
  const rem = Math.max(0, resetMs - now);
  return `d${Math.min(7, Math.ceil(rem / 86400000))}/7`;
};
const fmtMonth = (resetMs, now) => {
  const rem = Math.max(0, resetMs - now);
  return `d${Math.min(30, Math.ceil(rem / 86400000))}/30`;
};
const fmtReset = (winName, resetMs, now) => (winName === 'week' ? fmtWeek(resetMs, now) : winName === 'month' ? fmtMonth(resetMs, now) : fmt5h(resetMs, now));

// Display name of a plan: its own label, else a readable name for the plans the quota poll reads, else the plan id.
const KNOWN_PLAN_NAMES = { minimax: 'MiniMax', claude: 'Claude Max', codex: 'Codex', opencode: 'OpenCode', grokbot: 'Grok Bot' };
const planBase = (p) => {
  if (typeof p.label === 'string' && p.label.trim()) return p.label.trim();
  return KNOWN_PLAN_NAMES[p.plan] || `${p.plan.slice(0, 1).toUpperCase()}${p.plan.slice(1)}`;
};
const accountBase = (a, p) => {
  const label = typeof a.label === 'string' ? a.label.trim() : '';
  if (label && !/^default\b/i.test(label)) return label;
  const plan = planBase({ ...p, label: '' });
  const planLabel = typeof a.planLabel === 'string' ? a.planLabel.trim() : '';
  if (planLabel) return p.plan === 'claude' ? `Claude ${planLabel}` : `${plan} ${planLabel}`;
  if (a.id === 'default') return plan;
  return `${p.plan === 'claude' ? 'Claude' : plan} ${a.id}`;
};

// QUOTA FILL is the unweighted mean of every usable refreshing window below: each 5h / week / month window of each
// subscription counts once. Pay-as-you-go balance-only plans (OpenRouter, RunPod, API credit) have no usage window and
// are skipped; unlimited windows, expired or unavailable readings (expired: true, a reset time already passed, or no
// numeric usedPercent) are skipped too, so they never enter or break the mean. Nothing usable -> null.
function quotaCards(quota, grokbot, pausable, now) {
  const plans = Array.isArray(quota?.plans) ? quota.plans : [];
  const weekStart = startOfWeek(now);
  const cardBg = (key) => pausable.filter((e) => isObj(e) && e.provider === key && (finiteAt(e.at) ?? -Infinity) >= weekStart).length;
  const cards = [];
  const push = (key, base, winName, pctRaw, resetsAtMs) => {
    const pct = finiteNum(pctRaw);
    if (pct == null) return;
    if (resetsAtMs != null && resetsAtMs <= now) return;   // the reading is past its reset (expired / stale)
    const p = Math.max(0, Math.min(100, pct));
    const resetsIn = resetsAtMs == null ? '' : fmtReset(winName, resetsAtMs, now);
    const cls = p >= 80 ? '' : p >= 65 ? 'ok' : 'low';
    cards.push({ key, window: winName, name: `${base} ${winName}`, pct: p, resetsAt: resetsAtMs == null ? null : new Date(resetsAtMs).toISOString(), resetsIn, bg: cardBg(key), cls });
  };
  const addWindow = (key, base, w) => {
    if (!isObj(w) || w.unlimited === true || w.expired === true) return;
    const resetsAtMs = typeof w.resetsAt === 'number' && Number.isFinite(w.resetsAt) && w.resetsAt > 0 ? w.resetsAt * 1000 : null;
    const winName = typeof w.name === 'string' && w.name.trim() ? w.name.trim() : 'window';
    push(key, base, winName, w.usedPercent, resetsAtMs);
  };
  for (const p of plans) {
    if (!isObj(p) || typeof p.plan !== 'string' || !p.plan) continue;
    const accounts = Array.isArray(p.accounts) ? p.accounts.filter(isObj) : [];
    const windowsOf = (x) => (Array.isArray(x?.windows) ? x.windows : []);
    if (accounts.length) {
      // Every account is its own subscription: the default seat keeps the plain plan key ('claude'), the others get '<plan>:<id>'.
      for (const a of accounts) {
        const key = a.id === 'default' ? p.plan : `${p.plan}:${a.id}`;
        for (const w of windowsOf(a)) addWindow(key, accountBase(a, p), w);
      }
      continue;
    }
    const base = planBase(p);
    for (const w of windowsOf(p)) addWindow(p.plan, base, w);
  }
  // Grok Bot: one weekly share of its included usage, pushed as its own snapshot (grokbot-usage.js).
  if (isObj(grokbot)) {
    const t = finiteAt(grokbot.resetsAt);
    push('grokbot', 'Grok Bot', 'week', grokbot.weeklyLimitUsedPct, t == null ? null : t);
  }
  return cards;
}

const inWindow = (iso, from) => { const t = finiteAt(iso); return t != null && t >= from; };

export function buildScoringView({ stored, quota, grokbot, liveStatus, instances, cloudStarts, now = Date.now() } = {}) {
  const state = normalizeState(stored);
  const periods = { day: dayKey(now), week: weekKey(now), month: monthKey(now) };
  const todayStart = startOfDay(now), weekStart = startOfWeek(now), monthStart = startOfMonth(now);
  const quotas = quotaCards(quota, grokbot, state.pausable, now);
  const real = realStats(instances, liveStatus, now);
  const shares = cloudShare({ instances: Array.isArray(instances) ? instances : [], cloudStarts: Array.isArray(cloudStarts) ? cloudStarts : [], from: weekStart, match: matchBot });
  const pcts = quotas.map((q) => q.pct).filter((v) => v != null);
  const meanQuota = pcts.length ? Math.round(pcts.reduce((a, b) => a + b, 0) / pcts.length) : null;

  const bots = BOTS.map(({ id, name }) => {
    const r = real[id];
    const dailyRaw = isObj(state.daily[periods.day]?.[id]) ? state.daily[periods.day][id] : {};
    const weeklyRaw = isObj(state.weekly[periods.week]?.[id]) ? state.weekly[periods.week][id] : {};
    const monthlyRaw = isObj(state.monthly[periods.month]?.[id]) ? state.monthly[periods.month][id] : {};

    const pillar = (k) => finiteNum(weeklyRaw[k]);
    const delivery = pillar('delivery'), usage = pillar('usage'), autonomy = pillar('autonomy'), alignment = pillar('alignment');
    const weeklyScore = [delivery, usage, autonomy, alignment].every((v) => v != null) ? delivery + usage + autonomy + alignment : null;

    const countBg = (from) => state.pausable.filter((e) => isObj(e) && e.bot === id && inWindow(e.at, from)).length;
    const alignmentCounts = (from) => {
      let approved = 0, refused = 0;
      for (const e of state.alignment) {
        if (!isObj(e) || e.bot !== id || !inWindow(e.at, from)) continue;
        if (e.decision === 'approved') approved++;
        else if (e.decision === 'refused') refused++;
      }
      return { approved, refused };
    };
    const weekAlign = alignmentCounts(weekStart);
    const latestRefusal = (() => {
      let best = null, bestAt = -Infinity;
      for (const e of state.alignment) {
        if (!isObj(e) || e.bot !== id || e.decision !== 'refused' || typeof e.reason !== 'string' || !inWindow(e.at, weekStart)) continue;
        const t = finiteAt(e.at) ?? -Infinity;
        if (t >= bestAt) { best = e; bestAt = t; }
      }
      return best ? best.reason : null;
    })();
    const weekBg = countBg(weekStart);

    // who wrote the stored snapshot shown: null = none stored, no source = Boss
    const origin = (raw) => (Object.keys(raw).length ? { source: raw.source ?? 'boss', computedAt: raw.computedAt ?? null } : { source: null, computedAt: null });
    const weekly = {
      ...origin(weeklyRaw),
      score: weeklyScore,
      pillars: { delivery, usage, autonomy, alignment },
      delta: finiteNum(weeklyRaw.delta),
      detail: {
        goals: finiteNum(weeklyRaw.goals) ?? r.sessions.week,
        postBugs: finiteNum(weeklyRaw.postBugs) ?? 0,
        userBugs: finiteNum(weeklyRaw.userBugs) ?? r.userBugSessions.week,
        perTask: finiteNum(weeklyRaw.perTask),
        quota: finiteNum(weeklyRaw.quota) ?? meanQuota,
        bg: finiteNum(weeklyRaw.bg) ?? weekBg,
        overrides: finiteNum(weeklyRaw.overrides) ?? 0,
        archivedPct: finiteNum(weeklyRaw.archivedPct) ?? r.archived.week.pct,
        cloudFirst: typeof weeklyRaw.cloudFirst === 'boolean' ? weeklyRaw.cloudFirst : null,   // the bot's own claim, shown only with no session data
        cloudShare: shares[id] ?? null,   // cloud-first.js: { cloud, total, pct } of this week's sessions
        approved: finiteNum(weeklyRaw.approved) ?? weekAlign.approved,
        refused: finiteNum(weeklyRaw.refused) ?? weekAlign.refused,
        refusalReason: latestRefusal ?? (typeof weeklyRaw.refusalReason === 'string' ? weeklyRaw.refusalReason : null),
      },
    };
    const daily = {
      ...origin(dailyRaw),
      score: finiteNum(dailyRaw.score) ?? weeklyScore,
      goals: finiteNum(dailyRaw.goals) ?? r.sessions.today,
      quota: finiteNum(dailyRaw.quota) ?? meanQuota,
      bg: finiteNum(dailyRaw.bg) ?? countBg(todayStart),
      archivedPct: finiteNum(dailyRaw.archivedPct) ?? r.archived.today.pct,
      userBugs: finiteNum(dailyRaw.userBugs) ?? r.userBugSessions.today,
      pulse: PULSES.includes(dailyRaw.pulse) ? dailyRaw.pulse : null,
    };
    const storedWeeks = Array.isArray(monthlyRaw.weeks) && monthlyRaw.weeks.length === 4 ? monthlyRaw.weeks : null;
    const weeks = storedWeeks ? storedWeeks.map((v) => finiteNum(v)) : [null, null, null, null];
    const monthly = {
      ...origin(monthlyRaw),
      weeks,
      delta: weeks[0] != null && weeks[3] != null ? weeks[3] - weeks[0] : null,
    };
    return { id, name, weekly, daily, monthly, live: r };
  });

  const scored = bots.map((b) => b.weekly.score).filter((v) => v != null);
  const fleetAvg = scored.length ? Math.round(scored.reduce((a, b) => a + b, 0) / scored.length) : null;
  const approved = bots.reduce((s, b) => s + b.weekly.detail.approved, 0);
  const refused = bots.reduce((s, b) => s + b.weekly.detail.refused, 0);
  const kpis = {
    fleetAvg,
    quotaFillPct: meanQuota,
    bgPausable: bots.reduce((s, b) => s + b.weekly.detail.bg, 0),
    userBugsWeek: bots.reduce((s, b) => s + b.weekly.detail.userBugs, 0),
    alignment: { approved, refused, pct: approved + refused > 0 ? Math.round((approved / (approved + refused)) * 100) : null },
  };
  return { generatedAt: new Date(now).toISOString(), periods, quotaUpdatedAt: quota?.at ? new Date(quota.at).toISOString() : null, bots, quotas, kpis };
}
